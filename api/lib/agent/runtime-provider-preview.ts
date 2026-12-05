import { randomUUID } from 'node:crypto'
import type { AgentExecutionOutbox } from '@prisma/client'
import { z } from 'zod'
import type { AgentStreamEventBody } from '../../../shared/contracts/index.js'
import { runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import { durableMessageId } from './runtime-frame-events.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { readExecutionFrame } from './runtime-state.js'

export const providerPreviewBatchChars = 2_048
export const providerPreviewBatchIntervalMs = 650
export const providerPreviewMaxBatches = 160

const previewType = 'provider.text.preview'
const preview = z.object({
  attemptId: z.string(), requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().positive(), snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
  batch: z.number().int().positive().max(providerPreviewMaxBatches), delta: z.string().min(1).max(providerPreviewBatchChars),
}).strict()

type PendingPreview = Pick<z.infer<typeof preview>, 'revision' | 'snapshotHash'>
function eventKey(attemptId: string, batch: number) {
  return `preview:${attemptId}:${batch}`
}

/** A bounded presentation batch from the actual supplier response. The same
 * lease protects the active frame and the preview; only the result receipt
 * can reduce that frame, execute tools, or finalize the message. */
export function persistProviderPreview(lease: RunLeaseToken, pending: PendingPreview,
  identity: { attemptId: string; requestHash: string; operationId: string }, batch: number, delta: string) {
  const payload = preview.parse({ revision: pending.revision, snapshotHash: pending.snapshotHash, attemptId: identity.attemptId, requestHash: identity.requestHash, batch, delta })
  return withRunLease(lease, async tx => {
    const attempt = await tx.agentProviderAttempt.findFirst({ where: {
      id: identity.attemptId, runId: lease.runId, operationId: identity.operationId,
      requestHash: identity.requestHash, ownerEpoch: lease.epoch, status: 'dispatched',
      operation: { taskRootId: lease.taskRootId, status: 'dispatched' },
    }, select: { id: true } })
    if (!attempt) return runtimeError('RUNTIME_LEASE_LOST', '原模型预览已失去当前执行权。')
    await tx.agentExecutionOutbox.create({ data: {
      id: randomUUID(), taskRootId: lease.taskRootId, runId: lease.runId, operationId: identity.operationId,
      eventKey: eventKey(attempt.id, batch), type: previewType, payload: runtimeJson(payload).value,
    } })
  })
}

export function createProviderPreviewProjector(tx: RuntimeTx) {
  // Consecutive batches of the same request share one validated frame. Cache
  // the identifiers only, without retaining a copy of its manuscript/context.
  let previous: { key: string; dispatchedAt: Date; messageId: string } | undefined
  return async (source: AgentExecutionOutbox): Promise<AgentStreamEventBody> => {
    const payload = preview.parse(source.payload)
    const key = JSON.stringify([source.taskRootId, source.runId, source.operationId, payload.attemptId, payload.requestHash, payload.revision, payload.snapshotHash])
    if (!previous || previous.key !== key) {
      const attempt = await tx.agentProviderAttempt.findFirst({ where: {
        id: payload.attemptId, runId: source.runId ?? '', operationId: source.operationId ?? '', requestHash: payload.requestHash,
        dispatchedAt: { not: null }, operation: { taskRootId: source.taskRootId, kind: 'provider' },
      }, select: { dispatchedAt: true } })
      const frame = await readExecutionFrame(tx, source.taskRootId, payload.revision)
      if (!attempt?.dispatchedAt || frame.snapshotHash !== payload.snapshotHash || frame.state.phase !== 'awaiting_operation'
        || frame.state.pendingOperationId !== source.operationId) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '模型预览与原请求或执行帧不符。')
      }
      previous = { key, dispatchedAt: attempt.dispatchedAt,
        messageId: durableMessageId(source.taskRootId, frame.state.turn, frame.state.liveInputPhase === 'reply') }
    }
    if (source.createdAt < previous.dispatchedAt || source.eventKey !== eventKey(payload.attemptId, payload.batch)) {
      return runtimeError('RUNTIME_RECEIPT_INVALID', '模型预览与原请求或执行帧不符。')
    }
    return { type: 'text.delta', messageId: previous.messageId, delta: payload.delta }
  }
}
