import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentOperation } from '@prisma/client'
import { durableChatResultSchema, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import { tokenPriceSchema } from '../billing/token-price.js'

// A new recovery turn has no right to apply an old response. Keep the
// dispatch and its usage intact so the provider can still correct either one.
export const resumeGuidance = '从已保存的进度继续原任务。上次模型响应未完整接收，请核对当前作品和工具回执，只处理剩余工作，不要重复已完成的修改。'

export function recoveryHistory(messages: readonly { role: string; content?: unknown }[]) {
  const last = messages.at(-1)
  return runtimeJsonHash(last?.role === 'system' && last.content === resumeGuidance ? messages.slice(0, -1) : messages)
}

export function textModelPrice(op: AgentOperation) {
  if (op.kind !== 'provider' || op.parentOperationId || !['workspaceAgent', 'agent_context_summary'].includes(op.action)
    || !op.inputSnapshot || runtimeJsonHash(op.inputSnapshot) !== op.inputHash) return null
  const price = tokenPriceSchema.safeParse((op.inputSnapshot as { input?: { billing?: unknown } }).input?.billing)
  return price.success ? price.data : null
}

export function ownModelOperation(op: AgentOperation) {
  const price = textModelPrice(op)
  return price?.modelTier === 'custom' && price.multiplierBps === 0
}

export async function interruptedTurn(tx: RuntimeTx, op: AgentOperation, modelId: string, changedRoute = false, authorStopped = false) {
  if (!['dispatched', 'unknown'].includes(op.status)) return null
  return readTurn(tx, op, modelId, false, !changedRoute, authorStopped)
}

// A prepared operation can outlive its creating run. Only accept the actual
// dispatch owner when its resume receipt binds the exact outstanding frame;
// sharing a task root alone does not prove a transfer.
async function ownsTurn(tx: RuntimeTx, op: AgentOperation, runId: string) {
  if (runId === op.originRunId) return true
  const admission = await tx.agentExecutionOutbox.findFirst({ where: { runId, taskRootId: op.taskRootId, type: 'run.resume.queued' } })
  const receipt = z.object({ runId: z.literal(runId), sourceRunId: z.string(), pauseEventId: z.string(),
    revision: z.number().int().nonnegative(), snapshotHash: z.string() }).safeParse(admission?.payload)
  if (!admission || !receipt.success || admission.eventKey !== 'resume:' + receipt.data.pauseEventId) return false
  const { pauseEventId, sourceRunId, revision, snapshotHash } = receipt.data
  const pause = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'pause:' + pauseEventId } })
  if (!pause || pause.id !== pauseEventId || pause.taskRootId !== op.taskRootId || pause.type !== 'run.paused'
    || pause.runId !== sourceRunId || pause.sequence >= admission.sequence) return false
  const { readExecutionFrame } = await import('./runtime-state.js')
  const frame = await readExecutionFrame(tx, op.taskRootId, revision)
  return frame.originRunId === op.originRunId && frame.snapshotHash === snapshotHash && frame.state.phase === 'awaiting_operation'
    && frame.state.pendingOperationId === op.id && op.operationKey === 'exec:' + (frame.state.nextOperationSequence - 1)
}

