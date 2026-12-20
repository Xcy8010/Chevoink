import type { Prisma } from '@prisma/client'
import type { ProductId } from '../../shared/contracts/order.js'
import type { AdminMembershipOrder, AdminMembershipOrderDetail, AdminMembershipRefund, MembershipAdminPage, RefundStatus } from '../../shared/contracts/refunds.js'
import { findMembershipRefund, membershipRefundApprovalBlock, presentMembershipRefund, refundInclude, type RefundRow } from './membership-refunds.js'
import { maskPhoneNumber } from './phone.js'
import { DataAccessError, prisma } from './prisma.js'
import { refundsReady } from './wechat-pay.js'

type Page = { q?: string; productId?: ProductId | ProductId[]; page: number; pageSize: number }

const orderRelations = {
  account: { select: { user: { select: { nickname: true, phone: true, email: true } } } },
  payment: { include: { refund: true } },
} as const

function maskedContact(user: { phone: string | null; email: string | null }) {
  if (user.phone) return user.phone.replace(/^\+86/, '').length >= 7 ? maskPhoneNumber(user.phone) : '***'
  if (!user.email) return null
  const separator = user.email.lastIndexOf('@')
  return separator < 0 ? '***' : '***' + user.email.slice(separator)
}

function userSearch(q: string): Prisma.UserWhereInput {
  return { OR: [{ id: q }, { nickname: { contains: q, mode: 'insensitive' } }, { phone: q }, { email: { equals: q, mode: 'insensitive' } }] }
}

function presentOrder(row: Prisma.MembershipOrderGetPayload<{ include: typeof orderRelations }>, now: Date): AdminMembershipOrder {
  const { id, productId, product, amountFen, createdAt, expiresAt, userId, account, payment } = row
  const status = payment?.status === 'refunded' ? 'refunded' : row.status === 'pending' && expiresAt <= now ? 'checking' : row.status
  return { id, productId, product, amountFen, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString(), status,
    userId, nickname: account.user.nickname, maskedContact: maskedContact(account.user), paidAt: payment?.paidAt.toISOString() ?? null,
    paymentId: payment?.id ?? null, refund: payment?.refund ? presentMembershipRefund(payment.refund, payment) : null }
}

export async function adminMembershipOrder(id: string, includeContact = false): Promise<AdminMembershipOrderDetail> {
  const row = await prisma.membershipOrder.findUnique({ where: { id }, include: orderRelations })
  if (!row) throw new DataAccessError(404, 'MEMBERSHIP_ORDER_NOT_FOUND', '订单不存在。')
  return { ...presentOrder(row, new Date()), ...(includeContact && { contactPhone: row.account.user.phone }) }
}

function adminOrderFilter(status: AdminMembershipOrder['status'] | undefined, now: Date): Prisma.MembershipOrderWhereInput {
  switch (status) {
    case 'pending': return { status, expiresAt: { gt: now } }
    case 'checking': return { status: 'pending', expiresAt: { lte: now } }
    case 'paid': return { status, payment: { status: 'paid' } }
    case 'refunded': return { payment: { status: 'refunded' } }
    default: return { status }
  }
}

export async function listAdminMembershipOrders(filter: Page & { status?: AdminMembershipOrder['status'] | AdminMembershipOrder['status'][] }): Promise<MembershipAdminPage<AdminMembershipOrder>> {
  const { q, page, pageSize, productId, status } = filter
  const now = new Date()
  const search: Prisma.MembershipOrderWhereInput = q ? { OR: [
    { id: { contains: q, mode: 'insensitive' } }, { product: { contains: q, mode: 'insensitive' } },
    { payment: { id: q } }, { account: { user: userSearch(q) } },
  ] } : {}
  const where: Prisma.MembershipOrderWhereInput = {
    productId: Array.isArray(productId) ? { in: productId } : productId,
    AND: [Array.isArray(status) ? { OR: status.map(value => adminOrderFilter(value, now)) } : adminOrderFilter(status, now), search],
  }
  const [rows, total] = await prisma.$transaction([
    prisma.membershipOrder.findMany({ where, include: orderRelations, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize, take: pageSize }),
    prisma.membershipOrder.count({ where }),
  ])
  return { items: rows.map(row => presentOrder(row, now)), total, page, pageSize }
}

function presentRefund(row: RefundRow, configured: boolean): AdminMembershipRefund {
  const { payment } = row
  const { user } = payment.account
  const approvalBlockReason = membershipRefundApprovalBlock(row, configured)
  return {
    ...presentMembershipRefund(row, payment),
    userId: payment.userId, nickname: user.nickname, maskedContact: maskedContact(user),
    orderId: payment.orderId, orderCreatedAt: payment.order?.createdAt.toISOString() ?? null, product: payment.product,
    productId: payment.order?.productId ?? null, amountFen: payment.amountFen, paidAt: payment.paidAt.toISOString(), channel: payment.channel,
    approvalEligible: approvalBlockReason === null, approvalBlockReason, decisionAt: row.decisionAt?.toISOString() ?? null,
    lastSubmittedAt: row.lastSubmittedAt?.toISOString() ?? null,
    decidedById: row.decidedById, decidedByName: row.decidedByName, refundNo: row.refundNo, providerStatus: row.providerStatus,
  }
}

export async function adminMembershipRefund(id: string): Promise<AdminMembershipRefund> {
  return presentRefund(await findMembershipRefund(id), refundsReady())
}

export async function listAdminMembershipRefunds(filter: Page & { status?: RefundStatus | RefundStatus[] }): Promise<MembershipAdminPage<AdminMembershipRefund>> {
  const { q, page, pageSize, productId, status } = filter
  const where: Prisma.BillingPaymentRefundWhereInput = {
    status: Array.isArray(status) ? { in: status } : status,
    ...(productId ? { payment: { order: { productId: Array.isArray(productId) ? { in: productId } : productId } } } : {}),
    ...(q ? { OR: [
      { id: { contains: q, mode: 'insensitive' } }, { refundNo: q }, { paymentId: q },
      { payment: { OR: [
        { orderId: { contains: q, mode: 'insensitive' } }, { product: { contains: q, mode: 'insensitive' } },
        { account: { user: userSearch(q) } },
      ] } },
    ] } : {}),
  }
  const [rows, total] = await prisma.$transaction([
    prisma.billingPaymentRefund.findMany({ where, include: refundInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize, take: pageSize }),
    prisma.billingPaymentRefund.count({ where }),
  ])
  const configured = refundsReady()
  return { items: rows.map(row => presentRefund(row, configured)), total, page, pageSize }
}
