import { addAbortListener } from 'node:events'
import { resolveWeightedModelRuntime } from '../model-weighted-routing.js'
import { resolveDurablePhysicalRoute } from './runtime-model-failover.js'
import { z } from 'zod'
import { weightedRouteSelectionSchema, type WeightedRouteSelection } from '../../../shared/contracts/model-weighted-routes.js'
import { supportsReviewJsonObject } from '../ai-response-format.js'
import { creditModelTierSchema } from '../../../shared/contracts/credits.js'
import type { CreditModelTier, ModelReasoningEffort } from '../../../shared/contracts/credits.js'
import { env } from '../../config/env.js'
import { chatWithTools, resolveTextOutputTokenParameter, type ChatCompletionResult } from '../ai-service.js'
import { getModelTierRuntime } from '../credits.js'
import { runtimeError, runtimeJson, type RuntimeTx } from './runtime-common.js'
import { withManuscriptRunLease, withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { beginDurableChat } from './runtime-provider.js'
import { reviewReasoningForRoute, reviewReasoningSchema } from '../review-reasoning-capability.js'
import type { AuxiliaryModelStep } from './runtime-auxiliary-model.js'
import type { DurableTokenPrice } from './runtime-settlement.js'
import type { ToolContext } from './tools/types.js'
import { estimateChatMessagesTokens, resolveDurableInputLimit, resolveSessionContextWindow } from './context-budget.js'

const auxiliaryTierSchema = creditModelTierSchema
const reasoningEffortSchema = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

export const auxiliaryRouteSchema = z.object({
  modelConfigId: z.string().min(1).max(64).optional(), modelConfigRevision: z.number().int().positive().optional(),
  weightedRoute: weightedRouteSelectionSchema.optional(),
  physicalRouteId: z.string().min(1).max(64).optional(),
  /** Optional fields keep pre-G22 operation snapshots hash-stable. */
  tier: auxiliaryTierSchema.optional(),
  customModelId: z.string().min(1).nullable().optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  honorReasoningEffort: z.literal(true).optional(),
  reviewReasoning: reviewReasoningSchema.optional(),
  /** Absent on old routes: never retrofit their original request contract. */
  responseFormat: z.literal('json_object').optional(),
  provider: z.string(), model: z.string(), baseUrl: z.string(), maxOutputTokens: z.number().int().positive(),
}).strict().superRefine((value, ctx) => {
  if (value.tier === 'custom' && !value.customModelId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customModelId'], message: '自定义辅助模型缺少模型身份。' })
})

export type DurableAuxiliaryModelSelection = {
  tokenPrice?: import('../billing/token-price.js').TokenPrice
  modelConfigId?: string
  modelConfigRevision?: number
  weightedRoute?: WeightedRouteSelection
  physicalRouteId?: string
  tier: CreditModelTier
  customModelId: string | null
  reasoningEffort: ModelReasoningEffort
}

type ReviewRuntimeInput = {
  userId: string
  novelId?: string | null
  runId?: string
  modelRuntime?: ToolContext['modelRuntime']
  modelSelection?: DurableAuxiliaryModelSelection & Partial<Pick<NonNullable<ToolContext['modelSelection']>, 'provider' | 'modelName'>>
  modelAssignments?: import('../../../shared/contracts/agent-model-assignments.js').FrozenModelAssignments
  task?: 'continuity' | 'quality'
}

/** New checks follow the admitted complete runtime, including paid models.
 * Native adapters may supply only the frozen selected identity; resolve that
 * exact tier/account instead of minting an independent speed critic. */
async function resolveReviewRuntime(input: ReviewRuntimeInput, nativeIdentity: boolean) {
  // Review task assignments cannot replace the current admitted model or price.
  const selected = input.modelSelection
  if (!input.modelRuntime && !selected || selected?.tier === 'custom' && !selected.customModelId) {
    return runtimeError('RUNTIME_MODEL_ADAPTER_REQUIRED', '检查缺少原任务已选择的完整模型身份，未派发模型请求。')
  }
  const weighted = input.modelRuntime ?? resolveWeightedModelRuntime(await getModelTierRuntime(selected!.tier, input.userId, selected!.customModelId, selected!.reasoningEffort, input.runId ? { userId: input.userId, runId: input.runId, modelConfigId: selected?.modelConfigId, modelConfigRevision: selected?.modelConfigRevision, provider: selected?.provider, modelName: selected?.modelName } : undefined, false, selected?.tokenPrice), selected?.weightedRoute)
  const runtime = selected?.physicalRouteId ? await resolveDurablePhysicalRoute(weighted, selected) : weighted
  const selection = selected ?? { tier: runtime.tier, customModelId: null, reasoningEffort: runtime.reasoningEffort }
  if (nativeIdentity && selection.tier === 'custom' && !selection.customModelId) return runtimeError('RUNTIME_MODEL_ADAPTER_REQUIRED', '辅助模型未能继承原任务的模型身份。')
  if (selection.tier !== runtime.tier || selection.reasoningEffort !== runtime.reasoningEffort
    || selected?.provider !== undefined && selected.provider !== runtime.provider
    || selected?.modelName !== undefined && selected.modelName !== (runtime.modelName ?? env.aiTextModel)) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '原任务的检查模型身份已变化，不能替换供应商或模型。')
  return { runtime, selection: { ...selection, reasoningEffort: runtime.reasoningEffort } }
}

/** Legacy main/inline calls already carry owned credentials/capabilities; a
 * custom runtime needs no reconstructed model ID for its in-process request. */
export async function resolveReviewModelRuntime(input: ReviewRuntimeInput) {
  return (await resolveReviewRuntime(input, false)).runtime
}

export async function resolveDurableAuxiliaryRuntime(input: ReviewRuntimeInput) {
  return resolveReviewRuntime(input, true)
}

export function auxiliaryRouteForRuntime(runtime: NonNullable<ToolContext['modelRuntime']> & { honorAssignedReasoning?: true }, selection: DurableAuxiliaryModelSelection, maxOutputTokens: number) {
  const reviewReasoning = reviewReasoningForRoute(runtime)
  return auxiliaryRouteSchema.parse({
    ...(reviewReasoning ? { reviewReasoning } : {}),
    ...(runtime.modelConfigId ? { modelConfigId: runtime.modelConfigId, modelConfigRevision: runtime.modelConfigRevision } : {}),
    ...(runtime.weightedRoute ? { weightedRoute: runtime.weightedRoute } : {}),
    ...(runtime.physicalRouteId ? { physicalRouteId: runtime.physicalRouteId } : {}), tier: selection.tier,
    customModelId: selection.tier === 'custom' ? selection.customModelId : null,
    reasoningEffort: runtime.reasoningEffort,
    ...(runtime.honorAssignedReasoning ? { honorReasoningEffort: true as const } : {}),
    provider: runtime.provider,
    model: runtime.modelName ?? env.aiTextModel,
    baseUrl: runtime.baseUrl ?? env.aiTextBaseUrl,
    ...(supportsReviewJsonObject(runtime.baseUrl ?? env.aiTextBaseUrl, runtime.modelName ?? env.aiTextModel) ? { responseFormat: 'json_object' as const } : {}),
    maxOutputTokens,
  })
}

const receivingReviewReceipts = new Map<string, Promise<ChatCompletionResult>>()

async function waitForReviewReceipt<T>(receipt: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted()
  let listener: ReturnType<typeof addAbortListener> | undefined
  const stop = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason))
  })
  try { return await Promise.race([receipt, stop]) }
  finally { listener?.[Symbol.dispose]() }
}

