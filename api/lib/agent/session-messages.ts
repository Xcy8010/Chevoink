import { projectContextLabels } from './context-message-labels.js'
import { projectInkSenders } from '../ink-assistant/studio-context.js'
import { projectAgentToolSummary } from '../../../shared/agent-author-view.js'
import { interruptionMessage, MODEL_RECEIPT_PENDING_MESSAGE, MODEL_RETRY_BLOCKED_MESSAGE, PROVIDER_AUTH_ERROR_MESSAGE, PROVIDER_QUOTA_USAGE_PENDING_MESSAGE, PROVIDER_REQUEST_REJECTED_MESSAGE, PROVIDER_SERVICE_UNAVAILABLE_MESSAGE, pauseExplanation, PROVIDER_ROUTES_EXHAUSTED_MESSAGE, type AgentInterruption } from '../../../shared/agent-interruption.js'
import { pendingNextPromptSupplement, supplementedNextPrompt } from './next-prompt-offer.js'
import { canSeparateFailedUsage, readProviderFailureReceipt, readRejectedRoute, rejectedRouteCanFailOver } from './runtime-model-failover.js'
import { isExplicitlyZeroProviderUsage } from './model-route-rejection-evidence.js'
import { publicAgentProgressPart } from '../../../shared/agent-progress.js'
import { loadServerRunNotices } from './events.js'
import { publicReviewExecution } from '../../../shared/review-lifecycle.js'
import { Prisma } from '@prisma/client'
import { ZodError } from 'zod'
import { readAuthorEnded } from './author-ended.js'
import { readRunOutcome } from './run-outcome.js'
import type { AgentHistoryNextPrompt, AgentRun, AgentTodoSnapshot } from '../../../shared/contracts/index.js'
import { getTaskRunIds, isRetryTurnDeleted, retryTurnRunIds } from './task-lineage.js'
import { loadSessionTodoItems } from './tools/todo-tools.js'
import { readDurableTodoItems } from './tools/durable-todo.js'
import { readExecutionStateInTransaction } from './runtime-state.js'
import { durablePauseSchema, isRuntimeSerializationConflict } from './runtime-common.js'
import { hasIndependentObservation } from './execution-placement.js'
import type { AgentRollbackChapterRef, AgentRollbackImpactPreview, AgentRollbackResult, AgentRollbackSnapshot, AgentUIMessage } from '../../../shared/contracts/index.js'
import type { AgentMessagePart } from '../../../shared/contracts/index.js'
import { DataAccessError, prisma } from '../prisma.js'
import { activeChapterScope, assertActiveWriteCount, recalculateNovelStats, updateActiveChapter } from '../data/internal.js'
import { normalizeNovelStructure } from '../data/volume.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { assertAgentManuscriptCurrent } from './manuscript-scope.js'
import { getActiveRun, getActiveRunIdBySession, hasActiveRunInSession } from './active-runs.js'
import { publishCommittedHistory } from './runtime-event-projection.js'
import { MAIN_RUN_FILTER, prepareChildGrantDeletion } from './runtime-child.js'
import { authorRequestModel, historyClientRequest } from './message-client-request.js'
import { sessionHistoryHead } from './session-history-head.js'
import type { AgentHistoryHead } from '../../../shared/contracts/agent-queue.js'
import { loadMessageTimings } from './message-timing.js'
import { projectMemoryRetryTargets } from './memory-retry-target.js'
import { projectLegacyQualityBodyChanges } from './quality-body-change-history.js'
import { QUESTION_CLOSING_ROOT_STATUS, QUESTION_WAITING_ROOT_STATUS } from './run-slots.js'
import { readNextPromptText } from '../../../shared/contracts/agent-next-prompt.js'

