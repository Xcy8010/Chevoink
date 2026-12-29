import { assertGovernanceAllowed } from '../governance-access.js'
import type { AgentQueuedRequest, Prisma } from '@prisma/client'
import { startAgentLoopRunSchema, type StartAgentLoopRunRequest } from '../../../shared/contracts/index.js'
import type { AgentQueueAction, AgentQueueSnapshot, EnqueueAgentResult } from '../../../shared/contracts/agent-queue.js'
import { isPlainRunContinuation, liveInputRequest } from '../../../shared/contracts/agent-queue.js'
import { wakeAgentWait } from './runtime-wait.js'
import { studioCommitted } from './studio-events.js'
import { DataAccessError, prisma } from '../prisma.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { assertManagedAttachmentsAccess } from '../agent-attachment-storage.js'
import { hasActiveRunInSession } from './active-runs.js'
import { forkAgentSessionData, startLoopRunLocked, toAgentSession } from './run-service.js'
import { withUserRunLock } from './run-lock.js'
import { chooseNewExecutionPlacement } from './execution-placement.js'
import { readHumanAdmission, withHumanAdmission, type ClientPlacementProtocol } from './goal-activation-authority.js'
import { bindCurrentTaskGoalConsent, goalConsentSchema } from './goal-consent.js'
import { bindConfigurationConsent, configurationConsentSchema } from './configuration-journal.js'
import { MAIN_RUN_FILTER } from './runtime-child.js'
import { sessionHistoryHead } from './session-history-head.js'
import { fallbackSessionTitle } from './session-title.js'
import { deliveryTarget, liveRunMessageId } from './live-run-input.js'
import { lockOwnedRun, runtimeJson } from './runtime-common.js'
import { QUESTION_CLOSING_ROOT_STATUS } from './run-slots.js'

const editable = ['pending', 'held']
const active = ['queued', 'running', 'awaiting_approval'] as const
const liveInputStatuses = ['in_run', 'in_run_consumed', 'in_run_cancelled']
const endedInputTarget = () => new DataAccessError(409, 'LIVE_RUN_ENDED', '这项任务已经结束，这条消息还没有发送。')
const conflict = () => new DataAccessError(409, 'QUEUE_CHANGED', '待发需求已发送或被修改，请刷新后再操作。')
async function ownedSession(userId: string, sessionId: string) {
  const session = await prisma.agentSession.findFirst({ where: { id: sessionId, userId } })
  if (!session) throw new DataAccessError(404, 'NOT_FOUND', '会话不存在或无权访问。')
  return session
}
const latestRun = (sessionId: string) => prisma.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, sessionId, engine: 'loop' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, status: true, updatedAt: true } })

export function queueCanDispatch(status: string | undefined, priority: number): boolean {
  return !status || status === 'completed' || (priority > 0 && ['paused', 'failed', 'cancelled'].includes(status))
}

