import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentOperation } from '@prisma/client'
import { z } from 'zod'
import { MODEL_RECEIPT_PENDING_MESSAGE, PROVIDER_SERVICE_UNAVAILABLE_MESSAGE } from '../../../shared/agent-interruption.js'
import { databaseNow, runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { canSeparateFailedUsage, hasAuthorRetry, confirmRejectedModelRoute, readProviderFailureReceipt, readRejectedRoute } from './runtime-model-failover.js'
import { readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'
import { isExplicitlyZeroProviderUsage } from './model-route-rejection-evidence.js'

type Execution = Awaited<ReturnType<typeof readExecutionStateInTransaction>>
// Absolute offsets include time spent persisting and dispatching prior attempts.
const retryOffsets = [2000, 6000, 14000, 26000, 41000]
const windowMs = 45_000
const recoveryEvent = z.object({ attemptId: z.string(), httpStatus: z.number().int(), started: z.number().int().safe(),
  historyHash: z.string().length(64), epoch: z.string() }).strict()

// Plan only from a live main-model failure. Historical failures, children and
// Lite's existing route sweep must never start a second automatic retry loop.
export async function planModelRecovery(tx: RuntimeTx, lease: RunLeaseToken, state: Execution,
  operation: AgentOperation, retryAfterMs: number) {
  const { frame, configuration } = state
  if (lease.parent || configuration.model.tier === 'lite' || !configuration.model.tokenPrice
    || frame.state.phase !== 'awaiting_operation' || frame.state.pendingOperationId !== operation.id
    || operation.status !== 'failed') return null
  const failure = await readProviderFailureReceipt(tx, lease.taskRootId, operation.id)
  if (!failure || failure.runId !== lease.runId || failure.rejection.code
    || ![500, 502, 503, 504].includes(failure.rejection.httpStatus)) return null
  const historyHash = runtimeJson(frame.state.messages).hash
  const previous = await tx.agentExecutionOutbox.findMany({ where: { taskRootId: lease.taskRootId, runId: lease.runId,
    type: 'model.transient.retried', payload: { path: ['historyHash'], equals: historyHash } },
    orderBy: { sequence: 'asc' }, take: retryOffsets.length, select: { payload: true } })
  const httpStatus = failure.rejection.httpStatus
  const exhausted = { exhaustedRoutes: frame, httpStatus }
  if (httpStatus !== 503 && !isExplicitlyZeroProviderUsage(failure.usageReceipt)) return null
  if (previous.length >= retryOffsets.length) return exhausted
  const now = (await databaseNow(tx)).getTime()
  const started = previous.length ? recoveryEvent.parse(previous[0].payload).started : now
  const waitMs = Math.max(1000, started + retryOffsets[previous.length] - now, retryAfterMs)
  if (!Number.isSafeInteger(started) || started > now || now + waitMs > started + windowMs) return exhausted
  const usage = failure.usageReceipt
  if (usage && !isExplicitlyZeroProviderUsage(usage) && (usage.source === 'reported'
    || usage.promptTokens || usage.completionTokens || usage.cacheHitTokens || usage.cacheMissTokens)) return null
  return { recovery: { ...exhausted, started, waitMs, historyHash, attemptId: failure.id,
    configurationHash: state.head.configurationHash, operationId: operation.id, awaitingUsage: !isExplicitlyZeroProviderUsage(usage),
    checkAgain: !isExplicitlyZeroProviderUsage(usage) && now + waitMs + 4000 <= started + windowMs } }
}

type Recovery = Extract<Awaited<ReturnType<typeof planModelRecovery>>, { recovery: unknown }>['recovery']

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
      if (frame.revision !== plan.exhaustedRoutes.revision || frame.snapshotHash !== plan.exhaustedRoutes.snapshotHash
        || state.head.configurationHash !== plan.configurationHash || frame.state.pendingOperationId !== plan.operationId
        || (await databaseNow(tx)).getTime() > plan.started + windowMs) return null
      const operation = await tx.agentOperation.findUniqueOrThrow({ where: { id: plan.operationId } })
      const rejected = await readRejectedRoute(tx, state, operation)
      if (!rejected) return 'pending'
      const { attempt, httpStatus } = rejected
      if (attempt.id !== plan.attemptId || attempt.runId !== lease.runId || httpStatus !== plan.httpStatus
        || attempt.ownerEpoch !== lease.epoch || !isExplicitlyZeroProviderUsage(attempt.usageReceipt)) return null
      const goalUsage = await tx.agentGoalUsage.findUnique({ where: { sourceKey: `durable:${attempt.id}` } })
      if (goalUsage && (goalUsage.runId !== lease.runId || goalUsage.status !== 'rejected'
        || goalUsage.inputTokens || goalUsage.outputTokens || goalUsage.creditsMicros)) return 'pending'
      signal.throwIfAborted()
      await confirmRejectedModelRoute(tx, lease.taskRootId, rejected)
      const refreshed = await saveExecutionStateInTransaction(tx, lease, { expectedRevision: frame.revision,
        expectedHash: frame.snapshotHash, snapshot: { ...frame.state, phase: 'idle', pendingOperationId: null } })
      await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), type: 'model.transient.retried',
        taskRootId: lease.taskRootId, runId: lease.runId, operationId: operation.id,
        eventKey: `model-transient-retry:${lease.taskRootId}:exec:${frame.state.nextOperationSequence}`, payload: { attemptId: attempt.id, httpStatus,
          started: plan.started, epoch: String(lease.epoch), historyHash: plan.historyHash } } })
      signal.throwIfAborted()
      return refreshed
    })
    if (result !== 'pending') return result
  }
  return null
}

