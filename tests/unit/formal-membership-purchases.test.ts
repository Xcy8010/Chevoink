import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyVerifiedMembershipPurchase } from '../../api/lib/membership-purchases'
import { MAX_CREDIT_STORAGE_INT } from '../../api/lib/billing/pricing'
import { packs } from '../../shared/membership'

const mocks = vi.hoisted(() => ({
  account: vi.fn(), update: vi.fn(), findLedger: vi.fn(), createLedger: vi.fn(), findPayment: vi.fn(), createPayment: vi.fn(), findWindow: vi.fn(), updateWindow: vi.fn(),
}))
vi.mock('../../api/lib/credit-policy', () => ({
  creditTransaction: (run: (tx: unknown) => unknown) => run({
    creditAccount: { update: mocks.update }, creditLedgerEntry: { findUnique: mocks.findLedger, create: mocks.createLedger },
    billingPayment: { findUnique: mocks.findPayment, create: mocks.createPayment },
    membershipWindow: { findFirst: mocks.findWindow, update: mocks.updateWindow },
  }),
}))
vi.mock('../../api/lib/credits', () => ({ ensureCreditAccount: mocks.account }))

const paidAt = new Date('2026-12-03T16:00:00Z')
const now = new Date(paidAt.getTime() + 1000)
const account = { userId: 'author', membershipPlan: 'free', subscriptionEndsAt: null, packBalanceMilli: 1000 }
const payment = { userId: account.userId, id: 'receipt', amountFen: 2000, paidAt, channel: 'wechat' as const }
beforeEach(() => {
  vi.resetAllMocks()
  mocks.account.mockResolvedValue({ account, setting: { formalMembershipAt: paidAt } })
  mocks.findLedger.mockResolvedValue(null)
  mocks.findPayment.mockResolvedValue(null)
})

