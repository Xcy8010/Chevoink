import { randomBytes, randomUUID } from 'node:crypto'
import type { BillingPayment, BillingPaymentRefund, Prisma } from '@prisma/client'
import { isWechatTestProduct } from '../../shared/contracts/order.js'
import { refundConfirmation, type RefundApplication, type RefundMode } from '../../shared/contracts/refunds.js'
import { membershipEntitlementSelect, reversibleMembershipEntitlement } from './membership-entitlement-snapshot.js'
import { membershipRefundInFlight, orderTransaction } from './membership-order-lock.js'
import { DataAccessError, prisma } from './prisma.js'
import { queryRefund, refundsReady, submitRefund, type WechatRefund } from './wechat-pay.js'

export type RefundAdmin = { id: string; nickname: string; ip: string | null }
const REFUND_RETRY_INTERVAL_MS = 60_000

export const refundPaymentRelations = {
  account: { select: { ...membershipEntitlementSelect, user: { select: { nickname: true, phone: true, email: true } } } },
  order: { select: { id: true, createdAt: true, productId: true, status: true } },
} as const
export const refundInclude = { payment: { include: refundPaymentRelations } } as const
export type RefundRow = Prisma.BillingPaymentRefundGetPayload<{ include: typeof refundInclude }>

function refundNotFound() {
  return new DataAccessError(404, 'MEMBERSHIP_REFUND_NOT_FOUND', '退款申请不存在。')
}

export async function findMembershipRefund(id: string, db: Prisma.TransactionClient = prisma): Promise<RefundRow> {
  const row = await db.billingPaymentRefund.findUnique({ where: { id }, include: refundInclude })
  if (!row) throw refundNotFound()
  return row
}

export function prorateMembershipPayment(amountFen: number, startedAt: Date | null, endsAt: Date | null, appliedAt: Date) {
  if (!startedAt || !endsAt || endsAt <= startedAt) return null
  const durationMs = +endsAt - +startedAt
  const remainingMs = Math.max(0, +endsAt - Math.max(+startedAt, +appliedAt))
  const duration = BigInt(durationMs)
  return Number((BigInt(amountFen) * BigInt(remainingMs) + duration / 2n) / duration)
}

export function presentMembershipRefund(row: BillingPaymentRefund, payment: Pick<BillingPayment, 'amountFen' | 'termStartedAt' | 'termEndsAt'>): RefundApplication {
  return {
    id: row.id, paymentId: row.paymentId, status: row.status, reason: row.reason, createdAt: row.createdAt.toISOString(),
    ...(row.providerStatus === 'CLOSED' && { channelClosed: true }),
    decisionAt: row.decisionAt?.toISOString() ?? null,
    lastSubmittedAt: row.lastSubmittedAt?.toISOString() ?? null,
    quote: { fullFen: payment.amountFen, proratedFen: row.proratedFen, termStartedAt: payment.termStartedAt?.toISOString() ?? null,
      termEndsAt: payment.termEndsAt?.toISOString() ?? null },
    refundFen: row.refundFen, decisionReason: row.decisionReason, reviewReason: row.reviewReason, completedAt: row.completedAt?.toISOString() ?? null,
  }
}

export async function requestMembershipRefund(userId: string, paymentId: string, reason: string) {
  return orderTransaction(userId, async tx => {
    const payment = await tx.billingPayment.findFirst({ where: { id: paymentId, userId }, include: { refund: true, order: { select: { productId: true } } } })
    if (!payment) throw new DataAccessError(404, 'MEMBERSHIP_PAYMENT_NOT_FOUND', '付款记录不存在。')
    if (isWechatTestProduct(payment.order?.productId)) {
      throw new DataAccessError(409, 'MEMBERSHIP_REFUND_UNAVAILABLE', '实测账单请通过客服核对。')
    }
    if (payment.refund) return presentMembershipRefund(payment.refund, payment)
    if (payment.status !== 'paid') throw new DataAccessError(409, 'MEMBERSHIP_REFUND_UNAVAILABLE', '该账单无法申请退款。')
    const createdAt = new Date()
    const row = await tx.billingPaymentRefund.create({ data: { id: randomUUID(), paymentId, reason, createdAt,
      proratedFen: prorateMembershipPayment(payment.amountFen, payment.termStartedAt, payment.termEndsAt, createdAt) } })
    return presentMembershipRefund(row, payment)
  })
}

