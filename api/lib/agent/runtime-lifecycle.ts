import { recordCreationFailure } from '../creation-failure.js'
import { studioOutboxCommitted } from './studio-events.js'
import { randomUUID } from 'node:crypto'
import { databaseNow, lockOwnedRun, lockRunRoot, runtimeError, runtimeJson, runtimeTransaction } from './runtime-common.js'
import { readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'
import type { RunLeaseToken } from './runtime-lease.js'
import { assertDeviceRunSession, lockRunDeviceAuthority } from './runtime-device-lease.js'
import { pauseExplanation } from '../../../shared/agent-interruption.js'
import type { durablePauseSchema } from './runtime-common.js'
import { collectCompletionEvidenceInTransaction } from './runtime-completion-evidence.js'
import { prepareOperationInTransaction, commitOperationEffectInTransaction } from './runtime-operations.js'
import { promisesFurtherAction } from './completion-guard.js'
import { z } from 'zod'
import { assertRunGoalFence } from './goal-fence.js'
import { assertChildParentFence, assertPinnedChildCompletion, pauseChildGrants } from './runtime-child.js'
import { readParentContentionScope } from './runtime-parent-contention.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { readSavedChapterWrapUp, readSavedWritingPresentation, shouldUseSavedWritingPresentation, savedChapterPresentationProof } from './writing-scope.js'
import { isChapterBodyWriter } from './saved-chapter-work.js'
import { normalizeAgentFinalText } from '../../../shared/agent-activity-title.js'
import { humanizeAgentVisibleText } from './visible-text.js'
import { assertLimitedWritingDelivery, limitedWritingDeliverySchema } from './writing-delivery-limitations.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { originalPrompt } from './original-request.js'
import { nextPromptOffer, supplementAdmission, startOfferedNextPrompt, type NextPromptOffer } from './next-prompt-offer.js'
import { allowsNextPrompt, modelNextPrompt } from './next-prompt.js'
import { QUESTION_CLOSING_ROOT_STATUS, QUESTION_WAITING_ROOT_STATUS } from './run-slots.js'
import { recordCompletedQuestionOffer } from './runtime-question-followup.js'
import { getNovelSetupFollowup, novelSetupRecapSchema } from './novel-initialization.js'
import { cancelPendingRunInputs, hasPendingRunInputs } from './live-run-input.js'

const liveStatuses = ['queued', 'running', 'awaiting_approval'] as const
const maxEpoch = 9223372036854775807n

/** Existing completion checks plus atomic receipt/state/outbox publication.
 * This is not another model call or a new semantic review policy. */
export async function finalizeDurableTask(token: RunLeaseToken, cursor: { expectedRevision: number; expectedHash: string }) {
  const lease = { ...token }, expected = { ...cursor }
  const contentionScope = await readParentContentionScope(lease.userId, lease.runId, true)
  const completed = await runtimeTransaction(async tx => {
    const identity = await tx.agentRun.findFirst({ where: { id: lease.runId, userId: lease.userId, taskRootId: lease.taskRootId }, select: { novelId: true } })
    if (!identity) return runtimeError('RUNTIME_SCOPE_MISMATCH', '终态作品身份无法核实。')
    await lockNovelActiveScope(tx, identity.novelId)
    const { lockWritingRunLineage } = await import('./writing-scope.js')
    await lockWritingRunLineage(tx, { userId: lease.userId, novelId: identity.novelId, runId: lease.runId })
    const goal = await assertRunGoalFence(tx, lease.userId, lease.runId)
    if (lease.parent) await assertRunGoalFence(tx, lease.userId, lease.parent.runId)
    const { run, root } = await lockRunRoot(tx, lease.userId, lease.runId)
    const parent = await assertChildParentFence(tx, run.id, lease.parent)
    if (parent && !lease.parent) return runtimeError('RUNTIME_PARENT_LEASE_LOST', '子任务终态缺少父任务执行代次。')
    const device = await lockRunDeviceAuthority(tx, root, lease)
    const held = await tx.agentRunLease.findUnique({ where: { runId: run.id } })
    const now = await databaseNow(tx)
    if (root.id !== lease.taskRootId || root.authorizationMode !== 'legacy' || !['active', QUESTION_CLOSING_ROOT_STATUS].includes(root.status) || !['queued', 'running'].includes(run.status)
      || !held?.enabled || held.ownerId !== lease.ownerId || held.claimId !== lease.claimId || held.epoch !== lease.epoch
      || !held.expiresAt || held.expiresAt <= now) return runtimeError('RUNTIME_LEASE_LOST', '终态提交已失去原执行所有权。')
    if (device) await assertDeviceRunSession(tx, device, now)
    const scope = { userId: lease.userId, runId: run.id, sessionId: run.sessionId, novelId: root.novelId }
    if (await hasPendingRunInputs(tx, scope)) {
      const { frame } = await readExecutionStateInTransaction(tx, root.id)
      const last = frame.state.messages.at(-1)
      if (last?.role === 'assistant' && (last.localCompletion?.kind === 'question_unanswered' || last.localCompletion?.kind === 'question_cancelled')) {
        await cancelPendingRunInputs(tx, scope)
      } else return { kind: 'live_input_pending' as const, frame }
    }
    const evidence = await collectCompletionEvidenceInTransaction(tx, lease, expected)
    const childGrants = await tx.agentChildExecutionGrant.findMany({ where: { parentRootId: root.id }, include: { childRun: { include: { taskRoot: true } } } })
    if (childGrants.some(grant => grant.status !== 'completed' || grant.childRun.status !== 'completed' || grant.childRun.taskRoot?.status !== 'completed')) return runtimeError('RUNTIME_CHILD_COMPLETION_REQUIRED', '子任务尚未获得真实完成终态，父任务不能宣称完成。')
    await assertPinnedChildCompletion(tx, root.id)
    const facts = z.object({ blockers: z.array(z.unknown()), candidateHash: z.string(), limitedWritingDelivery: limitedWritingDeliverySchema.optional(),
      postconditionChecks: z.array(z.object({ code: z.string(), status: z.string(), evidence: z.unknown() })),
      effects: z.array(z.object({ operationId: z.string(), action: z.string(), outcome: z.string(), resultHash: z.string() })),
      terminalReason: z.enum(['question_timeout', 'question_cancelled', 'question_unanswered']).optional() }).parse(evidence.snapshot)
    const { frame, configuration, originalRequest, originalSpec } = await readExecutionStateInTransaction(tx, root.id)
    const candidate = frame.state.messages.at(-1)
    if (facts.blockers.length || candidate?.role !== 'assistant' || !candidate.content?.trim() || promisesFurtherAction(candidate.content)) {
      return runtimeError('RUNTIME_COMPLETION_BLOCKED', '原任务仍有未完成事项，不能提交完成终态。')
    }
    // Ordinary completion has already passed. Preserve the natural wrap-up;
    // a saved-only preference withdraws repeated prose, not the summary.
    const subject = { userId: lease.userId, novelId: root.novelId, runId: run.id }
    const cancelled = facts.terminalReason === 'question_cancelled'
    const status = cancelled ? 'cancelled' as const : 'completed' as const
    const limited = cancelled || facts.terminalReason === 'question_unanswered' ? undefined : facts.limitedWritingDelivery
    if (limited) {
      await assertLimitedWritingDelivery(tx, subject, limited)
      if (candidate.content !== limited.text) return runtimeError('RUNTIME_COMPLETION_BLOCKED', '受限交付必须明确展示当前正文未复核的限制。')
    }
    const savedPresentation = candidate.localCompletion ? null : await readSavedWritingPresentation(tx, subject)
    const wrapUp = !limited && !candidate.localCompletion && !facts.terminalReason && facts.effects.some(effect => effect.outcome === 'succeeded' && isChapterBodyWriter(effect.action))
      ? await readSavedChapterWrapUp(tx, subject, normalizeAgentFinalText(candidate.content)) : undefined
    const chapterPresentation = savedPresentation && (!wrapUp || wrapUp === savedPresentation.text) && shouldUseSavedWritingPresentation(savedPresentation, candidate.content)
      ? savedChapterPresentationProof(subject, savedPresentation) : null
    const chapterWrapUp = !chapterPresentation && wrapUp ? humanizeAgentVisibleText(wrapUp) : undefined
    const spec = taskSpecSchema.safeParse(originalSpec)
    const setup = candidate.localCompletion?.kind === 'novel_setup' ? candidate.localCompletion : null
    const metadataSaved = facts.postconditionChecks.some(check => check.code === 'NOVEL_METADATA_INITIALIZED' && check.status === 'passed'
      && z.object({ status: z.literal('complete') }).safeParse(check.evidence).success)
    const setupEffect = setup && metadataSaved && facts.effects.find(effect => effect.operationId === setup.operationId && effect.outcome === 'succeeded'
      && (effect.action === 'novel_create' || effect.action === 'novel_update_meta'))
    const setupReceipt = setupEffect && await tx.agentEffectReceipt.findUnique({ where: { operationId: setupEffect.operationId }, select: { result: true } })
    const setupProof = z.object({ toolResult: z.object({ novelSetupRecap: novelSetupRecapSchema.optional() }) }).safeParse(setupReceipt && setupReceipt.result)
    const setupRecap = setupEffect && setupReceipt && runtimeJson(setupReceipt.result).hash === setupEffect.resultHash && setupProof.success
      ? setupProof.data.toolResult.novelSetupRecap : null
    const setupFollowup = setupRecap !== null ? getNovelSetupFollowup(setupRecap) : null
    const questionFollowup = !goal && !parent && !limited && spec.data?.scope.agentQuestionProtocol === 2 ? setupFollowup : null
    let supplement: NextPromptOffer | undefined
    let nextPrompt: string | undefined
    const offersNextPrompt = configuration.nextPromptOnCompletion || configuration.nextPromptMarker
    if (configuration.nextPromptMarker && spec.success && !limited && !facts.terminalReason && !goal && !parent
      && !setupRecap?.skipFollowup && (!setup || setupRecap) && allowsNextPrompt(originalPrompt(originalRequest))) {
      nextPrompt = modelNextPrompt(candidate)
      if (!nextPrompt && !candidate.nextPromptSuppressed && !spec.data.scope.writing?.titleAndBodyOnly
        && supplementAdmission(run.startRequest)) {
        // The local setup recap follows the provider's tool turn. Preserve an
        // explicit suppression on that turn without rewriting historic frames.
        const source = setup && frame.state.messages.slice(0, -1).reverse().find(message => message.role === 'assistant')
        if (source?.role !== 'assistant' || !source.nextPromptSuppressed) supplement = nextPromptOffer(configuration.model, setupRecap?.skipCover)
      }
    }
    const operation = await prepareOperationInTransaction(tx, lease, {
      key: `finalize:${frame.revision}`, kind: 'internal', action: 'completion_finalize',
      input: runtimeJson({ sourceRevision: frame.revision, sourceHash: frame.snapshotHash, evidenceHash: evidence.snapshotHash,
        ...(limited ? { limitedWritingDelivery: limited, outcome: limited.outcome } : {}),
        ...(chapterPresentation ? { chapterPresentation } : {}), ...(chapterWrapUp ? { chapterWrapUp } : {}) }).value,
    })
    const receipt = await commitOperationEffectInTransaction(tx, lease, operation.id, operation.inputHash,
      async () => runtimeJson({ version: 1, sourceRevision: frame.revision, sourceHash: frame.snapshotHash,
        candidateHash: facts.candidateHash, evidenceHash: evidence.snapshotHash, evidence: evidence.snapshot,
        ...(questionFollowup ? { questionFollowup } : {}),
        ...(offersNextPrompt ? { nextPrompt: nextPrompt ?? null } : {}),
        ...(limited ? { limitedWritingDelivery: limited, outcome: limited.outcome } : {}),
        ...(chapterPresentation ? { chapterPresentation } : {}), ...(chapterWrapUp ? { chapterWrapUp } : {}) }).value)
    const next = await saveExecutionStateInTransaction(tx, lease, { ...expected,
      snapshot: { ...frame.state, phase: 'completed' } })
    const completion = await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: root.id, runId: run.id, operationId: operation.id,
      eventKey: `decision:${operation.id}`, type: 'execution.completion.decided', payload: {
        version: 1, kind: status, reviewOperationId: operation.id, resultHash: receipt.resultHash,
        sourceRevision: frame.revision, sourceHash: frame.snapshotHash, revision: next.revision, snapshotHash: next.snapshotHash,
        ...(limited ? { outcome: limited.outcome } : {}),
      } } })
    if (questionFollowup) await recordCompletedQuestionOffer(tx, completion, questionFollowup)
    await tx.agentTaskRoot.update({ where: { id: root.id }, data: { status } })
    const previousUsage = run.usage && typeof run.usage === 'object' && !Array.isArray(run.usage) ? run.usage : {}
    await tx.agentRun.update({ where: { id: run.id }, data: { status, finishedAt: now, errorMessage: null,
      ...(supplement ? { nextPromptSupplement: supplement } : {}),
      ...(candidate.localCompletion ? { outputSummary: candidate.content.slice(0, 300) } : {}),
      ...(limited ? { usage: runtimeJson({ ...previousUsage, outcome: limited.outcome, deliveryProof: limited }).value } : {}) } })
    await tx.agentRunLease.updateMany({ where: { run: { taskRootId: root.id } },
      data: { enabled: false, ownerId: null, claimId: null, expiresAt: null } })
    await assertChildParentFence(tx, run.id, lease.parent)
    if (!cancelled) await tx.agentChildExecutionGrant.updateMany({ where: { childRunId: run.id }, data: { status: 'completed' } })
    const commitTime = await databaseNow(tx)
    if (held.expiresAt <= commitTime) return runtimeError('RUNTIME_LEASE_LOST', '终态提交前原执行所有权已过期。')
    if (device) await assertDeviceRunSession(tx, device, commitTime)
    return { kind: status, frame: next, ...(supplement ? { nextPromptSessionId: run.sessionId } : {}),
      studio: { userId: lease.userId, novelId: run.novelId, sessionId: run.sessionId, source: completion.id } }
  }, { contentionScope, contentionBackoff: Boolean(lease.parent), deadline: contentionScope?.deadline, timeoutMs: 20_000 })
  if ('studio' in completed && completed.studio && !lease.parent) studioOutboxCommitted(completed.studio, completed.studio.source)
  if ('nextPromptSessionId' in completed && completed.nextPromptSessionId) startOfferedNextPrompt(lease.userId, completed.nextPromptSessionId, lease.runId, true)
  return { kind: completed.kind, frame: completed.frame }
}

