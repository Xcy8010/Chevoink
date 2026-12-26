import type { Prisma } from '@prisma/client'

/** A failed stream has no effect to replay once the original, receipt-bound
 * continuation has taken ownership. Ordinary unknown operations still block. */
export async function pendingGoalOperations<T extends { id: string; taskRootId: string; action: string; status: string }>(
  tx: Prisma.TransactionClient, operations: T[],
) {
  const pending: T[] = []
  for (const op of operations) {
    if (op.status === 'unknown' && op.action === 'workspaceAgent') {
      const attempt = await tx.agentProviderAttempt.findUnique({
        where: { operationId_attemptKey: { operationId: op.id, attemptKey: '1' } },
        select: { id: true, runId: true, usageReceipt: true, status: true },
      })
      if (attempt?.status === 'unknown' && await verifiedStreamContinuation(tx, op.taskRootId, op.id, attempt)) continue
    }
    pending.push(op)
  }
  return pending
}

async function verifiedStreamContinuation(tx: Prisma.TransactionClient, root: string, op: string,
  attempt: { id: string; runId: string; usageReceipt: import('./model-route-rejection-evidence.js').ProviderUsage | null }) {
  const { hasTurnContinuation } = await import('./runtime-interrupted-turn.js')
  const { isExplicitlyZeroProviderUsage } = await import('./model-route-rejection-evidence.js')
  const marker = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'model-continue:' + attempt.id } })
  return marker?.type === 'model.stream_continued' && marker.runId === attempt.runId
    && (!attempt.usageReceipt || isExplicitlyZeroProviderUsage(attempt.usageReceipt))
    && await hasTurnContinuation(tx, root, op, attempt.id)
}

// Goal accounting classifies a clean 429 or tool-protocol refusal as rejected, while the task budget
// still holds its reservation until the missing usage is reconciled.
export async function isSeparateGoalRateLimit(tx: Prisma.TransactionClient, taskRootId: string,
  attempt: { id: string; runId: string; operationId: string }) {
  const { readProviderFailureReceipt, hasSeparateModelRetry } = await import('./runtime-model-failover.js')
  const failure = await readProviderFailureReceipt(tx, taskRootId, attempt.operationId)
  if (!failure) return (await import('./skill-review-recovery.js')).hasSeparateReviewRetry(tx, taskRootId, attempt, 429)
  return failure.id === attempt.id && failure.runId === attempt.runId && !failure.usageReceipt
    && (failure.rejection.httpStatus === 429 || failure.rejection.responsesRequired && [400, 422].includes(failure.rejection.httpStatus))
    && await hasSeparateModelRetry(tx, taskRootId, attempt.operationId, failure)
}

/** A terminal HTTP rejection may have a separate retry while its original
 * reservation stays in tokensReserved. Never waive a live or ambiguous call. */
export async function hasBlockingGoalUsage(tx: Prisma.TransactionClient, goalId: string, includeReserved = true) {
  const where = { goalId, status: includeReserved ? { in: ['reserved', 'unknown'] } : 'unknown' }
  if (!await tx.agentGoalUsage.count({ where })) return false
  const rows = await tx.agentGoalUsage.findMany({ where, select: {
    sourceKey: true, runId: true, status: true, inputTokens: true, outputTokens: true, creditsMicros: true,
  } })
  for (const row of rows) {
    if (row.status !== 'unknown' || !row.sourceKey.startsWith('durable:')
      || row.inputTokens || row.outputTokens || row.creditsMicros) return true
    const id = row.sourceKey.slice('durable:'.length)
    const attempt = await tx.agentProviderAttempt.findUnique({ where: { id }, select: {
      operationId: true, status: true, runId: true, usageReceipt: true, operation: { select: { taskRootId: true } },
    } })
    if (!attempt) return true
    const { operationId, operation: { taskRootId } } = attempt
    if (attempt.status === 'unknown' && attempt.runId === row.runId) {
      if (await verifiedStreamContinuation(tx, taskRootId, operationId, { id, ...attempt })) continue
      return true
    }
    const { readProviderFailureReceipt, hasSeparateModelRetry, canSeparateFailedUsage } = await import('./runtime-model-failover.js')
    const failure = await readProviderFailureReceipt(tx, taskRootId, operationId)
    if (!failure && attempt.status === 'failed' && attempt.runId === row.runId && !attempt.usageReceipt
      && await (await import('./skill-review-recovery.js')).hasSeparateReviewRetry(tx, taskRootId, { id, runId: row.runId, operationId })) continue
    if (failure?.id !== id || failure.runId !== row.runId || !canSeparateFailedUsage(failure.usageReceipt, failure.rejection)
      || !await hasSeparateModelRetry(tx, taskRootId, operationId, failure)) return true
  }
  return false
}