export async function readModelRecoverySource(tx: RuntimeTx, lease: RunLeaseToken, operationKey: string) {
  const source = await tx.agentExecutionOutbox.findUnique({
    where: { eventKey: `model-transient-retry:${lease.taskRootId}:${operationKey}` },
  })
  return source?.runId === lease.runId ? source : null
}

// A device can disconnect between returning "progress" and presenting its
// next model effect. The dispatch transaction, not the wake-up timer, is the
// last authority to spend. Recheck the whole rejection chain for corrections.
export async function assertModelRecoveryDispatch(tx: RuntimeTx, lease: RunLeaseToken, operationKey: string) {
  // A second pause can create a new run before the replacement dispatches.
  // Follow the root until a real main-model dispatch consumes that authorization.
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
  const source = await readModelRecoverySource(tx, lease, operationKey)
  if (!source) return
  const plan = recoveryEvent.parse(source.payload)
  if (source.taskRootId !== lease.taskRootId || source.type !== 'model.transient.retried' || !source.operationId) {
    return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试回执不一致。')
  }
  const chain = await tx.agentExecutionOutbox.findMany({ where: { taskRootId: lease.taskRootId, runId: lease.runId,
    type: source.type, payload: { path: ['historyHash'], equals: plan.historyHash } }, orderBy: { sequence: 'asc' } })
  if (chain.at(-1)?.id !== source.id || chain.length > retryOffsets.length) return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试顺序不一致。')
  for (const item of chain) {
    const link = recoveryEvent.parse(item.payload)
    const failure = item.operationId && await readProviderFailureReceipt(tx, lease.taskRootId, item.operationId, item.sequence)
    if (!failure || failure.id !== link.attemptId || failure.runId !== lease.runId || link.started !== plan.started
      || failure.rejection.code || failure.rejection.httpStatus !== link.httpStatus
      || !isExplicitlyZeroProviderUsage(failure.usageReceipt)) {
      return runtimeError('MODEL_RECEIPT_PENDING', MODEL_RECEIPT_PENDING_MESSAGE)
    }
  }
  const now = (await databaseNow(tx)).getTime()
  if (plan.epoch !== String(lease.epoch) || now < plan.started || now > plan.started + windowMs) {
    return runtimeError('MODEL_AUTO_RETRY_EXPIRED', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
  }
}
