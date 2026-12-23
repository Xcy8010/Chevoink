import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { DataAccessError } from '../prisma.js'
import { ModelRouteRejected } from '../model-route-pool.js'
import { databaseNow, runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { isExplicitlyZeroProviderUsage } from './model-route-rejection-evidence.js'
import { canSeparateFailedUsage, isTransientModelRejection } from './runtime-model-failover.js'
import { retryDelay, waitForAgent } from './runtime-wait.js'
import { callDurableAuxiliary } from './runtime-auxiliary-call.js'
import { effectiveProviderAttempts } from './runtime-operations.js'

const refusal = z.object({ outcome: z.literal('failed'), result: z.object({ httpStatus: z.number().int() }).strict() }).strict()
const waitReceipt = z.object({ attemptId: z.string(), resultHash:z.string(), ready:z.number().int().safe().nonnegative() }).strict()
const snapshot = z.object({ input: z.object({
  request: z.object({ endpoint: z.string(), body: z.record(z.string(), z.unknown()) }).passthrough(),
  billing: z.unknown(),
}) })
const retryKey = (base: string, n: number) => n === 0 ? base : base + ':retry:' + String(n).padStart(12, '0')

// Each dispatch retains its own request, usage and failure receipt. Never
// recycle a failed attempt or ask a provider to replay an uncertain result.
export async function lastReviewOperation(tx: RuntimeTx, lease: RunLeaseToken, parentOperationId: string, action: string) {
  return tx.agentOperation.findFirst({
    where: { taskRootId: lease.taskRootId, parentOperationId, action, kind: 'provider' },
    orderBy: { operationKey: 'desc' },
  })
}

async function reviewRejection(tx: RuntimeTx, lease: Pick<RunLeaseToken, 'taskRootId'>, parent: string, step: string, key: string) {
  const attempt = await tx.agentProviderAttempt.findFirst({
    where: { status: 'failed', dispatchedAt: { not: null }, completedAt: { not: null },
      operation: { operationKey: key, parentOperationId: parent, taskRootId: lease.taskRootId, kind: 'provider', action: step, status: 'failed' } },
    include: { usageReceipt: true, operation: { include: { attempts: { include: { usageReceipt: true } }, events: true } } },
  })
  if (!attempt || !attempt.resultHash || runtimeJson(attempt.result).hash !== attempt.resultHash) return null
  const effective = effectiveProviderAttempts(attempt.operation.attempts, attempt.operation.events, lease.taskRootId)
  if (effective.length !== 1 || effective[0].id !== attempt.id) return null
  const rejected = refusal.safeParse(attempt.result)
  if (!rejected.success || !isTransientModelRejection(rejected.data.result)
    || !canSeparateFailedUsage(attempt.usageReceipt, rejected.data.result)) return null
  const original = snapshot.parse(attempt.operation.inputSnapshot).input
  const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'result:' + attempt.id + ':' + attempt.resultHash } })
  if (event?.taskRootId !== lease.taskRootId || event.runId !== attempt.runId || event.operationId !== attempt.operationId
    || event.type !== 'provider.result.recorded' || runtimeJson(event.payload).hash !== runtimeJson({
      attemptId: attempt.id, status: 'failed', resultHash: attempt.resultHash }).hash
    || runtimeJson(attempt.operation.inputSnapshot).hash !== attempt.operation.inputHash
    || runtimeJson(attempt.requestSnapshot).hash !== attempt.requestHash
    || runtimeJson({ provider: attempt.provider, model: attempt.model, request: original.request }).hash !== attempt.requestHash) return null
  return { original, status: rejected.data.result.httpStatus, attempt, sequence: event.sequence }
}

// The original reservation remains pending. Only a verified terminal HTTP
// refusal can be accounted for separately, just as in main-turn recovery.
export async function hasSeparateReviewRetry(tx: RuntimeTx, taskRootId: string,
  row: { id: string; runId: string; operationId: string }, status?: number) {
  const marker = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'review-separate-retry:' + row.id } })
  if (marker?.type !== 'review.transient.separated' || marker.taskRootId !== taskRootId
    || marker.operationId !== row.operationId || marker.runId !== row.runId) return false
  const operation = await tx.agentOperation.findUnique({ where: { id: row.operationId } })
  if (!operation?.parentOperationId || !['creative_critique', 'chapter_review_batch'].includes(operation.action)) return false
  const evidence = await reviewRejection(tx, { taskRootId }, operation.parentOperationId, operation.action, operation.operationKey)
  return !!evidence && evidence.attempt.id === row.id && evidence.attempt.runId === row.runId && !evidence.attempt.usageReceipt
    && (!status || evidence.status === status) && marker.sequence > evidence.sequence
    && runtimeJson(marker.payload).hash === runtimeJson({ attemptId: row.id, resultHash: evidence.attempt.resultHash }).hash
}