export async function listQueuedRequests(userId: string, sessionId: string): Promise<AgentQueueSnapshot> {
  const session = await ownedSession(userId, sessionId)
  const [rows, latest] = await Promise.all([
    prisma.agentQueuedRequest.findMany({ where: { userId, sessionId, status: { in: editable } }, orderBy: [{ priority: 'desc' }, { sequence: 'asc' }] }),
    latestRun(sessionId),
  ])
  const consentSources = rows.flatMap(row => {
    const consent = goalConsentSchema.safeParse((row.payload as Record<string, unknown>).goalConsent)
    return consent.success ? [consent.data.sourceRunId] : []
  })
  const sourceRuns = consentSources.length ? await prisma.agentRun.findMany({ where: { id: { in: consentSources }, userId, sessionId }, select: { id: true, status: true, taskRootId: true } }) : []
  const roots = sourceRuns.flatMap(run => run.taskRootId ? [run.taskRootId] : [])
  const lastInput = latest && active.some(status => latest.status === status) ? await prisma.agentQueuedRequest.findFirst({
    where: { userId, sessionId, status: { in: liveInputStatuses }, ...deliveryTarget(latest.id) },
    orderBy: { sequence: 'desc' }, select: { id: true, status: true, payload: true },
  }) : null
  const liveInput = lastInput?.payload as unknown as StartAgentLoopRunRequest | undefined
  const liveInputMessageId = lastInput ? liveRunMessageId(lastInput.id, liveInput?.clientRequestId) : undefined
  const liveInputRevision = lastInput && latest ? await prisma.agentQueuedRequest.count({
    where: { userId, sessionId, status: 'in_run_cancelled', error: { not: null }, ...deliveryTarget(latest.id) },
  }) : 0
  const liveInputContinuationId = liveInput && lastInput?.status !== 'in_run_cancelled' && typeof liveInput.prompt === 'string'
    && isPlainRunContinuation(liveInput) ? liveInputMessageId : undefined
  const liveAttempts = roots.length ? await prisma.agentRun.findMany({ where: { userId, sessionId, taskRootId: { in: roots }, status: { in: ['queued', 'running', 'awaiting_approval'] } }, select: { taskRootId: true } }) : []
  return {
    items: rows.map(row => {
      const input = row.payload as unknown as StartAgentLoopRunRequest
      const consent = goalConsentSchema.safeParse((row.payload as Record<string, unknown>).goalConsent)
      const source = consent.success ? sourceRuns.find(run => run.id === consent.data.sourceRunId) : null
      const endedConsent = consent.success && (!source || !['queued', 'running', 'awaiting_approval'].includes(source.status)
        && !liveAttempts.some(attempt => attempt.taskRootId === source.taskRootId))
      return { id: row.id, sessionId, prompt: input.prompt, attachmentCount: input.attachments?.length ?? 0, status: row.status, revision: row.revision,
        error: endedConsent ? '原任务已结束，目标模式尚未登记；请求已保留，请先处理原任务。' : row.error ?? (!queueCanDispatch(latest?.status, row.priority) && ['paused', 'failed', 'cancelled'].includes(latest?.status ?? '') ? '当前任务已停止；可继续原任务，或调整方向发送此需求。' : null) }
    }),
    ...sessionHistoryHead(session.updatedAt, latest),
    ...(liveInputMessageId ? { liveInputMessageId } : {}),
    ...(liveInputRevision ? { liveInputRevision } : {}),
    ...(liveInputContinuationId ? { liveInputContinuationId } : {}),
  }
}

async function liveTarget(tx: Prisma.TransactionClient, userId: string, input: StartAgentLoopRunRequest, expected?: string) {
  const candidate = await tx.agentRun.findFirst({ where: { ...MAIN_RUN_FILTER, userId, sessionId: input.sessionId,
    novelId: input.novelId, engine: 'loop', status: { in: [...active] } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } })
  if (expected && expected !== candidate?.id) throw endedInputTarget()
  if (!candidate) return null
  const run = await lockOwnedRun(tx, userId, candidate.id)
  if (!active.some(status => run.status === status)) throw endedInputTarget()
  if (run.taskRootId) {
    const root = await tx.agentTaskRoot.findUnique({ where: { id: run.taskRootId }, select: { status: true } })
    if (root?.status === QUESTION_CLOSING_ROOT_STATUS) throw endedInputTarget()
  }
  return run.id
}

