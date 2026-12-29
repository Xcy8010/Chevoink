import { toolFailureRecovery } from './tool-failure-recovery.js'
import { estimateProviderRequestTokens } from './context-budget.js'
import { tokenPriceSchema } from '../billing/token-price.js'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { databaseNow, isRuntimeSerializationConflict, lockRunRoot, runtimeError, runtimeId, runtimeJson, runtimeJsonHash, runtimeTransaction, type RuntimeTx } from './runtime-common.js'
import { withManuscriptRunLease, withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { STRUCTURE_MUTATIONS } from './runtime-common.js'
import { DataAccessError, prisma } from '../prisma.js'
import { providerRequestOutputLimit } from '../ai-responses-route.js'
import { textModelPrice } from './runtime-interrupted-turn.js'
import { assertProviderBudget } from './runtime-budget.js'
import { assertPendingProviderState } from './runtime-state.js'
import { readAttemptContentionScope } from './runtime-parent-contention.js'
import { STALE_PERSONALIZATION_REQUEST } from './runtime-personalization.js'
import { env } from '../../config/env.js'
import { PERSONALIZATION_WRITE_ACTIONS } from './personalization-operations.js'

async function outbox(tx: RuntimeTx, input: { taskRootId: string; operationId: string; runId: string; eventKey: string; type: string; payload: Prisma.InputJsonValue }) {
  return tx.agentExecutionOutbox.create({ data: { id: randomUUID(), ...input } })
}

async function ownedOperation(tx: RuntimeTx, token: RunLeaseToken, operationId: string) {
  const operation = await tx.agentOperation.findFirst({ where: { id: operationId, taskRootId: token.taskRootId } })
  if (!operation) return runtimeError('RUNTIME_SCOPE_MISMATCH', '操作不属于当前任务。')
  if (!operation.inputSnapshot || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原操作快照缺失或损坏，不能重新推测输入。')
  return operation
}

/** Frozen admission cannot override permissions narrowed since preparation.
 * Receipt replay is intentionally checked before this new-effect boundary. */
export async function assertCurrentToolPolicy(tx: RuntimeTx, token: RunLeaseToken, operation: Awaited<ReturnType<typeof ownedOperation>>) {
  const envelope = operation.inputSnapshot as Prisma.JsonObject
  const input = envelope.input as Prisma.JsonObject | undefined
  if (operation.kind === 'internal' && input?.serviceAdmission !== undefined) {
    const { assertWritingServicePolicy } = await import('./runtime-writing-service.js')
    return assertWritingServicePolicy(tx, token, operation, assertCurrentToolPolicy)
  }
  if (operation.kind !== 'tool') return
  const normalization = input?.normalization as Prisma.JsonObject | undefined
  // Internal primitives and recorded rejection observations have no cursor grant.
  if (!normalization) return
  const [{ readExecutionStateInTransaction }, { getToolByName }] = await Promise.all([
    import('./runtime-state.js'), import('./tools/registry.js'),
  ])
  const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
  const session = await tx.agentSession.findUnique({ where: { id: root.sessionId } })
  // This existing, explicitly frozen recovery reader is intentionally absent
  // from the public legacy registry; use its real metadata, not a blanket grant.
  let tool = getToolByName(operation.action)
  if (operation.action === 'execution_context_read') {
    const { executionContextReadTool: reader } = await import('./tools/task-context-tools.js')
    tool = { ...reader, execute: (ctx, args) => reader.execute(ctx, reader.parameters.parse(args)) }
  }
  if (!session || session.userId !== token.userId || session.novelId !== root.novelId || !tool) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '当前会话不再允许执行原工具。')
  const { configuration, originalSpec } = await readExecutionStateInTransaction(tx, token.taskRootId)
  const admission = (await import('./native-tool-policy.js')).readNativeToolAdmission(operation)
  let grant = admission?.grant ?? configuration.toolAuthority.find(item => item.name === operation.action)
  {
    const tooling = await (await import('./native-tool-policy.js')).readEffectiveNativeTooling(tx, token, configuration,
      (await import('../../../shared/contracts/task-spec-contracts.js')).taskSpecSchema.parse(originalSpec),
      PERSONALIZATION_WRITE_ACTIONS.includes(operation.action) ? 'update' : 'share')
    const current = tooling.toolAuthority.find(item => item.name === operation.action)
    if (!grant || !current || current.permission === 'deny') return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '当前实际权限已撤销此工具。')
    if (operation.action === 'chapter_review_batch') {
      const { reviewTypeSchema, checkBatchReviewGrant } = await import('./tools/batch-review.js')
      const args = input?.args as Prisma.JsonObject | undefined
      checkBatchReviewGrant(new Map(tooling.toolAuthority.map(item => [item.name, item])), reviewTypeSchema.parse(args?.reviewType))
    }
    grant = { ...grant, permission: grant.permission === 'deny' ? 'deny'
      : grant.permission === 'ask' || current.permission === 'ask' ? 'ask' : 'allow',
      alwaysConfirm: grant.alwaysConfirm || current.alwaysConfirm, dangerous: grant.dangerous || current.dangerous }
  }
  if (!grant || grant.permission === 'deny') return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '原任务没有此次工具授权。')
  if (grant.permission === 'ask' || grant.alwaysConfirm) {
    if (typeof input?.callId !== 'string' || typeof normalization.sourceSnapshotHash !== 'string'
      || typeof normalization.rawArguments !== 'string' || typeof normalization.normalizedArgsHash !== 'string') return runtimeError('RUNTIME_RECEIPT_INVALID', '原工具审批身份缺失。')
    const { assertToolApproval } = await import('./runtime-approval.js')
    await assertToolApproval(tx, token, normalization.sourceSnapshotHash, input.callId, operation.action, normalization.rawArguments, normalization.normalizedArgsHash, grant.alwaysConfirm)
  }
}

type PrepareOperationInput = {
  key: string; kind: 'provider' | 'tool' | 'internal'; action: string; input: Prisma.InputJsonValue; parentOperationId?: string
}

export async function prepareOperation(token: RunLeaseToken, input: PrepareOperationInput) {
  return withRunLease({ ...token }, prepareOperationWrite(token, input))
}

/** Caller must already hold withRunLease in this same transaction. */
export async function prepareOperationInTransaction(tx: RuntimeTx, token: RunLeaseToken, input: PrepareOperationInput) {
  return prepareOperationWrite(token, input)(tx)
}

