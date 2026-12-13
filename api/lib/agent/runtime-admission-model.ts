import { env } from '../../config/env.js'
import { getModelTierRuntime } from '../credits.js'
import { selectWeightedModelRuntime } from '../model-weighted-routing.js'
import { assertAdmittedModelVersion } from '../model-lifecycle.js'
import { tokenPriceSchema, type TokenPrice } from '../billing/token-price.js'
import type { ContinueLoopRunModelSelection } from './run-service.js'
import { runtimeError, type RuntimeTx } from './runtime-common.js'
import { modelRouteRevision } from './runtime-model-cursor.js'

type Runtime = Awaited<ReturnType<typeof getModelTierRuntime>>

// Only persist the route fingerprint and public execution capabilities, never credentials.
export function freezeExecutionModel(runtime: Runtime, customModelId: string | null, customModelRevision: number | undefined,
  storedPrice: TokenPrice | undefined, maxOutputTokens: number) {
  return { ...(runtime.modelConfigId ? { modelConfigId: runtime.modelConfigId, modelConfigRevision: runtime.modelConfigRevision } : {}),
    ...(customModelRevision ? { customModelRevision } : {}),
    ...(storedPrice ? { tokenPrice: storedPrice } : {}), ...(runtime.weightedRoute ? { weightedRoute: runtime.weightedRoute } : {}), tier: runtime.tier, provider: runtime.provider, modelName: runtime.modelName ?? env.aiTextModel,
    customModelId: runtime.tier === 'custom' ? customModelId : null,
    ...(runtime.toolCallingProtocol ? { toolCallingProtocol: runtime.toolCallingProtocol } : {}),
    maxOutputTokens, contextWindowTokens: runtime.contextWindowTokens ?? env.agentContextWindowTokens,
    ...(!env.aiTextOutputLimitExplicit && runtime.maxOutputTokens && runtime.maxOutputTokens > maxOutputTokens
      ? { draftRecoveryLimit: Math.min(runtime.maxOutputTokens, 2 * maxOutputTokens) } : {}),
    reasoningEffort: runtime.reasoningEffort, routeRevision: modelRouteRevision({ provider: runtime.provider, model: runtime.modelName ?? env.aiTextModel,
      endpoint: `${(runtime.baseUrl ?? env.aiTextBaseUrl).replace(/\/$/, '')}/chat/completions`, reasoningEffort: runtime.reasoningEffort,
      ...(runtime.toolCallingProtocol ? { toolCallingProtocol: runtime.toolCallingProtocol } : {}),
      ...(runtime.weightedRoute ? { weightedRoute: runtime.weightedRoute } : {}) }) }
}

/** Called only for a verified, undispatched main request. The original operation
 * keeps its price. A new selection may not silently authorize paid usage. */
export async function resolveCreditRetryModel(tx: RuntimeTx, userId: string, previousTier: string,
  code: string, selection: ContinueLoopRunModelSelection) {
  const tier = selection.modelTier
  if (!tier || !['CREDITS_EXHAUSTED', 'CREDITS_RESERVED'].includes(code)) return null
  const customId = tier === 'custom' ? selection.customModelId ?? null : null
  const runtime = selectWeightedModelRuntime(await getModelTierRuntime(tier, userId, customId, selection.reasoningEffort, undefined, true))
  if (runtime.tier !== tier) return runtimeError('MODEL_SELECTION_REQUIRED', '所选模型已不可用，请重新选择。')
  const price = runtime.tokenPrice ?? tokenPriceSchema.parse({ version: 'credits-v1-exact', modelTier: tier, multiplierBps: runtime.multiplierBps })
  if (runtime.multiplierBps !== 0 || price.version !== 'credits-v1-exact' || price.multiplierBps !== 0 || price.modelTier !== tier) {
    if (tier === previousTier) return null
    return runtimeError('MODEL_SELECTION_REQUIRED', '本次继续需要选择自定义模型或免费模型，也可以在额度恢复后使用原模型。')
  }
  if (tier === 'custom') {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM ai_model_configs WHERE id = ${customId}
      AND owner_user_id = ${userId} AND revision = ${runtime.customModelRevision} AND enabled = true FOR SHARE`
    if (!rows.length) return runtimeError('MODEL_CONFIGURATION_CHANGED', '自定义模型配置已变化，请重新选择。')
  } else await assertAdmittedModelVersion(tx, runtime)
  return freezeExecutionModel(runtime, customId, runtime.customModelRevision, price,
    Math.min(env.aiTextMaxOutputTokens, runtime.maxOutputTokens ?? env.aiTextMaxOutputTokens))
}