export function membershipRefundApprovalBlock(row: RefundRow, configured: boolean): string | null {
  if (row.status !== 'requested') return '退款申请已处理。'
  return refundPaymentBlock(row.payment, configured)
}

function refundPaymentBlock(payment: RefundRow['payment'], configured: boolean) {
  if (payment.channel !== 'wechat') return '该支付渠道需人工核对。'
  if (payment.status !== 'paid' || payment.order?.status !== 'paid') return '付款或原订单状态需人工核对。'
  if (!payment.termStartedAt || !payment.termEndsAt) return '额度包或缺少原始会员周期的账单需人工核对。'
  const reversal = reversibleMembershipEntitlement(payment.account, payment.entitlementBefore, payment.entitlementAfter)
  if (reversal.status === 'backdating') return '退款将追溯已付费的下期会员生效时间，需人工核对。'
  if (reversal.status === 'changed') {
    return '账户的会员权益已经变化，不能自动冲销原订单。'
  }
  if (!configured) return '微信退款服务尚未启用。'
  return null
}

function pendingRefundError(message: string) {
  return new DataAccessError(409, 'MEMBERSHIP_REFUND_REVIEW_REQUIRED', message)
}

export function assertRefundConfirmation(operation: Parameters<typeof refundConfirmation>[0], id: string, confirmation: string, fen?: number | null) {
  if (confirmation !== refundConfirmation(operation, id, fen)) {
    throw new DataAccessError(400, 'CONFIRMATION_MISMATCH', '确认内容与选定的操作、记录或金额不一致。')
  }
}

function auditRefund(tx: Prisma.TransactionClient, admin: RefundAdmin, row: RefundRow, action: 'approve' | 'retry' | 'reject' | 'completed' | 'review',
  detail: Prisma.InputJsonObject) {
  return tx.adminAuditLog.create({ data: { adminId: admin.id, ip: admin.ip, action: 'membership.refund.' + action,
    targetType: 'membership_refund', targetId: row.id, detail: { paymentId: row.paymentId, ...detail } } })
}

export async function rejectMembershipRefund(id: string, admin: RefundAdmin, reason: string) {
  const initial = await findMembershipRefund(id)
  await orderTransaction(initial.payment.userId, async tx => {
    const row = await findMembershipRefund(id, tx)
    if (row.status === 'rejected') return
    if (row.status !== 'requested') throw pendingRefundError('退款已进入处理流程，无法拒绝。')
    await tx.billingPaymentRefund.update({ where: { id }, data: { status: 'rejected', decisionAt: new Date(), decisionReason: reason,
      decidedById: admin.id, decidedByName: admin.nickname } })
    await auditRefund(tx, admin, row, 'reject', { reason })
  })
}

export async function approveMembershipRefund(id: string, admin: RefundAdmin, mode: RefundMode, confirmation: string) {
  const initial = await findMembershipRefund(id)
  const command = await orderTransaction(initial.payment.userId, async tx => {
    const row = await findMembershipRefund(id, tx)
    const refundFen = mode === 'full' ? row.payment.amountFen : row.proratedFen
    if (refundFen === null || refundFen < 1 || refundFen > row.payment.amountFen) {
      throw pendingRefundError('该申请没有可按剩余时间退款的金额。')
    }
    assertRefundConfirmation(mode, id, confirmation, refundFen)
    if (row.refundNo) return null
    const blocked = membershipRefundApprovalBlock(row, refundsReady())
    if (blocked) throw pendingRefundError(blocked)
    const userId = row.payment.userId
    const pending = await tx.membershipOrder.findFirst({ where: { userId, status: { in: ['pending', 'review'] } }, select: { id: true } })
    if (pending || await membershipRefundInFlight(tx, userId)) throw pendingRefundError('请先核对该账户的未决订单或退款。')
    const refundNo = randomBytes(16).toString('hex')
    const admittedAt = new Date()
    await tx.billingPaymentRefund.update({ where: { id }, data: { status: 'processing', refundFen, refundNo, decisionAt: admittedAt, lastSubmittedAt: admittedAt,
      decidedById: admin.id, decidedByName: admin.nickname } })
    await auditRefund(tx, admin, row, 'approve', { mode, refundNo, refundFen })
    return { refundNo, transactionId: row.paymentId, totalFen: row.payment.amountFen, refundFen }
  })
  if (!command) return
  await submitRecordedRefund(id, initial.payment.userId, command)
}