/** Close the read/abort/admission race: queued legacy runs cannot migrate after a stop. */
export async function fenceLocallyStoppedLegacyRun(userId: string, runId: string): Promise<boolean> {
  return runtimeTransaction(async tx => {
    const run = await lockOwnedRun(tx, userId, runId)
    if (run.runtimeProtocolVersion !== 0 || run.taskRootId) return false
    if (run.status === 'queued') await tx.agentRun.update({ where: { id: run.id }, data: { status: 'paused' } })
    return true
  })
}

/** Persist the stop fence before acknowledging or merely aborting a local controller.
 * This pauses one explicit task root, never every task in the same session/novel. */
export async function pauseDurableTask(userId: string, runId: string) {
  return pauseTask(userId, runId)
}

/** Internal executor handoff, after heartbeat cleanup. A stale worker cannot
 * pause a replacement owner or a newer saved execution frame. */
type AttentionPauseReason = Exclude<z.infer<typeof durablePauseSchema>['reason'], 'user_stop'>

export async function pauseDurableTaskForAttention(token: RunLeaseToken, cursor: { expectedRevision: number; expectedHash: string }, reason: AttentionPauseReason = 'model_stalled') {
  const lease = { ...token }
  return pauseTask(lease.userId, lease.runId, { lease, ...cursor, reason })
}