function prepareOperationWrite(token: RunLeaseToken, input: PrepareOperationInput) {
  token = { ...token }
  runtimeId(input.key, 160); runtimeId(input.action, 96)
  if (!['provider', 'tool', 'internal'].includes(input.kind)) runtimeError('RUNTIME_INPUT_INVALID', '未知操作类型。')
  if (input.parentOperationId) runtimeId(input.parentOperationId)
  const captured = { ...input }
  const snapshot = runtimeJson({ kind: captured.kind, action: captured.action, parentOperationId: captured.parentOperationId ?? null, input: captured.input })
  return async (tx: RuntimeTx) => {
    const old = await tx.agentOperation.findUnique({ where: { taskRootId_operationKey: { taskRootId: token.taskRootId, operationKey: captured.key } } })
    if (old) {
      if (old.inputHash !== snapshot.hash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '同一操作键的内容已变化，拒绝复用其他结果。')
      return ownedOperation(tx, token, old.id)
    }
    if (captured.parentOperationId) await ownedOperation(tx, token, captured.parentOperationId)
    return tx.agentOperation.create({ data: {
      id: randomUUID(), taskRootId: token.taskRootId, operationKey: captured.key, originRunId: token.runId,
      parentOperationId: captured.parentOperationId ?? null, kind: captured.kind, action: captured.action, inputHash: snapshot.hash, inputSnapshot: snapshot.value,
    } })
  }
}

function toolInputFailure(error: DataAccessError) {
  if (error.code.startsWith('RUNTIME_') || error.code.endsWith('_RECEIPT_INVALID')) return
  if (error.status === 404) return 'missing'
  if ([400, 422].includes(error.status) || error.status === 409 && /^(?:INVALID_|VALIDATION_ERROR$)|_INVALID$/u.test(error.code)) return 'invalid'
}

/** Work must perform only DB effects through tx, after caller's tool/effect authorization. */
export async function commitOperationEffect(token: RunLeaseToken, operationId: string, inputHash: string,
  work: (tx: RuntimeTx) => Promise<Prisma.InputJsonValue>, recoverToolRollback?: AbortSignal) {
  token = { ...token }
  // Only manuscript adapters acquire the novel lock before the root lease.
  // This lookup selects lock order, not effect authority; the same TX rechecks
  // the operation snapshot, current tool policy, owner, and lease.
  const operation = await prisma.agentOperation.findFirst({ where: { id: operationId, taskRootId: token.taskRootId }, select: { action: true } })
  const manuscript = operation && [...STRUCTURE_MUTATIONS, 'task_scope_bind', 'chapter_create', 'chapter_rename', 'chapter_write', 'chapter_append', 'chapter_edit_range',
    'novel_create', 'novel_publish', 'novel_archive', 'style_learn', 'style_create', 'style_apply', 'style_profile_extract', 'research_dossier_build', 'creative_critique', 'creative_revision_draft', 'story_compiler_prepare', 'scene_task_build', 'chapter_bridge_get', 'chapter_bridge_commit', 'quality_analyze', 'continuity_validate', 'chapter_review_batch', 'changeset_apply', 'changeset_rollback'].includes(operation.action)
  let queryTimeout: Prisma.PrismaClientKnownRequestError | undefined
  let rejected: DataAccessError | undefined
  const effect = async (tx: RuntimeTx) => {
    queryTimeout = undefined
    rejected = undefined
    try {
      return await commitOperationEffectInTransaction(tx, token, operationId, inputHash, async client => {
        try { return await work(client) }
        catch (error) {
          // Only the local tool body can reject input. Lease, policy, receipt
          // verification and lost commit acknowledgements stay outside this path.
          if (error instanceof DataAccessError && toolInputFailure(error)) rejected = error
          throw error
        }
      })
    }
    catch (error) {
      // A timeout escaping the callback cannot be a lost commit response.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028') queryTimeout = error
      throw error
    }
  }
  const extended = operation && [...STRUCTURE_MUTATIONS, 'chapter_bridge_get', 'chapter_bridge_commit', 'chapter_write',
    'chapter_append', 'chapter_edit_range', 'quality_analyze', 'continuity_validate', 'chapter_review_batch'].includes(operation.action)
  try {
    const guard = manuscript ? withManuscriptRunLease : withRunLease
    if (extended) return await guard(token, effect, { timeoutMs: 20_000, ...(recoverToolRollback && { signal: recoverToolRollback }) })
    if (recoverToolRollback) return await guard(token, effect, { signal: recoverToolRollback })
    return await guard(token, effect)
  } catch (error) {
    // Only opted-in, transactional tools consume a no-effect observation.
    // An outer P2028, disconnect or missing acknowledgement stays unknown.
    if (recoverToolRollback && rejected && rejected === error) {
      recoverToolRollback.throwIfAborted()
      const invalid = toolInputFailure(rejected) === 'invalid'
      const recovery = toolFailureRecovery(rejected.code)
      return recordToolFailure(token, { operationId, inputHash, code: rejected.code,
        ...(invalid ? { argumentRejected: true } : {}),
        summary: recovery?.label ?? (invalid ? '工具参数需修正' : '未找到操作目标'),
        output: recovery ? rejected.message + ' ' + recovery.guidance : rejected.message })
    }
    const rolledBack = isRuntimeSerializationConflict(error) || (queryTimeout !== undefined && queryTimeout === error)
    if (!recoverToolRollback || !rolledBack) throw error
    recoverToolRollback.throwIfAborted()
    return recordToolFailure(token, { operationId, inputHash, code: 'TOOL_WRITE_ROLLED_BACK',
      summary: '本次修改未生效', output: '本次修改已回滚。重新读取相关内容和最新版本，核对已完成的改动，按作者最新要求继续剩余工作。不要重复已完成的操作。' })
  }
}

