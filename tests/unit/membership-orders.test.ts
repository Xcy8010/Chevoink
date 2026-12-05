import type { MembershipOrder, MembershipPaymentAttempt } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelMembershipOrder, changeMembershipOrder, getMembershipOrders, payMembershipOrder } from '../../api/lib/membership-orders.js'
import { MAX_CREDIT_STORAGE_INT } from '../../api/lib/billing/pricing.js'
import { DataAccessError } from '../../api/lib/prisma.js'

const mocks = vi.hoisted(() => ({
  tx: { $executeRaw: vi.fn(), creditAccount: { findUnique: vi.fn() }, billingPaymentRefund: { findFirst: vi.fn() },
    billingPayment: { findUnique: vi.fn() },
    membershipOrder: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    membershipPaymentAttempt: { create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() } },
  query: vi.fn(), close: vi.fn(), prepay: vi.fn(), settle: vi.fn(), ready: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', () => ({
  DataAccessError: class extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message) } },
  prisma: { ...mocks.tx, $transaction: async (work: (tx: unknown) => unknown) => work(mocks.tx) },
}))
vi.mock('../../api/lib/credit-policy.js', () => ({
  getFormalMembershipAt: async () => new Date(0),
  creditTransaction: async (work: (tx: unknown) => unknown) => work(mocks.tx),
}))
vi.mock('../../api/lib/credits.js', () => ({ ensureCreditAccount: async () => ({ setting: { formalMembershipAt: new Date(0) } }) }))
vi.mock('../../api/lib/membership-purchases.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/membership-purchases.js')>(), applyVerifiedMembershipPurchase: mocks.settle,
}))
vi.mock('../../api/lib/wechat-pay.js', () => ({
  wechatReady: mocks.ready, queryTrade: mocks.query, closeTrade: mocks.close, prepay: mocks.prepay,
}))

const userId = 'buyer'
const orders = new Map<string, MembershipOrder>()
const attempts = new Map<string, MembershipPaymentAttempt>()
const at = new Date('2026-12-05T09:00:00Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(at)
  vi.resetAllMocks()
  orders.clear()
  attempts.clear()
  mocks.tx.creditAccount.findUnique.mockResolvedValue(null)
  mocks.tx.billingPaymentRefund.findFirst.mockResolvedValue(null)
  mocks.ready.mockReturnValue({ enabled: true, jsapi: false })
  mocks.prepay.mockResolvedValue({ kind: 'native', codeUrl: 'weixin://wxpay/order' })
  mocks.query.mockImplementation(async (tradeNo: string) => ({ tradeNo, status: 'unpaid' }))
  const order = mocks.tx.membershipOrder
  order.findFirst.mockImplementation(({ where }) => [...orders.values()].find(row =>
    row.userId === where.userId && (!where.status || row.status === where.status) && (!where.id || row.id === where.id)) ?? null)
  order.create.mockImplementation(({ data }) => {
    const row = { closedAt: null, status: 'pending', ...data }
    orders.set(row.id, row)
    return row
  })
  order.update.mockImplementation(({ where, data }) => Object.assign(orders.get(where.id)!, data))
  order.updateMany.mockImplementation(({ where, data }) => {
    const row = orders.get(where.id)
    if (row && row.userId === where.userId && row.status === where.status && +row.expiresAt === +where.expiresAt) Object.assign(row, data)
  })
  const attempt = mocks.tx.membershipPaymentAttempt
  attempt.create.mockImplementation(({ data }) => {
    const row = { closedAt: null, lastQueriedAt: null, payment: null, verifiedTransactionId: null, verifiedAmountFen: null, verifiedPaidAt: null, ...data }
    attempts.set(row.tradeNo, row)
    return row
  })
  attempt.findFirst.mockImplementation(({ where }) => [...attempts.values()].find(row => row.orderId === where.orderId && !row.closedAt) ?? null)
  attempt.findUnique.mockImplementation(({ where }) => {
    const row = attempts.get(where.tradeNo)
    return row ? { order: { userId: orders.get(row.orderId)!.userId } } : null
  })
  attempt.findUniqueOrThrow.mockImplementation(({ where }) => {
    const row = attempts.get(where.tradeNo)!
    return { ...row, order: orders.get(row.orderId)! }
  })
  attempt.update.mockImplementation(({ where, data }) => Object.assign(attempts.get(where.tradeNo)!, data))
})

afterEach(() => { vi.useRealTimers() })