type PauseAttention = { lease: RunLeaseToken; expectedRevision: number; expectedHash: string; reason: AttentionPauseReason }

/** Converge lost device executions without acquiring their lease or replaying a paid request. */
export async function pauseExpiredDeviceProviderRun(userId: string, runId: string) {
  return pauseTask(userId, runId, undefined, true)
}

type PauseResult = { stopped: true; runIds: string[] }
function pauseTask(userId: string, runId: string, attention?: PauseAttention): Promise<PauseResult>
function pauseTask(userId: string, runId: string, attention: undefined, expiredDevice: true): Promise<PauseResult | null>
async function pauseTask(userId: string, runId: string, attention?: PauseAttention, expiredDevice = false) {
  const eventId = randomUUID()
  const contentionScope = attention ? await readParentContentionScope(userId, runId, true) : undefined
  const result=await runtimeTransaction(async tx => {
    const { run, root } = await lockRunRoot(tx, userId, runId)
    let rejected: {operationId:string;code:string;model:string}|undefined
    let source = attention ? { sourceRevision: attention.expectedRevision, sourceHash: attention.expectedHash } : undefined
    if (expiredDevice) {
      if (root.executionLocation !== 'device' || root.placementProtocolVersion !== 1 || root.status !== 'active' || run.status !== 'running'
        || await tx.agentGoalExecution.findUnique({ where: { runId }, select: { runId: true } })
        || await tx.agentChildExecutionGrant.findUnique({ where: { childRunId: runId }, select: { childRunId: true } })) return null
      const now = await databaseNow(tx)
      const held = await tx.agentRunLease.findUnique({ where: { runId } })
      if (!held?.enabled || !held.ownerId?.startsWith('device:') || !held.expiresAt || held.expiresAt > now
        || await tx.agentRunLease.findFirst({
          where: { run: { taskRootId: root.id }, enabled: true, expiresAt: { gt: now } }, select: { runId: true },
        })) return null
      const { frame } = await readExecutionStateInTransaction(tx, root.id)
      if (frame.state.phase !== 'awaiting_operation' || !frame.state.pendingOperationId
        || !await tx.agentOperation.findFirst({ where: { id: frame.state.pendingOperationId, taskRootId: root.id, kind: 'provider', status: 'unknown' }, select: { id: true } })) return null
      source = { sourceRevision: frame.revision, sourceHash: frame.snapshotHash }
    }
    if (root.status === 'paused') {
      const pausedRuns = await tx.agentRun.findMany({ where: { taskRootId: root.id, status: 'paused' }, select: { id: true } })
      return { stopped: true as const, runIds: pausedRuns.map(row => row.id) }
    }
    if (!['active', QUESTION_WAITING_ROOT_STATUS, QUESTION_CLOSING_ROOT_STATUS].includes(root.status) || !(liveStatuses as readonly string[]).includes(run.status)) runtimeError('RUN_NOT_ACTIVE', '任务不在运行中，不能从旧入口停止其他执行。')
    let expiry: Date | null = null
    const device = attention ? await lockRunDeviceAuthority(tx, root, attention.lease) : undefined
    if (attention) {
      const held = await tx.agentRunLease.findUnique({ where: { runId } })
      const now = await databaseNow(tx)
      if (root.id !== attention.lease.taskRootId || !held?.enabled || held.epoch !== attention.lease.epoch || held.ownerId !== attention.lease.ownerId
        || held.claimId !== attention.lease.claimId || !held.expiresAt || held.expiresAt <= now) return runtimeError('RUNTIME_LEASE_LOST', '原执行者已失去暂停权限。')
      expiry = held.expiresAt
      if (device) await assertDeviceRunSession(tx, device, now)
      const { frame } = await readExecutionStateInTransaction(tx, root.id)
      if (frame.revision !== attention.expectedRevision || frame.snapshotHash !== attention.expectedHash
        || (attention.reason === 'model_stalled' && frame.state.phase !== 'idle')) return runtimeError('RUNTIME_STATE_CONFLICT', '待处理判定已过期，不能暂停新的执行位置。')
      const code=attention.reason==='provider_auth_error'?'AI_PROVIDER_AUTH_ERROR':
        attention.reason==='provider_service_unavailable'?'AI_PROVIDER_UNAVAILABLE':
        attention.reason==='provider_routes_exhausted'?'AI_PROVIDER_ROUTES_EXHAUSTED':null
      if(code && !run.customModelId && frame.state.pendingOperationId)
        rejected={operationId:frame.state.pendingOperationId,code,model:run.modelTier}
    }
    const runs = await tx.agentRun.findMany({ where: { taskRootId: root.id, status: { in: [...liveStatuses] } }, select: { id: true } })
    const runIds = runs.map(row => row.id)
    const childRunIds = await pauseChildGrants(tx, root.id)
    // An exhausted epoch must not prevent stopping. It can never be acquired again.
    await tx.agentRunLease.updateMany({ where: { run: { taskRootId: root.id }, enabled: true, epoch: { lt: maxEpoch } }, data: { epoch: { increment: 1 } } })
    await tx.agentRunLease.updateMany({ where: { run: { taskRootId: root.id } }, data: { enabled: false, ownerId: null, claimId: null, expiresAt: null } })
    await tx.agentTaskRoot.update({ where: { id: root.id }, data: { status: 'paused' } })
    const reason = expiredDevice ? 'connection_lost' : attention?.reason ?? 'user_stop'
    const errorMessage = reason === 'user_stop' ? '任务已由用户暂停。' : pauseExplanation(reason)
    await tx.agentRun.updateMany({ where: { id: { in: runIds }, taskRootId: root.id }, data: { status: 'paused', errorMessage } })
    await tx.agentExecutionOutbox.create({ data: { id: eventId, taskRootId: root.id, runId,
      eventKey: `pause:${eventId}`, type: 'run.paused', payload: { reason, runIds, ...source } } })
    if (expiry) {
      const commitTime = await databaseNow(tx)
      if (expiry <= commitTime) return runtimeError('RUNTIME_LEASE_LOST', '暂停提交前原执行所有权已过期。')
      if (device) await assertDeviceRunSession(tx, device, commitTime)
    }
    return { stopped: true as const, runIds: [...runIds, ...childRunIds], rejected,
      studio: { userId, novelId: run.novelId, sessionId: run.sessionId } }
  }, { contentionScope, contentionBackoff: Boolean(attention?.lease.parent), deadline: contentionScope?.deadline })
  if(!result)return null
  if ('studio' in result && result.studio && !attention?.lease.parent) studioOutboxCommitted(result.studio, eventId)
  if('rejected' in result && result.rejected)
    await recordCreationFailure({source:'provider',userId,stage:'创作助手调用模型',...result.rejected})
  return {stopped:result.stopped,runIds:result.runIds}
}

