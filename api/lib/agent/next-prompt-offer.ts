import { z } from 'zod'
import { creditModelTierSchema } from '../../../shared/contracts/model-tier.js'
import { weightedRouteSelectionSchema } from '../../../shared/contracts/model-weighted-routes.js'
import { readPlainNextPrompt } from '../../../shared/contracts/agent-next-prompt.js'
import { tokenPriceSchema, type TokenPrice } from '../billing/token-price.js'
import { readHumanAdmission } from './goal-activation-authority.js'
import { allowsModelNextPrompt, allowsNextPrompt } from './next-prompt.js'

export function supplementAdmission(saved: unknown) {
  if (!saved || typeof saved !== 'object' || 'tokenBudget' in saved) return
  const request = readHumanAdmission(saved)?.request
  if (request?.predictNextPrompt && request.supplementNextPrompt && allowsNextPrompt(request.prompt) && allowsModelNextPrompt(request.prompt)) return request
}

export const offerSchema = z.object({ state: z.literal('offered'), tier: creditModelTierSchema, provider: z.string(),
  price: tokenPriceSchema, physicalRouteId: z.string().optional(), customModelId: z.string().optional(), modelName: z.string().min(1), modelConfigId: z.string().optional(), modelConfigRevision: z.number().int().positive().optional(),
  customModelRevision: z.number().int().positive().optional(), weightedRoute: weightedRouteSelectionSchema.optional(), skipCover: z.literal(true).optional() })
export type NextPromptOffer = z.infer<typeof offerSchema>

/** Persist only non-secret route identity alongside the actual terminal commit. */
export function nextPromptOffer(model: { tier: string; provider: string; modelName: string | null; modelConfigId?: string; tokenPrice?: TokenPrice; multiplierBps?: number; physicalRouteId?: string; customModelId?: string | null;
  modelConfigRevision?: number; customModelRevision?: number; weightedRoute?: NextPromptOffer['weightedRoute'] }, skipCover = false): NextPromptOffer | undefined {
  const result = offerSchema.safeParse({ state: 'offered', tier: model.tier, provider: model.provider, modelName: model.modelName,
    price: model.tokenPrice ?? { version: 'credits-v1-exact', modelTier: model.tier, multiplierBps: model.multiplierBps },
    ...(model.physicalRouteId ? { physicalRouteId: model.physicalRouteId } : {}),
    ...(model.customModelId ? { customModelId: model.customModelId } : {}),
    ...(model.modelConfigId ? { modelConfigId: model.modelConfigId, modelConfigRevision: model.modelConfigRevision } : {}),
    ...(model.customModelRevision ? { customModelRevision: model.customModelRevision } : {}),
    ...(model.weightedRoute ? { weightedRoute: model.weightedRoute } : {}), ...(skipCover ? { skipCover: true } : {}) })
  if (!result.success || result.data.price.modelTier !== result.data.tier) return
  if (result.data.tier === 'custom' && (!result.data.customModelId || !result.data.customModelRevision || result.data.price.multiplierBps !== 0)) return
  return result.data
}

export const NEXT_PROMPT_MODEL_TIMEOUT_MS = 45_000
export const NEXT_PROMPT_OBSERVE_MS = NEXT_PROMPT_MODEL_TIMEOUT_MS + 2_000
export function pendingNextPromptSupplement(value: unknown, finishedAt: Date | null): boolean {
  if (!value || typeof value !== 'object' || !('state' in value)) return false
  const since = value.state === 'claimed' && 'claimedAt' in value && typeof value.claimedAt === 'number' ? value.claimedAt
    : value.state === 'offered' ? finishedAt?.getTime() : undefined
  return since !== undefined && Date.now() < since + NEXT_PROMPT_OBSERVE_MS
}

export function supplementedNextPrompt(value: unknown) {
  const ready = z.object({ state: z.literal('ready'), text: z.string() }).safeParse(value)
  return ready.success ? readPlainNextPrompt(ready.data.text) : undefined
}

/** Dispatch from the committed completion, including when the author has closed the panel. */
export function startOfferedNextPrompt(userId: string, sessionId: string, runId: string, durable = false): void {
  void (async () => {
    if (durable) {
      const { publishCommittedHistory } = await import('./runtime-event-projection.js')
      await publishCommittedHistory(userId, runId)
    }
    const { supplementRunNextPrompt } = await import('./next-prompt-supplement.js')
    await supplementRunNextPrompt(userId, sessionId, runId)
  })().catch(() => console.warn('[agent] 输入建议补写未完成', { runId }))
}
