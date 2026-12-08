import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authorizeMembershipOrder, changeMembershipOrder, getMembershipOrders, payMembershipOrder, receiveWechatTrade } from '../../api/lib/membership-orders.js'
import { MAX_CREDIT_STORAGE_INT } from '../../api/lib/billing/pricing.js'
import { ensureCreditAccount } from '../../api/lib/credits.js'
import { approveMembershipRefund, receiveWechatRefund, reconcileMembershipRefund, rejectMembershipRefund, requestMembershipRefund } from '../../api/lib/membership-refunds.js'
import { adminMembershipOrder, listAdminMembershipOrders } from '../../api/lib/admin-membership.js'
import { getUserByIdData } from '../../api/lib/data/user.js'
import { readMembershipWindow } from '../../api/lib/membership-wallet.js'
import { refundConfirmation } from '../../shared/contracts/refunds.js'
import { prisma } from '../../api/lib/prisma.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'

const gateway = vi.hoisted(() => ({ query: vi.fn(), close: vi.fn(), prepay: vi.fn(), authorize: vi.fn(), resolveOpenid: vi.fn(), submitRefund: vi.fn(), queryRefund: vi.fn() }))
const release = vi.hoisted(() => ({ assignment: vi.fn() }))
vi.mock('../../api/lib/app-releases.js', () => ({ selectAppReleaseForUser: release.assignment }))
vi.mock('../../api/lib/wechat-pay.js', () => ({
  wechatReady: (test = false) => ({
    enabled: test ? process.env.WECHAT_PAY_TEST_ENABLED === 'true' : process.env.WECHAT_PAY_ENABLED !== 'false',
    jsapi: process.env.WECHAT_PAY_JSAPI_ENABLED === 'true',
  }),
  queryTrade: gateway.query, closeTrade: gateway.close, prepay: gateway.prepay,
  wechatAuthorization: gateway.authorize, resolveOpenid: gateway.resolveOpenid,
  refundsReady: () => true, submitRefund: gateway.submitRefund, queryRefund: gateway.queryRefund,
}))
vi.mock('../../api/lib/credit-policy.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../api/lib/credit-policy.js')>()
  // This suite uses the real policy lock but leaves the shared test setting unchanged.
  const activeSince = new Date(0)
  return { ...actual, getFormalMembershipAt: async () => activeSince,
    lockCreditPolicy: async (tx: Parameters<typeof actual.lockCreditPolicy>[0]) => ({
      ...await actual.lockCreditPolicy(tx), formalMembershipAt: activeSince,
    }),
  }
})

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
afterAll(async () => { await prisma.$disconnect() })
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers() })

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('WECHAT_PAY_ENABLED', 'true')
  vi.stubEnv('WECHAT_PAY_JSAPI_ENABLED', 'false')
  gateway.query.mockImplementation(async (tradeNo: string) => ({ tradeNo, status: 'unpaid' }))
  gateway.prepay.mockResolvedValue({ kind: 'native', codeUrl: 'weixin://wxpay/fixture' })
})

