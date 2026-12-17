import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentExecutionOutbox, AgentOperation } from '@prisma/client'
import { z } from 'zod'
import { MODEL_RECEIPT_PENDING_MESSAGE, PROVIDER_SERVICE_UNAVAILABLE_MESSAGE } from '../../../shared/agent-interruption.js'
import { databaseNow, runtimeError, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { canSeparateFailedUsage, hasAuthorRetry, confirmRejectedModelRoute, PRE_DISPATCH_FAILURE, readProviderFailureReceipt,
  readRejectedRoute, readRetryableUnsentModel, readUnsentModelReceipt } from './runtime-model-failover.js'
import { recoveryHistory } from './runtime-interrupted-turn.js'
import { appendModelRetryFrameInTransaction, readExecutionStateInTransaction } from './runtime-state.js'
import { isExplicitlyZeroProviderUsage } from './model-route-rejection-evidence.js'

type Execution = Awaited<ReturnType<typeof readExecutionStateInTransaction>>
// Absolute offsets include time spent persisting and dispatching prior attempts.
const retryOffsets = [2000, 6000, 14000, 26000, 41000]
const windowMs = 45_000
const recoveryEvidence = z.object({ attemptId: z.string(), started: z.number().int().safe(),
  historyHash: z.string().length(64), epoch: z.string() })
const recoveryEvent = z.union([
  recoveryEvidence.extend({ httpStatus: z.number().int() }).strict(),
  recoveryEvidence.extend({ code: z.literal(PRE_DISPATCH_FAILURE) }).strict(),
])
type Failure = { httpStatus: number } | { code: typeof PRE_DISPATCH_FAILURE }
type Recovery = {
  frame: Execution['frame']; failure: Failure; started: number; waitMs: number; historyHash: string; attemptId: string
  configurationHash: string; operationId: string; awaitingUsage: boolean; checkAgain: boolean
}
type RecoveryDecision = Pick<Recovery, 'frame' | 'failure'> & { recovery?: Recovery }

// Confirmed HTTP failures and provably unsent requests share the same clock
// and slots. Only the original owner may automatically recover an unsent request.
export async function planModelRecovery(tx: RuntimeTx, lease: RunLeaseToken, state: Execution,
  operation: AgentOperation, retryAfterMs: number): Promise<RecoveryDecision | null> {
  const { frame, configuration } = state
  // Legacy frames without a bound price retain the original error and
  // reconciliation path. Only an explicit retry can recover their operation price.
  if (lease.parent || !configuration.model.tokenPrice || frame.state.phase !== 'awaiting_operation' || frame.state.pendingOperationId !== operation.id) return null
  let failure: Failure
  let attemptId: string
  let awaitingUsage = false
  if (operation.status === 'cancelled') {
    const unsent = await readRetryableUnsentModel(tx, state, operation)
    if (unsent?.code !== PRE_DISPATCH_FAILURE) return null
    failure = { code: unsent.code }
    attemptId = unsent.attempt.id
    if (unsent.attempt.runId !== lease.runId || unsent.attempt.ownerEpoch !== lease.epoch) {
      return { frame, failure }
    }
  } else {
    // Lite retains its existing route sweep for dispatched HTTP rejections.
    if (operation.status !== 'failed' || configuration.model.tier === 'lite') return null
    const rejected = await readProviderFailureReceipt(tx, lease.taskRootId, operation.id)
    if (!rejected || rejected.runId !== lease.runId || rejected.rejection.code
      || ![408, 429, 500, 502, 503, 504].includes(rejected.rejection.httpStatus)) return null
    // Only a provider-specified short cooldown fits this automatic window.
    // Without Retry-After the ordinary rate-limit cooldown exceeds 45s.
    if (rejected.rejection.httpStatus === 429 && !(retryAfterMs > 0 && retryAfterMs <= windowMs)) return null
    const { usageReceipt: usage } = rejected
    failure = { httpStatus: rejected.rejection.httpStatus }
    attemptId = rejected.id
    awaitingUsage = !isExplicitlyZeroProviderUsage(usage)
    // A late zero receipt can also settle other explicit 5xx rejections.
    // Recheck under the lease below. No receipt alone ever permits a resend.
    if (awaitingUsage && (failure.httpStatus < 500 || usage && (usage.source === 'reported'
      || usage.promptTokens || usage.completionTokens || usage.cacheHitTokens || usage.cacheMissTokens))) return null
  }
  const historyHash = recoveryHistory(frame.state.messages)
  const previous = await tx.agentExecutionOutbox.findMany({ where: { taskRootId: lease.taskRootId, runId: lease.runId,
    type: { in: ['model.transient.retried', 'model.stream_retry'] }, payload: { path: ['historyHash'], equals: historyHash } },
    orderBy: { sequence: 'asc' }, take: retryOffsets.length, select: { payload: true } })
  const exhausted = { frame, failure }
  if (previous.length >= retryOffsets.length) return exhausted
  const now = (await databaseNow(tx)).getTime()
  const started = previous.length ? z.object({ started: z.number().int().safe() }).parse(previous[0].payload).started : now
  const waitMs = Math.max(1000, started + retryOffsets[previous.length] - now, retryAfterMs)
  if (!Number.isSafeInteger(started) || started > now || now + waitMs > started + windowMs) return exhausted
  return { ...exhausted, recovery: { ...exhausted, started, waitMs, historyHash, attemptId,
    configurationHash: state.head.configurationHash, operationId: operation.id, awaitingUsage,
    checkAgain: awaitingUsage && now + waitMs + 4000 <= started + windowMs } }
}

// Hold neither a database transaction nor a lock while waiting. Re-read the
// original receipt under the current owner fence before clearing the cursor.
export async function recoverTransientModel(lease: RunLeaseToken, signal: AbortSignal, plan: Recovery) {
  for (const ms of plan.checkAgain ? [plan.waitMs, 4000] : [plan.waitMs]) {
    signal.throwIfAborted()
    await delay(ms, undefined, { signal }).catch(error => { signal.throwIfAborted(); throw error })
    signal.throwIfAborted()
    if (plan.awaitingUsage) await (await import('./goal-budget.js')).syncGoalDurableUsage(plan.attemptId)
    signal.throwIfAborted()
    const result = await withRunLease(lease, async tx => {
      const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
      const { frame } = state
      if (frame.revision !== plan.frame.revision || frame.snapshotHash !== plan.frame.snapshotHash
        || state.head.configurationHash !== plan.configurationHash || frame.state.pendingOperationId !== plan.operationId
        || (await databaseNow(tx)).getTime() > plan.started + windowMs) return null
      const operation = await tx.agentOperation.findUniqueOrThrow({ where: { id: plan.operationId } })
      const { failure } = plan
      const rejected = 'httpStatus' in failure ? await readRejectedRoute(tx, state, operation) : null
      if ('httpStatus' in failure && !rejected) return 'pending'
      const unsent = 'code' in failure ? await readRetryableUnsentModel(tx, state, operation) : null
      if ('code' in failure && unsent?.code !== failure.code || 'httpStatus' in failure && rejected?.httpStatus !== failure.httpStatus) return null
      const attempt = rejected?.attempt ?? unsent?.attempt
      if (!attempt || attempt.id !== plan.attemptId || attempt.runId !== lease.runId || attempt.ownerEpoch !== lease.epoch) return null
      if (rejected) {
        if (!isExplicitlyZeroProviderUsage(rejected.attempt.usageReceipt)) return null
        const goalUsage = await tx.agentGoalUsage.findUnique({ where: { sourceKey: `durable:${attempt.id}` } })
        if (goalUsage && (goalUsage.runId !== lease.runId || goalUsage.status !== 'rejected'
          || goalUsage.inputTokens || goalUsage.outputTokens || goalUsage.creditsMicros)) return 'pending'
      }
      signal.throwIfAborted()
      if (rejected) await confirmRejectedModelRoute(tx, lease.taskRootId, rejected)
      const refreshed = await appendModelRetryFrameInTransaction(tx, lease, frame)
      await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), type: 'model.transient.retried',
        taskRootId: lease.taskRootId, runId: lease.runId, operationId: operation.id,
        eventKey: `model-transient-retry:${lease.taskRootId}:exec:${frame.state.nextOperationSequence}`, payload: { attemptId: attempt.id, ...failure,
          started: plan.started, epoch: String(lease.epoch), historyHash: plan.historyHash } } })
      signal.throwIfAborted()
      return refreshed
    })
    if (result !== 'pending') return result
  }
  return null
}