/** Startup maintenance for protocol zero only. Admission and this update lock the same run.
 * Never mark a durable owner on another worker as orphaned just because it isn't local. */
export async function recoverLegacyOrphanRun(userId: string, runId: string): Promise<boolean> {
  const failed=await runtimeTransaction(async tx => {
    const run = await lockOwnedRun(tx, userId, runId)
    if (run.engine !== 'loop' || run.runtimeProtocolVersion !== 0 || run.taskRootId
      || !(liveStatuses as readonly string[]).includes(run.status)) return false
    // A lost process cannot tell us whether the supplier consumed tokens.
    // Preserve that uncertainty; do not charge an invented zero or redispatch.
    await tx.aiUsageLog.updateMany({ where: { userId, agentRunId: run.id, providerType: 'text', billingStatus: 'prepared', modelTier: { not: 'custom' } },
      data: { billingStatus: 'pending_usage', usageSource: 'unknown', billingRetryAt: null } })
    await tx.agentRun.update({ where: { id: run.id }, data: { status: 'failed', finishedAt: new Date(),
      errorMessage: '服务更新导致任务中断。点击输入框启动按钮可继续原任务。' } })
    await tx.agentMessage.create({ data: { runId: run.id, sessionId: run.sessionId, role: 'assistant',
      parts: [{ type: 'text', text: '任务因服务更新中断。已保存内容保留，可点击输入框启动按钮继续原任务。' }] } })
    return true
  })
  if(failed)await recordCreationFailure({source:'agent',operationId:runId,userId,stage:'创作任务',code:'RUN_INTERRUPTED'})
  return failed
}

/** Returns false only if the run migrated while the route was reading it. */
export async function pauseLegacyOrphanRun(userId: string, runId: string): Promise<boolean> {
  return runtimeTransaction(async tx => {
    const run = await lockOwnedRun(tx, userId, runId)
    if (run.runtimeProtocolVersion !== 0 || run.taskRootId) return false
    if (!(liveStatuses as readonly string[]).includes(run.status)) runtimeError('RUN_NOT_ACTIVE', '任务不在运行中，无需停止。')
    await tx.aiUsageLog.updateMany({ where: { userId, agentRunId: run.id, providerType: 'text', billingStatus: 'prepared', modelTier: { not: 'custom' } },
      data: { billingStatus: 'pending_usage', usageSource: 'unknown', billingRetryAt: null } })
    await tx.agentRun.update({ where: { id: run.id }, data: { status: 'paused', errorMessage: '服务重启中断了任务，请重试。' } })
    await tx.agentMessage.create({ data: { runId: run.id, sessionId: run.sessionId, role: 'assistant',
      parts: [{ type: 'text', text: '服务重启中断了任务，请重试。' }] } })
    return true
  })
}
