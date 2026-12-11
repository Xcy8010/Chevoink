import type { RuntimeTx } from './runtime-common.js'
import { runtimeJson } from './runtime-common.js'

type Attempt = { id: string; runId: string; operationId: string; status: string; resultHash: string | null }
export type ProviderUsage = { source: string; promptTokens: number | null; completionTokens: number | null;
  cacheHitTokens: number | null; cacheMissTokens: number | null }

export function isExplicitlyZeroProviderUsage(usage: ProviderUsage | null) {
  return usage?.source === 'reported' && usage.promptTokens === 0 && usage.completionTokens === 0
    && !usage.cacheHitTokens && !usage.cacheMissTokens
}

export async function hasConfirmedModelRouteRejection(tx: RuntimeTx, taskRootId: string, attempt: Attempt, cutoff?: Date) {
  if (attempt.status !== 'failed' || !attempt.resultHash) return false
  const evidence = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `model-route-rejection:${attempt.id}` } })
  if (evidence?.taskRootId !== taskRootId || evidence.runId !== attempt.runId || evidence.operationId !== attempt.operationId
    || evidence.type !== 'model.route.rejection_confirmed' || (cutoff && evidence.createdAt > cutoff)
    || runtimeJson(evidence.payload).hash !== runtimeJson({ attemptId: attempt.id, resultHash: attempt.resultHash }).hash) return false
  const saved = await tx.agentProviderAttempt.findUnique({ where: { id: attempt.id },
    select: { result: true, usageReceipt: true } })
  if (!saved?.result || runtimeJson(saved.result).hash !== attempt.resultHash) return false
  const result = saved.result as { result?: { httpStatus?: number; code?: string } }
  // A later provider observation can correct a rejection with zero (or
  // previously absent) usage. Keep the new observation pending for accounting.
  const usage = saved.usageReceipt
  if (!usage) return result.result?.code !== 'AI_PROVIDER_QUOTA_EXCEEDED'
    && [401, 403, 404, 429].includes(result.result?.httpStatus ?? 0)
  return isExplicitlyZeroProviderUsage(usage) && runtimeJson({
    source: usage.source, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
    cacheHitTokens: usage.cacheHitTokens, cacheMissTokens: usage.cacheMissTokens,
  }).hash === usage.observationHash
}