function merchantRefundMissing(error: unknown) {
  return error instanceof DataAccessError && error.code === 'WECHAT_REFUND_MISSING'
}

export async function retryMembershipRefund(id: string, admin: RefundAdmin, confirmation: string) {
  const initial = await findMembershipRefund(id)
  const userId = initial.payment.userId
  const outcome = await orderTransaction(userId, async tx => {
    const row = await findMembershipRefund(id, tx)
    const lastSubmittedAt = row.lastSubmittedAt ?? row.decisionAt
    if ((row.status !== 'processing' && row.status !== 'review') || row.completedAt || row.providerStatus || row.providerRefundId
      || !row.refundNo || row.refundFen === null || row.refundFen < 1 || row.refundFen > row.payment.amountFen
      || !lastSubmittedAt || Date.now() - +lastSubmittedAt < REFUND_RETRY_INTERVAL_MS) {
      throw pendingRefundError('当前退款记录不能重新发起，请先查询原退款单。')
    }
    assertRefundConfirmation('retry', id, confirmation, row.refundFen)
    const blocked = refundPaymentBlock(row.payment, refundsReady())
    if (blocked) throw pendingRefundError(blocked)
    try { return { existing: await queryRefund(row.refundNo) } }
    catch (error) {
      if (!merchantRefundMissing(error)) throw pendingRefundError('微信尚未确认原退款单不存在，不能重新发起。')
    }
    await tx.billingPaymentRefund.update({ where: { id }, data: { status: 'processing', lastSubmittedAt: new Date(), reviewReason: null } })
    await auditRefund(tx, admin, row, 'retry', { refundNo: row.refundNo, refundFen: row.refundFen, confirmedMissing: true })
    return { command: { refundNo: row.refundNo, transactionId: row.paymentId, totalFen: row.payment.amountFen, refundFen: row.refundFen } }
  })
  if (outcome.existing) await observeMembershipRefund(id, userId, outcome.existing)
  else await submitRecordedRefund(id, userId, outcome.command)
}

async function submitRecordedRefund(id: string, userId: string, command: Parameters<typeof submitRefund>[0]) {
  let result: WechatRefund
  try { result = await submitRefund(command) }
  catch {
    await recordUncertainRefund(id, userId)
    return
  }
  await observeMembershipRefund(id, userId, result)
}

async function recordUncertainRefund(id: string, userId: string, missing = false) {
  await orderTransaction(userId, async tx => {
    await tx.billingPaymentRefund.updateMany({ where: { id, refundNo: { not: null }, providerStatus: null,
      status: { in: ['processing', 'review'] } }, data: { status: 'review',
      reviewReason: missing ? '微信未找到原退款单，审核后可以用原退款单号重新发起。' : '微信结果暂不可确认，请查询原退款单。' } })
  })
}

