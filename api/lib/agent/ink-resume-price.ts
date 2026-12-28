import type { AgentRun } from '@prisma/client'
import { isDeepStrictEqual } from 'node:util'
import { readBoundModelPrice, type TokenPrice } from '../billing/token-price.js'

type Source = Pick<AgentRun, 'modelTier' | 'customModelId' | 'modelPriceSnapshot' | 'modelConfigId'>
type Route = { tier: string; customModelId: string | null; modelConfigId?: string; tokenPrice?: TokenPrice }

// A stored operation still owns its own billing. For subsequent operations,
// keep the checkpoint's frozen price, including the original activity and
// itemized rates. Older checkpoints may have stored it only on the run.
export function inkResumePrice(run: Source, route: Route) {
  if (run.modelTier !== route.tier || run.customModelId !== route.customModelId ||
    run.modelConfigId && route.modelConfigId && run.modelConfigId !== route.modelConfigId) return null
  const admitted = readBoundModelPrice(route.tier, run.modelPriceSnapshot)
  const checkpoint = readBoundModelPrice(route.tier, route.tokenPrice)
  if (run.modelPriceSnapshot !== null && !admitted || route.tokenPrice !== undefined && !checkpoint ||
    admitted && checkpoint && !isDeepStrictEqual(admitted, checkpoint)) return null
  const price = checkpoint ?? admitted
  if (price?.modelTier === 'custom' && price.multiplierBps !== 0) return null
  return { price }
}