/** Caller holds the same root/lease transaction for admission and effects. */
export async function commitOperationEffectInTransaction(tx: RuntimeTx, token: RunLeaseToken, operationId: string, inputHash: string,
  work: (tx: RuntimeTx) => Promise<Prisma.InputJsonValue>) {
    const operation = await ownedOperation(tx, token, operationId)
    if (operation.inputHash !== inputHash || operation.kind === 'provider') runtimeError('RUNTIME_IDENTITY_CONFLICT', '业务操作身份不匹配。')
    const existing = await tx.agentEffectReceipt.findUnique({ where: { operationId } })
    if (existing) {
      const savedFailure = (operation.kind === 'tool' || operation.kind === 'internal' && operation.parentOperationId !== null)
        && operation.status === 'failed' && existing.result && typeof existing.result === 'object'
        && !Array.isArray(existing.result) && existing.result.outcome === 'failed' && existing.result.effectApplied === false
      if (savedFailure && operation.kind === 'internal') await assertServiceFailureSource(tx, token, operation)
      if ((!savedFailure && operation.status !== 'succeeded') || runtimeJsonHash(existing.result) !== existing.resultHash) runtimeError('RUNTIME_RECEIPT_INVALID', '业务回执与状态不一致，需要核对。')
      return existing
    }
    if (operation.status !== 'prepared') runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '业务操作不是可安全提交状态。')
    await assertCurrentToolPolicy(tx, token, operation)
    const raw = await work(tx)
    if (operation.kind === 'tool') await bindMemoryJobOwnership(tx, token.taskRootId, operation.id, raw)
    else if (operation.kind === 'internal') {
      const envelope = operation.inputSnapshot as Prisma.JsonObject, input = envelope.input as Prisma.JsonObject | undefined
      if (input?.serviceAdmission !== undefined) {
        const readers = await import('./runtime-writing-service.js')
        const admission = readers.writingServiceAdmissionSchema.parse(input.serviceAdmission)
        const identity = { operationId: operation.id, action: operation.action, novelId: String(input.novelId), callId: String(input.callId) }
        // The actual prose CAS intentionally invalidates its live pre-CAS
        // snapshot. Policy and current guards already ran before work(tx);
        // this post-effect memory binding authenticates immutable lineage.
        const service = ['prose_revision', 'continuity', 'quality', 'continuity_verify', 'quality_verify'].includes(admission.step)
          ? await readers.readHistoricalWritingServiceSource(tx, token, identity)
          : await readers.readAdmittedWritingServiceStep(token, identity, tx)
        // Bind before the body transaction commits, including while its parent
        // is still pending review. Legacy memory processors must never claim it.
        if (service.input.serviceAdmission.step === 'body' || service.input.serviceAdmission.step === 'prose_revision') await bindMemoryJobOwnership(tx, token.taskRootId, service.parent.id, raw)
        else if (['continuity', 'quality', 'continuity_verify', 'quality_verify'].includes(service.input.serviceAdmission.step)) await bindMemoryJobOwnership(tx, token.taskRootId, operation.id, raw)
      }
    }
    const result = runtimeJson(raw)
    const receipt = await tx.agentEffectReceipt.create({ data: { operationId, runId: token.runId, ownerEpoch: token.epoch, result: result.value, resultHash: result.hash } })
    await tx.agentOperation.update({ where: { id: operationId }, data: { status: 'succeeded' } })
    await outbox(tx, { taskRootId: token.taskRootId, operationId, runId: token.runId, eventKey: `effect:${operationId}`, type: 'effect.committed', payload: { operationId, resultHash: result.hash } })
    return receipt
}

/** Confirmed non-effect outcome only. Unknown transaction/network failures must
 * stay pending for reconciliation, never be described as a definite failure. */
export async function recordToolFailure(token: RunLeaseToken, input: { operationId: string; inputHash: string; code: string; output: string; summary: string; argumentRejected?: true }) {
  return withRunLease({ ...token }, toolFailureWrite(token, input))
}

/** Caller must hold the lease/root lock in this transaction. */
export async function recordToolFailureInTransaction(tx: RuntimeTx, token: RunLeaseToken, input: { operationId: string; inputHash: string; code: string; output: string; summary: string; argumentRejected?: true }) {
  return toolFailureWrite(token, input)(tx)
}

async function assertServiceFailureSource(tx: RuntimeTx, token: RunLeaseToken, operation: Awaited<ReturnType<typeof ownedOperation>>) {
  const service = await import('./runtime-writing-service.js')
  const envelope = operation.inputSnapshot as Prisma.JsonObject, original = envelope.input as Prisma.JsonObject | undefined
  if (!service.writingServiceAdmissionSchema.safeParse(original?.serviceAdmission).success
    || typeof original?.novelId !== 'string' || typeof original.callId !== 'string') {
    return runtimeError('RUNTIME_IDENTITY_CONFLICT', '内部失败观察没有真实写入来源。')
  }
  await service.readAdmittedWritingServiceStep(token,
    { operationId: operation.id, action: operation.action, novelId: original.novelId, callId: original.callId }, tx)
}

function toolFailureWrite(token: RunLeaseToken, input: { operationId: string; inputHash: string; code: string; output: string; summary: string; argumentRejected?: true }) {
  token = { ...token }; input = { ...input }
  runtimeId(input.code, 96)
  const result = runtimeJson({ outcome: 'failed', effectApplied: false, code: input.code, ...(input.argumentRejected && { argumentRejected: true }), toolResult: { output: input.output, summary: input.summary } })
  return async (tx: RuntimeTx) => {
    const operation = await ownedOperation(tx, token, input.operationId)
    if (operation.kind === 'internal') await assertServiceFailureSource(tx, token, operation)
    else if (operation.kind !== 'tool') runtimeError('RUNTIME_IDENTITY_CONFLICT', '失败观察不属于原工具操作。')
    if (operation.inputHash !== input.inputHash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '失败观察不属于原工具操作。')
    const existing = await tx.agentEffectReceipt.findUnique({ where: { operationId: operation.id } })
    if (existing) {
      if (runtimeJsonHash(existing.result) !== existing.resultHash) runtimeError('RUNTIME_RECEIPT_INVALID', '工具回执损坏。')
      if (operation.status === 'succeeded') return existing // A concurrent confirmed success is never downgraded.
      if (operation.status !== 'failed' || existing.resultHash !== result.hash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '同一工具已有不同终态观察。')
      return existing
    }
    if (operation.status !== 'prepared') runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '工具结果尚不能确认。')
    const receipt = await tx.agentEffectReceipt.create({ data: { operationId: operation.id, runId: token.runId, ownerEpoch: token.epoch,
      result: result.value, resultHash: result.hash } })
    await tx.agentOperation.update({ where: { id: operation.id }, data: { status: 'failed' } })
    await outbox(tx, { taskRootId: token.taskRootId, operationId: operation.id, runId: token.runId, eventKey: `observation:${operation.id}`,
      type: 'tool.observation.recorded', payload: { operationId: operation.id, outcome: 'failed', resultHash: result.hash } })
    return receipt
  }
}

/** Called with the current run lease and frame locked. Only close a proposal
 * whose entire provider history is still local or has proven non-dispatch. */
