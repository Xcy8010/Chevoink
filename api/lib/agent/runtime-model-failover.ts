import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { agentWork, taskOutputLimit } from './task-output-policy.js'
import { randomUUID } from 'node:crypto'
import type { AgentOperation } from '@prisma/client'
import { z } from 'zod'
import type { WeightedRouteSelection } from '../../../shared/contracts/model-weighted-routes.js'
import { env } from '../../config/env.js'
import { getModelTierRuntime } from '../credits.js'
import { selectWeightedModelRuntime } from '../model-weighted-routing.js'
import { creditModelTierSchema } from '../../../shared/contracts/credits.js'
import { modelReasoningEffortSchema } from '../../../shared/contracts/agent-model-assignments.js'
import { tokenPriceSchema } from '../billing/token-price.js'
import { resolveSessionContextWindow } from './context-budget.js'
import { readModelRoutes } from '../model-route-config.js'
import { PROVIDER_ROUTES_EXHAUSTED_MESSAGE } from '../../../shared/agent-interruption.js'
import { readWeightedRoutes } from '../model-weighted-config.js'
import { prisma } from '../prisma.js'
import { decryptSecret } from '../secret-box.js'
import { runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import type { RunLeaseToken } from './runtime-lease.js'
import { modelRouteRevision } from './runtime-model-cursor.js'
import { STALE_PERSONALIZATION_REQUEST } from './runtime-personalization.js'
import { isExplicitlyZeroProviderUsage, type ProviderUsage } from './model-route-rejection-evidence.js'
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
  httpStatus: z.number().int(), responsesRequired: z.literal(true).optional(), code: z.literal('AI_PROVIDER_QUOTA_EXCEEDED').optional(), cleanQuotaRefusal: z.literal(true).optional(),
}).strict() }).strict()

export function rejectedRouteCanFailOver(status: number, usage: ProviderUsage | null) {
  const explicitlyZero = isExplicitlyZeroProviderUsage(usage)
  if ([401, 403, 404, 429].includes(status)) return usage === null || explicitlyZero
  return [408, 500, 502, 503, 504].includes(status) && explicitlyZero
}

export function isTransientModelRejection(result: { httpStatus: number; code?: string; responsesRequired?: true }) {
  return !result.code && (result.responsesRequired === true && [400, 422].includes(result.httpStatus)
    || [408, 425, 429].includes(result.httpStatus) || result.httpStatus >= 500 && result.httpStatus < 600)
}

