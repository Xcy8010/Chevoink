import { type AgentWork, taskOutputLimit } from './task-output-policy.js'
import { modelReasoningEffortSchema } from '../../../shared/contracts/agent-model-assignments.js'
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
  code: string, selection: ContinueLoopRunModelSelection, work: AgentWork = 'normal') {
  const tier = selection.modelTier
  if (!tier || !['CREDITS_EXHAUSTED', 'CREDITS_RESERVED'].includes(code)) return null
  return resolveInterruptedSelection(tx, userId, selection, previousTier, work)
}

export async function resolveInterruptedSelection(tx: RuntimeTx, userId: string, selection: ContinueLoopRunModelSelection, previousTier?: string, work: AgentWork = 'normal') {
  const tier = selection.modelTier
  if (!tier || tier === 'custom' && (!selection.customModelId || (!previousTier && !selection.customModelRevision)))
    return runtimeError('MODEL_SELECTION_REQUIRED', '请重新选择模型。')
  const customId = tier === 'custom' ? selection.customModelId ?? null : null
  const runtime = selectWeightedModelRuntime(await getModelTierRuntime(tier, userId, customId, selection.reasoningEffort, undefined, true))
  if (runtime.tier !== tier) return runtimeError('MODEL_SELECTION_REQUIRED', '所选模型已不可用，请重新选择。')
  const price = runtime.tokenPrice ?? tokenPriceSchema.parse({ version: 'credits-v1-exact', modelTier: tier, multiplierBps: runtime.multiplierBps })
  if (price.modelTier !== tier || tier === 'custom' && (price.multiplierBps !== 0 || runtime.multiplierBps !== 0))
    return runtimeError('RUNTIME_PRICE_INVALID', '所选模型计费信息不一致。')
  if (previousTier && (runtime.multiplierBps !== 0 || price.version !== 'credits-v1-exact' || price.multiplierBps !== 0)) {
    if (tier === previousTier) return null
    return runtimeError('MODEL_SELECTION_REQUIRED', '本次继续需要选择自定义模型或免费模型，也可以在额度恢复后使用原模型。')
  }
  if (tier === 'custom') {
    if (selection.customModelRevision != null && selection.customModelRevision !== runtime.customModelRevision)
      return runtimeError('MODEL_CONFIGURATION_CHANGED', '自定义模型配置已变更，请重新选择后继续。')
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM ai_model_configs WHERE id = ${customId}
      AND owner_user_id = ${userId} AND revision = ${runtime.customModelRevision} AND enabled = true FOR SHARE`
    if (!rows.length) return runtimeError('MODEL_CONFIGURATION_CHANGED', '自定义模型配置已变化，请重新选择。')
  } else await assertAdmittedModelVersion(tx, runtime)
  return freezeExecutionModel(runtime, customId, runtime.customModelRevision, price,
    taskOutputLimit(work, runtime))
}

type FrozenModel = Awaited<ReturnType<typeof import('./runtime-state.js').readExecutionStateInTransaction>>['configuration']['model']

/** Only the author's Continue can refresh a custom route. A saved preference
 * alone is not consent to send the conversation to a different endpoint. */
export async function resolveCustomContinuation(tx: RuntimeTx, userId: string, original: FrozenModel,
  selection: ContinueLoopRunModelSelection | undefined, prepared: boolean) {
  const selected = selection?.modelTier === 'custom' ? selection : undefined
  const id = selected ? selected.customModelId : original.customModelId
  if (selection?.modelTier && !selected)
    return runtimeError('CUSTOM_MODEL_SELECTION_REQUIRED', '请使用自定义模型继续原任务。如需改用内置模型，请发送新要求。')
  if (!id || selected && !selected.customModelRevision) {
    return runtimeError('MODEL_CONFIGURATION_CHANGED', '请重新选择要继续使用的自定义模型。')
  }
  const [locked] = await tx.$queryRaw<{ revision: number }[]>`SELECT revision FROM ai_model_configs
    WHERE id = ${id} AND owner_user_id = ${userId} AND enabled = true AND archived_at IS NULL FOR SHARE`
  if (!locked) return runtimeError('CUSTOM_MODEL_NOT_FOUND', '自定义模型已停用或删除，请重新选择后继续。')
  if (selected && selected.customModelRevision !== locked.revision)
    return runtimeError('MODEL_CONFIGURATION_CHANGED', '自定义模型配置已变更，请重新选择后继续。')
  const same = id === original.customModelId
  const effort = selected?.reasoningEffort ?? (same ? modelReasoningEffortSchema.parse(original.reasoningEffort) : undefined)
  if (same && locked.revision === original.customModelRevision && effort === original.reasoningEffort) return null
  const runtime = await getModelTierRuntime('custom', userId, id, effort)
  if (runtime.tier !== 'custom' || runtime.customModelRevision !== locked.revision || runtime.multiplierBps !== 0)
    return runtimeError('MODEL_CONFIGURATION_CHANGED', '自定义模型配置已变更，请重新选择后继续。')
  const price = original.tokenPrice ?? tokenPriceSchema.parse({ version: 'credits-v1-exact', modelTier: 'custom', multiplierBps: 0 })
  if (price.modelTier !== 'custom' || price.multiplierBps !== 0)
    return runtimeError('RUNTIME_PRICE_INVALID', '原自定义模型计费信息不一致。')
  const next = freezeExecutionModel(runtime, id, locked.revision, price,
    Math.min(env.aiTextMaxOutputTokens, runtime.maxOutputTokens ?? env.aiTextMaxOutputTokens))
  const unchanged = same && next.routeRevision === original.routeRevision
  if (!unchanged && prepared)
    return runtimeError('MODEL_PREPARED_ROUTE_CHANGED', '已有待发送的请求，请恢复原模型配置后继续，或发送新要求。')
  if (!unchanged && !selected)
    return runtimeError('MODEL_CONFIGURATION_CHANGED', '自定义模型配置已变更，请重新选择后继续。')
  return prepared ? { ...original, customModelRevision: locked.revision } : next
}