export async function deferUnsentTool(tx: RuntimeTx, token: RunLeaseToken, operationId: string, reason: string) {
  const pending = await tx.agentOperation.findFirst({ where: { id: operationId, taskRootId: token.taskRootId,
    kind: 'tool', status: 'prepared', effectReceipt: null, attempts: { none: {} },
    childExecutionGrants: { none: {} }, checkpoints: { none: {} }, events: { none: { type: { not: 'cover.work.bound' } } } },
    include: { children: { include: { attempts: { include: { usageReceipt: true } }, events: true, effectReceipt: true } } } })
  if (!pending) return null
  if (pending.children.some(child => child.kind !== 'provider' || child.effectReceipt || !['prepared', 'cancelled'].includes(child.status)
    || child.attempts.some(attempt => attempt.usageReceipt || attempt.dispatchedAt
      || !(attempt.status === 'prepared' && child.status === 'prepared' || isConfirmedUnsentAttempt(attempt,
        child.events.find(event => event.eventKey === 'provider.not_dispatched:' + attempt.id), token.taskRootId))))) return null
  if (pending.children.length && await tx.creditLedgerEntry.findFirst({ where: { OR: [
    { idempotencyKey: { in: pending.children.map(child => 'operation:' + child.id) } },
    { sourceType: 'image_generation', referenceId: { in: pending.children.map(child => child.id) } },
  ] } })) return null
  for (const child of pending.children) {
    if (child.status === 'prepared' && !child.attempts.length) {
      await tx.agentOperation.update({ where: { id: child.id }, data: { status: 'cancelled' } })
    }
    for (const attempt of child.attempts) {
      if (attempt.status === 'prepared') await markProviderNotDispatchedInTransaction(tx, { userId: token.userId,
        attemptId: attempt.id, requestHash: attempt.requestHash, code: 'AUTHOR_INPUT_SUPERSEDED' })
    }
  }
  await recordToolFailureInTransaction(tx, token, { operationId: pending.id, inputHash: pending.inputHash,
    code: 'AUTHOR_INPUT_SUPERSEDED', output: reason, summary: '已按新要求搁置' })
  return pending.id
}

// A terminal non-dispatch receipt proves that no provider request was sent.
export function isConfirmedUnsentAttempt(attempt: { id: string; operationId: string; runId: string; status: string; dispatchedAt: Date | null; completedAt: Date | null;
  requestSnapshot: unknown; requestHash: string; result: unknown; resultHash: string | null }, event: { type: string; payload: unknown; operationId: string | null; runId: string | null; taskRootId: string } | undefined | null, taskRootId: string) {
  const result = attempt.result as { outcome?: string; result?: { code?: string; dispatched?: boolean } } | null
  return attempt.status === 'cancelled' && !attempt.dispatchedAt && !!attempt.completedAt && !!attempt.requestSnapshot
    && runtimeJsonHash(attempt.requestSnapshot) === attempt.requestHash && !!attempt.resultHash && runtimeJsonHash(attempt.result) === attempt.resultHash
    && result?.outcome === 'cancelled' && result.result?.dispatched === false && typeof result.result.code === 'string'
    && event?.type === 'provider.not_dispatched' && event.operationId === attempt.operationId && event.runId === attempt.runId && event.taskRootId === taskRootId && runtimeJsonHash(event.payload) === runtimeJsonHash({
      attemptId: attempt.id, requestHash: attempt.requestHash, code: result.result.code, resultHash: attempt.resultHash })
}

// Receipt readers consume the single effective attempt and retain every historical
// cancellation. An unverified predecessor is never filtered out.
export function effectiveProviderAttempts<T extends { id: string; operationId: string; runId: string; attemptKey: string; status: string;
  dispatchedAt: Date | null; completedAt: Date | null; requestSnapshot: unknown; requestHash: string; result: unknown; resultHash: string | null; usageReceipt?: unknown }>(
  attempts: T[], events: Array<{ eventKey: string; operationId: string | null; runId: string | null; taskRootId: string; type: string; payload: unknown }>, taskRootId: string,
): T[] {
  if (attempts.length === 1 && attempts[0].attemptKey !== '1') return []
  if (attempts.length < 2) return attempts
  const sorted = [...attempts].sort((a, b) => Number(a.attemptKey) - Number(b.attemptKey))
  const last = sorted.at(-1)!
  if (sorted.some((attempt, index) => attempt.attemptKey !== String(index + 1) || attempt.requestHash !== last.requestHash
    || attempt.operationId !== last.operationId)) return attempts
  if (sorted.slice(0, -1).some(attempt => attempt.usageReceipt || !isConfirmedUnsentAttempt(attempt,
    events.find(event => event.operationId === attempt.operationId && event.eventKey === `provider.not_dispatched:${attempt.id}`), taskRootId))) return attempts
  return [last]
}

export function retryableUnsentAuxiliary(code: unknown) {
  return ['RUNTIME_RECONCILIATION_REQUIRED', 'RUNTIME_UNSENT_SAVE_CONFLICT', 'RUNTIME_PRE_DISPATCH_FAILED',
    'RUNTIME_CONTENTION_TIMEOUT', 'P2024', 'P2037', 'P2028'].includes(String(code))
}