export async function readTurn(tx: RuntimeTx, op: AgentOperation, modelId: string, automatic = false, manual = false, authorStopped = false) {
  const price = textModelPrice(op)
  if (op.action !== 'workspaceAgent' || !price || (price.modelTier === 'custom' && price.multiplierBps !== 0)) return null
  const attempts = await tx.agentProviderAttempt.findMany({ where: { operationId: op.id }, take: 2 })
  const a = attempts[0]
  if (attempts.length !== 1 || !await ownsTurn(tx, op, a.runId) || a.status !== op.status || !a.dispatchedAt
    || !a.requestSnapshot || runtimeJsonHash(a.requestSnapshot) !== a.requestHash) return null
  if (a.status === 'dispatched' ? a.result !== null || a.resultHash !== null || a.completedAt !== null
    : !a.result || runtimeJsonHash(a.result) !== a.resultHash || (a.result as { outcome?: string }).outcome !== a.status || (a.status === 'unknown' && a.completedAt !== null)) return null
  const reason = (a.result as { result?: { reason?: string } } | null)?.result?.reason
  // A recorded abort also covers device loss, timeout and executor cancellation.
  // It is a closed local stream, not evidence of zero supplier usage. The next
  // operation has an independent identity; never reopen the old dispatch.
  // A user stop without a closed stream still has to revoke/drain that owner.
  if (authorStopped ? a.status !== 'unknown' || reason !== 'aborted'
    : manual && a.status === 'unknown' && reason === 'provider_refusal') return null
  const run = await tx.agentRun.findUnique({ where: { id: a.runId }, select: {
    taskRootId: true, modelTier: true, customModelId: true, startRequest: true, status: true,
  } })
  if (run?.taskRootId !== op.taskRootId || (!automatic && run.status !== 'paused') || run.modelTier !== price.modelTier
    || (run.modelTier === 'custom' ? run.customModelId !== modelId : run.customModelId != null || modelId !== run.modelTier) || !run.startRequest || typeof run.startRequest !== 'object'
    || Array.isArray(run.startRequest) || run.startRequest.tokenBudget !== undefined) return null
  return { attemptId: a.id, requestHash: a.requestHash, originalRunId: a.runId, modelId }
}

// A complete response with missing usage is not a missing execution result.
// Retain its unknown accounting and reservation. The cursor still reduces
// the actual immutable result exactly once before any further operation.
export async function hasCompletedMainTurn(tx: RuntimeTx, taskRootId: string, operationId: string, attemptId: string) {
  const op = await tx.agentOperation.findUnique({ where: { id: operationId } })
  if (!op || op.taskRootId !== taskRootId || op.status !== 'succeeded') return false
  const owner = await tx.agentRun.findUnique({ where: { id: op.originRunId }, select: { modelTier: true, customModelId: true } })
  const modelId = owner?.modelTier === 'custom' ? owner.customModelId : owner?.modelTier
  if (!modelId || (await readTurn(tx, op, modelId, true))?.attemptId !== attemptId
    || await tx.agentGoalExecution.findFirst({ where: { taskRootId }, select: { id: true } })) return false
  const attempt = await tx.agentProviderAttempt.findUnique({ where: { id: attemptId }, select: { result: true } })
  const result = (attempt?.result as { outcome?: string; result?: unknown } | null)
  return result?.outcome === 'succeeded' && durableChatResultSchema.safeParse(result.result).success
}

export async function hasTurnContinuation(tx: RuntimeTx, taskRootId: string, operationId: string, attemptId: string) {
  const marker = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'model-continue:' + attemptId } })
  if (!marker || marker.taskRootId !== taskRootId || marker.operationId !== operationId || !['model.author_continued', 'model.stream_continued'].includes(marker.type)) return false
  const data = marker.payload as { pauseId?: string; modelId?: string }
  const automatic = marker.type === 'model.stream_continued'
  if ((!automatic && !data.pauseId) || !data.modelId) return false
  const op = await tx.agentOperation.findUnique({ where: { id: operationId } })
  if (!op || op.taskRootId !== taskRootId) return false
  // A late final response can settle the original usage but cannot undo the author's decision.
  const proof = await readTurn(tx, op, data.modelId, automatic)
  if (automatic) return !!proof && marker.runId === proof.originalRunId && runtimeJsonHash(proof) === runtimeJsonHash(marker.payload)
  if (!proof || runtimeJsonHash({ ...proof, pauseId: data.pauseId }) !== runtimeJsonHash(marker.payload)) return false
  const admission = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'resume:' + data.pauseId } })
  return admission?.runId === marker.runId && admission?.type === 'run.resume.queued'
    && admission.taskRootId === taskRootId && admission.sequence > marker.sequence
}

// Only observe the original model operation. Even a lost process or an elapsed
// deadline is not proof that the provider did not charge for the request.
export async function observeInterruptedTurn(signal: AbortSignal, read: () => Promise<string | undefined>) {
  for (const ms of [0, 1000, 3000]) {
    signal.throwIfAborted()
    if (ms) await delay(ms, undefined, { signal })
    const status = await read()
    signal.throwIfAborted()
    if (status === 'succeeded' || status === 'failed' || status === 'cancelled') return true
    if (status !== 'dispatched' && status !== 'unknown') return false
  }
  return false
}