const historyRunState = { select: { id: true, sessionId: true, novelId: true, userId: true, startRequest: true, modelTier: true, customModelId: true, runtimeProtocolVersion: true, status: true, finishedAt: true, taskRoot: { select: { status: true } },
  goalExecution: { select: { goalId: true, trigger: true } },
  messages: { where: { NOT: { id: { startsWith: 'live-' } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 1, select: { id: true } } } } satisfies Prisma.AgentRunDefaultArgs

function historyGoalMetadata(record: { id: string; role: string; run: {
  goalExecution: { goalId: string; trigger: string } | null; messages: Array<{ id: string }>
} }) {
  const execution = record.run.goalExecution
  return {
    goalId: execution?.goalId ?? null,
    // New continuations are explicit system records. Legacy goal_auto runs
    // stored their initial prompt as user; later real author messages remain
    // natural boundaries even when attached to the same execution.
    goalContinuation: Boolean(execution && (record.role === 'system'
      || record.role === 'user' && execution.trigger === 'goal_auto' && record.run.messages[0]?.id === record.id)),
  }
}

function visibleHistoryParts(parts: AgentMessagePart[], run: { runtimeProtocolVersion: number; taskRoot: { status: string } | null }, serverNotice = false): AgentMessagePart[] {
  if (serverNotice) parts = parts.filter(part => part.type !== 'text')
  const stopped = run.runtimeProtocolVersion === 1 && ['paused', 'completed'].includes(run.taskRoot?.status ?? '')
  return parts.map(part => {
    if (part.type === 'context-compaction') return { type: part.type, state: part.state }
    if (part.type !== 'tool-call') return publicAgentProgressPart(part)
    const visible = publicAgentProgressPart(publicReviewExecution(part.snapshot ? { ...part, snapshot: undefined } : part))
    // Match the existing live terminal reducer without marking the operation
    // failed in execution storage: an unknown result still needs reconciliation.
    return stopped && part.status === 'running' ? { ...visible, status: 'failed' as const, summary: run.taskRoot?.status === 'paused' ? '已停止' : '已中断' } : visible
  })
}

async function restoreBoundaryModel(userId: string, sessionId: string, messages: AgentUIMessage[]) {
  const first = messages.find(message => message.requestModel && !message.goalContinuation)
  if (!first?.requestModel?.picked) return
  const createdAt = new Date(first.createdAt)
  const previous = await prisma.agentMessage.findFirst({
    where: {
      sessionId, role: 'user', NOT: { id: { startsWith: 'live-' } },
      OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: first.id } }],
      run: { ...MAIN_RUN_FILTER, userId, modelPriceSnapshot: { not: Prisma.DbNull } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { run: { select: { modelTier: true, customModelId: true, startRequest: true } } },
  }).catch(error => {
    const code = historyEnrichmentFailureCode(error, 'INVALID_MODEL_HISTORY')
    if (!code) throw error
    console.warn('[agent-history-model]', { sessionId, code })
    return null
  })
  if (previous) first.previousRequestModel = authorRequestModel(previous.run)
}

const HISTORY_PROJECTION_BUDGET_MS = 1500

function historyEnrichmentFailureCode(error: unknown, invalidSchemaCode: string) {
  if (error instanceof ZodError) return invalidSchemaCode
  if (error instanceof DataAccessError && [
    'RUNTIME_CONTENTION_TIMEOUT', 'RUNTIME_STATE_CONFLICT', 'RUNTIME_STATE_REQUIRED', 'RUNTIME_RECEIPT_INVALID',
  ].includes(error.code)) return error.code
  if (error instanceof Prisma.PrismaClientKnownRequestError && (
    error.code === 'P2028' || isRuntimeSerializationConflict(error)
    || error.code === 'P2010' && ['55P03', '57014'].includes(String(error.meta?.code))
  )) return error.code
}

async function synchronizeDurableHistory(userId: string, runs: Array<{ id: string; runtimeProtocolVersion: number; taskRootId: string | null }>) {
  const durableRuns = runs.filter(run => run.runtimeProtocolVersion === 1 && run.taskRootId)
  if (!durableRuns.length) return true
  let complete = true
  const deadline = Date.now() + HISTORY_PROJECTION_BUDGET_MS
  const roots = new Set<string>()
  const questionWaits = await prisma.agentExecutionOutbox.findMany({
    where: { runId: { in: durableRuns.map(run => run.id) }, type: 'question.parked' },
    distinct: ['runId'], select: { runId: true },
  })
  const questionRuns = new Set(questionWaits.map(event => event.runId))
  for (const run of durableRuns) {
    if (!run.taskRootId || roots.has(run.taskRootId) && !questionRuns.has(run.id)) continue
    if (Date.now() >= deadline) return false
    roots.add(run.taskRootId)
    // Saved messages remain readable while a separate event projection is blocked.
    try {
      if (!await publishCommittedHistory(userId, run.id, deadline)) return false
    } catch (error) {
      const code = historyEnrichmentFailureCode(error, 'INVALID_EVENT_SCHEMA')
      if (!code) throw error
      if (code === 'RUNTIME_CONTENTION_TIMEOUT' || error instanceof Prisma.PrismaClientKnownRequestError) complete = false
      console.warn('[agent-history-projection]', { runId: run.id, code })
    }
  }
  return complete
}

/**
 * 任务会话消息服务（自 run-service.ts 模块级拆分而来，行为原样保留）：
 * 历史消息拉取、单轮删除与快照回滚。
 */

/** 旧版 view_image 把 coverAssetId 直接存进 display 图片地址，前端渲染即破图；
 * 读侧按归属批量反查真实图片地址替换（只读自愈，不改库） */
async function normalizeLegacyViewedImageUrls(userId: string, parts: AgentMessagePart[]): Promise<AgentMessagePart[]> {
  const candidateIds = new Set<string>()
  for (const part of parts) {
    if (part.type !== 'tool-call' || part.display?.kind !== 'viewedImage') continue
    for (const image of part.display.images) {
      if (!image.url.startsWith('http://') && !image.url.startsWith('https://') && !image.url.startsWith('/')) {
        candidateIds.add(image.url)
      }
    }
  }
  if (candidateIds.size === 0) return parts

  const assets = await prisma.coverAsset.findMany({
    where: { id: { in: Array.from(candidateIds) }, ownerUserId: userId },
    select: { id: true, imageUrl: true },
  })
  if (assets.length === 0) return parts
  const urlById = new Map(assets.map((asset) => [asset.id, asset.imageUrl] as const))

  return parts.map((part) => {
    if (part.type !== 'tool-call' || part.display?.kind !== 'viewedImage') return part
    let changed = false
    const images = part.display.images.map((image) => {
      const resolved = urlById.get(image.url)
      if (!resolved) return image
      changed = true
      return { ...image, url: resolved }
    })
    return changed ? { ...part, display: { ...part.display, images } } : part
  })
}

async function activeRunLastSeq(runId: string) {
  const bus = getActiveRun(runId)?.bus
  if (bus) return bus.lastSeq
  const latest = await prisma.agentRunEvent.findFirst({ where: { runId }, orderBy: { seq: 'desc' }, select: { seq: true } })
  return latest?.seq ?? 0
}

async function readRunInterruption(run: { id: string; taskRootId: string | null; status: string; updatedAt: Date; errorMessage: string | null }): Promise<AgentInterruption | undefined> {
  if (run.status !== 'failed' && run.status !== 'paused') return undefined
  const events = await prisma.agentRunEvent.findMany({
    where: { runId: run.id, type: { in: ['error', 'run.paused', 'run.started'] } },
    orderBy: { seq: 'desc' }, take: 3, select: { type: true, payload: true, createdAt: true },
  })
  // A manual pause may leave a dispatched model turn without a confirmed result.
  // Show the pending-use/continuation distinction even after a page reload.
  // This view performs no admission, dispatch or mutation.
  if (run.status === 'paused' && run.taskRootId && (run.errorMessage === '任务已由用户暂停。'
    || events.some(event => event.type === 'run.paused' && (event.payload as { reason?: string } | null)?.reason === 'user_stop'))) {
    const taskRootId = run.taskRootId
    const pendingAt = await prisma.$transaction(async tx => {
      const source = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId, type: 'run.paused' }, orderBy: { sequence: 'desc' } })
      const boundary = durablePauseSchema.safeParse(source?.payload).data
      if (!source || source.eventKey !== 'pause:' + source.id || boundary?.reason !== 'user_stop' || !boundary.runIds.includes(run.id)) return null
      const { frame } = await readExecutionStateInTransaction(tx, taskRootId)
      if (frame.state.phase !== 'awaiting_operation' || !frame.state.pendingOperationId) return null
      const operation = await tx.agentOperation.findFirst({ where: { id: frame.state.pendingOperationId, taskRootId,
        kind: 'provider', action: 'workspaceAgent', parentOperationId: null, status: { in: ['dispatching', 'dispatched', 'unknown'] } }, select: { id: true, status: true } })
      if (operation?.status === 'unknown') {
        const attempt = await tx.agentProviderAttempt.findFirst({ where: { operationId: operation.id, status: 'unknown' }, select: { result: true } })
        if ((attempt?.result as { result?: { reason?: string } } | null)?.result?.reason === 'aborted') return null
      }
      return operation ? source.createdAt.toISOString() : null
    }).catch(error => {
      const code = historyEnrichmentFailureCode(error, 'RUNTIME_RECEIPT_INVALID')
      if (!code) throw error
      console.warn('[agent-history-retry-status]', { runId: run.id, code })
      return null
    })
    if (pendingAt) return { code: 'model_receipt_pending', message: MODEL_RECEIPT_PENDING_MESSAGE, at: pendingAt }
  }
  // History projection is budgeted. On a long replay the authoritative pause
  // can already exist while the visible event sequence still ends in run.started.
  // Use it only for this view. Never advance a cursor or invent a stream event.
  if (run.status === 'paused' && run.taskRootId && (!events.length || events[0].type === 'run.started')) {
    const source = await prisma.agentExecutionOutbox.findFirst({
      where: { taskRootId: run.taskRootId, runId: run.id, type: 'run.paused' }, orderBy: { sequence: 'desc' },
      select: { id: true, eventKey: true, payload: true, createdAt: true },
    })
    const boundary = durablePauseSchema.safeParse(source?.payload).data
    if (source && source.eventKey === 'pause:' + source.id && boundary && boundary.reason !== 'user_stop'
      && boundary.runIds.includes(run.id)) {
      const anchor = await prisma.agentExecutionFrame.findUnique({
        where: { taskRootId_revision: { taskRootId: run.taskRootId, revision: boundary.sourceRevision } },
        select: { snapshotHash: true },
      })
      if (anchor?.snapshotHash === boundary.sourceHash) {
        events.unshift({ type: 'run.paused', payload: { reason: boundary.reason }, createdAt: source.createdAt })
      }
    }
  }
  let pause: AgentInterruption | undefined
  for (const event of events) {
    if (event.type === 'run.started') break
    const body = event.payload
    if (!body || Array.isArray(body) || typeof body !== 'object') continue
    const at = typeof body.ts === 'string' && Number.isFinite(Date.parse(body.ts)) ? body.ts : event.createdAt.toISOString()
    if (event.type === 'run.paused') {
      if (body.reason === 'review_receipt_pending' || body.reason === 'user_stop' && !run.errorMessage) return undefined
      const legacyProviderPause = body.reason === 'needs_input'
      const modelReceiptPause = body.reason === 'model_receipt_pending'
      if (run.taskRootId && (body.reason === 'connection_lost' || legacyProviderPause || modelReceiptPause
        || body.reason === 'provider_service_unavailable')) {
        const eventPause = await prisma.agentExecutionOutbox.findFirst({
          where: { runId: run.id, taskRootId: run.taskRootId, type: 'run.paused', createdAt: { lte: event.createdAt } },
          orderBy: { sequence: 'desc' }, select: { payload: true, sequence: true },
        })
        const boundary = durablePauseSchema.safeParse(eventPause?.payload).data
        if (eventPause && boundary && boundary.reason !== 'user_stop' && boundary.reason === body.reason) {
          const frame = await prisma.agentExecutionFrame.findUnique({
            where: { taskRootId_revision: { taskRootId: run.taskRootId, revision: boundary.sourceRevision } },
            select: { snapshot: true, snapshotHash: true },
          })
          const snapshot = frame?.snapshot as { pendingOperationId?: string } | null | undefined
          if (frame?.snapshotHash === boundary.sourceHash && snapshot?.pendingOperationId) {
            const source = { taskRootId: run.taskRootId, kind: 'provider', action: 'workspaceAgent', parentOperationId: null }
            if (modelReceiptPause) {
              const operation = await prisma.agentOperation.findFirst({ where: { id: snapshot.pendingOperationId, ...source } })
              // A correction to an earlier rejection blocked the replacement
              // before dispatch. The cancelled request cannot produce a reply.
              if (operation?.status === 'cancelled') {
                return { code: 'MODEL_RETRY_BLOCKED', message: MODEL_RETRY_BLOCKED_MESSAGE, at }
              }
              const retryable = operation?.status === 'failed' && await prisma.$transaction(async tx => {
                const state = await readExecutionStateInTransaction(tx, source.taskRootId)
                const rejected = await readRejectedRoute(tx, state, operation)
                if (rejected) return true
                const quota = await readRejectedRoute(tx, state, operation, 'quota_retry')
                return quota && isExplicitlyZeroProviderUsage(quota.attempt.usageReceipt)
              }).catch(error => {
                const code = historyEnrichmentFailureCode(error, 'RUNTIME_RECEIPT_INVALID')
                if (!code) throw error
                console.warn('[agent-history-retry-status]', { runId: run.id, code })
                return false
              })
              if (operation?.status === 'succeeded' || operation?.status === 'dispatched' || retryable) {
                return { code: 'needs_input', message: pauseExplanation('needs_input')!, at }
              }
              // Previously shipped tasks with a recorded local abort or
              // broken stream can now use the ordinary continue entry.
              if (operation?.status === 'unknown') {
                const attempt = await prisma.agentProviderAttempt.findFirst({ where: { operationId: operation.id, status: 'unknown' }, select: { result: true } })
                const reason = (attempt?.result as { result?: { reason?: string } } | null)?.result?.reason
                if (reason === 'aborted' || reason === 'stream_error' || reason === 'transport_error') {
                  return { code: 'needs_input', message: pauseExplanation('needs_input')!, at }
                }
              }
            }
            // A lost connection is a connection event, not a billing error.
            // Keep the existing reconnect/continue presentation.
            if (body.reason !== 'connection_lost') {
              const failure = await readProviderFailureReceipt(prisma, run.taskRootId, snapshot.pendingOperationId, eventPause.sequence)
              if (failure) {
                const { code, httpStatus } = failure.rejection
                const reportedZero = isExplicitlyZeroProviderUsage(failure.usageReceipt)
                if (code === 'AI_PROVIDER_QUOTA_EXCEEDED') return canSeparateFailedUsage(failure.usageReceipt, failure.rejection)
                  ? { code, message: '所选模型供应商额度不足，恢复额度后可重试。', at }
                  : { code: 'AI_PROVIDER_QUOTA_USAGE_PENDING', message: PROVIDER_QUOTA_USAGE_PENDING_MESSAGE, at }
                if (httpStatus === 503) return { code: reportedZero ? 'provider_service_unavailable' : 'provider_service_receipt_pending',
                  message: PROVIDER_SERVICE_UNAVAILABLE_MESSAGE, at }
                if (!rejectedRouteCanFailOver(httpStatus, failure.usageReceipt)) {
                  if (httpStatus >= 400 && httpStatus < 600 && canSeparateFailedUsage(failure.usageReceipt, failure.rejection)) {
                    if (httpStatus === 400) return { code: 'provider_request_rejected', message: PROVIDER_REQUEST_REJECTED_MESSAGE, at }
                    return { code: 'provider_service_unavailable', message: PROVIDER_SERVICE_UNAVAILABLE_MESSAGE, at }
                  }
                  return { code: 'MODEL_RETRY_BLOCKED', message: MODEL_RETRY_BLOCKED_MESSAGE, at }
                }
                if (httpStatus === 401) return { code: 'AI_PROVIDER_AUTH_ERROR', message: PROVIDER_AUTH_ERROR_MESSAGE, at }
                if (httpStatus === 429) return { code: 'AI_PROVIDER_RATE_LIMIT', message: PROVIDER_ROUTES_EXHAUSTED_MESSAGE, at }
              }
            }
          }
        }
      }
      const message = pauseExplanation(String(body.reason))
      if (message && body.reason === 'provider_routes_exhausted') return { code: 'AI_PROVIDER_ROUTES_EXHAUSTED', message, at }
      if (message && (body.reason === 'model_configuration_changed' || body.reason === 'custom_model_not_found')) return { code: body.reason, message, at }
      if (message && body.reason === 'provider_auth_error') return { code: 'AI_PROVIDER_AUTH_ERROR', message, at }
      if (message) pause = { code: String(body.reason), message, at }
    } else if (typeof body.code === 'string' && typeof body.message === 'string' && (body.recoverable !== true || body.code === 'run_paused')) {
      return { code: body.code, message: projectAgentToolSummary(body.message, 'failed'), at }
    }
  }
  if (pause) return pause
  if (run.status === 'paused' && (!run.errorMessage || /已由用户暂停|已被用户停止/.test(run.errorMessage))) return undefined
  return { code: 'run_' + run.status, message: run.errorMessage ? interruptionMessage(null, projectAgentToolSummary(run.errorMessage, 'failed')) : '任务执行中断，请重试。', at: run.updatedAt.toISOString() }
}

