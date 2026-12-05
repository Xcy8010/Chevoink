import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { billingRefundLabel } from '../../shared/contracts/refunds.js'
import { approveMembershipRefund, membershipRefundApprovalBlock, prorateMembershipPayment, receiveWechatRefund, reconcileMembershipRefund,
  rejectMembershipRefund, requestMembershipRefund, retryMembershipRefund, type RefundRow } from '../../api/lib/membership-refunds.js'
import { snapshotMembershipEntitlement } from '../../api/lib/membership-entitlement-snapshot.js'

it('distinguishes pending review, confirmed failure and completed refunds in user bills', () => {
  const unknown = {status: 'review', completedAt: null} as const
  expect(billingRefundLabel(unknown)).toBe('退款申请中')
  expect(billingRefundLabel({...unknown, channelClosed:true})).toBe('退款失败')
  expect(billingRefundLabel({...unknown, status:'rejected'})).toBe('退款失败')
  expect(billingRefundLabel({...unknown, completedAt:'2026-12-05'})).toBe('已退款')
  expect(billingRefundLabel(undefined, true)).toBe('已退款')
})
import { DataAccessError } from '../../api/lib/prisma.js'
import { refundConfirmation, type RefundMode } from '../../shared/contracts/refunds.js'

const mocks = vi.hoisted(() => ({
  refund: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  billing: { findFirst: vi.fn(), update: vi.fn() }, order: { findFirst: vi.fn() }, updateAccount: vi.fn(), audit: vi.fn(),
  inFlight: vi.fn(), submit: vi.fn(), query: vi.fn(), ready: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', () => ({
  DataAccessError: class extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message) } },
  prisma: { billingPaymentRefund: mocks.refund },
}))
vi.mock('../../api/lib/membership-order-lock.js', () => ({
  orderTransaction: async (_userId: string, run: (tx: unknown) => unknown) => run({
    billingPaymentRefund: mocks.refund, billingPayment: mocks.billing, membershipOrder: mocks.order,
    creditAccount: { update: mocks.updateAccount }, adminAuditLog: { create: mocks.audit },
  }),
  membershipRefundInFlight: mocks.inFlight,
}))
vi.mock('../../api/lib/wechat-pay.js', () => ({
  refundsReady: mocks.ready, queryRefund: mocks.query, submitRefund: mocks.submit,
}))

const now = new Date('2027-01-20T12:00:00Z')
const from = new Date('2027-01-01T00:00:00Z')
const until = new Date('2027-01-31T00:00:00Z')
const admin = { id: 'admin-id', nickname: 'Reviewer', ip: '127.0.0.1' }
const customer = { nickname: 'Customer', phone: null, email: null }
const before = { membershipPlan: 'free' as const, subscriptionStartedAt: null, subscriptionEndsAt: null, subscriptionAnchorDay: null,
  pendingMembershipPlan: null, pendingSubscriptionEndsAt: null }
const after = { ...before, membershipPlan: 'plus' as const, subscriptionStartedAt: from, subscriptionEndsAt: until, subscriptionAnchorDay: 31 }

let row: RefundRow
let applicationExists: boolean

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  vi.resetAllMocks()
  row = {
    id: 'refund', paymentId: 'receipt', reason: 'Refund request', createdAt: now, status: 'requested', proratedFen: 1015,
    refundNo: null, refundFen: null, providerRefundId: null, providerStatus: null, observedAt: null, lastSubmittedAt: null, decisionAt: null,
    decisionReason: null, decidedById: null, decidedByName: null, reviewReason: null, completedAt: null,
    payment: { id: 'receipt', orderId: 'order', userId: 'customer', product: 'Plus', amountFen: 2900, channel: 'wechat', status: 'paid',
      paidAt: from, termStartedAt: from, termEndsAt: until, entitlementBefore: snapshotMembershipEntitlement(before),
      entitlementAfter: snapshotMembershipEntitlement(after), account: { ...after, user: customer },
      order: { id: 'order', createdAt: from, productId: 'plus', status: 'paid' } },
  }
  applicationExists = true
  mocks.ready.mockReturnValue(true)
  mocks.refund.findUnique.mockImplementation(async ({ where }) =>
    where.id === row.id || (row.refundNo !== null && where.refundNo === row.refundNo) ? structuredClone(row) : null)
  mocks.billing.findFirst.mockImplementation(async ({ where }) =>
    where.id === row.paymentId && where.userId === row.payment.userId
      ? { ...row.payment, refund: applicationExists ? structuredClone(row) : null } : null)
  mocks.refund.create.mockImplementation(async ({ data }) => {
    applicationExists = true
    Object.assign(row, data)
    return structuredClone(row)
  })
  mocks.refund.update.mockImplementation(async ({ data }) => Object.assign(row, data))
  mocks.refund.updateMany.mockImplementation(async ({ where, data }) => {
    if (where.providerStatus === null && row.providerStatus !== null) return { count: 0 }
    Object.assign(row, data)
    return { count: 1 }
  })
  mocks.billing.update.mockImplementation(async ({ data }) => Object.assign(row.payment, data))
})