export async function waitForDurableReviewReceipt(lease: RunLeaseToken, operationKey: string, signal: AbortSignal) {
  const receiving = receivingReviewReceipts.get(`${lease.taskRootId}:${operationKey}`)
  // Read the saved outcome with today's lease even if the old heartbeat rejected.
  if (receiving) await waitForReviewReceipt(receiving.catch(() => undefined), signal)
}

/** Replay original paid results without resolving today's credentials. Only new
 * dispatch checks current business state and the frozen provider route. */
export async function callDurableAuxiliary(input: {
  lease: RunLeaseToken; parentOperationId: string; step: AuxiliaryModelStep;
  route: z.infer<typeof auxiliaryRouteSchema>; price: DurableTokenPrice;
  system: string; content: string; temperature: number; signal: AbortSignal;
  reviewRetry?: { key: string; request?: { endpoint: string; body: Record<string, unknown> } }
  assertCurrent: (tx: RuntimeTx) => Promise<void>;
}, silentRetries = 0): Promise<ChatCompletionResult> {
  input = { ...input, lease: { ...input.lease }, route: { ...input.route }, price: structuredClone(input.price) }
  const lease = { ...input.lease }, { step, system, content, temperature } = input
  input.signal.throwIfAborted()
  const key = input.reviewRetry?.key ?? `aux:${input.parentOperationId}:${step}`
  const receiptKey = `${lease.taskRootId}:${key}`
  const retainReceipt = !lease.parent && (step === 'continuity_critic' || step === 'quality_critic')
  const existing = await withRunLease(lease, async tx => {
    const op = await tx.agentOperation.findUnique({ where: { taskRootId_operationKey: { taskRootId: lease.taskRootId, operationKey: key } } })
    if (!op) return null
    if (runtimeJson(op.inputSnapshot).hash !== op.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '独立模型原请求损坏。')
    const latest = await tx.agentProviderAttempt.findFirst({ where: { operationId: op.id }, orderBy: { createdAt: 'desc' }, include: { usageReceipt: true } })
    const { retryableUnsentAuxiliary } = await import('./runtime-operations.js')
    return { ...op, retryUnsent: !!latest && latest.status === 'cancelled' && !latest.dispatchedAt
      && retryableUnsentAuxiliary((latest.result as { result?: { code?: string } } | null)?.result?.code) }
  })
  if (!input.route || !input.price) return runtimeError('RUNTIME_RECEIPT_INVALID', '独立模型路由或价目缺失。')
  const execution = { lease, operationKey: key, parentOperationId: input.parentOperationId, auxiliaryStep: step, attemptKey: '1', price: input.price }
  if (existing && existing.status !== 'prepared' && !existing.retryUnsent) {
    const saved = z.object({ input: z.object({ request: z.record(z.string(), z.unknown()) }) }).parse(existing.inputSnapshot)
    if (retainReceipt) await waitForDurableReviewReceipt(lease, key, input.signal)
    const replay = await beginDurableChat({ execution, userId: lease.userId, agentRunId: lease.runId, action: step, provider: input.route.provider, model: input.route.model,
      request: runtimeJson(saved.input.request).value, price: input.price, admit: async () => runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原请求不得再次派发。') })
    if (!replay.replay) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原请求尚无完整结果。')
    return replay.replay
  }
  const preparedRequest = existing ? z.object({ input: z.object({ request: z.object({ endpoint: z.string(), body: z.record(z.string(), z.unknown()) }) }) }).parse(existing.inputSnapshot).input.request : input.reviewRetry?.request
  await withManuscriptRunLease(lease, input.assertCurrent, step.startsWith('continuity_') || step.startsWith('quality_') ? { timeoutMs: 20_000 } : undefined)
  const routeTier = (input.route.tier ?? 'speed') as CreditModelTier
  const routeCustomModelId = input.route.customModelId ?? null
  const routeReasoningEffort = (input.route.reasoningEffort ?? 'low') as ModelReasoningEffort
  const weighted = resolveWeightedModelRuntime(await getModelTierRuntime(routeTier, lease.userId, routeTier === 'custom' ? routeCustomModelId : null, routeReasoningEffort, { userId: lease.userId, runId: lease.runId, modelConfigId: input.route.modelConfigId, modelConfigRevision: input.route.modelConfigRevision, provider: input.route.provider, modelName: input.route.model }, false, input.price), input.route.weightedRoute)
  const runtime = await resolveDurablePhysicalRoute(weighted, { ...input.route, tier: routeTier })
  if (runtime.tier !== routeTier || runtime.reasoningEffort !== routeReasoningEffort
    || input.price.modelTier !== routeTier
    || runtime.provider !== input.route.provider || (runtime.modelName ?? env.aiTextModel) !== input.route.model
    || (runtime.baseUrl ?? env.aiTextBaseUrl) !== input.route.baseUrl) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '原独立复核路由已变化，不能发送给另一模型。')
  const window = preparedRequest ? runtime.contextWindowTokens ?? env.agentContextWindowTokens
    : resolveSessionContextWindow(env.agentContextWindowTokens, runtime.contextWindowTokens)
  const inputLimit = resolveDurableInputLimit(window, input.route.maxOutputTokens)
  if (!inputLimit || estimateChatMessagesTokens([{ role: 'system', content: system }, { role: 'user', content }]) > inputLimit) {
    return runtimeError('RUNTIME_CONTEXT_LIMIT', '独立复核输入超过模型窗口，未派发请求；不能截掉正文后声称完成全文检查。')
  }
  input.signal.throwIfAborted()
  if (retainReceipt && receivingReviewReceipts.has(receiptKey)) {
    await waitForDurableReviewReceipt(lease, key, input.signal)
    return callDurableAuxiliary(input, silentRetries)
  }
  const response = chatWithTools({ observedContextWindow: window, observedModelRevision: runtime.modelConfigRevision, weightedRoute: runtime.weightedRoute, physicalRouteId: runtime.physicalRouteId, messages: [{ role: 'system', content: system }, { role: 'user', content }], tools: [], provider: input.route.provider, model: input.route.model,
    providerBaseUrl: input.route.baseUrl, providerApiKey: runtime.apiKey, reasoningEffort: runtime.reasoningEffort, temperature, maxOutputTokens: input.route.maxOutputTokens, signal: input.signal,
    boundedReview: !input.route.honorReasoningEffort, thinkingEnabled: runtime.thinkingEnabled, reasoningParameterMode: runtime.reasoningParameterMode,
    reasoningEfforts: [...runtime.reasoningEfforts],
    responseFormat: input.route.responseFormat, reviewReasoning: input.route.reviewReasoning,
    outputTokenParameter: resolveTextOutputTokenParameter(runtime.outputTokenParameter, { provider: input.route.provider, providerBaseUrl: input.route.baseUrl, model: input.route.model }, true),
    preparedAuxiliaryRequest: preparedRequest, durableExecution: execution, retainReviewReceipt: retainReceipt ? true : undefined,
    usageLog: { userId: lease.userId, agentRunId: lease.runId, action: step, modelTier: routeTier, multiplierBps: input.price.multiplierBps } })
  try {
    if (!retainReceipt) return await response
    const receipt = response.finally(() => receivingReviewReceipts.delete(receiptKey))
    receivingReviewReceipts.set(receiptKey, receipt)
    return await waitForReviewReceipt(receipt, input.signal)
  } catch (error) {
    input.signal.throwIfAborted()
    const { retryableUnsentAuxiliary } = await import('./runtime-operations.js')
    const code = (error as { code?: string })?.code
    if (silentRetries >= 2 || !retryableUnsentAuxiliary(code)) throw error
    const safe = await withRunLease(lease, async tx => {
      const latest = await tx.agentProviderAttempt.findFirst({ where: { operation: { taskRootId: lease.taskRootId, operationKey: key } }, orderBy: { createdAt: 'desc' }, include: { usageReceipt: true } })
      return latest?.status === 'cancelled' && !latest.dispatchedAt
    })
    if (!safe) throw error
    await (await import('node:timers/promises')).setTimeout(250 * (silentRetries + 1), undefined, { signal: input.signal })
    return callDurableAuxiliary(input, silentRetries + 1)
  }
}