async function addLiveMessage(tx: Prisma.TransactionClient, userId: string, id: string, input: StartAgentLoopRunRequest, targetRunId: string,
  revision?: number, inkSender?: string) {
  if (input.chapterId && !await tx.chapter.findFirst({ where: { id: input.chapterId, novelId: input.novelId }, select: { id: true } })) {
    throw new DataAccessError(400, 'VALIDATION_ERROR', '这段选文对应的章节不在当前作品中。')
  }
  const messageId = liveRunMessageId(id, input.clientRequestId)
  const payload: Prisma.InputJsonValue = JSON.parse(JSON.stringify({ ...liveInputRequest(input), targetRunId,
    ...(inkSender && { inkOrigin: { version: 1, name: inkSender, supplement: true } }) }))
  if (revision === undefined) {
    await tx.agentQueuedRequest.create({ data: { id, userId, sessionId: input.sessionId, payload, status: 'in_run' } })
  } else {
    const changed = await tx.agentQueuedRequest.updateMany({ where: { id, userId, sessionId: input.sessionId, revision, status: { in: editable } },
      data: { payload, status: 'in_run', error: null, revision: { increment: 1 } } })
    if (changed.count !== 1) throw conflict()
  }
  const parts = [{ type: 'text', text: input.prompt }, ...(input.attachments ?? []).map(item => ({
    type: 'attachment', kind: item.kind, name: item.name, url: item.url, ...(item.size === undefined ? {} : { size: item.size }),
  }))]
  const message = await tx.agentMessage.create({ data: { id: messageId, sessionId: input.sessionId, runId: targetRunId, role: 'user', parts }, select: { createdAt: true } })
  if (input.taskApprovalTools?.length) {
    const run = await tx.agentRun.findFirstOrThrow({ where: { id: targetRunId, userId, sessionId: input.sessionId, novelId: input.novelId },
      select: { taskRootId: true } })
    if (run.taskRootId) await (await import('./task-tool-grants.js')).grantTaskTools(tx,
      { userId, runId: targetRunId, taskRootId: run.taskRootId }, input.taskApprovalTools, 'composer', messageId)
  }
  return { id, targetRunId, messageId, messageCreatedAt: message.createdAt.toISOString() }
}

/** The caller has locked this exact running author task and verified the
 * original author turn. Rebuild the plain message so no grant, model, selection or
 * attachment can cross over from a draft or become a new run. */
export function addInkSupplement(tx: Prisma.TransactionClient, userId: string, id: string, targetRunId: string, sender: string,
  { novelId, sessionId, prompt }: Pick<StartAgentLoopRunRequest, 'novelId' | 'sessionId' | 'prompt'>) {
  return addLiveMessage(tx, userId, id, { novelId, sessionId, prompt, mode: 'build', clientRequestId: id }, targetRunId, undefined, sender)
}

/** Admission and the resumed owner's queued author input commit together. */
export async function admitResumedLiveMessage(tx: Prisma.TransactionClient, userId: string, run: {
  id: string; sessionId: string; novelId: string; status: string
}, input: StartAgentLoopRunRequest) {
  const id = input.clientRequestId
  if (!id || input.sessionId !== run.sessionId || input.novelId !== run.novelId) throw conflict()
  const prior = await tx.agentQueuedRequest.findUnique({ where: { id } })
  if (prior) {
    const saved = prior.payload as Record<string, unknown>
    if (prior.userId !== userId || prior.sessionId !== run.sessionId || !liveInputStatuses.includes(prior.status)
      || saved.targetRunId !== run.id || saved.prompt !== input.prompt || (saved.chapterId ?? null) !== (input.chapterId ?? null)
      || runtimeJson([saved.selection ?? null, saved.attachments ?? [], saved.taskApprovalTools ?? [], saved.resumeModel ?? null]).hash !== runtimeJson([
        input.selection ?? null, input.attachments ?? [], input.taskApprovalTools ?? [], input.resumeModel ?? null]).hash) throw conflict()
    const messageId = liveRunMessageId(id, input.clientRequestId)
    const message = await tx.agentMessage.findFirst({ where: { id: messageId, sessionId: run.sessionId, runId: run.id, role: 'user' }, select: { createdAt: true } })
    if (!message) throw conflict()
    return { messageId, messageCreatedAt: message.createdAt.toISOString() }
  }
  if (!active.some(status => run.status === status)) throw endedInputTarget()
  const { messageId, messageCreatedAt } = await addLiveMessage(tx, userId, id, input, run.id)
  return { messageId, messageCreatedAt }
}

