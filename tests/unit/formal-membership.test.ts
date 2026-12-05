import { scopeMembershipReservations } from '../../api/lib/membership-reservations'
import type { CreditAccount, Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { splitWalletCharge, activeMembershipTerm, addBeijingCalendarMonth, isFormalMembership, membershipWindowEndsAt, paidMembershipTermEndsAt, presentMembershipTag, readMembershipWindow } from '../../api/lib/membership-wallet'
import { membershipRateCandidate, membershipSpeedMultiplierBps } from '../../api/lib/billing/membership-rate-candidate'
import { calculateV2UserChargeMilli } from '../../api/lib/billing/pricing'
import { omitAgentCreditAmounts } from '../../api/lib/public-credit-privacy'

describe('formal membership windows', () => {
  it.each([
    ['2026-12-05', '2027-01-05'],
    ['2027-01-31', '2027-03-02'],
    ['2028-01-31', '2028-03-01'],
    ['2027-02-28', '2027-03-30'],
    ['2027-03-31', '2027-04-30'],
  ])('adds a calendar month and at least 30 days from %s', (start, end) => {
    expect(paidMembershipTermEndsAt(new Date(start + 'T00:20:00+08:00'))).toEqual(new Date(end + 'T00:20:00+08:00'))
  })

  it('uses Beijing month boundaries and clamps the calendar day in leap and regular years', () => {
    expect(membershipWindowEndsAt(new Date('2024-01-30T18:20:00Z'), 'free').toISOString()).toBe('2024-02-28T18:20:00.000Z')
    expect(membershipWindowEndsAt(new Date('2026-01-30T18:20:00Z'), 'free').toISOString()).toBe('2026-02-27T18:20:00.000Z')
    expect(addBeijingCalendarMonth(new Date('2026-02-27T18:20:00Z'), 31).toISOString()).toBe('2026-03-30T18:20:00.000Z')
    expect(membershipWindowEndsAt(new Date('2026-01-30T18:20:00Z'), 'plus').toISOString()).toBe('2026-02-06T18:20:00.000Z')
  })

  it('activates the cutover exactly and counts eligible Beijing dates without admitting later signups', () => {
    const at = new Date('2026-12-03T16:00:00Z')
    const before = new Date(at.getTime() - 1)
    expect(isFormalMembership(null, at)).toBe(false)
    expect(isFormalMembership(at, before)).toBe(false)
    expect(isFormalMembership(at, at)).toBe(true)
    expect(presentMembershipTag(null, new Date('2026-12-02T15:59:59Z'), at, at)).toEqual({ plan: 'free', remainingDays: null, betaDays: 2 })
    expect(presentMembershipTag(null, at, at, at).betaDays).toBeNull()
  })

  it('switches to a scheduled downgrade only at expiry then returns to Free without another purchase', () => {
    const cut = new Date('2026-12-03T16:00:00Z'), final = new Date('2027-01-03T16:00:00Z')
    const account = { membershipPlan: 'pro149', subscriptionEndsAt: cut, pendingMembershipPlan: 'plus', pendingSubscriptionEndsAt: final } as const
    expect(activeMembershipTerm(account, new Date(cut.getTime() - 1)).plan).toBe('pro149')
    expect(activeMembershipTerm(account, cut)).toEqual({ plan: 'plus', startedAt: cut, endsAt: final, pending: true })
    expect(activeMembershipTerm(account, final).plan).toBe('free')
  })

  it('does not start a window on read and fences first billable use through the account', async () => {
    const findFirst = vi.fn().mockResolvedValue(null)
    const create = vi.fn().mockImplementation(({ data }) => Promise.resolve(data))
    const update = vi.fn()
    const tx = { membershipWindow: { findFirst, create }, creditAccount: { update } } as unknown as Prisma.TransactionClient
    const account = { userId: 'u', membershipPlan: 'free', subscriptionEndsAt: null, freeDailyWithheld: false } as CreditAccount
    const now = new Date('2027-01-31T00:20:00+08:00')
    expect(await readMembershipWindow(tx, account, now)).toBeNull()
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(await readMembershipWindow(tx, account, now, true)).toMatchObject({
      plan: 'free', allowanceMilli: 450_000, startedAt: now, endsAt: new Date('2027-02-28T00:20:00+08:00'),
    })
    expect(update).toHaveBeenCalledWith({ where: { userId: 'u' }, data: { membershipRevision: { increment: 1 } } })
    expect(await readMembershipWindow(tx, { ...account, freeDailyWithheld: true }, now, true)).toBeNull()
    expect(create).toHaveBeenCalledTimes(1)
  })
})

describe('formal pricing evidence and transport', () => {
  it('matches the candidate rates and applies the 极速 evening factor exactly once', () => {
    for (const [tier, expected] of [['standard', 2640], ['speed', 3960], ['performance', 4224], ['ultimate', 5016]] as const) {
      const price = membershipRateCandidate(tier, 'candidate')
      if (price.version !== 'credits-v2-itemized') throw new Error('Expected a candidate V2 price')
      expect(calculateV2UserChargeMilli(10_000, 2_000, 6_000, price.rates)).toBe(expected)
      if (tier === 'speed') {
        const before20 = new Date('2026-12-04T11:59:59Z'), at20 = new Date('2026-12-04T12:00:00Z')
        expect(membershipSpeedMultiplierBps(before20)).toBe(15000)
        expect(membershipSpeedMultiplierBps(at20)).toBe(12000)
        expect(membershipSpeedMultiplierBps(new Date('2026-12-05T00:00:00Z'))).toBe(15000)
        expect(calculateV2UserChargeMilli(10_000, 2_000, 6_000, price.rates, undefined,
          { baseMultiplierBps: 15000, effectiveMultiplierBps: membershipSpeedMultiplierBps(at20) })).toBe(3168)
      }
    }
  })

  it('drops nested Agent pricing and wallet totals while keeping tool text, tokens, and numeric bonuses', () => {
    const payload = { type: 'goal.snapshot', snapshot: { creditsUsedMicros: '1234', tokensUsed: '3500',
      account: { bonusRemaining: 20, dailyAllowance: 450, totalRemaining: 0 }, tool: { pricing: { rate: 2 }, chargedMilli: 1000 } },
      delta: '用户的正文', sequence: 7 }
    const projected = JSON.parse(JSON.stringify(payload, omitAgentCreditAmounts))
    expect(projected).toEqual({ type: 'goal.snapshot', snapshot: { tokensUsed: '3500', account: { bonusRemaining: 20 }, tool: {} },
      delta: '用户的正文', sequence: 7 })
    expect(payload.snapshot.creditsUsedMicros).toBe('1234')
  })
})

it('keeps old-window settlement independent of new-window holds and reserves only shared overflow', () => {
  const old = { legacy: false, windowId: 'old', planRemainingMilli: 5_000, sharedMilli: 2_000 }
  expect(scopeMembershipReservations([{ legacy: false, windowId: 'new', heldMilli: 20_000n, planRemainingMilli: 450_000 }], old))
    .toEqual({ planMilli: 5_000, totalMilli: 7_000 })
  expect(scopeMembershipReservations([{ legacy: false, windowId: 'new', heldMilli: 2_000n, planRemainingMilli: 1_000 }], old))
    .toEqual({ planMilli: 5_000, totalMilli: 6_000 })
  expect(scopeMembershipReservations([{ legacy: false, windowId: 'old', heldMilli: 4_000n, planRemainingMilli: 5_000 }], old))
    .toEqual({ planMilli: 1_000, totalMilli: 3_000 })
})

it('continues a charge and subsequent calls across plan, bonus and purchased balances', () => {
  let period = 5, bonus = 12, pack = 30
  for (const [request, expected] of [[9,38],[15,23],[22,1],[3,0]] as const) {
    const {totalMilli} = scopeMembershipReservations([], {legacy:false, planRemainingMilli:period, sharedMilli:bonus+pack})
    expect(totalMilli).toBeGreaterThan(0)
    const charge = splitWalletCharge(request,totalMilli,period,bonus)
    period -= charge.dailyCharge
    bonus -= charge.bonusCharge
    pack -= charge.packCharge
    expect(period).toBe(0)
    expect(bonus).toBe(Math.max(0,expected-30))
    expect(pack).toBe(Math.min(30,expected))
  }
})