export async function readRejectedRoute(tx: RuntimeTx, state: Execution, operation: AgentOperation,
  purpose: 'route' | 'quota_retry' | 'author_retry' | 'transient' = 'route') {
  const model = state.configuration.model
  if (operation.kind !== 'provider' || operation.status !== 'failed'
    || operation.id !== state.frame.state.pendingOperationId || operation.taskRootId !== state.root.id
    || operation.action !== 'workspaceAgent' || operation.parentOperationId) return null
  const attempt = await tx.agentProviderAttempt.findUnique({
    where: { operationId_attemptKey: { operationId: operation.id, attemptKey: '1' } }, include: { usageReceipt: true },
  })
  if (!attempt?.dispatchedAt || attempt.status !== 'failed' || !attempt.resultHash) return null
  const failure = rejectedReceipt.safeParse(attempt.result)
  if (!failure.success) return null
  const { code, httpStatus } = failure.data.result
  if (purpose === 'transient') {
    if (!attempt.completedAt || !isTransientModelRejection(failure.data.result)
      || !canSeparateFailedUsage(attempt.usageReceipt, failure.data.result)) return null
  } else if (purpose === 'author_retry') {
    if (!attempt.completedAt || httpStatus < 400 || httpStatus > 599
      || !canSeparateFailedUsage(attempt.usageReceipt, failure.data.result)) return null
  } else if (purpose === 'quota_retry' ? code !== 'AI_PROVIDER_QUOTA_EXCEEDED'
    : code || !rejectedRouteCanFailOver(httpStatus, attempt.usageReceipt)) return null
  const receipt = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` } })
  if (receipt?.taskRootId !== state.root.id || receipt.runId !== attempt.runId || receipt.operationId !== operation.id
    || receipt.type !== 'provider.result.recorded'
    || runtimeJson(receipt.payload).hash !== runtimeJson({ attemptId: attempt.id, status: 'failed', resultHash: attempt.resultHash }).hash
    || runtimeJson(attempt.result).hash !== attempt.resultHash
    || !attempt.requestSnapshot || runtimeJson(attempt.requestSnapshot).hash !== attempt.requestHash
    || !operation.inputSnapshot || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash
    || attempt.provider !== model.provider || attempt.model !== model.modelName) {
    return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型拒绝回执无法核对。')
  }
  return { attempt, httpStatus: failure.data.result.httpStatus }
}

export const PRE_DISPATCH_FAILURE = 'RUNTIME_PRE_DISPATCH_FAILED'
export const retryableUnsent = z.enum([PRE_DISPATCH_FAILURE, 'RUNTIME_CONTENTION_TIMEOUT', 'RUNTIME_UNSENT_SAVE_CONFLICT',
  'P2024', 'P2037', 'P2028'])
const retryableBeforeDispatch = z.enum(['CREDITS_EXHAUSTED', 'CREDITS_RESERVED', 'CREDITS_ACCOUNT_SUSPENDED',
  'CREDITS_GLOBALLY_PAUSED', STALE_PERSONALIZATION_REQUEST, 'MODEL_AUTO_RETRY_EXPIRED', ...retryableUnsent.options])
const unsentRetryResult = z.object({ outcome: z.literal('cancelled'),
  result: z.object({ code: retryableBeforeDispatch, dispatched: z.literal(false) }).strict(),
}).strict()

export async function readRetryableUnsentModel(tx: RuntimeTx, state: Execution, operation: AgentOperation) {
  if (operation.status !== 'cancelled' || operation.kind !== 'provider' || operation.action !== 'workspaceAgent'
    || operation.parentOperationId || operation.id !== state.frame.state.pendingOperationId || operation.taskRootId !== state.root.id) return null
  const receipt = await readUnsentModelReceipt(tx, operation)
  const model = state.configuration.model
  return receipt && receipt.attempt.provider === model.provider && receipt.attempt.model === model.modelName ? receipt : null
}

export async function canRetryUnsentModel(tx: RuntimeTx, state: Execution, operation: AgentOperation) {
  return Boolean(await readRetryableUnsentModel(tx, state, operation))
}

export async function readUnsentModelReceipt(tx: RuntimeTx, operation: AgentOperation, beforeSequence?: bigint) {
  if (operation.status !== 'cancelled' || operation.kind !== 'provider' || operation.action !== 'workspaceAgent'
    || operation.parentOperationId) return null
  const [attempt, otherAttempt] = await tx.agentProviderAttempt.findMany({ where: { operationId: operation.id }, take: 2 })
  if (!attempt || otherAttempt || attempt.attemptKey !== '1' || attempt.status !== 'cancelled'
    || attempt.dispatchedAt || !attempt.completedAt || !attempt.resultHash) return null
  const terminal = unsentRetryResult.safeParse(attempt.result)
  if (!terminal.success) return null
  const { code } = terminal.data.result
  const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `provider.not_dispatched:${attempt.id}` } })
  const verified = event?.taskRootId === operation.taskRootId && (beforeSequence === undefined || event.sequence < beforeSequence)
    && event.operationId === operation.id && event.runId === attempt.runId
    && event.type === 'provider.not_dispatched' && runtimeJson(event.payload).hash === runtimeJson({
      attemptId: attempt.id, requestHash: attempt.requestHash, resultHash: attempt.resultHash, code,
    }).hash && runtimeJson(attempt.result).hash === attempt.resultHash
    && attempt.requestSnapshot && runtimeJson(attempt.requestSnapshot).hash === attempt.requestHash
    && operation.inputSnapshot && runtimeJson(operation.inputSnapshot).hash === operation.inputHash
  return verified ? { attempt, code } : null
}

// Projection is read-only. The current model or usage may have changed since
// the retry, so match the original terminal event and admission in sequence.
export async function isRecordedModelRetry(tx: RuntimeTx, taskRootId: string, operationId: string, before: bigint) {
  const operation = await tx.agentOperation.findFirst({ where: { id: operationId, taskRootId,
    kind: 'provider', action: 'workspaceAgent', parentOperationId: null } })
  if (!operation?.inputSnapshot || runtimeJson(operation.inputSnapshot).hash !== operation.inputHash) return false
  if (operation.status === 'cancelled') return Boolean(await readUnsentModelReceipt(tx, operation, before))
  if (operation.status !== 'failed') return false
  const failure = await readProviderFailureReceipt(tx, taskRootId, operationId, before)
  if (!failure) return false
  if (await hasAuthorRetry(tx, taskRootId, operationId, failure, before)) return true
  if (await hasSeparateModelRetry(tx, taskRootId, operationId, failure, before)) return true
  const confirmation = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `model-route-rejection:${failure.id}` } })
  return confirmation?.taskRootId === taskRootId && confirmation.operationId === operationId && confirmation.runId === failure.runId
    && confirmation.type === 'model.route.rejection_confirmed' && confirmation.sequence < before
    && runtimeJson(confirmation.payload).hash === runtimeJson({ attemptId: failure.id, resultHash: failure.resultHash }).hash
}

// An explicit author action can issue a separate request after a terminal
// HTTP failure. It never converts missing usage to zero or releases a hold.
export function canSeparateFailedUsage(usage: ProviderUsage | null, result: { httpStatus: number; code?: string; cleanQuotaRefusal?: true }) {
  // Malformed usage, redirects and partial responses also produce 'unknown'.
  // Legacy 402 receipts without independent proof of a clean refusal remain pending.
  if (!usage) return result.code !== 'AI_PROVIDER_QUOTA_EXCEEDED' && result.httpStatus !== 402
  return isExplicitlyZeroProviderUsage(usage) || (result.cleanQuotaRefusal === true && result.httpStatus === 402
    && result.code === 'AI_PROVIDER_QUOTA_EXCEEDED' && usage.source === 'unknown'
    && usage.promptTokens === null && usage.completionTokens === null && usage.cacheHitTokens === null && usage.cacheMissTokens === null)
}

// A separate attempt permits progress, never a zero-use settlement or a release of funds.
export async function hasSeparateModelRetry(tx: RuntimeTx, taskRootId: string, operationId: string,
  failure: NonNullable<Awaited<ReturnType<typeof readProviderFailureReceipt>>>, before?: bigint) {
  if (!isTransientModelRejection(failure.rejection)) return false
  const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `model-separate-retry:${failure.id}` } })
  return event?.taskRootId === taskRootId && event.operationId === operationId && event.runId === failure.runId
    && event.type === 'model.transient.separated' && (before === undefined || event.sequence < before)
    && runtimeJson(event.payload).hash === runtimeJson({ attemptId: failure.id, resultHash: failure.resultHash }).hash
    && Boolean(await readProviderFailureReceipt(tx, taskRootId, operationId, event.sequence, failure.resultHash!))
}

export async function hasAuthorRetry(tx: RuntimeTx, taskRootId: string, operationId: string,
  failure: NonNullable<Awaited<ReturnType<typeof readProviderFailureReceipt>>>, before?: bigint) {
  if (failure.rejection.httpStatus < 400 || failure.rejection.httpStatus > 599) return false
  const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `model-author-retry:${failure.id}` } })
  if (!event || event.taskRootId !== taskRootId || event.operationId !== operationId || event.type !== 'model.author_retried'
    || (before !== undefined && event.sequence >= before)) return false
  const parsed = z.object({ attemptId: z.literal(failure.id), resultHash: z.literal(failure.resultHash!),
    failedRunId: z.literal(failure.runId), sourceRunId: z.string(), pauseId: z.string() }).strict().safeParse(event.payload)
  if (!parsed.success) return false
  const resume = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `resume:${parsed.data.pauseId}` } })
  return resume?.type === 'run.resume.queued' && resume.taskRootId === taskRootId && resume.runId === event.runId
    && resume.sequence > event.sequence && z.object({ sourceRunId: z.literal(parsed.data.sourceRunId),
      pauseEventId: z.literal(parsed.data.pauseId), runId: z.literal(event.runId) }).safeParse(resume.payload).success
}

const unavailableResultHash = runtimeJson({ outcome: 'failed', result: { httpStatus: 503 } }).hash

type ProviderFailureDb = Pick<RuntimeTx, 'agentProviderAttempt' | 'agentExecutionOutbox'>

/** Match the terminal HTTP receipt and its event for this exact main request. */
export async function readProviderFailureReceipt(db: ProviderFailureDb, taskRootId: string, operationId: string,
  beforeSequence?: bigint, expectedResultHash?: string) {
  const attempt = await db.agentProviderAttempt.findFirst({
    where: { operationId, attemptKey: '1', status: 'failed', resultHash: expectedResultHash ?? { not: null },
      dispatchedAt: { not: null }, completedAt: { not: null },
      operation: { taskRootId, kind: 'provider', action: 'workspaceAgent', status: 'failed', parentOperationId: null } },
    select: { id: true, runId: true, result: true, resultHash: true, usageReceipt: true },
  })
  if (!attempt?.resultHash || runtimeJson(attempt.result).hash !== attempt.resultHash) return null
  const parsed = rejectedReceipt.safeParse(attempt.result)
  if (!parsed.success) return null
  const resultHash = attempt.resultHash
  const event = await db.agentExecutionOutbox.findFirst({
    where: { eventKey: `result:${attempt.id}:${resultHash}`, taskRootId, operationId, runId: attempt.runId,
      type: 'provider.result.recorded', sequence: { lt: beforeSequence } },
    select: { payload: true },
  })
  return event && runtimeJson(event.payload).hash === runtimeJson({
    attemptId: attempt.id, status: 'failed', resultHash,
  }).hash ? { ...attempt, rejection: parsed.data.result } : null
}

/** A confirmed HTTP failure explains a pause. It does not prove zero usage or permit another dispatch. */
export async function hasProviderServiceUnavailableReceipt(db: ProviderFailureDb,
  taskRootId: string, operationId: string, beforeSequence?: bigint) {
  return Boolean(await readProviderFailureReceipt(db, taskRootId, operationId, beforeSequence, unavailableResultHash))
}

type RejectedRoute = NonNullable<Awaited<ReturnType<typeof readRejectedRoute>>>

export async function confirmRejectedModelRoute(tx: RuntimeTx, taskRootId: string, { attempt }: RejectedRoute) {
  if (attempt.membershipReservedMilli) await tx.agentProviderAttempt.update({ where: { id: attempt.id },
    data: { membershipReservedMilli: 0, membershipReservationExpiresAt: null } })
  await tx.agentExecutionOutbox.upsert({
    where: { eventKey: `model-route-rejection:${attempt.id}` }, update: {},
    create: { id: randomUUID(), taskRootId, operationId: attempt.operationId, runId: attempt.runId,
      eventKey: `model-route-rejection:${attempt.id}`, type: 'model.route.rejection_confirmed',
      payload: { attemptId: attempt.id, resultHash: attempt.resultHash } },
  })
}

export function readOriginalModelPrice(
  model: Pick<Execution['configuration']['model'], 'tier' | 'tokenPrice'>, operation: AgentOperation,
) {
  const billing = (operation.inputSnapshot as { input?: { billing?: unknown } })?.input?.billing
  const price = tokenPriceSchema.safeParse(model.tokenPrice ?? billing)
  return price.success && price.data.modelTier === model.tier ? price.data : null
}

/** Explicit retry can adopt a corrected revision of the same model configuration.
 * The admitted rate and failed operation stay on their original receipts. */
export async function readCorrectedModelForRetry(tx: RuntimeTx, state: Execution, confirmedRejection?: RejectedRoute) {
  const previous = state.configuration.model
  const tier = creditModelTierSchema.parse(previous.tier)
  // Custom routes require the author's selected revision at the resume boundary.
  if (tier === 'custom') return null
  const id = previous.modelConfigId
  const revision = previous.modelConfigRevision
  const pending = state.frame.state.pendingOperationId
  if (!id || !revision || !pending || state.frame.state.phase !== 'awaiting_operation') return null
  const current = await tx.aiModelConfig.findFirst({
    where: { id, ownerUserId: null, enabled: true, archivedAt: null, revision: { gt: revision } },
    select: { revision: true },
  })
  if (!current) return null
  const operation = await tx.agentOperation.findUniqueOrThrow({ where: { id: pending } })
  const rejected = confirmedRejection ?? await readRejectedRoute(tx, state, operation)
  if (!rejected) return null
  const price = readOriginalModelPrice(previous, operation)
  if (!price) return null

  const runtime = selectWeightedModelRuntime(await getModelTierRuntime(tier, state.root.userId, null,
    modelReasoningEffortSchema.parse(previous.reasoningEffort), undefined, false, price))
  if (runtime.tier !== tier || runtime.modelConfigId !== id || runtime.modelConfigRevision !== current.revision) return null

  const modelName = runtime.modelName ?? env.aiTextModel
  const route = { provider: runtime.provider, model: modelName,
    endpoint: `${(runtime.baseUrl ?? env.aiTextBaseUrl).replace(/\/$/, '')}/chat/completions`,
    reasoningEffort: runtime.reasoningEffort,
    ...(runtime.toolCallingProtocol ? { toolCallingProtocol: runtime.toolCallingProtocol } : {}),
    ...(runtime.weightedRoute ? { weightedRoute: runtime.weightedRoute } : {}) }
  const { physicalRouteId: _physicalRoute, weightedRoute: _weightedRoute, toolCallingProtocol: _protocol, draftRecoveryLimit: _oldRecoveryLimit, ...retained } = previous
  return { rejected, configuration: { ...state.configuration, model: { ...retained, modelName, provider: route.provider,
    reasoningEffort: route.reasoningEffort,
    ...(route.toolCallingProtocol ? { toolCallingProtocol: route.toolCallingProtocol } : {}),
    ...(route.weightedRoute ? { weightedRoute: route.weightedRoute } : {}),
    modelConfigRevision: current.revision,
    maxOutputTokens: taskOutputLimit(agentWork(taskSpecSchema.parse(state.originalSpec)), runtime),
    contextWindowTokens: resolveSessionContextWindow(env.agentContextWindowTokens, runtime.contextWindowTokens),
    routeRevision: modelRouteRevision(route), tokenPrice: price } } }
}

export async function advanceRejectedModelRoute(tx: RuntimeTx, lease: RunLeaseToken, state: Execution, operation: AgentOperation,
  recovering?: RejectedRoute) {
  const model = state.configuration.model
  if (model.tier !== 'lite' || lease.parent) return null
  const rejected = recovering ?? await readRejectedRoute(tx, state, operation)
  if (!rejected) return null
  const { attempt, httpStatus } = rejected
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
  const unavailable = new Set(prior.flatMap(item => {
    const data = z.object({ from: z.string(), httpStatus: z.number() }).safeParse(item.payload)
    return data.success && !isTransientModelRejection(data.data) ? [data.data.from] : []
  }))
  const next = routes.find(item => item.id !== currentId && !tried.has(item.id))
    ?? (recovering ? routes.slice(routes.indexOf(current) + 1).concat(routes.slice(0, routes.indexOf(current)))
      .find(route => !unavailable.has(route.id)) : undefined)
    ?? (sameRun || tried.has(currentId) ? undefined : current)
  // The same authenticated, zero-use rejection that permits the next route
  // also ends this attempt's temporary hold; its receipt is kept unchanged.
  if (!recovering) await confirmRejectedModelRoute(tx, lease.taskRootId, rejected)
  if (!next) return { exhaustedRoutes: frame, httpStatus }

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
      from: currentId, to: next.id, httpStatus, historyHash, countsInRun: sameRun,
      attemptId: attempt.id, fromHash: state.head.configurationHash, toHash: configurationHash,
    } } })
  return { refreshed }
}
