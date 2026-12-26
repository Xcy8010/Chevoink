import { randomUUID } from 'node:crypto'
import { retryDelay, reportPersistentWait, waitForAgent, type AgentWait } from './runtime-wait.js'
import type { AgentExecutionOutbox, AgentOperation } from '@prisma/client'
import { z } from 'zod'
import { PROVIDER_SERVICE_UNAVAILABLE_MESSAGE } from '../../../shared/agent-interruption.js'
import { databaseNow, runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { advanceRejectedModelRoute, canSeparateFailedUsage, hasAuthorRetry, hasSeparateModelRetry, isTransientModelRejection, confirmRejectedModelRoute, retryableUnsent, readProviderFailureReceipt,
  readRejectedRoute, readRetryableUnsentModel, readUnsentModelReceipt } from './runtime-model-failover.js'
import { hasTurnContinuation, recoveryHistory } from './runtime-interrupted-turn.js'
import { appendModelRetryFrameInTransaction, readExecutionStateInTransaction } from './runtime-state.js'
import { isExplicitlyZeroProviderUsage } from './model-route-rejection-evidence.js'

type Execution = Awaited<ReturnType<typeof readExecutionStateInTransaction>>
const recoveryEvidence = z.object({ attemptId: z.string(), started: z.number().int().safe(),
  historyHash: z.string().length(64), epoch: z.string() })
const recoveryEvent = z.union([
  recoveryEvidence.extend({ httpStatus: z.number().int() }).strict(),
  recoveryEvidence.extend({ code: retryableUnsent }).strict(),
])
type Failure = { httpStatus: number } | { code: z.infer<typeof retryableUnsent> }
type Recovery = {
  frame: Execution['frame']; failure: Failure; started: number; waitMs: number; historyHash: string; attemptId: string
  configurationHash: string; operationId: string; awaitingUsage: boolean; reason: AgentWait | null; count: number; notBefore: number
  scheduledEpoch?: string
}
type RecoveryDecision = Pick<Recovery, 'frame' | 'failure'> & { recovery?: Recovery }

// Scheduling never releases a reservation or renews a task budget.
export async function planModelRecovery(tx: RuntimeTx, lease: RunLeaseToken, state: Execution,
  operation: AgentOperation, retryAfterMs: number | null): Promise<RecoveryDecision | null> {
  const { frame, configuration } = state
  // Legacy frames without a bound price retain the original error and
  // reconciliation path. Only an explicit retry can recover their operation price.
  if (!configuration.model.tokenPrice || frame.state.phase !== 'awaiting_operation' || frame.state.pendingOperationId !== operation.id) return null
  let failure: Failure
  let attemptId: string
  let awaitingUsage = false
  let scheduledEpoch: string | undefined
  let failureHash: string | undefined
  if (operation.status === 'cancelled') {
    const unsent = await readRetryableUnsentModel(tx, state, operation)
    const cause = retryableUnsent.safeParse(unsent?.code)
    if (!unsent || !cause.success) return null
    failure = { code: cause.data }
    attemptId = unsent.attempt.id
    if (unsent.attempt.runId !== lease.runId || unsent.attempt.ownerEpoch > lease.epoch
      || (lease.parent && unsent.attempt.ownerEpoch !== lease.epoch)) return { frame, failure }
    // A replacement worker for this very run can inherit a proven non-dispatch.
    scheduledEpoch = String(unsent.attempt.ownerEpoch)
  } else {
    if (operation.status !== 'failed') return null
    const rejected = await readProviderFailureReceipt(tx, lease.taskRootId, operation.id)
    if (!rejected || rejected.runId !== lease.runId || !isTransientModelRejection(rejected.rejection)) return null
    if (retryAfterMs !== null && (!Number.isSafeInteger(retryAfterMs) || retryAfterMs < 0)) return null
    const { usageReceipt: usage } = rejected
    failure = { httpStatus: rejected.rejection.httpStatus }
    attemptId = rejected.id
    failureHash = rejected.resultHash ?? undefined
    awaitingUsage = !isExplicitlyZeroProviderUsage(usage)
    // Null on a terminal HTTP rejection differs from a partial response or malformed usage.
    if (!canSeparateFailedUsage(usage, rejected.rejection)) return null
    // Parent and child budgets cannot separate a missing main-turn receipt.
    // Retain the original cursor until the child has verifiable usage.
    if (lease.parent && !usage) return { frame, failure }
  }
  const historyHash = recoveryHistory(frame.state.messages)
  const where = { taskRootId: lease.taskRootId, runId: lease.runId, type: { in: ['model.transient.retried', 'model.stream_retry'] },
    payload: { path: ['historyHash'], equals: historyHash } }
  const previous = await tx.agentExecutionOutbox.findMany({ where, orderBy: { sequence: 'asc' }, take: 6, select: { payload: true } })
  const now = (await databaseNow(tx)).getTime()
  const started = previous.length ? z.object({ started: z.number().int().safe() }).parse(previous[0].payload).started : now
  if (started > now) return null
  const count = previous.length < 6 ? previous.length : await tx.agentExecutionOutbox.count({ where })
  const key = 'model-wait:' + attemptId
  const limited = 'httpStatus' in failure && failure.httpStatus === 429
  let notBefore = now + (retryAfterMs ?? 0)
  let ready = now + retryDelay(count, retryAfterMs ?? (limited ? 6000 : 0))
  if (limited && !retryAfterMs) ready = Math.max(ready, now + 6000)
  if (retryAfterMs === null) {
    const saved = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: key } })
    if (!saved && failureHash) {
      const cooldown = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'model-cooldown:' + attemptId } })
      const data = z.object({ attemptId: z.literal(attemptId), resultHash: z.literal(failureHash),
        epoch: z.string().regex(/^\d+$/), notBefore: z.number().int().safe().nonnegative() }).strict().safeParse(cooldown?.payload)
      if (!data.success || cooldown?.operationId !== operation.id || cooldown.runId !== lease.runId
        || cooldown.taskRootId !== lease.taskRootId || cooldown.type !== 'model.cooldown.recorded') return null
      notBefore = data.data.notBefore
      ready = Math.max(ready, notBefore)
      scheduledEpoch = data.data.epoch
    } else {
      const data = z.object({ ready: z.number().int().safe(), notBefore: z.number().int().safe(),
        epoch: z.string().regex(/^\d+$/), historyHash: z.literal(historyHash), configurationHash: z.literal(state.head.configurationHash),
      }).safeParse(saved?.payload)
      if (!data.success || saved?.operationId !== operation.id || saved.runId !== lease.runId
        || saved.taskRootId !== lease.taskRootId || saved.type !== 'model.wait.scheduled') return null
      ;({ ready, notBefore } = data.data)
      scheduledEpoch = data.data.epoch
    }
  }
  if (!Number.isSafeInteger(ready)) return null
  const reason = limited ? 'model' : null
  return { frame, failure, recovery: { frame, failure, started, waitMs: Math.max(0, ready - now), historyHash, attemptId,
    configurationHash: state.head.configurationHash, operationId: operation.id, awaitingUsage, count, reason, notBefore, scheduledEpoch } }
}