export async function prepareProviderAttempt(token: RunLeaseToken, input: {
  operationId: string; attemptKey: string; provider: string; model: string; request: Prisma.InputJsonValue; retryUnsentAuxiliary?: true
}) {
  token = { ...token }
  const captured = { ...input }
  runtimeId(captured.attemptKey); runtimeId(captured.provider, 96); runtimeId(captured.model, 160)
  const snapshot = runtimeJson({ provider: captured.provider, model: captured.model, request: captured.request })
  return withRunLease(token, async tx => {
    const operation = await ownedOperation(tx, token, captured.operationId)
    if (operation.kind !== 'provider') runtimeError('RUNTIME_INPUT_INVALID', '供应商尝试必须属于独立provider操作。')
    const auxiliary = captured.retryUnsentAuxiliary && operation.parentOperationId && captured.attemptKey === '1'
    let attemptKey = captured.attemptKey
    if (auxiliary) {
      const attempts = (await tx.agentProviderAttempt.findMany({ where: { operationId: operation.id }, include: { usageReceipt: true } })).sort((a, b) => Number(a.attemptKey) - Number(b.attemptKey))
      const latest = attempts.at(-1)
      if (attempts.some((attempt, index) => attempt.attemptKey !== String(index + 1))) return runtimeError('RUNTIME_RECEIPT_INVALID', 'Original provider attempt sequence is incomplete.')
      for (const previous of attempts.slice(0, -1)) {
        const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `provider.not_dispatched:${previous.id}` } })
        if (previous.requestHash !== snapshot.hash || event?.operationId !== operation.id || event.taskRootId !== token.taskRootId
          || previous.usageReceipt || !isConfirmedUnsentAttempt(previous, event, token.taskRootId)) return runtimeError('RUNTIME_RECEIPT_INVALID', 'Original non-dispatch receipt is incomplete.')
      }
      if (latest) {
        attemptKey = latest.attemptKey
        const code = (latest.result as { result?: { code?: string } } | null)?.result?.code
        const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `provider.not_dispatched:${latest.id}` } })
        const retryable = latest.status === 'cancelled' && retryableUnsentAuxiliary(code)
        if (retryable && attempts.filter(row => row.runId === token.runId).length < 3) {
          if (latest.requestHash !== snapshot.hash || event?.operationId !== operation.id || event.taskRootId !== token.taskRootId
            || latest.usageReceipt || !isConfirmedUnsentAttempt(latest, event, token.taskRootId) || operation.status !== latest.status
            || await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: 'operation:' + operation.id } }))
            return runtimeError('RUNTIME_RECEIPT_INVALID', 'Original non-dispatch receipt is incomplete.')
          // Re-evaluate the live budget before opening another local attempt.
          // Keep the previous attempt and its receipt unchanged.
          await assertProviderBudget(tx, token.taskRootId, true)
          attemptKey = String(attempts.length + 1)
          await tx.agentOperation.update({ where: { id: operation.id }, data: { status: 'prepared' } })
          return tx.agentProviderAttempt.create({ data: { id: randomUUID(), operationId: operation.id, attemptKey,
            runId: token.runId, ownerEpoch: token.epoch, provider: captured.provider, model: captured.model,
            requestHash: snapshot.hash, requestSnapshot: snapshot.value } })
        }
      }
    }
    const existing = await tx.agentProviderAttempt.findUnique({ where: { operationId_attemptKey: { operationId: operation.id, attemptKey } } })
    if (existing) {
      if (existing.requestHash !== snapshot.hash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '供应商尝试的请求已变化。')
      if (!existing.requestSnapshot || runtimeJsonHash(existing.requestSnapshot) !== existing.requestHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原供应商请求快照缺失或损坏。')
      // An undispatched attempt can be recovered by the current owner; never rebind a sent one.
      return existing.status === 'prepared' ? tx.agentProviderAttempt.update({ where: { id: existing.id }, data: { runId: token.runId, ownerEpoch: token.epoch } }) : existing
    }
    if (operation.status !== 'prepared' || await tx.agentProviderAttempt.count({ where: { operationId: operation.id } })) {
      runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '已有供应商尝试必须先核对；不能自动新建尝试重复请求。')
    }
    return tx.agentProviderAttempt.create({ data: {
      id: randomUUID(), operationId: operation.id, attemptKey: captured.attemptKey, runId: token.runId, ownerEpoch: token.epoch,
      provider: captured.provider, model: captured.model, requestHash: snapshot.hash, requestSnapshot: snapshot.value,
    } })
  })
}

/** Only dispatchGranted=true permits a network call; a lost commit reply requires reconciliation. */
type ManuscriptDispatchScope = { parentOperationId: string; kind: 'research_dossier_synthesis' | 'chapter_review_batch' }

export async function markProviderDispatched(token: RunLeaseToken, attemptId: string, goalTokenEstimate?: number, manuscriptScope?: ManuscriptDispatchScope) {
  token = { ...token }
  manuscriptScope = manuscriptScope ? { ...manuscriptScope } : undefined
  // Dossier preconditions and its unique synthesis permit share the book/root
  // lock order with query admission and final dossier persistence.
  const guard = manuscriptScope ? withManuscriptRunLease : withRunLease
  return guard(token, tx => markProviderDispatchedInTransaction(tx, token, attemptId, goalTokenEstimate, manuscriptScope))
}

