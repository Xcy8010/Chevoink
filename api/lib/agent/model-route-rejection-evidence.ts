import type { RuntimeTx } from './runtime-common.js'
import { runtimeJson } from './runtime-common.js'

type Attempt = { id: string; runId: string; operationId: string; status: string; resultHash: string | null }

export async function hasConfirmedModelRouteRejection(tx: RuntimeTx, taskRootId: string, attempt: Attempt, cutoff?: Date) {
  if (attempt.status !== 'failed' || !attempt.resultHash) return false
  const evidence = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `model-route-rejection:${attempt.id}` } })
  if (evidence?.taskRootId !== taskRootId || evidence.runId !== attempt.runId || evidence.operationId !== attempt.operationId
    || evidence.type !== 'model.route.rejection_confirmed' || (cutoff && evidence.createdAt > cutoff)
    || runtimeJson(evidence.payload).hash !== runtimeJson({ attemptId: attempt.id, resultHash: attempt.resultHash }).hash) return false
  const saved = await tx.agentProviderAttempt.findUnique({ where: { id: attempt.id }, select: { result: true } })
  return Boolean(saved?.result && runtimeJson(saved.result).hash === attempt.resultHash)
}