async function observeMembershipRefund(id: string, userId: string, result: WechatRefund) {
  await orderTransaction(userId, async tx => {
    const row = await findMembershipRefund(id, tx)
    if (row.completedAt || row.providerStatus === 'SUCCESS') return
    if (result.refundNo !== row.refundNo || result.transactionId !== row.paymentId || result.totalFen !== row.payment.amountFen
      || result.refundFen !== row.refundFen || (row.providerRefundId && row.providerRefundId !== result.refundId)) {
      await tx.billingPaymentRefund.update({ where: { id }, data: { status: 'review', reviewReason: '微信退款回执与申请记录不一致，请人工核对。' } })
      return
    }
    // A delayed PROCESSING response must not erase an already observed terminal state.
    if (result.status === 'PROCESSING' && (row.providerStatus === 'ABNORMAL' || row.providerStatus === 'CLOSED')) return
    const reviewReason = result.status === 'CLOSED' || result.status === 'ABNORMAL' ? '微信退款未确认成功，请人工核对。' : null
    await tx.billingPaymentRefund.update({ where: { id }, data: { status: reviewReason ? 'review' : 'processing', reviewReason,
      providerRefundId: result.refundId, providerStatus: result.status, observedAt: new Date() } })
  })
  if (result.status === 'SUCCESS') await finalizeMembershipRefund(id, userId)
}

async function finalizeMembershipRefund(id: string, userId: string) {
  await orderTransaction(userId, async tx => {
    const row = await findMembershipRefund(id, tx)
    if (row.completedAt || row.providerStatus !== 'SUCCESS') return
    const { payment } = row
    const reversal = reversibleMembershipEntitlement(payment.account, payment.entitlementBefore, payment.entitlementAfter)
    const safe = payment.order?.status === 'paid' && payment.status === 'paid' && reversal.status === 'reversible'
    if (safe) await tx.creditAccount.update({ where: { userId }, data: reversal.entitlement })
    const reviewReason = reversal.status === 'backdating' ? '微信已退款，原操作会追溯已付费的下期会员，请人工核对。'
      : '微信已退款，会员权益发生变化，请人工核对原订单。'
    await tx.billingPayment.update({ where: { id: payment.id }, data: { status: 'refunded' } })
    await tx.billingPaymentRefund.update({ where: { id }, data: { status: safe ? 'succeeded' : 'review', completedAt: new Date(),
      reviewReason: safe ? null : reviewReason } })
    if (row.decidedById) await auditRefund(tx, { id: row.decidedById, nickname: row.decidedByName ?? '', ip: null }, row,
      safe ? 'completed' : 'review', { refundNo: row.refundNo, refundFen: row.refundFen, providerStatus: 'SUCCESS' })
  })
}

export async function reconcileMembershipRefund(id: string) {
  const row = await findMembershipRefund(id)
  if (!row.refundNo || row.completedAt) return
  if (row.providerStatus === 'SUCCESS') {
    await finalizeMembershipRefund(id, row.payment.userId)
    return
  }
  const admitted = await prisma.billingPaymentRefund.updateMany({
    where: { id, refundNo: row.refundNo, completedAt: null, OR: [{ observedAt: null }, { observedAt: { lte: new Date(Date.now() - 7_000) } }] },
    data: { observedAt: new Date() },
  })
  if (!admitted.count) return
  let result: WechatRefund
  try { result = await queryRefund(row.refundNo) }
  catch (error) {
    await recordUncertainRefund(id, row.payment.userId, merchantRefundMissing(error))
    return
  }
  await observeMembershipRefund(id, row.payment.userId, result)
}

export async function reconcileOwnerMembershipRefund(userId: string) {
  const row = await prisma.billingPaymentRefund.findFirst({ where: { payment: { userId }, refundNo: { not: null }, completedAt: null,
    OR: [{ providerStatus: null }, { providerStatus: { not: 'CLOSED' } }] }, select: { id: true } })
  if (row) await reconcileMembershipRefund(row.id)
}

/** The signed notification is a lookup signal; an authenticated query validates its amount and final result. */
export async function receiveWechatRefund(refundNo: string, transactionId: string) {
  const row = await prisma.billingPaymentRefund.findUnique({ where: { refundNo }, include: refundInclude })
  if (!row || row.paymentId !== transactionId) throw refundNotFound()
  if (row.completedAt || row.providerStatus === 'CLOSED') return
  await reconcileMembershipRefund(row.id)
  const refreshed = await findMembershipRefund(row.id)
  if (!refreshed.completedAt && refreshed.providerStatus !== 'CLOSED') throw pendingRefundError('微信退款结果仍待确认。')
}
