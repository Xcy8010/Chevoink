import { randomUUID } from 'node:crypto'
import type { AgentOperation } from '@prisma/client'
import { z } from 'zod'
import type { WeightedRouteSelection } from '../../../shared/contracts/model-weighted-routes.js'
import { env } from '../../config/env.js'
import { readModelRoutes } from '../model-route-config.js'
import { PROVIDER_ROUTES_EXHAUSTED_MESSAGE } from '../../../shared/agent-interruption.js'
import { readWeightedRoutes } from '../model-weighted-config.js'
import { prisma } from '../prisma.js'
import { decryptSecret } from '../secret-box.js'
import { runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import type { RunLeaseToken } from './runtime-lease.js'
import { modelRouteRevision } from './runtime-model-cursor.js'
import { readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'

export { PROVIDER_ROUTES_EXHAUSTED_MESSAGE as ROUTES_EXHAUSTED_MESSAGE }

type Execution = Awaited<ReturnType<typeof readExecutionStateInTransaction>>
type Model = Pick<Execution['configuration']['model'], 'tier' | 'modelConfigId' | 'modelConfigRevision' | 'physicalRouteId' | 'weightedRoute'>
type Route = { id: string; provider: string; modelName: string; baseUrl: string; weightedRoute?: WeightedRouteSelection }
type ModelConfig = { id: string; provider: string; modelName: string; baseUrl: string | null; metadata: unknown }

function routeChoices(config: ModelConfig) {
  const weighted = readWeightedRoutes(config.metadata)
  const physical = readModelRoutes(config.metadata).filter(route => route.enabled)
  const primary: Route[] = weighted && weighted.primaryWeight === 0 ? [] : [
    { id: config.id, provider: config.provider, modelName: config.modelName, baseUrl: config.baseUrl ?? env.aiTextBaseUrl,
      ...(weighted ? { weightedRoute: { source: 'primary' } } : {}) },
    ...physical.map(route => ({ id: route.id, provider: route.provider, modelName: route.modelName, baseUrl: route.baseUrl,
      ...(weighted ? { weightedRoute: { source: 'primary' as const } } : {}) })),
  ]
  const weightedRoutes: Route[] = (weighted?.candidates ?? []).filter(route => route.enabled !== false && route.weight > 0)
    .map(route => ({ id: route.id, provider: route.provider, modelName: route.modelName, baseUrl: route.baseUrl,
      weightedRoute: { source: 'candidate', candidateId: route.id } }))
  return [...primary, ...weightedRoutes]
}

type ConfigReader = Pick<RuntimeTx, 'aiModelConfig' | 'aiModelConfigVersion'>
async function frozenLiteConfig(db: ConfigReader, model: Model, retainExistingRoute = false) {
  if (model.tier !== 'lite' || !model.modelConfigId || !model.modelConfigRevision) return null
  const current = await db.aiModelConfig.findFirst({
    where: { id: model.modelConfigId, ownerUserId: null, tier: 'lite', ...(!retainExistingRoute && { enabled: true, archivedAt: null }) },
  })
  if (!current) return null
  if (current.revision === model.modelConfigRevision) return current
  const version = await db.aiModelConfigVersion.findUnique({
    where: { modelConfigId_revision: { modelConfigId: current.id, revision: model.modelConfigRevision } },
  })
  return version ? { ...version, id: current.id } : null
}

type PhysicalRuntime = { provider: string; modelName: string | null; baseUrl: string | null; apiKey: string | null; physicalRouteId?: string }

export async function resolveDurablePhysicalRoute<T extends PhysicalRuntime>(runtime: T, model: Model): Promise<T> {
  const id = model.physicalRouteId
  if (!id) return runtime
  if (id === model.modelConfigId || (model.weightedRoute?.source === 'candidate' && id === model.weightedRoute.candidateId)) {
    return { ...runtime, physicalRouteId: id }
  }
  const config = await frozenLiteConfig(prisma, model, true)
  const route = config && readModelRoutes(config.metadata).find(item => item.enabled && item.id === id)
  if (!route) return runtimeError('MODEL_TIER_UNAVAILABLE', '原模型线路已不可用。')
  return { ...runtime, provider: route.provider, modelName: route.modelName, baseUrl: route.baseUrl,
    apiKey: decryptSecret(route.apiKeyCiphertext), physicalRouteId: id }
}

const rejectedReceipt = z.object({ outcome: z.literal('failed'), result: z.object({
  httpStatus: z.number().int(), code: z.literal('AI_PROVIDER_QUOTA_EXCEEDED').optional(),
}).strict() }).strict()

type Usage = { source: string; promptTokens: number | null; completionTokens: number | null;
  cacheHitTokens: number | null; cacheMissTokens: number | null }

export function rejectedRouteCanFailOver(status: number, usage: Usage | null) {
  const explicitlyZero = usage?.source === 'reported' && usage.promptTokens === 0 && usage.completionTokens === 0
    && !usage.cacheHitTokens && !usage.cacheMissTokens
  if ([401, 403, 404, 429].includes(status)) return usage === null || explicitlyZero
  return [408, 500, 502, 503, 504].includes(status) && explicitlyZero
}

export async function advanceRejectedModelRoute(tx: RuntimeTx, lease: RunLeaseToken, state: Execution, operation: AgentOperation) {
  const model = state.configuration.model
  if (model.tier !== 'lite' || operation.kind !== 'provider' || operation.status !== 'failed'
    || operation.id !== state.frame.state.pendingOperationId || operation.taskRootId !== lease.taskRootId
    || operation.action !== 'workspaceAgent' || operation.parentOperationId || lease.parent) return null
  const attempt = await tx.agentProviderAttempt.findUnique({
    where: { operationId_attemptKey: { operationId: operation.id, attemptKey: '1' } }, include: { usageReceipt: true },
  })
  if (!attempt?.dispatchedAt || attempt.status !== 'failed' || !attempt.resultHash) return null
  const failure = rejectedReceipt.safeParse(attempt.result)
  if (!failure.success || failure.data.result.code || !rejectedRouteCanFailOver(failure.data.result.httpStatus, attempt.usageReceipt)) return null
  const receipt = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` } })
  if (receipt?.taskRootId !== lease.taskRootId || receipt.runId !== attempt.runId || receipt.operationId !== operation.id
    || receipt.type !== 'provider.result.recorded'
    || runtimeJson(receipt.payload).hash !== runtimeJson({ attemptId: attempt.id, status: 'failed', resultHash: attempt.resultHash }).hash
    || runtimeJson(attempt.result).hash !== attempt.resultHash
    || !attempt.requestSnapshot || runtimeJson(attempt.requestSnapshot).hash !== attempt.requestHash
    || !operation.inputSnapshot || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash
    || attempt.provider !== model.provider || attempt.model !== model.modelName) {
    return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型拒绝回执无法核对。')
  }

  const config = await frozenLiteConfig(tx, model)
  if (!config) return null
  const routes = routeChoices(config)
  const currentId = model.physicalRouteId ?? (model.weightedRoute?.source === 'candidate' ? model.weightedRoute.candidateId : config.id)
  const current = routes.find(item => item.id === currentId)
  if (!current || current.provider !== model.provider || current.modelName !== model.modelName) return null

  const { frame } = state
  const historyHash = runtimeJson(frame.state.messages).hash
  const prior = await tx.agentExecutionOutbox.findMany({ where: { runId: lease.runId, taskRootId: lease.taskRootId,
    type: 'model.route.failed_over', payload: { path: ['historyHash'], equals: historyHash } }, select: { payload: true } })
  const tried = new Set(prior.flatMap(item => {
    const match = z.object({ from: z.string(), countsInRun: z.literal(true) }).safeParse(item.payload)
    return match.success ? [match.data.from] : []
  }))
  const sameRun = attempt.runId === lease.runId
  if (sameRun) tried.add(currentId)
  // An author retry begins a new sweep of confirmed rejections only. It
  // starts with a different configured route when one exists.
  const next = routes.find(item => item.id !== currentId && !tried.has(item.id))
    ?? (sameRun || tried.has(currentId) ? undefined : current)
  // The same authenticated, zero-use rejection that permits the next route
  // also ends this attempt's temporary hold; its receipt is kept unchanged.
  if (attempt.membershipReservedMilli) await tx.agentProviderAttempt.update({ where: { id: attempt.id },
    data: { membershipReservedMilli: 0, membershipReservationExpiresAt: null } })
  await tx.agentExecutionOutbox.upsert({
    where: { eventKey: `model-route-rejection:${attempt.id}` }, update: {},
    create: { id: randomUUID(), taskRootId: lease.taskRootId, operationId: operation.id, runId: attempt.runId,
      eventKey: `model-route-rejection:${attempt.id}`, type: 'model.route.rejection_confirmed',
      payload: { attemptId: attempt.id, resultHash: attempt.resultHash } },
  })
  if (!next) return { exhaustedRoutes: frame }

  const { weightedRoute: _oldWeighted, ...previous } = model
  const resolved = { provider: next.provider, model: next.modelName, endpoint: `${next.baseUrl.replace(/\/$/, '')}/chat/completions`,
    reasoningEffort: model.reasoningEffort, ...(model.toolCallingProtocol ? { toolCallingProtocol: model.toolCallingProtocol } : {}),
    ...(next.weightedRoute ? { weightedRoute: next.weightedRoute } : {}) }
  const configuration = runtimeJson({ ...state.configuration, model: { ...previous, provider: next.provider, modelName: next.modelName,
    physicalRouteId: next.id, ...(next.weightedRoute ? { weightedRoute: next.weightedRoute } : {}), routeRevision: modelRouteRevision(resolved) } })
  const configurationHash = runtimeJson({ configuration: configuration.value, inputHash: state.root.inputHash }).hash

  const refreshed = await saveExecutionStateInTransaction(tx, lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
    snapshot: { ...frame.state, phase: 'idle', pendingOperationId: null } })
  await tx.agentExecutionState.update({ where: { taskRootId: lease.taskRootId },
    data: { configuration: configuration.value, configurationHash } })
  await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), type: 'model.route.failed_over', taskRootId: lease.taskRootId,
    runId: lease.runId, operationId: operation.id, eventKey: `model-route-failed-over:${operation.id}`, payload: {
      from: currentId, to: next.id, httpStatus: failure.data.result.httpStatus, historyHash, countsInRun: sameRun,
      attemptId: attempt.id, fromHash: state.head.configurationHash, toHash: configurationHash,
    } } })
  return { refreshed }
}