afterEach(() => { vi.useRealTimers() })

function receipt(status: 'SUCCESS' | 'PROCESSING' | 'CLOSED' | 'ABNORMAL') {
  return { refundNo: row.refundNo, transactionId: row.paymentId, totalFen: row.payment.amountFen,
    refundFen: row.refundFen, status, refundId: 'wechat-refund-id' }
}

function approve(mode: RefundMode) {
  return approveMembershipRefund(row.id, admin, mode, refundConfirmation(mode, row.id, mode === 'full' ? row.payment.amountFen : row.proratedFen))
}

function retry() {
  return retryMembershipRefund(row.id, admin, refundConfirmation('retry', row.id, row.refundFen))
}

describe('membership refund lifecycle', () => {
  it('prorates one purchased term in integer fen as of application and clamps the result', () => {
    const start = new Date(1_000), end = new Date(4_000)
    expect(prorateMembershipPayment(10, start, end, new Date(0))).toBe(10)
    expect(prorateMembershipPayment(10, start, end, new Date(1_100))).toBe(10)
    expect(prorateMembershipPayment(5, start, end, new Date(2_500))).toBe(3)
    expect(prorateMembershipPayment(10, start, end, new Date(4_001))).toBe(0)
    expect(prorateMembershipPayment(10, null, end, new Date(0))).toBeNull()
    expect(prorateMembershipPayment(2_147_483_647, from, until, new Date((+from + +until) / 2))).toBe(1_073_741_824)
  })

  it('checks payment ownership and records only the first application and its quote', async () => {
    applicationExists = false
    await expect(requestMembershipRefund('other-customer', 'receipt', 'Wrong account')).rejects.toMatchObject({ status: 404 })
    expect(mocks.refund.create).not.toHaveBeenCalled()
    const refund = await requestMembershipRefund('customer', 'receipt', 'First reason')
    expect(refund).toMatchObject({ reason: 'First reason', quote: { fullFen: 2900, proratedFen: 1015 } })
    vi.setSystemTime(+now + 86_400_000)
    await expect(requestMembershipRefund('customer', 'receipt', 'Later reason')).resolves.toEqual(refund)
    expect(mocks.refund.create).toHaveBeenCalledOnce()
  })

  it('persists the approved amount before submitting, reverses only a matching successful refund, and never resends', async () => {
    mocks.submit.mockImplementationOnce(async command => {
      expect(row).toMatchObject({ status: 'processing', refundFen: 1015, refundNo: command.refundNo })
      expect(command).toMatchObject({ transactionId: 'receipt', totalFen: 2900, refundFen: 1015 })
      expect(mocks.audit).toHaveBeenCalledOnce()
      return receipt('PROCESSING')
    })
    await approve('prorated')
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(row.payment.status).toBe('paid')
    await approve('full')
    expect(mocks.submit).toHaveBeenCalledOnce()
    expect(row.refundFen).toBe(1015)

    vi.setSystemTime(+now + 7_001)
    mocks.query.mockResolvedValueOnce(receipt('SUCCESS'))
    await reconcileMembershipRefund(row.id)
    expect(mocks.updateAccount).toHaveBeenCalledExactlyOnceWith({ where: { userId: 'customer' }, data: before })
    expect(row).toMatchObject({ status: 'succeeded', providerStatus: 'SUCCESS', payment: { status: 'refunded' } })
    await reconcileMembershipRefund(row.id)
    expect(mocks.query).toHaveBeenCalledOnce()
    expect(mocks.updateAccount).toHaveBeenCalledOnce()
    expect(mocks.audit).toHaveBeenCalledTimes(2)
  })

  it('keeps an unknown refund command and permits reconciliation by its stable number only', async () => {
    mocks.submit.mockRejectedValueOnce(new Error('transport deadline'))
    await approve('full')
    const number = row.refundNo
    expect(number).toMatch(/^[a-f0-9]{32}$/)
    expect(row).toMatchObject({ status: 'review', refundFen: 2900, payment: { status: 'paid' } })
    await expect(rejectMembershipRefund(row.id, admin, 'Too late')).rejects.toMatchObject({ code: 'MEMBERSHIP_REFUND_REVIEW_REQUIRED' })
    await approve('full')
    mocks.query.mockResolvedValueOnce(receipt('SUCCESS'))
    await reconcileMembershipRefund(row.id)
    expect(mocks.query).toHaveBeenCalledWith(number)
    expect(mocks.submit).toHaveBeenCalledOnce()
    expect(row.status).toBe('succeeded')
  })

  it('holds an otherwise verified merchant response bound to a different payment or amount', async () => {
    mocks.submit.mockImplementationOnce(async () => ({ ...receipt('SUCCESS'), refundFen: 1 }))
    await approve('full')
    expect(row).toMatchObject({ status: 'review', refundFen: 2900, providerStatus: null, payment: { status: 'paid' } })
    expect(mocks.updateAccount).not.toHaveBeenCalled()
  })

  it('does not overwrite a newer entitlement even when the merchant has refunded the money', async () => {
    mocks.submit.mockImplementationOnce(async () => receipt('PROCESSING'))
    await approve('full')
    row.payment.account.subscriptionEndsAt = new Date(+until + 86_400_000)
    vi.setSystemTime(+now + 7_001)
    mocks.query.mockResolvedValueOnce(receipt('SUCCESS'))
    await reconcileMembershipRefund(row.id)
    expect(row).toMatchObject({ status: 'review', providerStatus: 'SUCCESS', payment: { status: 'refunded' }, completedAt: expect.any(Date) })
    expect(mocks.updateAccount).not.toHaveBeenCalled()
  })

  it('blocks packs or historical data, overlapping entitlements and unpaid order activity before calling WeChat', async () => {
    row.payment.termStartedAt = null
    expect(membershipRefundApprovalBlock(row, true)).toMatch(/人工核对/)
    await expect(approve('full')).rejects.toMatchObject({ status: 409 })
    row.payment.termStartedAt = from
    row.payment.account.pendingMembershipPlan = 'plus'
    await expect(approve('prorated')).rejects.toMatchObject({ status: 409 })
    row.payment.account.pendingMembershipPlan = null
    mocks.order.findFirst.mockResolvedValueOnce({ id: 'pending' })
    await expect(approve('full')).rejects.toMatchObject({ status: 409 })
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(row.status).toBe('requested')
  })

  it('audits a rejection once and preserves its original decision on repeat', async () => {
    await rejectMembershipRefund(row.id, admin, 'Original review')
    await rejectMembershipRefund(row.id, admin, 'Later request')
    expect(row).toMatchObject({ status: 'rejected', decisionReason: 'Original review', decidedById: admin.id })
    expect(mocks.audit).toHaveBeenCalledOnce()
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('retries only after confirmed absence and cooldown, keeping the original merchant command exactly', async () => {
    mocks.submit.mockRejectedValueOnce(new Error('transport deadline'))
    await approve('full')
    const command = mocks.submit.mock.calls[0][0]
    await expect(retry()).rejects.toMatchObject({ status: 409 })
    expect(mocks.query).not.toHaveBeenCalled()
    vi.setSystemTime(+now + 60_001)
    mocks.query.mockRejectedValueOnce(new Error('inconclusive provider response'))
    await expect(retry()).rejects.toMatchObject({ status: 409 })
    expect(mocks.submit).toHaveBeenCalledOnce()
    mocks.query.mockRejectedValueOnce(new DataAccessError(404, 'WECHAT_REFUND_MISSING', 'signed absence'))
    mocks.submit.mockImplementationOnce(async () => receipt('PROCESSING'))
    await retry()
    expect(mocks.submit.mock.calls[1][0]).toEqual(command)
    expect(mocks.audit).toHaveBeenLastCalledWith({ data: expect.objectContaining({ action: 'membership.refund.retry' }) })
    await expect(retry()).rejects.toMatchObject({ status: 409 })
    expect(mocks.submit).toHaveBeenCalledTimes(2)
  })

  it('verifies notifications against the original transaction and completes without admin revisiting', async () => {
    mocks.submit.mockRejectedValueOnce(new Error('transport deadline'))
    await approve('full')
    await expect(receiveWechatRefund(row.refundNo!, 'different-transaction')).rejects.toMatchObject({ status: 404 })
    expect(mocks.query).not.toHaveBeenCalled()
    mocks.query.mockResolvedValueOnce(receipt('SUCCESS'))
    await receiveWechatRefund(row.refundNo!, row.paymentId)
    expect(mocks.updateAccount).toHaveBeenCalledOnce()
    expect(row.status).toBe('succeeded')
  })

  it('does not backdate a paid scheduled tier at approval or after an asynchronous refund', async () => {
    const originalEnd = new Date(+now + 5 * 60_000)
    const original = { ...after, subscriptionEndsAt: originalEnd, pendingMembershipPlan: 'plus' as const,
      membershipPlan: 'pro69' as const, pendingSubscriptionEndsAt: new Date(+originalEnd + 30 * 86_400_000) }
    const shifted = { ...original, subscriptionEndsAt: until, pendingSubscriptionEndsAt: new Date(+until + 30 * 86_400_000) }
    row.payment.entitlementBefore = snapshotMembershipEntitlement(original)
    row.payment.entitlementAfter = snapshotMembershipEntitlement(shifted)
    row.payment.account = { ...shifted, user: customer }
    vi.setSystemTime(+originalEnd + 1_000)
    await expect(approve('full')).rejects.toMatchObject({ message: expect.stringContaining('追溯') })
    expect(mocks.submit).not.toHaveBeenCalled()
    vi.setSystemTime(now)
    mocks.submit.mockImplementationOnce(async () => receipt('PROCESSING'))
    await approve('full')
    vi.setSystemTime(+originalEnd + 1_000)
    mocks.query.mockResolvedValueOnce(receipt('SUCCESS'))
    await reconcileMembershipRefund(row.id)
    expect(mocks.updateAccount).not.toHaveBeenCalled()
    expect(row).toMatchObject({ status: 'review', reviewReason: expect.stringContaining('追溯'), payment: { status: 'refunded' } })
  })

  it('permits reversing a fresh purchase after an older, unshifted scheduled tier has expired', async () => {
    const old = { ...after, membershipPlan: 'pro69' as const, subscriptionStartedAt: new Date('2026-11-01T00:00:00Z'),
      subscriptionEndsAt: new Date('2026-12-01T00:00:00Z'), pendingMembershipPlan: 'plus' as const,
      pendingSubscriptionEndsAt: new Date('2027-01-01T00:00:00Z') }
    row.payment.entitlementBefore = snapshotMembershipEntitlement(old)
    mocks.submit.mockImplementationOnce(async () => receipt('SUCCESS'))
    await approve('full')
    expect(mocks.updateAccount).toHaveBeenCalledExactlyOnceWith({ where: { userId: 'customer' }, data: old })
    expect(row.status).toBe('succeeded')
  })

  it('requires the current authoritative amount, operation and refund suffix before approval', async () => {
    for (const confirmation of [
      refundConfirmation('full', row.id, row.payment.amountFen - 1),
      refundConfirmation('prorated', row.id, row.payment.amountFen),
      refundConfirmation('full', 'wrong-id', row.payment.amountFen),
    ]) {
      await expect(approveMembershipRefund(row.id, admin, 'full', confirmation)).rejects.toMatchObject({ code: 'CONFIRMATION_MISMATCH' })
    }
    await expect(approveMembershipRefund(row.id, admin, 'prorated', refundConfirmation('prorated', row.id, row.payment.amountFen)))
      .rejects.toMatchObject({ code: 'CONFIRMATION_MISMATCH' })
    expect(row.status).toBe('requested')
    expect(mocks.audit).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('never queries or resends a retry with a mismatched confirmation amount', async () => {
    mocks.submit.mockRejectedValueOnce(new Error('transport deadline'))
    await approve('prorated')
    vi.setSystemTime(+now + 60_001)
    await expect(retryMembershipRefund(row.id, admin, refundConfirmation('retry', row.id, row.payment.amountFen)))
      .rejects.toMatchObject({ code: 'CONFIRMATION_MISMATCH' })
    expect(mocks.query).not.toHaveBeenCalled()
    expect(mocks.submit).toHaveBeenCalledOnce()
  })
})