/** 刷新后「继续执行」按钮的数据来源：当前无活跃 run 时，仅当会话「最近一个」run 停在 failed/paused 才供前端续跑。
 * 不能取历史任意 failed run：旧 run 失败后作者已开新 run 并正常收尾时，任务已闭环，
 * 刷新后不应再冒「继续执行」按钮（作者反馈：收尾完成后刷新仍见按钮）。 */
async function getSessionRunState(sessionId: string, includeNextPrompt = false): Promise<{ interruption?: AgentInterruption; activeRunId: string | null; activeRunLastSeq?: number; activeRunReplayAfterSeq?: number; terminalRunLastSeq?: number; observerIndependent?: true; runGoalId: string | null; resumeRunId: string | null; resumeInputSupported?: false; authorEnded?: AgentRun['authorEnded']; outcome?: AgentRun['outcome'] } & AgentHistoryNextPrompt> {
  const local = getActiveRunIdBySession(sessionId)
  if (local) {
    const localRun = await prisma.agentRun.findUnique({ where: { id: local, sessionId }, select: {
      status: true, goalExecution: { select: { goalId: true } }, taskRoot: { select: { executionLocation: true, placementProtocolVersion: true } },
    } })
    if (localRun && ['queued', 'running', 'awaiting_approval'].includes(localRun.status)) return { activeRunId: local, activeRunReplayAfterSeq: getActiveRun(local)?.eventStartSeq ?? 0, activeRunLastSeq: await activeRunLastSeq(local),
      ...(hasIndependentObservation(localRun.taskRoot) ? { observerIndependent: true as const } : {}),
      runGoalId: localRun.goalExecution?.goalId ?? null, resumeRunId: null }
  }
  const run = await prisma.agentRun.findFirst({
    where: { sessionId, ...MAIN_RUN_FILTER },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, status: true, usage: true, updatedAt: true, errorMessage: true, taskRootId: true, finishedAt: includeNextPrompt, nextPromptSupplement: includeNextPrompt, runtimeProtocolVersion: true,
      events: { where: { OR: [{ type: { in: ['run.finished', 'run.paused'] } }, { type: 'error', payload: { path: ['recoverable'], equals: false } }] },
        orderBy: { seq: 'desc' }, take: 1, select: { seq: true } },
      taskRoot: { select: { status: true, executionLocation: true, placementProtocolVersion: true } }, goalExecution: { select: { goalId: true } } },
  })
  const durableActive = run?.runtimeProtocolVersion === 1 && ((run.taskRoot?.status === 'active' || run.taskRoot?.status === QUESTION_CLOSING_ROOT_STATUS)
    && ['queued', 'running', 'awaiting_approval'].includes(run.status)
    || run.taskRoot?.status === QUESTION_WAITING_ROOT_STATUS && run.status === 'awaiting_approval')
  const ending = readAuthorEnded(run?.usage)
  const terminal = includeNextPrompt && run?.status === 'completed'
    ? await prisma.agentRunEvent.findFirst({ where: { runId: run.id, type: 'run.finished' }, orderBy: { seq: 'desc' }, select: { payload: true } })
    : null
  const payload = terminal?.payload
  const succeeded = payload && typeof payload === 'object' && !Array.isArray(payload) && payload.status === 'succeeded' ? payload : null
  const nextPrompt = readNextPromptText(succeeded?.nextPrompt) ?? (succeeded ? supplementedNextPrompt(run?.nextPromptSupplement) : undefined)
  const resumable = run && !ending.authorEnded && (run.status === 'failed' || run.status === 'paused')
    && !await isRetryTurnDeleted(prisma, { ...run, sessionId })
  const interruption = run && resumable ? await readRunInterruption(run) : undefined
  return { ...(interruption ? { interruption } : {}), activeRunId: durableActive ? run.id : null, ...(durableActive ? { activeRunLastSeq: await activeRunLastSeq(run.id) } : {}),
    ...(durableActive && hasIndependentObservation(run.taskRoot) ? { observerIndependent: true as const } : {}),
    ...(run && ['paused', 'failed', 'completed', 'cancelled'].includes(run.status)
      ? { terminalRunLastSeq: run.events[0]?.seq ?? 0 } : {}),
    runGoalId: durableActive ? run.goalExecution?.goalId ?? null : null, ...ending, ...readRunOutcome(run?.usage),
    ...(run && nextPrompt ? { nextPrompt: { runId: run.id, text: nextPrompt } } :
      includeNextPrompt && run?.status === 'completed' && (!payload || succeeded) && pendingNextPromptSupplement(run.nextPromptSupplement, run.finishedAt)
        ? { pendingNextPromptRunId: run.id } : {}),
    ...(resumable && run && (run.runtimeProtocolVersion !== 1 || !run.taskRootId || run.status !== 'paused' || run.goalExecution)
      ? { resumeInputSupported: false as const } : {}),
    resumeRunId: resumable && run ? run.id : null }
}