describe.runIf(dbAvailable)('membership order persistence and settlement', () => {
  async function settleNative(userId: string, productId: 'plus' | 'pro69', amountFen: number) {
    const { pending: order } = await changeMembershipOrder(userId, { productId })
    expect(order).toMatchObject({ productId, amountFen })
    await payMembershipOrder(userId, order!.id, { mode: 'native', expectedExpiresAt: order!.expiresAt })
    const { tradeNo } = gateway.prepay.mock.lastCall![0]
    const transactionId = randomUUID()
    await receiveWechatTrade({ status: 'paid', tradeNo, transactionId, amountFen, paidAt: new Date() })
    return prisma.billingPayment.findUniqueOrThrow({ where: { id: transactionId } })
  }

  const catalogue = [
    ['plus', 2_900, 0], ['pro69', 6_900, 0], ['pro149', 14_900, 0], ['pro299', 29_900, 0], ['ultra', 49_900, 0],
    ['pack20', 2_000, 1_200_000], ['pack100', 10_000, 6_500_000], ['pack200', 20_000, 14_000_000],
  ] as const

  it.each(catalogue.flatMap(([productId, amountFen, packBalanceMilli]) =>
    (['native', 'jsapi'] as const).map(mode => ({ productId, amountFen, packBalanceMilli, mode })),
  ))('settles $productId once through $mode with formal purchases enabled', async ({ productId, amountFen, packBalanceMilli, mode }) => {
    vi.stubEnv('WECHAT_PAY_TEST_ENABLED', 'false')
    vi.stubEnv('WECHAT_PAY_JSAPI_ENABLED', 'true')
    const user = await prisma.user.create({ data: { nickname: 'formal-catalogue-fixture', passwordHash: 'fixture' } })
    try {
      await expect(getMembershipOrders(user.id)).resolves.toMatchObject({ enabled: true, jsapi: true, testPayment: false })
      for (const pilot of ['wechat_test', 'wechat_jsapi_test'] as const) {
        await expect(changeMembershipOrder(user.id, { productId: pilot })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      }
      const { pending: order } = await changeMembershipOrder(user.id, { productId })
      expect(order).toMatchObject({ productId, amountFen })
      await prisma.creditAccount.update({ where: { userId: user.id }, data: { bonusBalanceMilli: 12_345 } })
      const oauth = mode === 'jsapi' ? { oauthCode: 'fixture-code', oauthState: 'fixture-state' } : {}
      if (mode === 'jsapi') {
        gateway.authorize.mockReturnValue('https://open.weixin.qq.com/connect/oauth2/authorize')
        gateway.resolveOpenid.mockResolvedValue('formal-fixture-openid')
        gateway.prepay.mockResolvedValue({ kind: 'jsapi', params: { appId: 'fixture' } })
        await expect(authorizeMembershipOrder(user.id, order!.id, order!.expiresAt)).resolves.toMatchObject({ url: expect.any(String) })
        expect(gateway.authorize).toHaveBeenCalledWith(user.id, order!.id, false)
      }
      await expect(payMembershipOrder(user.id, order!.id, { mode, expectedExpiresAt: order!.expiresAt, ...oauth }))
        .resolves.toMatchObject({ payment: { kind: mode } })
      expect(gateway.prepay).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amountFen, mode, testPayment: false }))
      const { tradeNo } = gateway.prepay.mock.calls[0][0]
      const receipt = { status: 'paid', tradeNo, transactionId: randomUUID(), amountFen, paidAt: new Date() } as const
      await Promise.all([receiveWechatTrade(receipt), receiveWechatTrade(receipt)])
      expect(await prisma.billingPayment.findMany({ where: { userId: user.id } })).toMatchObject([
        { id: receipt.transactionId, amountFen, status: 'paid', orderId: order!.id },
      ])
      expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({
        membershipPlan: packBalanceMilli ? 'free' : productId,
        packBalanceMilli,
        bonusBalanceMilli: 12_345,
      })
      expect(await prisma.creditLedgerEntry.count({ where: { userId: user.id, kind: 'membership_purchase' } })).toBe(1)
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
    }
  })

  it('limits full phones to admin order detail and exposes only the public plan family on user profiles', async () => {
    const phone = '+8613800001234'
    const user = await prisma.user.create({ data: { nickname: 'billing-profile-fixture', phone, passwordHash: 'fixture' } })
    try {
      const payment = await settleNative(user.id, 'pro69', 6900)
      const id = payment.orderId!
      expect(await adminMembershipOrder(id, true)).toMatchObject({ id, contactPhone: phone, maskedContact: '138****1234' })
      expect(await adminMembershipOrder(id)).not.toHaveProperty('contactPhone')
      const page = await listAdminMembershipOrders({ q: id, page: 1, pageSize: 20 })
      expect(page.items).toHaveLength(1)
      expect(page.items[0]).not.toHaveProperty('contactPhone')
      const profile = await getUserByIdData(user.id)
      expect(profile).toMatchObject({ publicPlan: 'pro', phone: null, email: null })
      expect(profile).not.toHaveProperty('creditAccount')
      expect(profile).not.toHaveProperty('subscriptionEndsAt')
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
    }
  })

  it('opens Free calendar-month windows without consuming beta usage or changing either extra balance', async () => {
    const user = await prisma.user.create({ data: { nickname: 'free-cutover-fixture', passwordHash: 'fixture' } })
    try {
      await ensureCreditAccount(user.id)
      const account = await prisma.creditAccount.update({ where: { userId: user.id }, data: {
        freeDailyWithheld: false, dailyUsedMilli: 450_000, bonusBalanceMilli: 12_345, packBalanceMilli: 2_000,
      } })
      const firstAt = new Date('2027-01-31T12:00:00+08:00')
      const nextAt = new Date('2027-02-28T12:00:00+08:00')
      const first = await prisma.$transaction(tx => readMembershipWindow(tx, account, firstAt, true))
      expect(first).toMatchObject({ plan: 'free', startedAt: firstAt, cycleStartedAt: firstAt, endsAt: nextAt, allowanceMilli: 450_000, usedMilli: 0 })
      await prisma.membershipWindow.update({ where: { id: first!.id }, data: { usedMilli: 450_000 } })
      const next = await prisma.$transaction(tx => readMembershipWindow(tx, account, nextAt, true))
      expect(next).toMatchObject({ plan: 'free', startedAt: nextAt, usedMilli: 0, endsAt: new Date('2027-03-28T12:00:00+08:00') })
      expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({
        membershipPlan: 'free', dailyUsedMilli: 450_000, bonusBalanceMilli: 12_345, packBalanceMilli: 2_000,
      })
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
    }
  })

  it('closes the provider attempt and expires the bill during ordinary polling after timeout', async () => {
    const user = await prisma.user.create({ data: { nickname: 'formal-expiry-fixture', passwordHash: 'fixture' } })
    try {
      const { pending: order } = await changeMembershipOrder(user.id, { productId: 'pack20' })
      await payMembershipOrder(user.id, order!.id, { mode: 'native', expectedExpiresAt: order!.expiresAt })
      const { tradeNo } = gateway.prepay.mock.calls[0][0]
      const expired = new Date(Date.now() - 60_000)
      await prisma.membershipOrder.update({ where: { id: order!.id }, data: { expiresAt: expired } })
      await prisma.membershipPaymentAttempt.update({ where: { tradeNo }, data: { expiresAt: expired } })
      const state = await getMembershipOrders(user.id, order!.id)
      expect(state).toMatchObject({ pending: null, order: { status: 'expired' } })
      expect(gateway.close).toHaveBeenCalledExactlyOnceWith(tradeNo)
      expect(await prisma.billingPayment.count({ where: { userId: user.id } })).toBe(0)
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
    }
  })

  it('limits live test admission to the assigned owner and records one fen without changing their entitlements', async () => {
    const user = await prisma.user.create({ data: { nickname: 'pilot-payer-fixture', passwordHash: 'fixture' } })
    const other = await prisma.user.create({ data: { nickname: 'pilot-other-fixture', passwordHash: 'fixture' } })
    try {
      vi.stubEnv('WECHAT_PAY_TEST_USER_ID', user.id)
      vi.stubEnv('WECHAT_PAY_TEST_RELEASE_ID', 'pilot-v1')
      await expect(changeMembershipOrder(user.id, { productId: 'wechat_test' })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      vi.stubEnv('WECHAT_PAY_ENABLED', 'false')
      vi.stubEnv('WECHAT_PAY_TEST_ENABLED', 'true')
      release.assignment.mockResolvedValue({ mode: 'artifact', channel: 'test', release: { id: 'previous-test' } })
      await expect(changeMembershipOrder(user.id, { productId: 'wechat_test' })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      release.assignment.mockResolvedValue({ mode: 'artifact', channel: 'stable', release: { id: 'pilot-v1' } })
      await expect(changeMembershipOrder(user.id, { productId: 'wechat_test' })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      release.assignment.mockResolvedValue({ mode: 'artifact', channel: 'test', release: { id: 'pilot-v1' } })
      await expect(changeMembershipOrder(other.id, { productId: 'wechat_test' })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      await expect(changeMembershipOrder(user.id, { productId: 'plus' })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })

      const { pending } = await changeMembershipOrder(user.id, { productId: 'wechat_test' })
      expect(pending).toMatchObject({ productId: 'wechat_test', amountFen: 1 })
      const order = pending!
      const prior = await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })
      await expect(payMembershipOrder(other.id, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt }))
        .rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      expect(gateway.prepay).not.toHaveBeenCalled()
      await payMembershipOrder(user.id, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
      expect(gateway.prepay).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amountFen: 1, testPayment: true }))
      const { tradeNo } = gateway.prepay.mock.calls[0][0]
      const receipt = { status: 'paid', tradeNo, transactionId: randomUUID(), amountFen: 1, paidAt: new Date() } as const
      vi.stubEnv('WECHAT_PAY_TEST_ENABLED', 'false')
      await Promise.all([receiveWechatTrade(receipt), receiveWechatTrade(receipt)])
      const payments = await prisma.billingPayment.findMany({ where: { orderId: order.id } })
      expect(payments).toMatchObject([{ id: receipt.transactionId, amountFen: 1, status: 'paid', termStartedAt: null }])
      expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toEqual(prior)
      expect(await prisma.creditLedgerEntry.count({ where: { userId: user.id, kind: 'membership_purchase' } })).toBe(0)
      await expect(requestMembershipRefund(user.id, receipt.transactionId, '测试账单')).rejects.toMatchObject({ code: 'MEMBERSHIP_REFUND_UNAVAILABLE' })
      vi.stubEnv('WECHAT_PAY_TEST_ENABLED', 'true')
      await expect(changeMembershipOrder(user.id, { productId: 'wechat_test' })).rejects.toMatchObject({ code: 'WECHAT_TEST_ALREADY_PAID' })
      const productId = 'wechat_jsapi_test'
      await expect(changeMembershipOrder(user.id, { productId })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      vi.stubEnv('WECHAT_PAY_JSAPI_ENABLED', 'true')
      await expect(changeMembershipOrder(other.id, { productId })).rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      const jsapi = (await changeMembershipOrder(user.id, { productId })).pending!
      expect(jsapi).toMatchObject({ productId, amountFen: 1 })
      const expectedExpiresAt = jsapi.expiresAt
      await expect(payMembershipOrder(user.id, jsapi.id, { mode: 'native', expectedExpiresAt }))
        .rejects.toMatchObject({ code: 'WECHAT_JSAPI_REQUIRED' })
      await expect(payMembershipOrder(user.id, jsapi.id, { mode: 'jsapi', expectedExpiresAt }))
        .rejects.toMatchObject({ code: 'WECHAT_AUTH_REQUIRED' })
      await expect(authorizeMembershipOrder(other.id, jsapi.id, expectedExpiresAt))
        .rejects.toMatchObject({ code: 'MEMBERSHIP_UNAVAILABLE' })
      expect(gateway.prepay).toHaveBeenCalledTimes(1)
      const authUrl = 'https://open.weixin.qq.com/connect/oauth2/authorize'
      gateway.authorize.mockReturnValue(authUrl)
      expect(await authorizeMembershipOrder(user.id, jsapi.id, expectedExpiresAt)).toEqual({ url: authUrl })
      expect(gateway.authorize).toHaveBeenCalledWith(user.id, jsapi.id, true)
      gateway.resolveOpenid.mockResolvedValue('verified-test-openid')
      gateway.prepay.mockResolvedValue({ kind: 'jsapi', params: { appId: 'fixture' } })
      const oauth = { oauthCode: 'fixture-code', oauthState: 'fixture-state' }
      await expect(payMembershipOrder(user.id, jsapi.id, { mode: 'jsapi', expectedExpiresAt, ...oauth }))
        .resolves.toMatchObject({ payment: { kind: 'jsapi' } })
      expect(gateway.resolveOpenid).toHaveBeenCalledExactlyOnceWith(user.id, jsapi.id, oauth.oauthCode, oauth.oauthState, true)
      expect(gateway.prepay).toHaveBeenLastCalledWith(expect.objectContaining({
        amountFen: 1, mode: 'jsapi', testPayment: true, openid: 'verified-test-openid',
      }))
      const jsapiReceipt = { ...receipt, tradeNo: gateway.prepay.mock.calls[1][0].tradeNo, transactionId: randomUUID(), paidAt: new Date() }
      await Promise.all([receiveWechatTrade(jsapiReceipt), receiveWechatTrade(jsapiReceipt)])
      await expect(changeMembershipOrder(user.id, { productId })).rejects.toMatchObject({ code: 'WECHAT_TEST_ALREADY_PAID' })
      await expect(requestMembershipRefund(user.id, jsapiReceipt.transactionId, '测试账单'))
        .rejects.toMatchObject({ code: 'MEMBERSHIP_REFUND_UNAVAILABLE' })
      const pilotBills = await prisma.billingPayment.findMany({ where: { userId: user.id } })
      expect(pilotBills).toHaveLength(2)
      expect(pilotBills).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: receipt.transactionId, amountFen: 1 }),
        expect.objectContaining({ id: jsapiReceipt.transactionId, amountFen: 1 }),
      ]))
      expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toEqual(prior)
      expect(await prisma.creditLedgerEntry.count({ where: { userId: user.id, kind: 'membership_purchase' } })).toBe(0)
    } finally {
      await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } })
    }
  })
  it('serializes concurrent creation, rotates confirmed closed attempts and grants a verified receipt once', async () => {
    const user = await prisma.user.create({ data: { nickname: 'membership-order-fixture', passwordHash: 'fixture' } })
    const other = await prisma.user.create({ data: { nickname: 'membership-other-fixture', passwordHash: 'fixture' } })
    try {
      const first = await Promise.all([
        changeMembershipOrder(user.id, { productId: 'pack20' }),
        changeMembershipOrder(user.id, { productId: 'pack20' }),
      ])
      expect(first.map(state => state.action).sort()).toEqual(['conflict', 'updated'])
      const order = first[0].pending!
      expect(first[1].pending?.id).toBe(order.id)
      expect(+new Date(order.expiresAt) - +new Date(order.createdAt)).toBe(900_000)
      await expect(getMembershipOrders(other.id, order.id)).rejects.toMatchObject({ status: 404 })
      await expect(payMembershipOrder(other.id, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt }))
        .rejects.toMatchObject({ status: 404 })
      expect(gateway.prepay).not.toHaveBeenCalled()

      await payMembershipOrder(user.id, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
      const oldTradeNo = gateway.prepay.mock.calls[0][0].tradeNo
      const resumed = (await changeMembershipOrder(user.id, { productId: 'pack20', resumeId: order.id, expectedExpiresAt: order.expiresAt })).pending!
      expect(resumed.id).toBe(order.id)
      expect(resumed.expiresAt > order.expiresAt).toBe(true)
      expect(gateway.close).toHaveBeenCalledWith(oldTradeNo)
      await payMembershipOrder(user.id, resumed.id, { mode: 'native', expectedExpiresAt: resumed.expiresAt })
      const { tradeNo } = gateway.prepay.mock.calls[1][0]
      expect(tradeNo).not.toBe(oldTradeNo)
      const transactionId = randomUUID()
      const receipt = { status: 'paid', tradeNo, transactionId, amountFen: 2_000, paidAt: new Date() } as const
      await Promise.all([receiveWechatTrade(receipt), receiveWechatTrade(receipt)])
      const confirmed = await getMembershipOrders(user.id, order.id)
      expect(confirmed).toMatchObject({ pending: null, order: { status: 'paid', productId: 'pack20' } })
      expect(await prisma.creditAccount.findUnique({ where: { userId: user.id } })).toMatchObject({ packBalanceMilli: 1_200_000 })
      expect(await prisma.billingPayment.findUnique({ where: { orderId: order.id } })).toMatchObject({ id: transactionId, userId: user.id, amountFen: 2_000 })
      expect(await prisma.creditLedgerEntry.count({ where: { userId: user.id, kind: 'membership_purchase' } })).toBe(1)
      expect(await prisma.membershipPaymentAttempt.findUnique({ where: { tradeNo: oldTradeNo } })).toMatchObject({ closedAt: expect.any(Date), payment: null })
    } finally {
      await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } })
    }
  })

  it('retains a wrong-amount signed receipt for review and never grants its entitlement', async () => {
    const user = await prisma.user.create({ data: { nickname: 'membership-review-fixture', passwordHash: 'fixture' } })
    try {
      const order = (await changeMembershipOrder(user.id, { productId: 'pro149' })).pending!
      await payMembershipOrder(user.id, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
      const { tradeNo } = gateway.prepay.mock.calls[0][0]
      const transactionId = randomUUID()
      await expect(receiveWechatTrade({ status: 'paid', tradeNo, transactionId, amountFen: 1, paidAt: new Date() }))
        .rejects.toMatchObject({ code: 'MEMBERSHIP_RECEIPT_CONFLICT' })
      await expect(getMembershipOrders(user.id)).resolves.toMatchObject({ pending: null, order: { status: 'review', productId: 'pro149' } })
      expect(await prisma.membershipPaymentAttempt.findUnique({ where: { tradeNo } })).toMatchObject({
        verifiedTransactionId: transactionId, verifiedAmountFen: 1, verifiedPaidAt: expect.any(Date), payment: null,
      })
      expect(await prisma.billingPayment.count({ where: { userId: user.id } })).toBe(0)
      expect(await prisma.creditAccount.findUnique({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'free' })
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
    }
  })

  it('retains a correct payment for review when the wallet fills after prepay', async () => {
    const user = await prisma.user.create({ data: { nickname: 'membership-capacity-fixture', passwordHash: 'fixture' } })
    try {
      const order = (await changeMembershipOrder(user.id, { productId: 'pack20' })).pending!
      await payMembershipOrder(user.id, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
      await prisma.creditAccount.update({ where: { userId: user.id }, data: { packBalanceMilli: MAX_CREDIT_STORAGE_INT } })
      const { tradeNo } = gateway.prepay.mock.calls[0][0]
      const transactionId = randomUUID()
      await expect(receiveWechatTrade({ status: 'paid', tradeNo, transactionId, amountFen: 2_000, paidAt: new Date() }))
        .rejects.toMatchObject({ code: 'MEMBERSHIP_PACK_CAPACITY' })
      expect(await prisma.membershipPaymentAttempt.findUnique({ where: { tradeNo } })).toMatchObject({ verifiedTransactionId: transactionId })
      await expect(getMembershipOrders(user.id)).resolves.toMatchObject({ order: { status: 'review', productId: 'pack20' } })
      expect(await prisma.billingPayment.count({ where: { userId: user.id } })).toBe(0)
      expect(await prisma.creditAccount.findUnique({ where: { userId: user.id } })).toMatchObject({ packBalanceMilli: MAX_CREDIT_STORAGE_INT })
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
    }
  })

  it('charges full price on upgrade, extends same-tier renewal and schedules downgrade at the paid boundary', async () => {
    const user = await prisma.user.create({ data: { nickname: 'formal-tier-changes-fixture', passwordHash: 'fixture' } })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-05T12:00:00+08:00'))
      await settleNative(user.id, 'plus', 2_900)
      const upgradeAt = new Date('2027-01-06T12:00:00+08:00')
      vi.setSystemTime(upgradeAt)
      const upgrade = await settleNative(user.id, 'pro69', 6_900)
      expect(upgrade.termStartedAt).toEqual(upgradeAt)
      expect(upgrade.entitlementBefore).toMatchObject({ membershipPlan: 'plus' })
      expect(upgrade.entitlementAfter).toMatchObject({ membershipPlan: 'pro69' })
      const renewal = await settleNative(user.id, 'pro69', 6_900)
      expect(renewal.termStartedAt).toEqual(upgrade.termEndsAt)
      expect(renewal.termEndsAt).toEqual(new Date('2027-03-08T12:00:00+08:00'))
      const downgrade = await settleNative(user.id, 'plus', 2_900)
      expect(downgrade.termStartedAt).toEqual(renewal.termEndsAt)
      expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({
        membershipPlan: 'pro69', subscriptionEndsAt: renewal.termEndsAt,
        pendingMembershipPlan: 'plus', pendingSubscriptionEndsAt: downgrade.termEndsAt,
      })
      expect(await prisma.billingPayment.count({ where: { userId: user.id } })).toBe(4)
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
    }
  })

  it.each(['prorated', 'reject'] as const)('handles %s review without changing rewards or prematurely reversing entitlement', async (decision) => {
    const user = await prisma.user.create({ data: { nickname: 'formal-refund-review-fixture', passwordHash: 'fixture' } })
    const admin = { id: randomUUID(), nickname: 'Refund fixture admin', ip: null }
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-01-06T12:00:00+08:00'))
      const payment = await settleNative(user.id, 'plus', 2_900)
      await prisma.creditAccount.update({ where: { userId: user.id }, data: { bonusBalanceMilli: 12_345 } })
      vi.setSystemTime(new Date((+payment.termStartedAt! + +payment.termEndsAt!) / 2))
      const application = await requestMembershipRefund(user.id, payment.id, 'Purchased by mistake')
      expect(application.quote).toMatchObject({ fullFen: 2_900, proratedFen: 1_450 })
      if (decision === 'reject') {
        await rejectMembershipRefund(application.id, admin, 'Fixture rejection')
        await rejectMembershipRefund(application.id, admin, 'Must not replace original decision')
        expect(await prisma.billingPaymentRefund.findUniqueOrThrow({ where: { id: application.id } })).toMatchObject({
          status: 'rejected', decisionReason: 'Fixture rejection', refundNo: null,
        })
        expect(gateway.submitRefund).not.toHaveBeenCalled()
        expect(await prisma.billingPayment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({ status: 'paid' })
        expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'plus', bonusBalanceMilli: 12_345 })
        return
      }
      gateway.submitRefund.mockImplementation(async command => ({ ...command, status: 'PROCESSING', refundId: 'fixture-prorated' }))
      await approveMembershipRefund(application.id, admin, 'prorated', refundConfirmation('prorated', application.id, 1_450))
      const [command] = gateway.submitRefund.mock.lastCall!
      expect(command).toMatchObject({ transactionId: payment.id, totalFen: 2_900, refundFen: 1_450 })
      expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'plus', bonusBalanceMilli: 12_345 })
      vi.setSystemTime(new Date(Date.now() + 60_000))
      gateway.queryRefund.mockResolvedValue({ ...command, status: 'SUCCESS', refundId: 'fixture-prorated' })
      await receiveWechatRefund(command.refundNo, payment.id)
      await receiveWechatRefund(command.refundNo, payment.id)
      expect(gateway.queryRefund).toHaveBeenCalledOnce()
      expect(await prisma.billingPayment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({ status: 'refunded' })
      expect(await prisma.billingPaymentRefund.findUniqueOrThrow({ where: { id: application.id } })).toMatchObject({ status: 'succeeded', refundFen: 1_450 })
      expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'free', bonusBalanceMilli: 12_345 })
    } finally {
      await prisma.adminAuditLog.deleteMany({ where: { adminId: admin.id } })
      await prisma.user.delete({ where: { id: user.id } })
    }
  })

  it('commits one refund command and reverses one purchased entitlement only after verified success', async () => {
    const user = await prisma.user.create({ data: { nickname: 'membership-refund-fixture', passwordHash: 'fixture' } })
    const admin = { id: randomUUID(), nickname: 'Refund fixture admin', ip: null }
    try {
      const order = (await changeMembershipOrder(user.id, { productId: 'plus' })).pending!
      await payMembershipOrder(user.id, order.id, { mode: 'native', expectedExpiresAt: order.expiresAt })
      const { tradeNo } = gateway.prepay.mock.calls[0][0]
      const paymentId = randomUUID()
      await receiveWechatTrade({ status: 'paid', tradeNo, transactionId: paymentId, amountFen: 2900, paidAt: new Date() })
      const payment = await prisma.billingPayment.findUniqueOrThrow({ where: { id: paymentId } })
      expect(payment).toMatchObject({ orderId: order.id, termStartedAt: expect.any(Date), termEndsAt: expect.any(Date),
        entitlementBefore: expect.objectContaining({ membershipPlan: 'free' }), entitlementAfter: expect.objectContaining({ membershipPlan: 'plus' }) })
      await expect(requestMembershipRefund('other-user', paymentId, 'Wrong customer')).rejects.toMatchObject({ status: 404 })
      const app = await requestMembershipRefund(user.id, paymentId, 'Purchased by mistake')
      gateway.submitRefund.mockImplementation(async request => ({ ...request, status: 'PROCESSING', refundId: 'fixture-refund' }))
      const confirmation = refundConfirmation('full', app.id, payment.amountFen)
      await Promise.all([approveMembershipRefund(app.id, admin, 'full', confirmation), approveMembershipRefund(app.id, admin, 'full', confirmation)])
      expect(gateway.submitRefund).toHaveBeenCalledOnce()
      expect(await prisma.creditAccount.findUnique({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'plus' })
      await expect(changeMembershipOrder(user.id, { productId: 'pack20' })).rejects.toMatchObject({ code: 'MEMBERSHIP_REFUND_IN_PROGRESS' })
      await prisma.billingPaymentRefund.update({ where: { id: app.id }, data: { observedAt: new Date(0) } })
      gateway.queryRefund.mockResolvedValueOnce({ ...gateway.submitRefund.mock.calls[0][0], status: 'SUCCESS', refundId: 'fixture-refund' })
      await Promise.all([reconcileMembershipRefund(app.id), reconcileMembershipRefund(app.id)])
      expect(await prisma.creditAccount.findUnique({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'free' })
      expect(await prisma.billingPayment.findUnique({ where: { id: paymentId } })).toMatchObject({ status: 'refunded' })
      expect(await prisma.billingPaymentRefund.findUnique({ where: { id: app.id } })).toMatchObject({ status: 'succeeded' })
      expect(await prisma.adminAuditLog.count({ where: { adminId: admin.id, action: 'membership.refund.completed' } })).toBe(1)
      expect(gateway.queryRefund).toHaveBeenCalledOnce()
    } finally {
      await prisma.adminAuditLog.deleteMany({ where: { adminId: admin.id } })
      await prisma.user.delete({ where: { id: user.id } })
    }
  })
})