describe('verified internal membership purchase', () => {
  it('links a pack receipt to its owned payment while keeping pack credits separate from bonuses', async () => {
    await applyVerifiedMembershipPurchase({ ...payment, kind: 'pack', pack: 'pack20' }, now)
    await expect(applyVerifiedMembershipPurchase({ ...payment, id:'invalid-price', amountFen:1, kind:'pack', pack:'pack20' }, now)).rejects.toThrow(/价格/)
    const milli = packs.pack20.amount * 1000
    expect(mocks.update).toHaveBeenCalledWith({ where: { userId: account.userId }, data: { packBalanceMilli: { increment: milli } } })
    expect(mocks.createPayment).toHaveBeenCalledWith({ data: { ...payment, product: packs.pack20.name, status: 'paid' } })
    expect(mocks.createLedger).toHaveBeenCalledWith({ data: expect.objectContaining({ deltaMilli: milli, packDeltaMilli: milli,
      metadata: { product: 'pack20' }, idempotencyKey: 'membership-purchase:receipt' }) })
  })

  it('replays an exact receipt and rejects changed payment data before touching the wallet', async () => {
    mocks.findLedger.mockResolvedValue({ userId: account.userId, sourceType: 'pack', kind: 'membership_purchase', metadata: { product: 'pack20' } })
    mocks.findPayment.mockResolvedValue(payment)
    await applyVerifiedMembershipPurchase({ ...payment, kind: 'pack', pack: 'pack20' }, now)
    await expect(applyVerifiedMembershipPurchase({ ...payment, amountFen: 2001, kind: 'pack', pack: 'pack20' }, now))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_PURCHASE_CONFLICT' })
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('reports a verified pack that now exceeds the wallet limit as a purchase conflict', async () => {
    mocks.account.mockResolvedValue({ account: { ...account, packBalanceMilli: MAX_CREDIT_STORAGE_INT }, setting: { formalMembershipAt: paidAt } })
    await expect(applyVerifiedMembershipPurchase({ ...payment, kind: 'pack', pack: 'pack20' }, now))
      .rejects.toMatchObject({ status: 409, code: 'MEMBERSHIP_PACK_CAPACITY' })
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('requires the full new plan price, preserves the old window for settlement and records a downgrade for the next term', async () => {
    const expires = new Date('2027-01-03T16:00:00Z')
    mocks.account.mockResolvedValue({ account: { ...account, membershipPlan: 'plus', subscriptionEndsAt: expires,
      subscriptionStartedAt: paidAt, subscriptionAnchorDay: 4 }, setting: { formalMembershipAt: paidAt } })
    const upgradedAt = new Date('2026-12-20T16:45:00Z')
    const upgrade = { ...payment, kind: 'subscription', paidAt: upgradedAt, plan: 'pro69', amountFen: 6900 } as const
    const quote = { from: 'plus', endsAt: expires, amountFen: 6900 } as const
    await expect(applyVerifiedMembershipPurchase(upgrade, upgradedAt)).rejects.toMatchObject({ code: 'MEMBERSHIP_PRICE_CONFLICT' })
    await expect(applyVerifiedMembershipPurchase({
      ...upgrade, amountFen: 4000, upgradeQuote: { ...quote, amountFen: 4000 },
    }, upgradedAt)).rejects.toMatchObject({ code: 'MEMBERSHIP_PRICE_CONFLICT' })
    for (const upgradeQuote of [
      { ...quote, from: 'pro149' as const },
      { ...quote, endsAt: new Date('2027-01-04T16:00:00Z') },
    ]) {
      await expect(applyVerifiedMembershipPurchase({ ...upgrade, upgradeQuote }, upgradedAt))
        .rejects.toMatchObject({ code: 'MEMBERSHIP_PRICE_CONFLICT' })
    }
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
    expect(mocks.createLedger).not.toHaveBeenCalled()

    await applyVerifiedMembershipPurchase({ ...upgrade, upgradeQuote: quote }, upgradedAt)
    expect(mocks.createPayment.mock.calls[0][0].data).toMatchObject({ amountFen: 6900, product: 'Pro 69' })
    expect(mocks.updateWindow).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenLastCalledWith({ where: { userId: account.userId }, data: expect.objectContaining({ membershipPlan: 'pro69', subscriptionStartedAt: upgradedAt, subscriptionAnchorDay: 21, subscriptionEndsAt: new Date('2027-01-20T16:45:00Z') }) })
    mocks.account.mockResolvedValue({ account: { ...account, membershipPlan: 'pro69', subscriptionEndsAt: expires,
      subscriptionStartedAt: paidAt, subscriptionAnchorDay: 4 }, setting: { formalMembershipAt: paidAt } })
    await applyVerifiedMembershipPurchase({ ...payment, id: 'lower', amountFen: 2900, kind: 'subscription', plan: 'plus' }, now)
    expect(mocks.updateWindow).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenLastCalledWith({ where: { userId: account.userId }, data: expect.objectContaining({
      membershipPlan: 'pro69', subscriptionEndsAt: expires,
      pendingMembershipPlan: 'plus', pendingSubscriptionEndsAt: new Date('2027-02-03T16:00:00Z'),
    }) })
  })
})

it('stacks renewals from the actual date after the 30-day minimum, moves a scheduled downgrade and preserves the week', async () => {
  const row = { ...account, membershipPlan: 'pro69', subscriptionStartedAt: paidAt,
    subscriptionAnchorDay: 31, subscriptionEndsAt: new Date('2027-01-31T03:00:00Z'),
    pendingMembershipPlan: 'plus', pendingSubscriptionEndsAt: new Date('2027-03-02T03:00:00Z') }
  mocks.account.mockResolvedValue({ account: row, setting: { formalMembershipAt: paidAt } })
  mocks.update.mockImplementation(({data}) => Object.assign(row, data))
  for (const [id, end] of [['a','2027-03-02'], ['b','2027-04-02']]) {
    await applyVerifiedMembershipPurchase({ ...payment, id, kind: 'subscription', plan: 'pro69', amountFen: 6900 }, now)
    expect(row.subscriptionEndsAt).toEqual(new Date(end+'T03:00:00Z'))
    expect(row.subscriptionStartedAt).toEqual(paidAt)
  }
  expect(row.pendingSubscriptionEndsAt).toEqual(new Date('2027-05-02T03:00:00Z'))
  expect(mocks.updateWindow).not.toHaveBeenCalled()
})

it('gives a first purchase at the end of a leap-year January at least 30 days', async () => {
  const purchaseAt = new Date('2028-01-31T00:20:00+08:00')
  await applyVerifiedMembershipPurchase({
    ...payment, kind: 'subscription', plan: 'plus', amountFen: 2900, paidAt: purchaseAt,
  }, purchaseAt)
  expect(mocks.update.mock.calls[0][0].data).toMatchObject({
    subscriptionStartedAt: purchaseAt,
    subscriptionEndsAt: new Date('2028-03-01T00:20:00+08:00'),
  })
})

it('starts a new subscription after expiration and rejects shortening prepaid months', async () => {
  const row = { ...account, membershipPlan: 'plus', subscriptionEndsAt: new Date(paidAt.getTime()-1) }
  mocks.account.mockResolvedValue({ account: row, setting: { formalMembershipAt: paidAt } })
  await applyVerifiedMembershipPurchase({ ...payment, kind: 'subscription', plan: 'plus', amountFen: 2900 }, now)
  expect(mocks.update.mock.calls[0][0].data).toMatchObject({subscriptionStartedAt: paidAt, subscriptionEndsAt: new Date('2027-01-03T16:00:00Z')})
  row.subscriptionEndsAt = new Date('2027-03-03T16:00:00Z')
  await expect(applyVerifiedMembershipPurchase({ ...payment, kind: 'subscription', plan: 'pro69', amountFen: 6900,
    upgradeQuote:{from:'plus',endsAt:row.subscriptionEndsAt,amountFen:6900}},now)).rejects.toMatchObject({code:'MEMBERSHIP_TERM_REVIEW'})
  expect(mocks.update).toHaveBeenCalledTimes(1)
})

const boundary = new Date('2027-01-31T03:00:00Z')
const previousStart = new Date('2026-12-31T03:00:00Z')
const nearExpiryAccount = { ...account, membershipPlan: 'plus', subscriptionStartedAt: previousStart, subscriptionEndsAt: boundary }
const renewal = { ...payment, kind: 'subscription', plan: 'plus', amountFen: 2900 } as const

it('extends the existing term and preserves its weekly wallet when a pre-expiry renewal arrives late', async () => {
  mocks.account.mockResolvedValue({ account: nearExpiryAccount, setting: { formalMembershipAt: paidAt } })
  const verifiedPaidAt = new Date(+boundary - 1_000)
  await applyVerifiedMembershipPurchase({ ...renewal, paidAt: verifiedPaidAt }, new Date(+boundary + 60_000))
  expect(mocks.update).toHaveBeenCalledWith({ where: { userId: account.userId }, data: expect.objectContaining({
    membershipPlan: 'plus', subscriptionStartedAt: previousStart, subscriptionEndsAt: new Date('2027-03-02T03:00:00Z'),
  }) })
  expect(mocks.createPayment).toHaveBeenCalledWith({ data: expect.objectContaining({ paidAt: verifiedPaidAt, product: 'Plus · 续费' }) })
  expect(mocks.updateWindow).not.toHaveBeenCalled()
})

it.each([0, 1_000])('starts a fresh term anchored to the verified payment at or after expiry (%d ms)', async offset => {
  mocks.account.mockResolvedValue({ account: nearExpiryAccount, setting: { formalMembershipAt: paidAt } })
  const verifiedPaidAt = new Date(+boundary + offset)
  await applyVerifiedMembershipPurchase({ ...renewal, paidAt: verifiedPaidAt }, new Date(+boundary + 60_000))
  expect(mocks.update).toHaveBeenCalledWith({ where: { userId: account.userId }, data: expect.objectContaining({
    membershipPlan: 'plus', subscriptionStartedAt: verifiedPaidAt,
    subscriptionEndsAt: new Date(+new Date('2027-03-02T03:00:00Z') + offset),
  }) })
  expect(mocks.createPayment).toHaveBeenCalledWith({ data: expect.objectContaining({ paidAt: verifiedPaidAt, product: 'Plus' }) })
  expect(mocks.updateWindow).not.toHaveBeenCalled()
})

it('holds a delayed receipt that would overwrite a newer entitlement or cross tiers', async () => {
  const verifiedPaidAt = new Date(+boundary - 1_000)
  const observedAt = new Date(+boundary + 60_000)
  const renewedLater = { ...nearExpiryAccount, subscriptionStartedAt: boundary, subscriptionEndsAt: new Date('2027-03-02T03:00:00Z') }
  mocks.account.mockResolvedValueOnce({ account: renewedLater, setting: { formalMembershipAt: paidAt } })
  await expect(applyVerifiedMembershipPurchase({ ...renewal, paidAt: verifiedPaidAt }, observedAt))
    .rejects.toMatchObject({ code: 'MEMBERSHIP_PRICE_CONFLICT' })
  mocks.account.mockResolvedValueOnce({ account: nearExpiryAccount, setting: { formalMembershipAt: paidAt } })
  await expect(applyVerifiedMembershipPurchase({ ...renewal, paidAt: verifiedPaidAt, plan: 'pro69', amountFen: 6900,
    upgradeQuote: { from: 'plus', endsAt: boundary, amountFen: 6900 } }, observedAt))
    .rejects.toMatchObject({ code: 'MEMBERSHIP_PRICE_CONFLICT' })
  expect(mocks.update).not.toHaveBeenCalled()
  expect(mocks.createPayment).not.toHaveBeenCalled()
})

it('preserves a paid downgrade already in force when an old-tier renewal arrives late', async () => {
  const queuedDowngrade = { ...nearExpiryAccount, membershipPlan: 'pro69', pendingMembershipPlan: 'plus',
    pendingSubscriptionEndsAt: new Date('2027-03-02T03:00:00Z') }
  mocks.account.mockResolvedValue({ account: queuedDowngrade, setting: { formalMembershipAt: paidAt } })
  const proRenewal = { ...renewal, plan: 'pro69', amountFen: 6900 } as const
  for (const offset of [-1_000, 0]) {
    await expect(applyVerifiedMembershipPurchase({ ...proRenewal, paidAt: new Date(+boundary + offset) }, new Date(+boundary + 60_000)))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_PRICE_CONFLICT' })
  }
  expect(mocks.update).not.toHaveBeenCalled()
  expect(mocks.createPayment).not.toHaveBeenCalled()
  expect(mocks.updateWindow).not.toHaveBeenCalled()
})