/** 读取当前逻辑任务的权威清单，避免会话旧消息和衍生副本覆盖真实状态。 */
export async function loadCurrentTodoSnapshot(userId: string, sessionId: string): Promise<AgentTodoSnapshot | null> {
  return prisma.$transaction(async tx => {
    const run = await tx.agentRun.findFirst({ where: { userId, sessionId, ...MAIN_RUN_FILTER }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, taskSpec: true, taskRootId: true, runtimeProtocolVersion: true, usage: true } })
    if (!run) return null
    const spec = run.taskSpec
    const taskId = run.taskRootId ?? (spec && typeof spec === 'object' && !Array.isArray(spec) && typeof spec.id === 'string' ? spec.id : run.id)
    const ended = readAuthorEnded(run.usage).authorEnded
    if (ended?.todoItems) return { runId: run.id, taskId, items: ended.todoItems }
    if (run.runtimeProtocolVersion === 1 && run.taskRootId) {
      // 初次准入尚未初始化时清单为空；已提交但尚未 reduce 的操作不能倒灌进执行状态。
      const head = await tx.agentExecutionState.findUnique({ where: { taskRootId: run.taskRootId } })
      if (!head) return { runId: run.id, taskId, items: [] }
      const state = await readExecutionStateInTransaction(tx, run.taskRootId)
      return { runId: run.id, taskId, items: await readDurableTodoItems(tx, run.taskRootId, state.head.revision, state.frame.state.pendingOperationId) }
    }
    return { runId: run.id, taskId, items: await loadSessionTodoItems(sessionId, await getTaskRunIds(sessionId, run.id, tx), tx) }
  }, { isolationLevel: 'RepeatableRead' })
}