export async function readModelRecoverySource(tx: RuntimeTx, lease: Pick<RunLeaseToken, 'taskRootId' | 'runId'>, operationKey: string) {
  const source = await tx.agentExecutionOutbox.findUnique({
    where: { eventKey: `model-transient-retry:${lease.taskRootId}:${operationKey}` },
  })
  return source?.runId === lease.runId ? source : null
}

// An author can renew admission after a replacement was closed unsent. Its
// predecessor's HTTP usage can still be corrected before the new dispatch.
export async function carryModelRecoveryReceipts(tx: RuntimeTx, taskRootId: string, operationKey: string, resumedRunId: string) {
  // A device can pause between the retry decision and even preparing the
  // next operation. Its executor run can change again without a dispatch.
  const source = await tx.agentExecutionOutbox.findUnique({
    where: { eventKey: `model-transient-retry:${taskRootId}:${operationKey}` },
  })
  if (!source) return
  const hasHttp = await assertModelRecoveryReceipts(tx, source, taskRootId)
  if (!hasHttp) return
  await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId, runId: resumedRunId,
    operationId: source.operationId, type: 'model.transient.author_resumed', eventKey: `model-transient-resume:${resumedRunId}`,
    payload: { sourceId: source.id } } })
}

// A device can disconnect between returning "progress" and presenting its
// next model effect. The dispatch transaction, not the wake-up timer, is the
// last authority to spend. Recheck the whole rejection chain for corrections.
export async function assertModelRecoveryDispatch(tx: RuntimeTx, lease: RunLeaseToken, operationKey: string) {
  // A second pause can create a new run before the replacement dispatches.
  // Follow the root until a real main-model dispatch consumes that authorization.
  const stream = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'stream-retry:' + lease.taskRootId + ':' + operationKey } })
  if (stream && stream.runId === lease.runId) {
    const data = stream.payload as { started: number; epoch: string; attemptId: string; usageHash: string | null }
    const now = (await databaseNow(tx)).getTime()
    if (stream.type !== 'model.stream_retry' || stream.taskRootId !== lease.taskRootId || !Number.isSafeInteger(data.started)
      || data.epoch !== String(lease.epoch) || now < data.started || now >= data.started + windowMs)
      return runtimeError('MODEL_AUTO_RETRY_EXPIRED', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
    const source = await tx.agentProviderAttempt.findUnique({ where: { id: data.attemptId }, include: { usageReceipt: true } })
    if (!source || source.operationId !== stream.operationId || source.status !== 'unknown'
      || (source.usageReceipt?.observationHash ?? null) !== data.usageHash
      || (source.usageReceipt && source.usageReceipt.settlementStatus !== 'pending'))
      return runtimeError('MODEL_RECEIPT_PENDING', MODEL_RECEIPT_PENDING_MESSAGE)
  }
  const manual = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: lease.taskRootId,
    type: 'model.author_retried' }, orderBy: { sequence: 'desc' } })
  if (manual && !await tx.agentProviderAttempt.findFirst({ where: { dispatchedAt: { gte: manual.createdAt },
    operation: { taskRootId: lease.taskRootId, action: 'workspaceAgent', parentOperationId: null, NOT: { id: manual.operationId ?? '' } } }, select: { id: true } })) {
    const previous = manual.operationId && await readProviderFailureReceipt(tx, lease.taskRootId, manual.operationId, manual.sequence)
    if (!manual.operationId || !previous || !canSeparateFailedUsage(previous.usageReceipt, previous.rejection)
      || !await hasAuthorRetry(tx, lease.taskRootId, manual.operationId, previous)) {
      return runtimeError('MODEL_RECEIPT_PENDING', MODEL_RECEIPT_PENDING_MESSAGE)
    }
  }
  const continued = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: lease.taskRootId,
    type: 'model.transient.author_resumed' }, orderBy: { sequence: 'desc' } })
  if (continued && !await tx.agentProviderAttempt.findFirst({ where: { dispatchedAt: { gte: continued.createdAt },
    operation: { taskRootId: lease.taskRootId, action: 'workspaceAgent', parentOperationId: null } }, select: { id: true } })) {
    const { sourceId } = z.object({ sourceId: z.string() }).strict().parse(continued.payload)
    const carried = await tx.agentExecutionOutbox.findUnique({ where: { id: sourceId } })
    if (!carried || carried.sequence >= continued.sequence) return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试回执不一致。')
    await assertModelRecoveryReceipts(tx, carried, lease.taskRootId)
  }
  const source = await readModelRecoverySource(tx, lease, operationKey)
  if (!source) return
  const plan = recoveryEvent.parse(source.payload)
  await assertModelRecoveryReceipts(tx, source, lease.taskRootId)
  const now = (await databaseNow(tx)).getTime()
  if (plan.epoch !== String(lease.epoch) || now < plan.started || now > plan.started + windowMs) {
    return runtimeError('MODEL_AUTO_RETRY_EXPIRED', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
  }
}

