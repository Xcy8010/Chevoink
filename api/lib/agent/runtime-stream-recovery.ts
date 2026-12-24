import { isExplicitlyZeroProviderUsage } from './model-route-rejection-evidence.js'
import { retryDelay, waitForAgent } from './runtime-wait.js'
import { randomUUID } from 'node:crypto'
import { databaseNow, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readTurn, textModelPrice, recoveryHistory } from './runtime-interrupted-turn.js'
import { appendModelRetryFrameInTransaction, readExecutionStateInTransaction } from './runtime-state.js'

export function withinStreamWindow(start: number, now: number) {
  return Number.isSafeInteger(start) && start >= 0 && now >= start
}

// The stream ended without a usable tool call. Never reopen the old dispatch.
// Verify a paid gateway failure outside the transaction, then re-read under the lease.
async function inspect(tx: RuntimeTx, lease: RunLeaseToken, id: string) {
  const { frame, configuration } = await readExecutionStateInTransaction(tx, lease.taskRootId)
  if (frame.state.pendingOperationId !== id || frame.state.phase !== 'awaiting_operation') return null
  const op = await tx.agentOperation.findUnique({ where: { id } })
  if (!op || op.taskRootId !== lease.taskRootId || op.originRunId !== lease.runId || op.status !== 'unknown'
    || op.operationKey !== 'exec:' + (frame.state.nextOperationSequence - 1) || op.action !== 'workspaceAgent') return null
  const model = configuration.model, price = textModelPrice(op)
  if (!price || price.modelTier !== model.tier || !model.tokenPrice || runtimeJsonHash(price) !== runtimeJsonHash(model.tokenPrice)) return null
  const proof = await readTurn(tx, op, model.customModelId ?? model.tier, true)
  if (!proof) return null
  const attempt = await tx.agentProviderAttempt.findUniqueOrThrow({ where: { id: proof.attemptId }, include: { usageReceipt: true } })
  const reason = (attempt.result as { result?: { reason?: string } } | null)?.result?.reason
  if (reason !== 'stream_error' && reason !== 'transport_error' && reason !== 'aborted') return null
  const policy = await tx.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: lease.taskRootId } })
  if ((policy.policy as { version?: number })?.version !== 3) return null
  const goal = await tx.agentGoalExecution.findFirst({ where: { taskRootId: lease.taskRootId } })
  if (goal && attempt.usageReceipt && !isExplicitlyZeroProviderUsage(attempt.usageReceipt)) return null
  const links = model.tier === 'custom' ? [] : await tx.yunshuRequestLink.findMany({ where: { kind: 'attempt', localId: attempt.id }, take: 2 })
  if (links.length > 1) return null
  const usage = attempt.usageReceipt
  if (usage && usage.settlementStatus !== 'pending') return null
  const historyHash = recoveryHistory(frame.state.messages)
  const prior = await tx.agentExecutionOutbox.findMany({ where: { taskRootId: lease.taskRootId, runId: lease.runId,
    type: { in: ['model.stream_retry', 'model.transient.retried'] }, payload: { path: ['historyHash'], equals: historyHash } }, orderBy: { sequence: 'asc' }, take: 5 })
  const started = prior[0] ? Number((prior[0].payload as { started: number }).started) : attempt.updatedAt.getTime()
  if (!withinStreamWindow(started, (await databaseNow(tx)).getTime())) return null
  return { proof, usageHash: usage?.observationHash ?? null, requestId: links[0]?.requestId, frame, started, historyHash,
    count: prior.length, zeroUsage: isExplicitlyZeroProviderUsage(usage), goal: !!goal,
    separatedUnknown: prior.some(event => event.type === 'model.stream_retry' && (event.payload as { independent?: boolean }).independent === true),
    dispatched: attempt.dispatchedAt!.getTime(), ended: attempt.updatedAt.getTime() }
}

export async function continueBrokenStream(lease: RunLeaseToken, signal: AbortSignal, id: string) {
  if (lease.parent) return false
  signal.throwIfAborted()
  const prior = await withRunLease(lease, tx => inspect(tx, lease, id))
  if (!prior) return false
  await waitForAgent(lease, signal, retryDelay(prior.count), null)
  let confirmed = false
  if (prior.requestId) {
    const { confirmedStreamFailure } = await import('../admin-yunshu-usage.js')
    confirmed = await confirmedStreamFailure(prior.requestId, prior.dispatched, prior.ended, signal)
  }
  signal.throwIfAborted()
  return withRunLease(lease, async tx => {
    const current = await inspect(tx, lease, id)
    if (!current) {
      // A terminal result that arrived during the wait belongs to the
      // original cursor. Re-read it instead of pausing or sending again.
      const operation = await tx.agentOperation.findUnique({ where: { id }, select: { taskRootId: true, status: true } })
      return operation?.taskRootId === lease.taskRootId && ['succeeded', 'failed', 'cancelled'].includes(operation.status)
    }
    if (current.frame.snapshotHash !== prior.frame.snapshotHash || current.requestId !== prior.requestId
      || runtimeJsonHash(current.proof) !== runtimeJsonHash(prior.proof)) return false
    // A terminated local stream is not an unpaid request. Ordinary
    // uncapped tasks can independently continue once without pretending
    // the old charge is zero. A second ambiguous termination on the same
    // history is a real provider failure, not grounds to buy endlessly;
    // the author may still retry or steer the original task.
    const independent = !current.zeroUsage && !confirmed
    if (independent && current.goal) return false
    if (independent && current.separatedUnknown) return 'unavailable' as const
    signal.throwIfAborted()
    const { proof, frame, started, historyHash } = current
    const common = { taskRootId: lease.taskRootId, runId: lease.runId, operationId: id }
    await tx.agentExecutionOutbox.create({ data: { ...common, id: randomUUID(), type: 'model.stream_continued',
      eventKey: 'model-continue:' + proof.attemptId, payload: proof } })
    await tx.agentExecutionOutbox.create({ data: { ...common, id: randomUUID(), type: 'model.stream_retry',
      eventKey: 'stream-retry:' + lease.taskRootId + ':exec:' + frame.state.nextOperationSequence,
      payload: { started, historyHash, usageHash: current.usageHash, attemptId: proof.attemptId, epoch: String(lease.epoch), ...(independent ? { independent: true } : {}) } } })
    await appendModelRetryFrameInTransaction(tx, lease, frame, proof.attemptId)
    return true
  }, { signal })
}
