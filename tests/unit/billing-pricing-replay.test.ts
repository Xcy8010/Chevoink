import { describe, expect, it } from 'vitest'
import { evaluatePricingReplay, type PricingReplaySample } from '../../api/lib/billing/pricing-replay.js'

const sample = (promptTokens: number, completionTokens: number): PricingReplaySample => ({
  userKey: 'user', taskKey: 'task', modelTier: 'speed', promptTokens, completionTokens, cacheHitTokens: null, multiplierBps: 10000,
})
const rates = { speed: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } }

describe('frozen candidate fee distribution', () => {
  it('applies membership once on an independent tier and enforces the V1 ceiling per call', () => {
    const tier = 'builtin_0123456789abcdef'
    const candidate = { [tier]: { inputNano: 125000, cacheNano: 31250, outputNano: 1250000 } }
    const usage = { ...sample(10000, 100), modelTier: tier, multiplierBps: 6500, activityBaseBps: 12500 }
    const report = evaluatePricingReplay([{ ...usage, cacheHitTokens: 8000 }, { ...usage, cacheHitTokens: 0 }],
      candidate, { [tier]: 12500 })
    expect(report).toMatchObject({ samples: 2, invalidSamples: 0, oldMilli: 1300, newMilli: 975,
      maximumIncreaseMilli: 0, activationApproved: false, feeDistributionWithinLimits: false })
    expect(evaluatePricingReplay([{ ...usage, cacheHitTokens: 0 }], candidate).maximumIncreaseMilli).toBe(65)
    expect(evaluatePricingReplay([{ ...usage, cacheHitTokens: 0, activityBaseBps: 0 }], candidate).invalidSamples).toBe(1)
  })
  it('replays the explicit price ceiling but never interprets a discount as automatic approval', () => {
    const report = evaluatePricingReplay([{ ...sample(10000, 1000), cacheHitTokens: 0 }],
      { speed: { inputNano: 100000, cacheNano: 25000, outputNano: 1000000 } }, { speed: 10000 })
    expect(report).toMatchObject({ oldMilli: 1000, newMilli: 1000, activationApproved: false })
  })
  it('does not approve activation from an equal-total replay', () => {
    const report = evaluatePricingReplay([sample(10000, 0)], rates)
    expect(report).toMatchObject({ oldMilli: 1000, newMilli: 1000, feeDistributionWithinLimits: true, activationApproved: false })
  })
  it('detects mixed input/output increases and never balance-caps them', () => {
    expect(evaluatePricingReplay([sample(10000, 1000)], rates)).toMatchObject({
      oldMilli: 1000, newMilli: 2000, totalDeviationPercent: 100, feeDistributionWithinLimits: false,
      task: { overFivePercentGroups: 1 },
    })
  })
  it('retains unknown/invalid samples in the failure denominator', () => {
    expect(evaluatePricingReplay([sample(10000, 0), { ...sample(0, 0), promptTokens: null }], rates))
      .toMatchObject({ samples: 2, invalidSamples: 1, feeDistributionWithinLimits: false })
    expect(evaluatePricingReplay([], rates).feeDistributionWithinLimits).toBe(false)
  })
  it('keeps task identities isolated by owner and rejects unknown cache for discounted input', () => {
    expect(evaluatePricingReplay([sample(10000, 0), { ...sample(10000, 0), userKey: 'second' }], rates).task.groups).toBe(2)
    expect(evaluatePricingReplay([sample(10000, 0)], { speed: { ...rates.speed, cacheNano: 10000 } }))
      .toMatchObject({ invalidSamples: 1, feeDistributionWithinLimits: false })
  })
})
