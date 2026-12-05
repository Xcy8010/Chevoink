/** Transport projection for Agent events and response objects. Stored tool and
 * settlement receipts are immutable and must never use this projection. */
const privateBillingFields = new Set([
  'billingSnapshot', 'tokenPrice', 'pricing', 'basePricing', 'rates', 'rateCardId',
  'amountMilli', 'chargedMilli', 'remainingMilli', 'shortfallMilli', 'reservedCreditMilli',
  'creditChargeMilli', 'creditsMilli', 'creditsUsedMicros', 'chargedCreditsMilli', 'perCallCredits',
  'dailyAllowance', 'dailyUsed', 'dailyRemaining', 'totalRemaining', 'netCharged', 'pendingRefund',
  'cumulativeSpent', 'cumulativeEarned', 'peakDailySpent', 'creditsSpent',
])

export function omitAgentCreditAmounts(key: string, value: unknown): unknown {
  if (privateBillingFields.has(key)) return undefined
  // Account history tool results can be nested as objects in saved message parts.
  if (key === 'credits' && (typeof value === 'number' || typeof value === 'string')) return undefined
  return value
}