/** Caller holds the same root/lease transaction as a fixed-price debit. */
export async function markProviderDispatchedInTransaction(tx: RuntimeTx, token: RunLeaseToken, attemptId: string, goalTokenEstimate?: number, manuscriptScope?: ManuscriptDispatchScope) {
    const attempt = await tx.agentProviderAttempt.findUnique({ where: { id: attemptId } })
    if (!attempt) return runtimeError('RUNTIME_SCOPE_MISMATCH', '供应商尝试不存在。')
    const operation = await ownedOperation(tx, token, attempt.operationId)
    if (!attempt.requestSnapshot || runtimeJsonHash(attempt.requestSnapshot) !== attempt.requestHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原供应商请求快照缺失或损坏。')
    if (attempt.status !== 'prepared') return { dispatchGranted: false, attempt }
    if (attempt.runId !== token.runId || attempt.ownerEpoch !== token.epoch) runtimeError('RUNTIME_LEASE_LOST', '供应商尝试未归属当前执行者。')
    let historicalReviewDeadline: number | undefined
    if (manuscriptScope && operation.parentOperationId !== manuscriptScope.parentOperationId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '作品派发锁范围不属于原父操作。')
    if (operation.parentOperationId) {
      const parent = await ownedOperation(tx, token, operation.parentOperationId)
      await assertCurrentToolPolicy(tx, token, parent)
      if (parent.action === 'quality_analyze') {
        const input = (parent.inputSnapshot as Prisma.JsonObject).input as Prisma.JsonObject
        const work = input?.work as Prisma.JsonObject | undefined
        if (work?.kind === 'check' && typeof work.deadlineAt === 'number') historicalReviewDeadline = work.deadlineAt
      }
      if (parent.action === 'research_dossier_build') {
        if (manuscriptScope?.kind !== 'research_dossier_synthesis') return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '研究综合必须在作品锁内核验原前置条件。')
        const { dossierWorkSchema, assertDossierPredecessor, assertDossierForce, assertDossierBuildExclusive } = await import('./runtime-dossier-contract.js')
        const source = await (await import('./runtime-tool-cursor.js')).readToolOperationSource(tx, parent)
        const work = dossierWorkSchema.parse(source.input.work)
        if (work.kind !== 'build' || work.novelId !== source.input.novelId) return runtimeError('RUNTIME_RECEIPT_INVALID', '研究综合缺少原档案工作。')
        await assertDossierPredecessor(tx, token.userId, work)
        await assertDossierForce(tx, { userId: token.userId, novelId: work.novelId, runId: token.runId }, work)
        await assertDossierBuildExclusive(tx, token.userId, work.novelId, parent)
      } else if (parent.action === 'chapter_review_batch') {
        if (manuscriptScope?.kind !== 'chapter_review_batch') return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '批量复查必须在作品锁内核验原文。')
        const source = await (await import('./runtime-tool-cursor.js')).readToolOperationSource(tx, parent)
        await (await import('./tools/durable-batch-review.js')).assertBatchReviewSources(tx, token, source.input)
      } else if (manuscriptScope) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '作品派发锁不能借给其他工具步骤。')
    }
    const admittedAuxiliary = !!operation.parentOperationId && operation.operationKey.startsWith(`aux:${operation.parentOperationId}:`)
      && tokenPriceSchema.safeParse((operation.inputSnapshot as { input?: { billing?: unknown } }).input?.billing).success
    await assertProviderBudget(tx, token.taskRootId, Boolean(textModelPrice(operation) || admittedAuxiliary))
    if (token.parent) {
      const grant = await tx.agentChildExecutionGrant.findUniqueOrThrow({ where: { childRunId: token.runId } })
      const frozen = (await import('./runtime-child.js')).verifyChildGrant(grant)
      if (frozen.kind === 'inline') {
        if (!frozen.definitionId) return runtimeError('RUNTIME_CHILD_DEFINITION_REQUIRED', '原子 Agent 缺少准入定义身份。')
        await tx.$queryRaw`SELECT id FROM agent_subtasks WHERE id = ${frozen.definitionId} FOR SHARE`
        const run = await tx.agentRun.findUniqueOrThrow({ where: { id: token.runId }, select: { novelId: true } })
        if (!await tx.agentSubtask.findFirst({ where: { id: frozen.definitionId, userId: token.userId, novelId: run.novelId, enabled: true } })) return runtimeError('RUNTIME_CHILD_DEFINITION_REQUIRED', '原子 Agent 已停用或不属于原作者作品，尚未派发。')
      }
      const snapshot = attempt.requestSnapshot as { request?: Parameters<typeof providerRequestOutputLimit>[0] }
      const output = providerRequestOutputLimit(snapshot.request)
      if ((typeof output !== 'number' || !Number.isSafeInteger(output) || output < 1)
        && !await (await import('./runtime-cover-accounting.js')).readCoverAdmission(tx, attempt.id)) return runtimeError('RUNTIME_CHILD_REQUEST_BUDGET_REQUIRED', '子任务模型请求缺少可验证的输出上限。')

    }
    if (operation.action === 'agent_context_summary') {
      const { assertSummarySource, summarySourceSchema, summaryOperationKey } = await import('./runtime-semantic-cursor.js')
      const { readExecutionStateInTransaction } = await import('./runtime-state.js')
      const input = (operation.inputSnapshot as Prisma.JsonObject).input as Prisma.JsonObject
      const source = summarySourceSchema.parse(input.source)
      if (operation.parentOperationId || operation.operationKey !== summaryOperationKey(source) || attempt.attemptKey !== '1'
        || runtimeJsonHash({ provider: attempt.provider, model: attempt.model, request: input.request }) !== attempt.requestHash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '上下文摘要尝试与原请求不一致。')
      }
      const state = await readExecutionStateInTransaction(tx, token.taskRootId)
      assertSummarySource(source, state)
      const model = state.configuration.model
      if (model.tier === 'custom' && (!model.customModelId || !model.customModelRevision
        || !(await tx.$queryRaw<{ id: string }[]>`SELECT id FROM ai_model_configs WHERE id = ${model.customModelId}
          AND owner_user_id = ${token.userId} AND revision = ${model.customModelRevision} AND enabled = true FOR SHARE`).length)) {
        return runtimeError('RUNTIME_IDENTITY_CONFLICT', '自定义摘要模型的账户版本已变化，未派发请求。')
      }
    } else await assertPendingProviderState(tx, token.taskRootId, attempt.operationId)
    const memoryEpoch = (attempt.requestSnapshot as { request?: { personalizationMemoryEpoch?: number } }).request?.personalizationMemoryEpoch
    if (memoryEpoch !== undefined) {
      if (env.appEnv === 'production' && !await (await import('../app-releases.js')).hasAgentPersonalizationCapability(token.userId, tx))
        runtimeError(STALE_PERSONALIZATION_REQUEST, '当前版本的个性化权限已变化，本次旧上下文未发送。')
      await tx.$queryRaw`SELECT user_id FROM agent_personalizations WHERE user_id = ${token.userId} FOR SHARE`
      const { getPersonalizationMemoryEpoch } = await import('./personalization.js')
      if (await getPersonalizationMemoryEpoch(token.userId, tx) !== memoryEpoch)
        runtimeError(STALE_PERSONALIZATION_REQUEST, '全局记忆已更新，本次旧上下文未发送。')
    }
    const context = await (await import('./goal-fence.js')).readGoalExecution(token.userId, token.runId, tx)
    if (context) {
      const goal = await tx.agentGoal.findUniqueOrThrow({ where: { id: context.goalId } })
      if (goal.currentRunId === token.runId && ['awaiting_input', 'awaiting_approval'].includes(goal.phase)) {
        runtimeError('GOAL_AUTHOR_INPUT_REQUIRED', '目标等待作者决定，不能派发新模型请求。')
      }
      await (await import('./goal-budget.js')).reserveGoalUsageInTransaction(tx, `durable:${attempt.id}`, goalTokenEstimate ?? NaN, context)
    }
    const dispatchedAt = await databaseNow(tx)
    if (historicalReviewDeadline !== undefined && dispatchedAt.getTime() >= historicalReviewDeadline)
      return runtimeError('AI_PROVIDER_TIMEOUT', '原检查的派发时限已过，未追加付费请求。')
    const input = (operation.inputSnapshot as { input?: { billing?: unknown } } | null)?.input
    const price = input?.billing === undefined ? null : tokenPriceSchema.safeParse(input.billing)
    const request = (attempt.requestSnapshot as { request?: Parameters<typeof providerRequestOutputLimit>[0] }).request
    const output = providerRequestOutputLimit(request)
    const reservation = price?.success && price.data.modelTier !== 'custom'
      && (price.data.version !== 'credits-v1-exact' || price.data.multiplierBps > 0)
      ? await (await import('../credits.js')).getFormalProviderWallet(tx, token.userId, dispatchedAt, price.data,
        estimateProviderRequestTokens(request),
        typeof output === 'number' && Number.isSafeInteger(output) && output > 0 ? output : 32768)
      : undefined
    if (!operation.parentOperationId && operation.action === 'workspaceAgent') {
      await (await import('./runtime-model-recovery.js')).assertModelRecoveryDispatch(tx, token, operation.operationKey)
    }
    if (operation.parentOperationId && ['creative_critique', 'chapter_review_batch'].includes(operation.action)
      && operation.operationKey !== `aux:${operation.parentOperationId}:${operation.action}`) {
      const input = (operation.inputSnapshot as Prisma.JsonObject).input as Prisma.JsonObject
      await (await import('./skill-review-recovery.js')).assertReviewRetry(tx, token, {
        key: operation.operationKey, parentOperationId: operation.parentOperationId, step: operation.action,
        request: input.request, price: input.billing,
      })
    }
    const updated = await tx.agentProviderAttempt.update({ where: { id: attempt.id }, data: { status: 'dispatched', dispatchedAt, ...reservation } })
    await tx.agentOperation.update({ where: { id: attempt.operationId }, data: { status: 'dispatched' } })
    return { dispatchGranted: true, attempt: updated }
}

