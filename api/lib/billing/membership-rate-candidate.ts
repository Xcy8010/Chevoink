import { V2_PRICING_VERSION } from './pricing.js'
import type { TokenPrice } from './token-price.js'

const membershipMultipliersBps = { standard: 10000, speed: 15000, performance: 16000, ultimate: 19000 } as const
type CandidateTier = keyof typeof membershipMultipliersBps

/** Inputs for the existing rate-card lifecycle. No activation or rate lookup
 * calls this candidate factory. Rates are nano-Credits per token. */
export function membershipRateCandidate(modelTier: CandidateTier, rateCardId: string): TokenPrice {
  const multiplierBps = membershipMultipliersBps[modelTier]
  return { version: V2_PRICING_VERSION, rateCardId, modelTier, multiplierBps,
    rates: { inputNano: 200 * multiplierBps / 10, cacheNano: 40 * multiplierBps / 10, outputNano: 800 * multiplierBps / 10 } }
}

export function membershipSpeedMultiplierBps(now: Date) {
  const hour = new Date(now.getTime() + 8 * 60 * 60 * 1000).getUTCHours()
  return hour >= 20 || hour < 8 ? 12000 : membershipMultipliersBps.speed
}