export async function enqueueRequest(userId: string, id: string, raw: StartAgentLoopRunRequest, humanOrigin?: 'http',
  targetRunId?: string, requireActiveOnly = false, clientPlacementProtocol?: ClientPlacementProtocol): Promise<EnqueueAgentResult> {
  await assertGovernanceAllowed(userId, 'agent')
  if (raw.resumeRunId) throw conflict()
  return withUserRunLock(userId, async () => {
    let input = startAgentLoopRunSchema.parse(raw)
    if (input.contextRefs?.length) input = (await import('./context-refs.js')).validateSelection(input)
    const session = await ownedSession(userId, input.sessionId)
    if (session.novelId !== input.novelId) throw new DataAccessError(400, 'VALIDATION_ERROR', '会话与作品不匹配。')
    await assertManagedAttachmentsAccess(input.attachments, userId)
    let inserted = false
    const receipt: EnqueueAgentResult = await prisma.$transaction(async tx => {
      // Same order as run admission; the pending row and import's busy check
      // cannot pass each other, including when the manuscript is empty.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-admission:${userId}`}, 0))::text`
      await lockNovelActiveScope(tx, session.novelId)
      const prior = await tx.agentQueuedRequest.findUnique({ where: { id } })
      if (prior) {
        if (prior.userId !== userId || prior.sessionId !== session.id) throw conflict()
        const previous = prior.payload as Record<string, unknown>
        if (runtimeJson(previous.contextRefs ?? []).hash !== runtimeJson(input.contextRefs ?? []).hash ||
          input.contextRefs?.length && (previous.prompt !== input.prompt || previous.publicWebQuestion !== input.publicWebQuestion)) throw conflict()
        if (liveInputStatuses.includes(prior.status)) {
          const saved = prior.payload as Record<string, unknown>
          if (typeof saved.targetRunId !== 'string' || targetRunId && saved.targetRunId !== targetRunId
            || runtimeJson(saved.taskApprovalTools ?? []).hash !== runtimeJson(input.taskApprovalTools ?? []).hash
            || saved.prompt !== input.prompt || (saved.chapterId ?? null) !== (input.chapterId ?? null)
            || runtimeJson([saved.selection ?? null, saved.attachments ?? []]).hash !== runtimeJson([input.selection ?? null, input.attachments ?? []]).hash) throw conflict()
          const messageId = liveRunMessageId(id, typeof saved.clientRequestId === 'string' ? saved.clientRequestId : undefined)
          const message = await tx.agentMessage.findFirst({ where: { id: messageId, sessionId: session.id, runId: saved.targetRunId, role: 'user' }, select: { createdAt: true } })
          if (!message) throw conflict()
          return { id, targetRunId: saved.targetRunId, messageId, messageCreatedAt: message.createdAt.toISOString() }
        }
        return { id: prior.id }
      }
      if (input.contextRefs?.length) await (await import('./context-refs.js')).checkedAgentRefs(userId, input, tx)
      inserted = true
      const request = { ...input, mode: 'build' as const }
      const consent = humanOrigin === 'http' ? await bindCurrentTaskGoalConsent(tx, userId, request) : null
      const configurationConsent = humanOrigin === 'http' && !consent ? await bindConfigurationConsent(tx, userId, request) : null
      // A simultaneous start in another tab must never acquire this author's grant.
      // Only an explicitly addressed live message can carry a reference
      // selection. A queued edit needs its own run to bind the write range.
      const needsOwnExecution = request.contextRefs?.some(ref => ['web', 'skill', 'subagent', 'style', 'create_skill', 'create_style'].includes(ref.kind))
      if (needsOwnExecution && (targetRunId || requireActiveOnly)) throw new DataAccessError(409, 'CONTEXT_REFERENCES_REQUIRE_NEW_RUN', '这些引用需要独立执行，请选择排队发送。')
      const target = !needsOwnExecution && humanOrigin === 'http' && (!request.selection || targetRunId || requireActiveOnly)
        && (targetRunId || !request.taskApprovalTools?.length)
        ? await liveTarget(tx, userId, request, targetRunId) : null
      if (requireActiveOnly && !target) throw endedInputTarget()
      if (target && !consent && !configurationConsent) return addLiveMessage(tx, userId, id, request, target)
      if (!consent && !configurationConsent && clientPlacementProtocol === 'unavailable') {
        await chooseNewExecutionPlacement(tx, userId, clientPlacementProtocol)
      }
      const count = await tx.agentQueuedRequest.count({ where: { userId, status: { in: editable } } })
      if (count >= 50) throw new DataAccessError(400, 'QUEUE_FULL', '待发需求最多保留 50 条，请先处理已有需求。')
      let alreadyEnabled = false
      if (consent) {
        const goal = await tx.agentGoal.findFirst({ where: { userId, sessionId: session.id, novelId: session.novelId, status: { notIn: ['completed', 'cancelled'] } } })
        const activation = goal ? await (await import('./goal-activation.js')).readGoalActivationReceipt(tx, goal) : null
        const current = goal?.currentRunId ? await tx.agentRun.findFirst({ where: { id: goal.currentRunId, userId, sessionId: session.id,
          novelId: session.novelId, status: { in: ['queued', 'running', 'awaiting_approval'] } } }) : null
        alreadyEnabled = Boolean(activation && current && (current.id === consent.sourceRunId || current.taskRootId === consent.sourceRootId)
          && activation.receipt.sourceRunId === consent.sourceRunId && activation.receipt.sourceRootId === consent.sourceRootId
          && activation.receipt.sourceMessageId === consent.sourceMessageId && activation.receipt.requestHash === consent.sourceRequestHash
          && activation.receipt.specHash === consent.sourceSpecHash && activation.receipt.messageHash === consent.sourceMessageHash)
      }
      await tx.agentQueuedRequest.create({ data: { id, userId, sessionId: session.id,
        payload: (consent ? { ...withHumanAdmission(request), goalConsent: { ...consent, ...(alreadyEnabled ? { consumed: true, enabled: true } : {}) } }
          : configurationConsent ? { ...withHumanAdmission(request), configurationConsent } : humanOrigin === 'http' ? withHumanAdmission(request, clientPlacementProtocol ? 1 : undefined) : request) as Prisma.InputJsonValue,
        ...(configurationConsent ? { status: 'held', error: '已关联当前任务，等待下一轮处理。' }
          : consent ? { status: alreadyEnabled ? 'consented' : 'held', error: alreadyEnabled ? null : '已关联当前任务；等待当前工具轮结束后启用目标模式。' } : {}) } })
      return { id }
    })
    if (inserted) studioCommitted(userId, { novelId: session.novelId, sessionId: session.id }, 'queue:' + id)
    if (receipt.targetRunId) wakeAgentWait(receipt.targetRunId)
    // Wake only the authenticated in-process legacy run, after the live
    // message commits. Durable runs consume the transaction's grant instead.
    if (humanOrigin && targetRunId && receipt.targetRunId === targetRunId && input.taskApprovalTools?.length) {
      const active = (await import('./active-runs.js')).getActiveRun(targetRunId)
      if (active?.bus && active.userId === userId && active.sessionId === input.sessionId && !active.controller.signal.aborted)
        (await import('./permissions.js')).grantLiveRunTools(targetRunId, input.taskApprovalTools)
    }
    return receipt
  })
}