export async function scheduleModelRecovery(tx: RuntimeTx, lease: RunLeaseToken, decision: RecoveryDecision) {
  const plan = decision.recovery
  if (!plan) return decision
  const now = (await databaseNow(tx)).getTime()
  const eventKey = 'model-wait:' + plan.attemptId
  await tx.agentExecutionOutbox.upsert({ where: { eventKey }, update: {}, create: {
    id: randomUUID(), eventKey, taskRootId: lease.taskRootId, runId: lease.runId, operationId: plan.operationId,
    type: 'model.wait.scheduled', payload: { historyHash: plan.historyHash, ready: now + plan.waitMs, notBefore: plan.notBefore,
      configurationHash: plan.configurationHash, epoch: String(lease.epoch) },
  } })
  return decision
}

// Hold neither a database transaction nor a lock while waiting. Re-read the
// original receipt under the current owner fence before clearing the cursor.
export async function recoverTransientModel(lease: RunLeaseToken, signal: AbortSignal, plan: Recovery) {
  if (plan.count === 9) await reportPersistentWait(lease, 'AGENT_RECOVERY_DELAYED')
  const steered = await waitForAgent(lease, signal, plan.waitMs, plan.reason)
  // New input bypasses our backoff, never an explicit provider cooldown.
  if (steered) {
    const remaining = await withRunLease(lease, async tx => plan.notBefore - (await databaseNow(tx)).getTime())
    if (remaining > 0) await waitForAgent(lease, signal, remaining, plan.reason, false)
  }
  for (;;) {
    signal.throwIfAborted()
    if (plan.awaitingUsage) await (await import('./goal-budget.js')).syncGoalDurableUsage(plan.attemptId)
    signal.throwIfAborted()
    const result = await withRunLease(lease, async tx => {
      const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
      const { frame } = state
      if (frame.revision !== plan.frame.revision || frame.snapshotHash !== plan.frame.snapshotHash
        || state.head.configurationHash !== plan.configurationHash || frame.state.pendingOperationId !== plan.operationId) return null
      const operation = await tx.agentOperation.findUniqueOrThrow({ where: { id: plan.operationId } })
      const { failure } = plan
      const rejected = 'httpStatus' in failure ? await readRejectedRoute(tx, state, operation, 'transient') : null
      if ('httpStatus' in failure && !rejected) return null
      const unsent = 'code' in failure ? await readRetryableUnsentModel(tx, state, operation) : null
      if ('code' in failure && unsent?.code !== failure.code || 'httpStatus' in failure && rejected?.httpStatus !== failure.httpStatus) return null
      const attempt = rejected?.attempt ?? unsent?.attempt
      if (!attempt || attempt.id !== plan.attemptId || attempt.runId !== lease.runId) return null
      if (attempt.ownerEpoch !== lease.epoch && !(attempt.ownerEpoch < lease.epoch
        && String(attempt.ownerEpoch) === plan.scheduledEpoch && !lease.parent)) return null
      if (rejected && !rejected.attempt.usageReceipt && !plan.awaitingUsage) return null
      if (rejected || unsent) {
        const goalUsage = await tx.agentGoalUsage.findUnique({ where: { sourceKey: `durable:${attempt.id}` } })
        if (goalUsage?.status === 'reserved' && goalUsage.runId === lease.runId) return 'sync'
        const separateGoalUsage = rejected && !rejected.attempt.usageReceipt && goalUsage?.status === 'unknown'
        if (goalUsage && (goalUsage.runId !== lease.runId || (goalUsage.status !== 'rejected' && !separateGoalUsage)
          || goalUsage.inputTokens || goalUsage.outputTokens || goalUsage.creditsMicros)) return 'pending'
      }
      signal.throwIfAborted()
      if (rejected && !rejected.attempt.usageReceipt) {
        const budget = await tx.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: lease.taskRootId }, select: { policy: true } })
        if (!z.object({ version: z.literal(3) }).safeParse(budget.policy).success) return null
        const { attempt } = rejected
        await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), type: 'model.transient.separated',
          taskRootId: lease.taskRootId, runId: lease.runId, operationId: operation.id,
          eventKey: `model-separate-retry:${attempt.id}`, payload: { attemptId: attempt.id, resultHash: attempt.resultHash! } } })
      } else if (rejected) await confirmRejectedModelRoute(tx, lease.taskRootId, rejected)
      // Give each line a retry before asking the original, frozen route pool.
      const changeProtocol = rejected && [400, 422].includes(rejected.httpStatus)
      if (changeProtocol) {
        const eventKey = responsesRecoveryKey(lease.taskRootId, plan.configurationHash)
        await tx.agentExecutionOutbox.upsert({ where: { eventKey }, update: {}, create: {
          id: randomUUID(), eventKey, type: 'model.responses.required', runId: lease.runId, taskRootId: lease.taskRootId,
          operationId: operation.id, payload: { attemptId: attempt.id, configurationHash: plan.configurationHash },
        } })
      }
      const route = rejected && !changeProtocol && state.configuration.model.tier === 'lite' && plan.count % 2 === 1
        ? await advanceRejectedModelRoute(tx, lease, state, operation, rejected) : null
      const refreshed = route?.refreshed ?? await appendModelRetryFrameInTransaction(tx, lease, frame)
      await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), type: 'model.transient.retried',
        taskRootId: lease.taskRootId, runId: lease.runId, operationId: operation.id,
        eventKey: `model-transient-retry:${lease.taskRootId}:exec:${frame.state.nextOperationSequence}`, payload: { attemptId: attempt.id, ...failure,
          started: plan.started, epoch: String(unsent ? attempt.ownerEpoch : lease.epoch), historyHash: plan.historyHash } } })
      signal.throwIfAborted()
      return refreshed
    })
    if (result === 'sync') {
      signal.throwIfAborted()
      await (await import('./goal-budget.js')).syncGoalDurableUsage(plan.attemptId)
    } else if (result !== 'pending') return result
    await waitForAgent(lease, signal, 5000, null, false)
  }
}