describe('membership order transitions', () => {
  it('requires explicit, versioned confirmation to resume or replace an active order', async () => {
    const first = (await changeMembershipOrder(userId, { productId: 'pack20' })).pending!
    await expect(changeMembershipOrder(userId, { productId: 'pack100' })).resolves.toMatchObject({ action: 'conflict', pending: first })
    vi.setSystemTime(+at + 30_000)
    const resumed = (await changeMembershipOrder(userId, { productId: 'pack20', resumeId: first.id, expectedExpiresAt: first.expiresAt })).pending!
    expect(resumed).toMatchObject({ id: first.id, createdAt: first.createdAt, expiresAt: new Date(+at + 930_000).toISOString() })
    await expect(cancelMembershipOrder(userId, first.id, first.expiresAt)).resolves.toMatchObject({ action: 'conflict', pending: resumed })
    const replaced = (await changeMembershipOrder(userId, { productId: 'pack100', replaceId: first.id, expectedExpiresAt: resumed.expiresAt })).pending!
    expect(replaced.id).not.toBe(first.id)
    expect(orders.get(first.id)?.status).toBe('cancelled')
    expect(orders.get(replaced.id)?.productId).toBe('pack100')
  })

  it('keeps a failed prepay attempt, rejects another charge while unverified, and hides verified expiry', async () => {
    const order = (await changeMembershipOrder(userId, { productId: 'pack20' })).pending!
    const unknown = new DataAccessError(503, 'WECHAT_UNAVAILABLE', 'provider deadline')
    mocks.prepay.mockImplementationOnce(async ({ tradeNo }) => {
      expect(order.id).toMatch(/^Q[A-Z0-9]{19}$/)
      expect(tradeNo).toMatch(/^Q[A-Z0-9]{19}[A-F0-9]{8}$/)
      expect(tradeNo.startsWith(order.id)).toBe(true)
      expect(attempts.get(tradeNo)).toMatchObject({ orderId: order.id, closedAt: null })
      throw unknown
    })
    mocks.query.mockImplementation(async (tradeNo: string) => ({ tradeNo, status: 'missing' }))
    const input = { mode: 'native', expectedExpiresAt: order.expiresAt } as const
    await expect(payMembershipOrder(userId, order.id, input)).rejects.toBe(unknown)
    await expect(payMembershipOrder(userId, order.id, input)).rejects.toMatchObject({ code: 'MEMBERSHIP_PAYMENT_PENDING' })
    await expect(cancelMembershipOrder(userId, order.id, order.expiresAt)).rejects.toMatchObject({ code: 'MEMBERSHIP_PAYMENT_PENDING' })
    expect(mocks.prepay).toHaveBeenCalledTimes(1)
    expect(mocks.close).not.toHaveBeenCalled()
    vi.setSystemTime(+at + 900_001)
    await expect(getMembershipOrders(userId, order.id)).resolves.toMatchObject({ pending: null, order: { status: 'expired' } })
    expect(orders.get(order.id)?.status).toBe('expired')
    expect([...attempts.values()][0].closedAt).toBeInstanceOf(Date)
    expect(mocks.settle).not.toHaveBeenCalled()
  })

  it('settles instead of replacing when a verified payment wins the close race', async () => {
    const order = (await changeMembershipOrder(userId, { productId: 'pack20' })).pending!
    await payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
    const tradeNo = [...attempts.keys()][0]
    const receipt = { tradeNo, status: 'paid', transactionId: 'verified-receipt', amountFen: 2_000, paidAt: new Date() }
    mocks.close.mockRejectedValueOnce(new DataAccessError(503, 'WECHAT_UNAVAILABLE', 'close uncertain'))
    mocks.query.mockResolvedValueOnce({ tradeNo, status: 'unpaid' }).mockResolvedValueOnce(receipt)
    mocks.settle.mockImplementationOnce(async input => {
      expect(attempts.get(tradeNo)?.verifiedTransactionId).toBe(receipt.transactionId)
      expect(input).toMatchObject({ orderId: order.id, userId, kind: 'pack', pack: 'pack20' })
    })
    await expect(changeMembershipOrder(userId, { productId: 'pack100', replaceId: order.id, expectedExpiresAt: order.expiresAt }))
      .resolves.toMatchObject({ action: 'conflict', pending: null, order: { id: order.id, status: 'paid' } })
    expect(mocks.settle).toHaveBeenCalledTimes(1)
    expect(orders.size).toBe(1)
  })

  it('requires a post-deadline missing observation before closing a payment attempt', async () => {
    const order = (await changeMembershipOrder(userId, { productId: 'pack20' })).pending!
    await payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
    vi.setSystemTime(+at + 899_000)
    mocks.query.mockImplementationOnce(async (tradeNo: string) => {
      vi.setSystemTime(+at + 901_000)
      return { tradeNo, status: 'missing' }
    })
    await expect(getMembershipOrders(userId, order.id)).resolves.toMatchObject({ pending: null, order: { status: 'checking' } })
    expect(orders.get(order.id)?.status).toBe('pending')
    expect([...attempts.values()][0].closedAt).toBeNull()
    await getMembershipOrders(userId, order.id)
    expect(mocks.query).toHaveBeenCalledTimes(1)
    vi.setSystemTime(+at + 907_000)
    mocks.query.mockImplementationOnce(async (tradeNo: string) => ({ tradeNo, status: 'missing' }))
    await getMembershipOrders(userId, order.id)
    expect(orders.get(order.id)?.status).toBe('expired')
    expect([...attempts.values()][0].closedAt).toBeInstanceOf(Date)
  })

  it('closes an expired unpaid WeChat attempt during ordinary polling', async () => {
    const order = (await changeMembershipOrder(userId, { productId: 'pack20' })).pending!
    await payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
    vi.setSystemTime(+at + 901_000)
    await expect(getMembershipOrders(userId)).resolves.toMatchObject({ pending: null, order: null })
    expect(mocks.close).toHaveBeenCalledWith([...attempts.keys()][0])
    expect(orders.get(order.id)?.status).toBe('expired')
  })

  it('keeps an expired attempt visible for verification until WeChat recovers and confirms the payment', async () => {
    const order = (await changeMembershipOrder(userId, { productId: 'pack20' })).pending!
    await payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
    const tradeNo = [...attempts.keys()][0]
    const paidAt = new Date(+at + 899_000)
    const unavailable = new DataAccessError(503, 'WECHAT_UNAVAILABLE', 'WeChat unavailable')
    vi.setSystemTime(+at + 901_000)
    mocks.query.mockRejectedValueOnce(unavailable)
    await expect(getMembershipOrders(userId)).resolves.toMatchObject({ pending: null, order: { id: order.id, status: 'checking' } })
    expect(mocks.close).not.toHaveBeenCalled()

    vi.setSystemTime(+at + 908_000)
    mocks.query.mockResolvedValueOnce({ tradeNo, status: 'unpaid' })
      .mockResolvedValueOnce({ tradeNo, status: 'paid', transactionId: 'verified-receipt', amountFen: 2_000, paidAt })
    mocks.close.mockRejectedValueOnce(unavailable)
    await expect(getMembershipOrders(userId, order.id)).resolves.toMatchObject({ pending: null, order: { id: order.id, status: 'paid' } })
    expect(mocks.settle).toHaveBeenCalledOnce()
  })

  it('rejects a pack that exceeds the wallet limit at order creation or payment', async () => {
    const limit = { packBalanceMilli: MAX_CREDIT_STORAGE_INT }
    mocks.tx.creditAccount.findUnique.mockResolvedValue(limit)
    await expect(changeMembershipOrder(userId, { productId: 'pack20' })).rejects.toMatchObject({ code: 'MEMBERSHIP_PACK_CAPACITY' })
    expect(orders.size).toBe(0)
    mocks.tx.creditAccount.findUnique.mockResolvedValue(null)
    const order = (await changeMembershipOrder(userId, { productId: 'pack20' })).pending!
    mocks.tx.creditAccount.findUnique.mockResolvedValue(limit)
    await expect(payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt }))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_PACK_CAPACITY' })
    expect(mocks.prepay).not.toHaveBeenCalled()
  })

  it('rejects a tier change whose payment deadline crosses the current subscription end', async () => {
    const account = { membershipPlan: 'plus', subscriptionStartedAt: new Date(+at - 60_000),
      subscriptionEndsAt: new Date(+at + 899_000) }
    mocks.tx.creditAccount.findUnique.mockResolvedValue(account)
    await expect(changeMembershipOrder(userId, { productId: 'pro69' })).rejects.toMatchObject({ code: 'MEMBERSHIP_TERM_BOUNDARY' })
    expect(orders.size).toBe(0)
    account.subscriptionEndsAt = new Date(+at + 901_000)
    const order = (await changeMembershipOrder(userId, { productId: 'pro69' })).pending!
    vi.setSystemTime(+at + 2_000)
    await expect(changeMembershipOrder(userId, { productId: 'pro69', resumeId: order.id, expectedExpiresAt: order.expiresAt }))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_TERM_BOUNDARY' })
    expect(orders.get(order.id)?.expiresAt.toISOString()).toBe(order.expiresAt)
  })

  it('opens and resumes the full same-tier payment window across subscription expiry', async () => {
    const account = { membershipPlan: 'plus', subscriptionStartedAt: new Date(+at - 60_000), subscriptionEndsAt: new Date(+at + 60_000) }
    mocks.tx.creditAccount.findUnique.mockResolvedValue(account)
    const order = (await changeMembershipOrder(userId, { productId: 'plus' })).pending!
    expect(order.expiresAt).toBe(new Date(+at + 900_000).toISOString())
    await expect(payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })).resolves.toMatchObject({
      payment: { kind: 'native' }, order: { id: order.id, productId: 'plus' },
    })
    const firstAttempt = mocks.prepay.mock.calls[0][0].tradeNo

    vi.setSystemTime(+at + 61_000)
    const resumed = (await changeMembershipOrder(userId, { productId: 'plus', resumeId: order.id, expectedExpiresAt: order.expiresAt })).pending!
    expect(resumed).toMatchObject({ id: order.id, createdAt: order.createdAt, expiresAt: new Date(+at + 961_000).toISOString() })
    expect(mocks.close).toHaveBeenCalledWith(firstAttempt)
    await expect(payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt }))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_ORDER_CHANGED' })
    await expect(payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: resumed.expiresAt })).resolves.toMatchObject({
      payment: { kind: 'native' }, order: { id: order.id, productId: 'plus' },
    })
    expect(mocks.prepay.mock.calls[1][0].tradeNo).not.toBe(firstAttempt)
  })

  it('protects an already paid downgrade from a same-tier payment window crossing its start', async () => {
    const account = { membershipPlan: 'pro69', subscriptionStartedAt: new Date(+at - 60_000), subscriptionEndsAt: new Date(+at + 60_000) }
    const scheduled = { ...account, pendingMembershipPlan: 'plus', pendingSubscriptionEndsAt: new Date(+at + 2_678_400_000) }
    mocks.tx.creditAccount.findUnique.mockResolvedValue(scheduled)
    await expect(changeMembershipOrder(userId, { productId: 'pro69' })).rejects.toMatchObject({ code: 'MEMBERSHIP_SCHEDULED_TERM_BOUNDARY' })
    expect(orders.size).toBe(0)
    mocks.tx.creditAccount.findUnique.mockResolvedValue(account)
    const order = (await changeMembershipOrder(userId, { productId: 'pro69' })).pending!
    mocks.tx.creditAccount.findUnique.mockResolvedValue(scheduled)
    await expect(changeMembershipOrder(userId, { productId: 'pro69', resumeId: order.id, expectedExpiresAt: order.expiresAt }))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_SCHEDULED_TERM_BOUNDARY' })
    await expect(payMembershipOrder(userId, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt }))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_SCHEDULED_TERM_BOUNDARY' })
    expect(mocks.prepay).not.toHaveBeenCalled()
    expect(orders.get(order.id)?.expiresAt.toISOString()).toBe(order.expiresAt)
  })

  it('reports disabled purchasing with no order-table access', async () => {
    mocks.ready.mockReturnValue({ enabled: false, jsapi: false })
    await expect(getMembershipOrders(userId)).resolves.toMatchObject({ enabled: false, pending: null, order: null })
    await expect(changeMembershipOrder(userId, { productId: 'pack20' })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
    expect(mocks.tx.membershipOrder.findFirst).not.toHaveBeenCalled()
    expect(mocks.tx.membershipOrder.create).not.toHaveBeenCalled()
  })

  it('presents a refunded order as refunded when opened by its buyer', async () => {
    const order = (await changeMembershipOrder(userId, { productId: 'plus' })).pending!
    orders.get(order.id)!.status = 'paid'
    mocks.tx.billingPayment.findUnique.mockResolvedValue({ status: 'refunded' })
    await expect(getMembershipOrders(userId, order.id)).resolves.toMatchObject({ order: { status: 'refunded' }, pending: null })
  })
})