export async function actOnQueuedRequest(userId: string, sessionId: string, id: string, action: AgentQueueAction, revision: number, prompt?: string) {
  return withUserRunLock(userId, async () => {
    const source = await ownedSession(userId, sessionId)
    const changed = () => studioCommitted(userId, { novelId: source.novelId, sessionId }, 'queue:' + id + ':' + revision)
    const item = await prisma.agentQueuedRequest.findFirst({ where: { id, userId, sessionId, status: { in: editable }, revision } })
    if (!item) throw conflict()
    if ((goalConsentSchema.safeParse((item.payload as Record<string, unknown>).goalConsent).success
      || configurationConsentSchema.safeParse((item.payload as Record<string, unknown>).configurationConsent).success) && action !== 'delete') {
      throw new DataAccessError(409, 'GOAL_CONSENT_BOUND', '这条请求已关联原任务，不会作为新任务发送；原任务停止后请先处理原任务。')
    }
    const input = startAgentLoopRunSchema.parse(item.payload)
    const admission = readHumanAdmission(item.payload)
    if (action === 'steer' && await (await import('./goal-service.js')).steerGoalQueuedRequest(userId, sessionId, id, revision)) {
      changed()
      return {}
    }
    if (action === 'new' || action === 'fork') {
      // Move the durable request in the SAME transaction as creating the window.
      // Failed network replies therefore cannot create duplicate windows/prompts.
      const transfer = async (tx: Prisma.TransactionClient, targetId: string) => {
        const moved = await tx.agentQueuedRequest.updateMany({ where: { id, userId, sessionId, revision, status: { in: editable } },
          data: { sessionId: targetId, payload: (admission ? withHumanAdmission({ ...input, sessionId: targetId }, admission.grant.clientPlacementProtocol) : { ...input, sessionId: targetId }) as Prisma.InputJsonValue, status: 'pending', priority: 1, error: null, revision: { increment: 1 } } })
        if (moved.count !== 1) throw conflict()
      }
      if (action === 'fork') {
        const result = await forkAgentSessionData(userId, sessionId, { onCreated: transfer })
        changed()
        return { session: result.session }
      }
      const session = await prisma.$transaction(async tx => {
        const created = await tx.agentSession.create({ data: { userId, novelId: input.novelId, title: fallbackSessionTitle(input.prompt) } })
        await transfer(tx, created.id)
        return created
      })
      changed()
      studioCommitted(userId, { novelId: session.novelId, sessionId: session.id })
      return { session: toAgentSession(session) }
    }
    const data: Prisma.AgentQueuedRequestUpdateManyMutationInput = { revision: { increment: 1 } }
    if (action === 'delete') data.status = 'cancelled'
    if (action === 'edit') {
      // Parsing strips server-only metadata. A no-op save must keep both
      // the original sender and independent dispatch fence intact.
      if (item.payload && typeof item.payload === 'object' && 'inkOrigin' in item.payload
        && prompt?.trim() === input.prompt.trim()) return {}
      if (input.contextRefs?.length && prompt?.trim() !== input.prompt.trim()) {
        throw new DataAccessError(409, 'CONTEXT_REF_CHANGED', '编辑会改变引用位置，请重新选择引用后发送。')
      }
      const parsed = startAgentLoopRunSchema.parse({ ...input, prompt,
        ...(prompt?.trim() !== input.prompt.trim() ? { publicWebQuestion: undefined, taskApprovalTools: undefined } : {}) })
      data.payload = (admission ? withHumanAdmission(parsed, admission.grant.clientPlacementProtocol) : parsed) as Prisma.InputJsonValue
    }
    if (action === 'steer') {
      const delivered = await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-admission:${userId}`}, 0))::text`
        await lockNovelActiveScope(tx, input.novelId)
        if (input.contextRefs?.some(ref => ['web', 'skill', 'subagent', 'style', 'create_skill', 'create_style'].includes(ref.kind))) throw conflict()
        if (input.contextRefs?.length) await (await import('./context-refs.js')).checkedAgentRefs(userId, input, tx)
        const target = input.selection ? null : await liveTarget(tx, userId, input)
        return target ? addLiveMessage(tx, userId, id, { ...input, taskApprovalTools: undefined }, target, revision) : null
      })
      if (delivered) {
        changed()
        return {}
      }
      data.priority = 1
      data.status = 'pending'
      data.error = null
      await prisma.agentQueuedRequest.updateMany({ where: { userId, sessionId, status: { in: editable } }, data: { priority: 0 } })
    }
    const updated = await prisma.agentQueuedRequest.updateMany({ where: { id, userId, sessionId, revision, status: { in: editable } }, data })
    if (updated.count !== 1) throw conflict()
    changed()
    return {}
  })
}