// Called under the same lease lock as authorization and operation admission.
export async function assertReviewRetry(tx: RuntimeTx, lease: RunLeaseToken, input: {
  key: string; parentOperationId: string; step: string; request: unknown; price: unknown
}) {
  const base = 'aux:' + input.parentOperationId + ':' + input.step
  const n = Number(input.key.slice(base.length + 7))
  const previous = Number.isSafeInteger(n) && n > 0 && input.key === retryKey(base, n)
    && await reviewRejection(tx, lease, input.parentOperationId, input.step, retryKey(base, n - 1))
  if (!previous || previous.attempt.runId !== lease.runId || runtimeJson(previous.original).hash !== runtimeJson({ request: input.request, billing: input.price }).hash)
    return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '缺少同一审查请求的拒绝回执，不能重复发送。')
  const marker = await tx.agentExecutionOutbox.findUnique({ where: { eventKey:'review-wait:' + previous.attempt.id } })
  const payload = waitReceipt.safeParse(marker?.payload)
  if (marker?.type !== 'review.wait.scheduled' || marker.taskRootId !== lease.taskRootId || marker.runId !== lease.runId
    || marker.operationId !== previous.attempt.operationId || marker.sequence <= previous.sequence
    || !payload.success || payload.data.attemptId !== previous.attempt.id || payload.data.resultHash !== previous.attempt.resultHash
    || payload.data.ready > (await databaseNow(tx)).getTime())
    return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '审查等待尚未完成，未再次发送。')
}

export async function callSkillReview(input: Parameters<typeof callDurableAuxiliary>[0]) {
  const { lease, parentOperationId: parent, step, signal } = input
  const base = 'aux:' + parent + ':' + step
  const last = await withRunLease(lease, tx => lastReviewOperation(tx, lease, parent, step))
  let n = last && last.operationKey !== base ? Number(last.operationKey.slice(base.length + 7)) : 0
  if (last && (!Number.isSafeInteger(n) || n < 0 || last.operationKey !== retryKey(base, n)))
    return runtimeError('RUNTIME_RECEIPT_INVALID', '审查请求记录不完整。')
  let request: z.infer<typeof snapshot>['input']['request'] | undefined
  for (;;) {
    const key = retryKey(base, n)
    try {
      return await callDurableAuxiliary({ ...input, reviewRetry: n ? { key, request } : undefined })
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof DataAccessError) || !['AI_PROVIDER_ERROR', 'AI_PROVIDER_TIMEOUT'].includes(error.code)) throw error
      const evidence = await withRunLease(lease, async tx => {
        const result = await reviewRejection(tx, lease, parent, step, key)
        if (!result || result.attempt.runId !== lease.runId) return null
        const { attempt } = result
        const now = (await databaseNow(tx)).getTime()
        const waitKey = 'review-wait:' + attempt.id
        const delay = retryDelay(n, error instanceof ModelRouteRejected ? error.retryAfterMs : 0)
        const scheduled = await tx.agentExecutionOutbox.upsert({where:{eventKey:waitKey}, update:{}, create:{
          id:randomUUID(), eventKey:waitKey, taskRootId:lease.taskRootId, runId:lease.runId, operationId:attempt.operationId,
          type:'review.wait.scheduled', payload:{attemptId:attempt.id, resultHash:attempt.resultHash, ready:now+delay},
        }})
        const wait = Math.max(0, waitReceipt.parse(scheduled.payload).ready - now)
        if (attempt.usageReceipt) {
          // reviewRejection verified the result and the original usage receipt.
          // Only an explicit zero frees credit for the next attempt.
          if (attempt.membershipReservedMilli && isExplicitlyZeroProviderUsage(attempt.usageReceipt)) {
            await tx.agentProviderAttempt.update({ where: { id: attempt.id },
              data: { membershipReservedMilli: 0, membershipReservationExpiresAt: null } })
          }
          return { ...result, wait }
        }
        const eventKey = 'review-separate-retry:' + attempt.id
        await tx.agentExecutionOutbox.upsert({ where: { eventKey }, update: {}, create: {
          id: randomUUID(), type: 'review.transient.separated', taskRootId: lease.taskRootId,
          runId: attempt.runId, operationId: attempt.operationId, eventKey,
          payload: { attemptId: attempt.id, resultHash: attempt.resultHash },
        } })
        return { ...result, wait }
      })
      if (!evidence) throw error
      request = evidence.original.request
      if (await waitForAgent(lease, signal, evidence.wait, evidence.status === 429 ? 'model' : null)) {
        throw new DataAccessError(409, step === 'creative_critique' ? 'CREATIVE_SUPERSEDED' : 'BATCH_REVIEW_SUPERSEDED',
          '已收到作者的新要求，先处理新消息。本次技能审查尚未完成。')
      }
      n++
    }
  }
}