/**
 * Close a provider attempt that is still provably unsent.  This is deliberately
 * lease-free: a budget rejection or an expired owner epoch must not leave a
 * prepared operation in the goal's unresolved set.  The caller invokes this
 * only before the dispatch marker is committed and before any network call.
 * An attempt that has a dispatch timestamp is never changed by this helper.
 */
export async function markProviderNotDispatched(input: {
  userId: string; attemptId: string; requestHash: string; code: string
}) {
  const captured = { ...input }
  runtimeId(captured.userId); runtimeId(captured.attemptId); runtimeId(captured.code, 96)
  const contentionScope = await readAttemptContentionScope(captured.userId, captured.attemptId)
  return runtimeTransaction(tx => markProviderNotDispatchedInTransaction(tx, captured),
    { contentionScope, contentionBackoff: Boolean(contentionScope?.isChild) })
}

export async function markProviderNotDispatchedInTransaction(tx: RuntimeTx, captured: {
  userId: string; attemptId: string; requestHash: string; code: string
}) {
  const initial = await tx.agentProviderAttempt.findFirst({
    where: { id: captured.attemptId, operation: { taskRoot: { userId: captured.userId } } },
    include: { operation: true },
  })
  if (!initial) return runtimeError('RUNTIME_SCOPE_MISMATCH', '供应商尝试不存在或无权访问。')
  await tx.$queryRaw`SELECT id FROM agent_task_roots WHERE id = ${initial.operation.taskRootId} FOR UPDATE`
  const attempt = await tx.agentProviderAttempt.findUniqueOrThrow({ where: { id: captured.attemptId }, include: { operation: true } })
  if (attempt.requestHash !== captured.requestHash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '供应商尝试不匹配原请求。')
  if (!attempt.requestSnapshot || runtimeJsonHash(attempt.requestSnapshot) !== attempt.requestHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原供应商请求快照缺失或损坏。')
  if (attempt.dispatchedAt || attempt.status !== 'prepared' || attempt.operation.status !== 'prepared') return attempt
  const result = runtimeJson({ outcome: 'cancelled', result: { code: captured.code, dispatched: false } })
  const updated = await tx.agentProviderAttempt.update({ where: { id: attempt.id }, data: {
    status: 'cancelled', result: result.value, resultHash: result.hash, completedAt: await databaseNow(tx),
  } })
  await tx.agentOperation.update({ where: { id: attempt.operationId }, data: { status: 'cancelled' } })
  await outbox(tx, { taskRootId: attempt.operation.taskRootId, operationId: attempt.operationId, runId: attempt.runId,
    eventKey: `provider.not_dispatched:${attempt.id}`, type: 'provider.not_dispatched', payload: {
      attemptId: attempt.id, requestHash: attempt.requestHash, code: captured.code, resultHash: result.hash,
    } })
  return updated
}

/** Internal transaction primitive; callers must retain the root lock through all dependent writes. */
export async function lockOwnedAttempt(tx: RuntimeTx, userId: string, attemptId: string, requestHash: string) {
  const initial = await tx.agentProviderAttempt.findFirst({ where: { id: attemptId, operation: { taskRoot: { userId } } }, include: { operation: true } })
  if (!initial) return runtimeError('RUNTIME_SCOPE_MISMATCH', '供应商尝试不存在或无权访问。')
  // Same root lock order as effects. Late evidence needs no lease, but grants no execution rights.
  const grant = await tx.agentChildExecutionGrant.findUnique({ where: { childRunId: initial.runId } })
  if (grant) {
    await lockRunRoot(tx, userId, grant.currentParentRunId)
    await lockRunRoot(tx, userId, grant.childRunId)
  }
  await tx.$queryRaw`SELECT id FROM agent_task_roots WHERE id = ${initial.operation.taskRootId} FOR UPDATE`
  const attempt = await tx.agentProviderAttempt.findUniqueOrThrow({ where: { id: attemptId }, include: { operation: true } })
  if (attempt.requestHash !== requestHash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '供应商回执不匹配原请求。')
  if (!attempt.requestSnapshot || runtimeJsonHash(attempt.requestSnapshot) !== attempt.requestHash) runtimeError('RUNTIME_RECEIPT_INVALID', '原供应商请求快照缺失或损坏。')
  if (!attempt.dispatchedAt) runtimeError('RUNTIME_NOT_DISPATCHED', '未派发的请求不能保存供应商执行结果。')
  return attempt
}

export async function recordProviderResult(input: {
  retryAfterMs?: number
  userId: string; attemptId: string; requestHash: string; outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown'; result: Prisma.InputJsonValue
}) {
  const captured = { ...input }
  if (!['succeeded', 'failed', 'cancelled', 'unknown'].includes(captured.outcome)) runtimeError('RUNTIME_INPUT_INVALID', '供应商结果状态无效。')
  const result = runtimeJson({ outcome: captured.outcome, result: captured.result })
  const contentionScope = await readAttemptContentionScope(captured.userId, captured.attemptId)
  const contentionBackoff = Boolean(contentionScope?.isChild)
  return runtimeTransaction(async tx => {
    const attempt = await lockOwnedAttempt(tx, captured.userId, captured.attemptId, captured.requestHash)
    if ((attempt.resultHash !== null || attempt.result !== null)
      && (attempt.resultHash === null || attempt.result === null || runtimeJsonHash(attempt.result) !== attempt.resultHash)) {
      runtimeError('RUNTIME_RECEIPT_INVALID', '已保存的供应商结果损坏，不能作为恢复依据。')
    }
    if (attempt.resultHash === result.hash) return tx.agentProviderAttempt.findUniqueOrThrow({ where: { id: attempt.id } })
    if (!['dispatched', 'unknown'].includes(attempt.status)) runtimeError('RUNTIME_IDENTITY_CONFLICT', '供应商终态已有不同结果，拒绝覆盖。')
    const updated = await tx.agentProviderAttempt.update({ where: { id: attempt.id }, data: {
      status: captured.outcome, result: result.value, resultHash: result.hash,
      completedAt: captured.outcome === 'unknown' ? null : await databaseNow(tx),
    } })
    await tx.agentOperation.update({ where: { id: attempt.operationId }, data: { status: captured.outcome } })
    await outbox(tx, { taskRootId: attempt.operation.taskRootId, operationId: attempt.operationId, runId: attempt.runId,
      eventKey: `result:${attempt.id}:${result.hash}`, type: 'provider.result.recorded', payload: { attemptId: attempt.id, status: captured.outcome, resultHash: result.hash } })
    // Persist the supplier's delay with the immutable HTTP failure. A worker
    // can disappear before the executor has a chance to schedule its wait.
    if (captured.outcome === 'failed' && updated.completedAt && attempt.operation.action === 'workspaceAgent'
      && !attempt.operation.parentOperationId && captured.retryAfterMs !== undefined) {
      const notBefore = updated.completedAt.getTime() + captured.retryAfterMs
      if (Number.isSafeInteger(notBefore) && captured.retryAfterMs >= 0) {
        await outbox(tx, { taskRootId: attempt.operation.taskRootId, operationId: attempt.operationId, runId: attempt.runId,
          eventKey: 'model-cooldown:' + attempt.id, type: 'model.cooldown.recorded',
          payload: { attemptId: attempt.id, resultHash: result.hash, epoch: String(attempt.ownerEpoch), notBefore } })
      }
    }
    return updated
  }, { contentionBackoff, contentionScope })
}

export type ProviderUsageObservation = {
  source: 'reported' | 'estimated' | 'unknown'
  promptTokens: number | null; completionTokens: number | null; cacheHitTokens: number | null; cacheMissTokens: number | null
}

function validateUsage(usage: ProviderUsageObservation): void {
  for (const value of [usage.promptTokens, usage.completionTokens, usage.cacheHitTokens, usage.cacheMissTokens]) {
    if (value !== null && (!Number.isSafeInteger(value) || value < 0 || value > 2147483647)) runtimeError('RUNTIME_USAGE_INVALID', '供应商用量无效，不能作为零成本结算。')
  }
  if (!['reported', 'estimated', 'unknown'].includes(usage.source)
    || (usage.source !== 'unknown' && (usage.promptTokens === null || usage.completionTokens === null))) runtimeError('RUNTIME_USAGE_INVALID', '用量来源与完整性不一致。')
  const hit = usage.cacheHitTokens, miss = usage.cacheMissTokens, prompt = usage.promptTokens
  if ((hit !== null || miss !== null) && (prompt === null || (hit ?? 0) > prompt || (miss ?? 0) > prompt
    || (hit !== null && miss !== null && hit + miss !== prompt) || usage.source === 'estimated')) runtimeError('RUNTIME_USAGE_INVALID', '缓存用量与输入总量不一致。')
}

export async function recordProviderUsage(input: { userId: string; attemptId: string; requestHash: string; revision: number; usage: ProviderUsageObservation }) {
  const captured = { ...input, usage: { ...input.usage } }
  if (!Number.isInteger(captured.revision) || captured.revision < 1 || captured.revision > 2147483647) runtimeError('RUNTIME_USAGE_INVALID', '用量版本无效。')
  validateUsage(captured.usage)
  const snapshot = runtimeJson(captured.usage)
  const contentionScope = await readAttemptContentionScope(captured.userId, captured.attemptId)
  const contentionBackoff = Boolean(contentionScope?.isChild)
  return runtimeTransaction(async tx => {
    const attempt = await lockOwnedAttempt(tx, captured.userId, captured.attemptId, captured.requestHash)
    const old = await tx.agentProviderUsageReceipt.findUnique({ where: { attemptId: attempt.id } })
    if (old) {
      const storedUsage = { source: old.source, promptTokens: old.promptTokens, completionTokens: old.completionTokens, cacheHitTokens: old.cacheHitTokens, cacheMissTokens: old.cacheMissTokens }
      if (runtimeJsonHash(storedUsage) !== old.observationHash) runtimeError('RUNTIME_RECEIPT_INVALID', '已保存的供应商用量损坏，需要对账而非覆盖。')
      if (captured.revision < old.revision) return old
      if (captured.revision === old.revision) {
        if (snapshot.hash !== old.observationHash) runtimeError('RUNTIME_IDENTITY_CONFLICT', '同一用量版本出现不同内容。')
        return old
      }
      if (old.settlementStatus !== 'pending') runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '已结算用量不能覆盖，需要独立调整回执。')
      if (old.source === 'reported' && captured.usage.source !== 'reported') runtimeError('RUNTIME_USAGE_INVALID', '实测用量不能降级。')
      if (old.source !== 'estimated') {
        for (const field of ['promptTokens', 'completionTokens', 'cacheHitTokens', 'cacheMissTokens'] as const) {
          const previous = old[field], current = captured.usage[field]
          if (previous !== null && (current === null || current < previous || captured.usage.source === 'estimated')) {
            runtimeError('RUNTIME_USAGE_INVALID', '已观测的累计用量不能遗失、倒退或变成估算。')
          }
        }
      }
    }
    const data = { ...captured.usage, revision: captured.revision, observationHash: snapshot.hash }
    const receipt = await tx.agentProviderUsageReceipt.upsert({ where: { attemptId: attempt.id }, create: { attemptId: attempt.id, ...data }, update: data })
    await outbox(tx, { taskRootId: attempt.operation.taskRootId, operationId: attempt.operationId, runId: attempt.runId,
      eventKey: `usage:${attempt.id}:${captured.revision}`, type: 'provider.usage.recorded', payload: { attemptId: attempt.id, revision: captured.revision, ...captured.usage } })
    return receipt
  }, { contentionBackoff, contentionScope })
}