async function dispatchSession(candidate: AgentQueuedRequest) {
  await withUserRunLock(candidate.userId, async () => {
    if (hasActiveRunInSession(candidate.sessionId)) return
    const item = await prisma.agentQueuedRequest.findFirst({ where: { sessionId: candidate.sessionId, userId: candidate.userId, status: { in: editable } }, orderBy: [{ priority: 'desc' }, { sequence: 'asc' }] })
    if (!item || item.status === 'held') return
    const independent = item.payload !== null && typeof item.payload === 'object' && 'inkOrigin' in item.payload
    const latest = await latestRun(item.sessionId)
    const goal = await prisma.agentGoal.findFirst({ where: { sessionId: item.sessionId, userId: item.userId, status: { notIn: ['completed', 'cancelled'] } } })
    if (goal && independent) {
      // Keep the original order for the author. It must not automatically
      // become steering input or start an unrelated goal.
      await prisma.agentQueuedRequest.updateMany({ where: { id: item.id, status: 'pending', revision: item.revision },
        data: { status: 'held', error: '这个会话有其他目标。请确认这条交办要发到哪里。' } })
      return
    }
    if (goal) {
      if (goal.status !== 'active' || goal.pendingRevision || ['queued', 'running', 'awaiting_approval'].includes(latest?.status ?? '')) return
    } else if (!queueCanDispatch(latest?.status, item.priority)) return
    try {
      const user = await prisma.user.findUnique({ where: { id: item.userId }, select: { bannedAt: true } })
      if (!user || user.bannedAt) throw new DataAccessError(403, 'ACCOUNT_UNAVAILABLE', '当前账号无法启动任务，需求已保留。')
      const input = startAgentLoopRunSchema.parse(item.payload)
      if (independent && (!readHumanAdmission(item.payload) || input.clientRequestId !== item.id)) {
        throw new DataAccessError(409, 'QUEUE_TARGET_CHANGED', '这条交办已有变化，请在会话里确认。')
      }
      await startLoopRunLocked(item.userId, input, { queuedRequest: { id: item.id, revision: item.revision, ...(independent && { independent: true }) },
        ...(readHumanAdmission(item.payload) ? { humanOrigin: 'http' as const } : {}) })
    } catch (error) {
      if (error instanceof DataAccessError && ['RUN_IN_PROGRESS', 'RUN_LIMIT', 'QUEUE_CHANGED', 'GOAL_VERSION_CONFLICT', 'GOAL_EXECUTION_FENCED', 'GOAL_NOT_ACTIVE'].includes(error.code)) return
      // Never silently discard a draft or repeatedly spend credits retrying it.
      await prisma.agentQueuedRequest.updateMany({ where: { id: item.id, status: 'pending', revision: item.revision }, data: { status: 'held', error: error instanceof DataAccessError ? error.message : '发送失败，需求已保留。请稍后调整方向重试。', revision: { increment: 1 } } })
    }
  })
}

let ticking = false
export async function dispatchQueuedRequests() {
  if (ticking) return
  ticking = true
  try {
    const rows = await prisma.agentQueuedRequest.findMany({ where: { status: 'pending' }, distinct: ['sessionId'], orderBy: { createdAt: 'asc' } })
    for (const row of rows) await dispatchSession(row)
  } catch (error) { console.error('[agent-queue] dispatch failed', error) }
  finally { ticking = false }
}