function responsesRecoveryKey(taskRootId: string, configurationHash: string) {
  return 'model-responses:' + taskRootId + ':' + configurationHash
}

export async function hasRecoveredResponsesProtocol(tx: RuntimeTx, taskRootId: string, configurationHash: string) {
  const source = await tx.agentExecutionOutbox.findUnique({
    where: { eventKey: responsesRecoveryKey(taskRootId, configurationHash) },
  })
  return source?.type === 'model.responses.required' && source.taskRootId === taskRootId
    && (source.payload as { configurationHash?: string } | null)?.configurationHash === configurationHash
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
async function bindRecoveryOwner(tx: RuntimeTx, lease: RunLeaseToken, source: AgentExecutionOutbox, epoch: string) {
  if (epoch === String(lease.epoch)) return
  if (lease.parent || !/^\d+$/.test(epoch) || BigInt(epoch) >= lease.epoch || source.runId !== lease.runId
    || source.taskRootId !== lease.taskRootId || !source.operationId) {
    return runtimeError('MODEL_AUTO_RETRY_EXPIRED', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
  }
  // markProviderDispatched already locks the run and checks the *new*
  // attempt owner. Adopt only this checked recovery source in that transaction.
  const eventKey = 'recovery-owner:' + source.id + ':' + lease.epoch
  await tx.agentExecutionOutbox.upsert({ where: { eventKey }, update: {}, create: {
    id: randomUUID(), eventKey, type: 'model.recovery.adopted', operationId: source.operationId,
    taskRootId: lease.taskRootId, runId: lease.runId, payload: { source: source.id, previous: epoch, epoch: String(lease.epoch) },
  } })
}

export async function assertModelRecoveryDispatch(tx: RuntimeTx, lease: RunLeaseToken, operationKey: string) {
  // A second pause can create a new run before the replacement dispatches.
  // Follow the root until a real main-model dispatch consumes that authorization.
  const stream = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'stream-retry:' + lease.taskRootId + ':' + operationKey } })
  if (stream && stream.runId === lease.runId) {
    const data = stream.payload as { started: number; epoch: string; attemptId: string; usageHash: string | null }
    const now = (await databaseNow(tx)).getTime()
    if (stream.type !== 'model.stream_retry' || stream.taskRootId !== lease.taskRootId || !Number.isSafeInteger(data.started)
      || now < data.started)
      return runtimeError('MODEL_AUTO_RETRY_EXPIRED', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
    const source = await tx.agentProviderAttempt.findUnique({ where: { id: data.attemptId }, select: { operationId: true } })
    // An independently continued cursor survives a late accounting update.
    // The old observation remains on its original request; the new dispatch
    // has its own wallet admission and operation identity.
    if (!source || source.operationId !== stream.operationId
      || !await hasTurnContinuation(tx, lease.taskRootId, source.operationId, data.attemptId))
      return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型继续回执不一致。')
    await bindRecoveryOwner(tx, lease, stream, data.epoch)
  }
  const manual = await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: lease.taskRootId,
    type: 'model.author_retried' }, orderBy: { sequence: 'desc' } })
  if (manual && !await tx.agentProviderAttempt.findFirst({ where: { dispatchedAt: { gte: manual.createdAt },
    operation: { taskRootId: lease.taskRootId, action: 'workspaceAgent', parentOperationId: null, NOT: { id: manual.operationId ?? '' } } }, select: { id: true } })) {
    const previous = manual.operationId && await readProviderFailureReceipt(tx, lease.taskRootId, manual.operationId, manual.sequence)
    // The immutable author admission is still valid when the old provider
    // corrects its usage. The next operation was independently authorized;
    // never reopen the original attempt or release its remaining reservation.
    if (!manual.operationId || !previous
      || !await hasAuthorRetry(tx, lease.taskRootId, manual.operationId, previous)) {
      return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试回执不一致。')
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
  if (now < plan.started) {
    return runtimeError('MODEL_AUTO_RETRY_EXPIRED', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
  }
  await bindRecoveryOwner(tx, lease, source, plan.epoch)
}

async function assertModelRecoveryReceipts(tx: RuntimeTx, source: AgentExecutionOutbox, taskRootId: string) {
  if (source.taskRootId !== taskRootId || source.type !== 'model.transient.retried' || !source.operationId) {
    return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试回执不一致。')
  }
  const plan = recoveryEvent.parse(source.payload)
  const chain = await tx.agentExecutionOutbox.findMany({ where: { taskRootId, runId: source.runId,
    type: source.type, payload: { path: ['historyHash'], equals: plan.historyHash } }, orderBy: { sequence: 'asc' } })
  if (chain.at(-1)?.id !== source.id) return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试顺序不一致。')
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
        && !failure.rejection.code && failure.rejection.httpStatus === link.httpStatus) {
        if (isExplicitlyZeroProviderUsage(failure.usageReceipt)
          || await hasSeparateModelRetry(tx, taskRootId, item.operationId, failure, item.sequence)) continue
        // A later fully reported correction does not invalidate the original
        // authenticated rejection and independent continuation decision.
        // Its actual counts stay on the old failed request, never billed as
        // zero or copied to the new request's settlement.
        const usage = failure.usageReceipt
        if (usage?.source === 'reported' && usage.promptTokens !== null && usage.completionTokens !== null) {
          const prior = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'model-route-rejection:' + failure.id } })
          if (prior?.taskRootId === taskRootId && prior.operationId === item.operationId && prior.runId === failure.runId
            && prior.type === 'model.route.rejection_confirmed' && prior.sequence < item.sequence
            && runtimeJson(prior.payload).hash === runtimeJson({ attemptId: failure.id, resultHash: failure.resultHash }).hash) continue
        }
      }
    }
    return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型重试回执不一致。')
  }
  return hasHttp
}