/** Stamp derivative ownership in the SAME transaction that creates its source
 * effect. The legacy worker must never claim these durable jobs. */
async function bindMemoryJobOwnership(tx: RuntimeTx, taskRootId: string, operationId: string, result: unknown) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return
  const value = result as { memoryJobId?: unknown; memoryJobIds?: unknown }
  const ids = [...(typeof value.memoryJobId === 'string' ? [value.memoryJobId] : []), ...(Array.isArray(value.memoryJobIds) ? value.memoryJobIds : [])]
  if (!ids.length) return
  const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: taskRootId } })
  for (const id of new Set(ids)) {
    if (typeof id !== 'string') return runtimeError('RUNTIME_RECEIPT_INVALID', '记忆任务身份无效。')
    const job = await tx.memoryExtractionJob.findUnique({ where: { id } })
    if (!job || job.novelId !== root.novelId || !job.diff || typeof job.diff !== 'object' || Array.isArray(job.diff)) return runtimeError('RUNTIME_SCOPE_MISMATCH', '记忆任务不属于原任务作品。')
    if (job.status === 'processing') return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '记忆任务已被旧处理器领取，不能并发绑定。')
    if (job.diff.durableTaskRootId && (job.diff.durableTaskRootId !== root.id || job.diff.durableOperationId !== operationId)) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '记忆任务已绑定其他来源。')
    await tx.memoryExtractionJob.update({ where: { id }, data: { diff: { ...job.diff, durableTaskRootId: root.id, durableOperationId: operationId } } })
  }
}