async function readHistoryTodoSnapshot(userId: string, sessionId: string) {
  try {
    return await loadCurrentTodoSnapshot(userId, sessionId)
  } catch (error) {
    const code = historyEnrichmentFailureCode(error, 'INVALID_TODO_SCHEMA')
    if (!code) throw error
    console.warn('[agent-history-todo]', { sessionId, code })
    return undefined
  }
}

export type ListSessionMessagesOptions = {
  /** 加载更早游标：只取早于该时间开始的 run 轮次 */
  beforeRunStartedAt?: string | null
  /** 单页轮数上限（按 run 计） */
  runLimit?: number
}

/** 拉取整轮消息与当前任务状态；分页仅影响历史展示，不影响 Agent 执行上下文。 */
export async function listLoopSessionMessages(
  userId: string,
  sessionId: string,
  options: ListSessionMessagesOptions = {},
): Promise<{
  messages: AgentUIMessage[]
  interruption?: AgentInterruption
  historyHead?: AgentHistoryHead
  historySyncPending?: true
  activeRunId: string | null
  observerIndependent?: true
  /** Presentation watermark. Clients still replay every event to rebuild tool state. */
  activeRunLastSeq?: number
  /** For durable observation, the visible journal includes committed messages through this sequence. */
  activeRunHistoryThroughSeq?: number
  /** The previous execution ended at this sequence when a legacy run was continued in place. */
  activeRunReplayAfterSeq?: number
  terminalRunLastSeq?: number
  /** 服务端确认 activeRunId 的目标归属；普通运行或无活跃 run 为 null。 */
  runGoalId: string | null
  /** 无活跃 run 但存在可续跑的 failed/paused run：前端据此在刷新后仍显示「继续执行」按钮 */
  resumeRunId: string | null
  resumeInputSupported?: false
  authorEnded?: AgentRun['authorEnded']
  outcome?: AgentRun['outcome']
  todoSnapshot?: AgentTodoSnapshot | null
  pagination: { hasMore: boolean; earliestRunStartedAt: string | null }
  /** 分支溯源：非空时前端在复制过来的对话下方渲染「从聊天中继续」分隔线 */
  fork: { forkedFromSessionId: string; forkedFromMessageId: string | null; forkedAt: string | null } | null
} & AgentHistoryNextPrompt> {
  const session = await prisma.agentSession.findFirst({
    where: { id: sessionId, userId },
    select: { id: true, updatedAt: true, forkedFromSessionId: true, forkedFromMessageId: true, forkedAt: true },
  })

  if (!session) {
    throw new DataAccessError(404, 'NOT_FOUND', '会话不存在或无权访问。')
  }

  const fork = session.forkedFromSessionId
    ? {
        forkedFromSessionId: session.forkedFromSessionId,
        forkedFromMessageId: session.forkedFromMessageId,
        forkedAt: session.forkedAt?.toISOString() ?? null,
      }
    : null

  const runLimit = options.runLimit ?? null
  if (runLimit != null) {
    // 分页模式：先取 run 轮次窗口（多取 1 个判断 hasMore），再取窗口内全部消息；
    // 按 run 整轮返回，天然不会把某轮截成两半
    const runs = await prisma.agentRun.findMany({
      where: {
        sessionId,
        ...MAIN_RUN_FILTER,
        ...(options.beforeRunStartedAt ? { createdAt: { lt: new Date(options.beforeRunStartedAt) } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: runLimit + 1,
      select: { id: true, engine: true, status: true, createdAt: true, updatedAt: true, taskRootId: true, runtimeProtocolVersion: true },
    })
    const hasMore = runs.length > runLimit
    // Capture the queue's revision before reading messages. An edit during hydration must still trigger reconciliation.
    const latestLoop = runs.find(run => run.engine === 'loop')
    const historyHead = !options.beforeRunStartedAt && (latestLoop || !hasMore) ? sessionHistoryHead(session.updatedAt, latestLoop) : undefined
    const pageRuns = runs.slice(0, runLimit)
    const historyComplete = await synchronizeDurableHistory(userId, pageRuns)
    const journalRun = !options.beforeRunStartedAt && pageRuns[0]?.runtimeProtocolVersion === 1 ? pageRuns[0] : null
    const journalThroughSeq = journalRun ? await activeRunLastSeq(journalRun.id) : undefined
    const pageRunIds = pageRuns.map((run) => run.id)
    const pageRootIds = pageRuns.flatMap(run => run.runtimeProtocolVersion === 1 && run.taskRootId ? [run.taskRootId] : [])
    const records = pageRunIds.length
      ? await prisma.agentMessage.findMany({
          // A resumed durable run shares the original task's message identities.
          // Keep that logical task whole even when its original run is outside
          // this page; otherwise a fresh reload can lose the prompt/tool cards.
          where: { sessionId, run: MAIN_RUN_FILTER, ...(pageRootIds.length ? { OR: [{ runId: { in: pageRunIds } }, { run: { taskRootId: { in: pageRootIds } } }] }
            : { runId: { in: pageRunIds } }) },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          include: { run: historyRunState },
        })
      : []

    const messageRunIds = records.map(record => record.runId)
    const [timings, serverNotices, visibleRecords] = await Promise.all([
      loadMessageTimings(userId, sessionId, [...pageRunIds, ...messageRunIds]),
      loadServerRunNotices(userId, messageRunIds),
      projectLegacyQualityBodyChanges(userId, records),
    ])
    const pagedMessages: AgentUIMessage[] = []
    for (const record of visibleRecords) {
      const stripped = visibleHistoryParts(record.parts as unknown as AgentMessagePart[], record.run, serverNotices.has(record.id))
      pagedMessages.push({
        id: record.id,
        runId: record.runId,
        runTiming: timings.get(record.runId),
        ...historyGoalMetadata(record),
        ...historyClientRequest(record, userId),
        role: record.role === 'assistant' ? 'assistant' : 'user',
        parts: await normalizeLegacyViewedImageUrls(userId, stripped),
        createdAt: record.createdAt.toISOString(),
        completedAt: record.role === 'assistant' ? timings.get(record.runId)?.completedAt
          ?? (record.run.status === 'completed' ? record.run.finishedAt?.toISOString() ?? null : null) : null,
      })
    }

    if (hasMore) await restoreBoundaryModel(userId, sessionId, pagedMessages)
    await Promise.all([projectMemoryRetryTargets(userId, pagedMessages), projectInkSenders(prisma, userId, sessionId, pagedMessages),
      projectContextLabels(prisma, userId, sessionId, records, pagedMessages)])
    const [runState, todoSnapshot] = await Promise.all([
      getSessionRunState(sessionId, !options.beforeRunStartedAt),
      readHistoryTodoSnapshot(userId, sessionId),
    ])
    return {
      messages: pagedMessages,
      ...(historyHead && { historyHead }),
      ...(!historyComplete && { historySyncPending: true as const }),
      ...runState,
      ...(runState.observerIndependent && journalRun?.id === runState.activeRunId ? { activeRunHistoryThroughSeq: journalThroughSeq } : {}),
      todoSnapshot,
      pagination: {
        hasMore,
        earliestRunStartedAt: pageRuns.length ? pageRuns[pageRuns.length - 1].createdAt.toISOString() : null,
      },
      fork,
    }
  }

  // 全量模式（删除/回退后的界面重拉等低频操作）：保留大窗口，避免已加载内容变少
  const durableRuns = await prisma.agentRun.findMany({ where: { sessionId, ...MAIN_RUN_FILTER, runtimeProtocolVersion: 1, taskRootId: { not: null } },
    orderBy: { createdAt: 'desc' }, distinct: ['taskRootId'], take: 2000,
    select: { id: true, runtimeProtocolVersion: true, taskRootId: true } })
  const historyComplete = await synchronizeDurableHistory(userId, durableRuns)
  const newestRecords = await prisma.agentMessage.findMany({
    where: { sessionId, run: MAIN_RUN_FILTER },
    // 必须先取最新窗口再恢复为时间正序。旧实现按 asc + take 会永久截掉
    // 长会话末尾的工具操作与最终总结，刷新后看起来就像“上一轮消失”。
    // 窗口提到 2000：多章长会话（每轮几十个工具消息）轻松超过 500，
    // 截掉的会是最早几轮（开场/前几章的总结与操作），刷新后像“前面的内容丢了”。
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 2000,
    include: { run: historyRunState },
  })
  const records = newestRecords.reverse()

  // 轮次完整性：窗口边界若切在同一轮 run 中间，把该轮更早的消息补齐。
  // 否则最老一轮只剩后半截（如只剩总结没有操作），看起来像内容丢失。
  const boundary = records[0]
  if (boundary?.runId) {
    const runEarliest = await prisma.agentMessage.findFirst({
      where: { sessionId, runId: boundary.runId, run: MAIN_RUN_FILTER },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    })
    if (runEarliest && runEarliest.id !== boundary.id) {
      const remainder = await prisma.agentMessage.findMany({
        where: { sessionId, runId: boundary.runId, run: MAIN_RUN_FILTER },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: { run: historyRunState },
      })
      const known = new Set(records.map((record) => record.id))
      records.unshift(...remainder.filter((record) => !known.has(record.id)))
    }
  }

  const timings = await loadMessageTimings(userId, sessionId, records.map(record => record.runId))
  const serverNotices = await loadServerRunNotices(userId, records.map(record => record.runId))
  const messages: AgentUIMessage[] = []
  for (const record of await projectLegacyQualityBodyChanges(userId, records)) {
    const stripped = visibleHistoryParts(record.parts as unknown as AgentMessagePart[], record.run, serverNotices.has(record.id))
    messages.push({
      id: record.id,
      runId: record.runId,
      runTiming: timings.get(record.runId),
      ...historyGoalMetadata(record),
      ...historyClientRequest(record, userId),
      role: record.role === 'assistant' ? 'assistant' : 'user',
      parts: await normalizeLegacyViewedImageUrls(userId, stripped),
      createdAt: record.createdAt.toISOString(),
      completedAt: record.role === 'assistant' ? timings.get(record.runId)?.completedAt
        ?? (record.run.status === 'completed' ? record.run.finishedAt?.toISOString() ?? null : null) : null,
    })
  }

  if (records.length >= 2000) await restoreBoundaryModel(userId, sessionId, messages)
  await Promise.all([projectMemoryRetryTargets(userId, messages), projectInkSenders(prisma, userId, sessionId, messages),
      projectContextLabels(prisma, userId, sessionId, records, messages)])
  return {
    messages,
    ...(!historyComplete && { historySyncPending: true as const }),
    ...await getSessionRunState(sessionId, true),
    todoSnapshot: await readHistoryTodoSnapshot(userId, sessionId),
    pagination: { hasMore: false, earliestRunStartedAt: null },
    fork,
  }
}

async function findOwnedSessionMessage(userId: string, sessionId: string, messageId: string) {
  const session = await prisma.agentSession.findFirst({
    where: { id: sessionId, userId },
    select: { id: true, novelId: true },
  })

  if (!session) {
    throw new DataAccessError(404, 'NOT_FOUND', '会话不存在或无权访问。')
  }

  const message = await prisma.agentMessage.findFirst({
    where: { id: messageId, sessionId, run: MAIN_RUN_FILTER },
  })

  if (!message) {
    throw new DataAccessError(404, 'NOT_FOUND', '消息不存在或已被删除。')
  }

  if (hasActiveRunInSession(sessionId) || (await getSessionRunState(sessionId)).activeRunId) {
    throw new DataAccessError(409, 'RUN_IN_PROGRESS', '当前会话有任务正在执行，请先停止后再操作。')
  }

  return { session, message }
}

/** 删除选中的对话，并清除同一请求各次重试的错误提示。 */
export async function deleteLoopSessionMessage(
  userId: string,
  sessionId: string,
  messageId: string,
): Promise<{ deleted: true; runId: string; dismissedRunIds: string[] }> {
  const { message } = await findOwnedSessionMessage(userId, sessionId, messageId)

  const dismissedRunIds = await prisma.$transaction(async (tx) => {
    // Deletion and retry cannot both admit work for the same source request.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-admission:${userId}`}, 0))::text`
    const scope = { sessionId, userId, ...MAIN_RUN_FILTER }
    if (await tx.agentRun.count({ where: { ...scope, status: { in: ['queued', 'running', 'awaiting_approval'] } } })) {
      throw new DataAccessError(409, 'RUN_IN_PROGRESS', '当前会话有任务正在执行，请先停止后再操作。')
    }
    const source = await tx.agentRun.findFirst({ where: { ...scope, id: message.runId }, select: { id: true, taskRootId: true } })
    if (!source) throw new DataAccessError(404, 'NOT_FOUND', '消息不存在或已被删除。')
    const related = source.taskRootId ? await retryTurnRunIds(tx, source.taskRootId, source.id) : [source.id]
    await prepareChildGrantDeletion(tx, userId, [source.id])
    await tx.projectMemoryEntry.deleteMany({ where: { runId: source.id } })
    await tx.agentArtifact.deleteMany({ where: { runId: source.id } })
    await tx.agentRun.deleteMany({ where: { ...scope, id: source.id } })
    await tx.agentSession.update({ where: { id: sessionId }, data: { updatedAt: new Date() } })
    return related
  })

  return { deleted: true, runId: message.runId, dismissedRunIds }
}

type CollectedRollback =
  | { kind: 'snapshot'; snapshot: AgentRollbackSnapshot }
  | { kind: 'created_chapter'; chapterId: string }

/** 从一批消息中按时间正序收集可回滚动作（快照 + 新建章节） */
function collectRollbackActions(records: Array<{ parts: unknown }>): CollectedRollback[] {
  const actions: CollectedRollback[] = []

  for (const record of records) {
    const parts = record.parts as AgentMessagePart[]
    if (!Array.isArray(parts)) {
      continue
    }
    for (const part of parts) {
      if (part.type !== 'tool-call' || part.status !== 'success') {
        continue
      }
      if (part.toolName === 'chapter_create' && part.display?.kind === 'chapterRef') {
        actions.push({ kind: 'created_chapter', chapterId: part.display.chapterId })
        continue
      }
      if (part.snapshot) {
        actions.push({ kind: 'snapshot', snapshot: part.snapshot })
      }
    }
  }

  return actions
}

type RollbackChapterRow = {
  id: string
  title: string
  publishedTitle: string | null
  status: string
  publishedRevision: number | null
}

type RollbackClassification = {
  missingIds: string[]
  removedRefs: AgentRollbackChapterRef[]
  restoredRefs: AgentRollbackChapterRef[]
  protectedRefs: AgentRollbackChapterRef[]
  novelFields: string[]
}

/** 已发布章节的创作稿不允许被回退破坏：新建章节的删除、正文/标题的快照还原一律跳过。
 * 否则章节行会被物理删除（读者端断链消失），或正文被还原成空快照（创作区被清空）。 */
function isPublishedChapterRow(row: Pick<RollbackChapterRow, 'status' | 'publishedRevision'>): boolean {
  return row.status === 'published' || row.publishedRevision != null
}

/** 分类回退动作的目标：不存在的目标保持原 409 语义；已发布章节进保护清单；其余按删除/还原归类 */
async function classifyRollbackActions(
  db: Prisma.TransactionClient,
  userId: string,
  novelId: string,
  actions: CollectedRollback[],
): Promise<RollbackClassification> {
  const chapterIds = [...new Set(actions.flatMap(action => action.kind === 'created_chapter'
    ? [action.chapterId] : action.snapshot.target === 'chapter' ? [action.snapshot.targetId] : []))]
  const rows: RollbackChapterRow[] = chapterIds.length
    ? await db.chapter.findMany({
        where: { id: { in: chapterIds }, authorId: userId, ...activeChapterScope(novelId) },
        select: { id: true, title: true, publishedTitle: true, status: true, publishedRevision: true },
      })
    : []
  const byId = new Map(rows.map(row => [row.id, row] as const))
  const toRef = (row: RollbackChapterRow): AgentRollbackChapterRef => ({ chapterId: row.id, title: row.publishedTitle ?? row.title })

  const classification: RollbackClassification = { missingIds: [], removedRefs: [], restoredRefs: [], protectedRefs: [], novelFields: [] }
  const protectedIds = new Set<string>()
  const removedIds = new Set<string>()
  const restoredIds = new Set<string>()

  for (const action of actions) {
    if (action.kind === 'snapshot' && action.snapshot.target === 'novel') {
      if (!classification.novelFields.includes(action.snapshot.field)) {
        classification.novelFields.push(action.snapshot.field)
      }
      continue
    }

    const chapterId = action.kind === 'created_chapter' ? action.chapterId : action.snapshot.targetId
    const row = byId.get(chapterId)
    if (!row) {
      if (!classification.missingIds.includes(chapterId)) {
        classification.missingIds.push(chapterId)
      }
      continue
    }

    if (isPublishedChapterRow(row)) {
      if (!protectedIds.has(chapterId)) {
        protectedIds.add(chapterId)
        classification.protectedRefs.push(toRef(row))
      }
    } else if (action.kind === 'created_chapter') {
      if (!removedIds.has(chapterId)) {
        removedIds.add(chapterId)
        classification.removedRefs.push(toRef(row))
      }
    } else if (!restoredIds.has(chapterId)) {
      restoredIds.add(chapterId)
      classification.restoredRefs.push(toRef(row))
    }
  }

  return classification
}

/** 回退执行与影响预览共用的目标解析：校验会话归属与活跃 run，返回待回退的 run 与动作清单 */
async function resolveRollbackScope(
  userId: string,
  sessionId: string,
  messageId: string,
): Promise<{ session: { id: string; novelId: string }; runIds: string[]; actions: CollectedRollback[] }> {
  const { session, message } = await findOwnedSessionMessage(userId, sessionId, messageId)

  const targetRun = await prisma.agentRun.findUnique({
    where: { id: message.runId },
    select: { id: true, createdAt: true },
  })

  if (!targetRun) {
    throw new DataAccessError(404, 'NOT_FOUND', '对应的任务记录不存在。')
  }

  const runs = await prisma.agentRun.findMany({
    where: { sessionId, createdAt: { gte: targetRun.createdAt } },
    select: { id: true },
  })
  const runIds = runs.map((run) => run.id)

  const records = await prisma.agentMessage.findMany({
    where: { runId: { in: runIds } },
    orderBy: { createdAt: 'asc' },
    select: { parts: true },
  })

  // 后发生的先恢复：同一字段多次写入时最终回到最早的 previousValue
  const actions = collectRollbackActions(records).reverse()
  return { session, runIds, actions }
}

/**
 * 回退到某轮对话之前：逆序重放该轮及之后所有写操作的快照（新建章节直接删除），
 * 然后删除这些 run（级联清理消息/事件/记忆/产物）。
 * 已发布章节受保护：新建删除与正文/标题快照还原一律跳过，只保留现状。
 */
export async function rollbackLoopSessionFromMessage(
  userId: string,
  sessionId: string,
  messageId: string,
): Promise<AgentRollbackResult> {
  const { session, runIds, actions } = await resolveRollbackScope(userId, sessionId, messageId)

  const result = await prisma.$transaction(async (tx) => {
    await lockNovelActiveScope(tx, session.novelId)
    for (const runId of runIds) await assertAgentManuscriptCurrent(tx, { userId, novelId: session.novelId, runId })
    await prepareChildGrantDeletion(tx, userId, runIds)
    // Validate the entire rollback before deleting history or touching content.
    // Old run snapshots are not authority to modify import-retained chapters.
    // 已发布章节进入保护清单：读者端不能因回退断链，创作区正文也不能被回退清空。
    const classification = await classifyRollbackActions(tx, userId, session.novelId, actions)
    if (classification.missingIds.length) throw new DataAccessError(409, 'CHAPTER_REVISION_CONFLICT', '回滚目标已归档或不存在，未修改正文或任务历史。')
    const protectedIds = new Set(classification.protectedRefs.map((reference) => reference.chapterId))
    for (const action of actions) {
      if (action.kind === 'created_chapter') {
        if (protectedIds.has(action.chapterId)) {
          continue
        }
        const deleted = await tx.chapter.deleteMany({ where: { id: action.chapterId, authorId: userId, ...activeChapterScope(session.novelId) } })
        assertActiveWriteCount(deleted.count, 'chapter')
        continue
      }

      const { snapshot } = action
      if (snapshot.target === 'chapter') {
        if (protectedIds.has(snapshot.targetId)) {
          continue
        }
        const exists = await tx.chapter.findFirst({
          where: { id: snapshot.targetId, authorId: userId, ...activeChapterScope(session.novelId) },
          select: { id: true, revision: true },
        })
        if (!exists) {
          continue
        }
        if (snapshot.field === 'content') {
          const content = snapshot.previousValue ?? ''
          await updateActiveChapter(tx, { id: snapshot.targetId, novelId: session.novelId, authorId: userId, revision: exists.revision },
            { content, wordCount: content.length, revision: { increment: 1 } })
        } else if (snapshot.field === 'title') {
          await updateActiveChapter(tx, { id: snapshot.targetId, novelId: session.novelId, authorId: userId, revision: exists.revision },
            { title: snapshot.previousValue ?? '', revision: { increment: 1 } })
        }
        continue
      }

      // novel 字段快照：白名单内逐字段恢复，status 需要枚举合法才写回
      if (snapshot.field === 'title' && snapshot.previousValue !== null) {
        await tx.novel.update({ where: { id: session.novelId }, data: { title: snapshot.previousValue } })
      } else if (snapshot.field === 'summary') {
        await tx.novel.update({ where: { id: session.novelId }, data: { summary: snapshot.previousValue ?? '' } })
      } else if (snapshot.field === 'coverPrompt') {
        await tx.novel.update({ where: { id: session.novelId }, data: { coverPrompt: snapshot.previousValue } })
      } else if (snapshot.field === 'coverAssetId') {
        await tx.novel.update({ where: { id: session.novelId }, data: { coverAssetId: snapshot.previousValue } })
      } else if (
        snapshot.field === 'status' &&
        (snapshot.previousValue === 'draft' ||
          snapshot.previousValue === 'published' ||
          snapshot.previousValue === 'completed' ||
          snapshot.previousValue === 'archived')
      ) {
        await tx.novel.update({
          where: { id: session.novelId },
          data: { status: snapshot.previousValue },
        })
      }
    }

    // Reuse the two-phase chapter AND volume ordering algorithm; retained rows
    // neither consume active positions nor contribute to creative statistics.
    await normalizeNovelStructure(tx, session.novelId)
    await recalculateNovelStats(tx, session.novelId)

    await tx.projectMemoryEntry.deleteMany({ where: { runId: { in: runIds } } })
    await tx.agentArtifact.deleteMany({ where: { runId: { in: runIds } } })
    await tx.agentRun.deleteMany({ where: { id: { in: runIds } } })
    await tx.agentSession.update({ where: { id: sessionId }, data: { updatedAt: new Date() } })

    return { protectedChapters: classification.protectedRefs }
  })

  return { rolledBack: true, removedRunCount: runIds.length, protectedChapters: result.protectedChapters }
}

/** 回退影响预览（只读）：确认弹窗前展示将删除/还原/保留的内容，不写任何数据；
 * 与服务端执行共享同一分类逻辑，预览与回退结果保持一致 */
export async function previewLoopSessionRollback(
  userId: string,
  sessionId: string,
  messageId: string,
): Promise<AgentRollbackImpactPreview> {
  const { session, runIds, actions } = await resolveRollbackScope(userId, sessionId, messageId)

  const classification = await classifyRollbackActions(prisma, userId, session.novelId, actions)
  if (classification.missingIds.length) throw new DataAccessError(409, 'CHAPTER_REVISION_CONFLICT', '回滚目标已归档或不存在，未修改正文或任务历史。')

  const [removedMemoryCount, removedArtifactCount] = await Promise.all([
    prisma.projectMemoryEntry.count({ where: { runId: { in: runIds } } }),
    prisma.agentArtifact.count({ where: { runId: { in: runIds } } }),
  ])

  return {
    removedChapters: classification.removedRefs,
    restoredChapters: classification.restoredRefs,
    protectedChapters: classification.protectedRefs,
    novelFields: classification.novelFields,
    removedRunCount: runIds.length,
    removedMemoryCount,
    removedArtifactCount,
  }
}