async function assertModelRecoveryReceipts(tx: RuntimeTx, source: AgentExecutionOutbox, taskRootId: string) {
  if (source.taskRootId !== taskRootId || source.type !== 'model.transient.retried' || !source.operationId) {
    return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试回执不一致。')
  }
  const plan = recoveryEvent.parse(source.payload)
  const chain = await tx.agentExecutionOutbox.findMany({ where: { taskRootId, runId: source.runId,
    type: source.type, payload: { path: ['historyHash'], equals: plan.historyHash } }, orderBy: { sequence: 'asc' } })
  if (chain.at(-1)?.id !== source.id || chain.length > retryOffsets.length) return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试顺序不一致。')
  let hasHttp = false
  for (const item of chain) {
    const link = recoveryEvent.parse(item.payload)
    if (!item.operationId || link.started !== plan.started) return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试顺序不一致。')
    if ('code' in link) {
      const operation = await tx.agentOperation.findFirst({ where: { id: item.operationId, taskRootId } })
      const unsent = operation && await readUnsentModelReceipt(tx, operation, item.sequence)
      if (unsent && unsent.code === link.code && unsent.attempt.id === link.attemptId
        && unsent.attempt.runId === source.runId && String(unsent.attempt.ownerEpoch) === link.epoch) continue
    } else {
      hasHttp = true
      const failure = await readProviderFailureReceipt(tx, taskRootId, item.operationId, item.sequence)
      if (failure && failure.id === link.attemptId && failure.runId === source.runId
        && !failure.rejection.code && failure.rejection.httpStatus === link.httpStatus
        && isExplicitlyZeroProviderUsage(failure.usageReceipt)) continue
    }
    return runtimeError('MODEL_RECEIPT_PENDING', MODEL_RECEIPT_PENDING_MESSAGE)
  }
  return hasHttp
}
