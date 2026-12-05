import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { isWechatTestProduct } from '../../shared/contracts/order.js'
import { plans } from '../../shared/membership.js'
import { getFormalMembershipAt } from './credit-policy.js'
import { activeMembershipTerm, isFormalMembership } from './membership-wallet.js'

export const membershipEmailActor = 'system:membership-email'
export const refundSubmittedCopy = '退款已提交，到账时间以原支付渠道为准'
const day = 86_400_000
const reminderLead = 3 * day
const reminderWindow = 3_600_000

export const membershipEmailEvent = z.object({
  kind: z.enum(['activated', 'expiring', 'expired', 'refund_submitted', 'refund_rejected']),
  userId: z.string().min(1).max(64),
  reference: z.string().min(1).max(64),
}).strict()
export type MembershipEmailEvent = z.infer<typeof membershipEmailEvent>

export function parseMembershipEmailStart(value: string | undefined) {
  return value && z.iso.datetime({ offset: true }).safeParse(value).success ? new Date(value) : null
}

// Stable receipt across restarts, concurrent scanners and repeated payment callbacks.
export function membershipEmailBatchId(mode: string, event: MembershipEmailEvent) {
  const hash = createHash('sha256').update([mode, event.kind, event.userId, event.reference].join('\x1f')).digest('hex')
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-')
}

const beijingDate = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const periodReference = (plan: string, at: Date) => `${plan}|${at.getTime()}`
const due = (at: number, now: Date, start: Date) => at >= +start && at <= +now
const escaped = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

function emailRejectionReason(reason: string) {
  const text = reason.trim()
  const full = escaped(text)
  if (full.length <= 2000) return full
  let prefix = ''
  for (const char of text) {
    const part = escaped(char)
    if (prefix.length + part.length > 1999) break
    prefix += part
  }
  return prefix + '…'
}

export async function currentMembershipEmailValues(
  tx: Prisma.TransactionClient, event: MembershipEmailEvent, now: Date, start: Date,
): Promise<Record<string, string> | null> {
  if (!isFormalMembership(await getFormalMembershipAt(tx), now)) return null
  if (event.kind === 'refund_submitted' || event.kind === 'refund_rejected') {
    await tx.$queryRaw`SELECT id FROM billing_payment_refunds WHERE id = ${event.reference} FOR SHARE`
    const refund = await tx.billingPaymentRefund.findUnique({ where: { id: event.reference }, include: { payment: { include: { order: true } } } })
    const payment = refund?.payment
    const order = payment?.order
    if (!refund || !payment || !order || order.status !== 'paid' || payment.userId !== event.userId
      || order.userId !== event.userId || payment.channel !== 'wechat' || isWechatTestProduct(order.productId)) return null
    const common = { order_no: escaped(order.id), product_name: escaped(order.product), payment_method: '微信支付' }
    if (event.kind === 'refund_rejected') {
      return refund.status === 'rejected' && payment.status === 'paid' && refund.decisionAt
        && due(+refund.decisionAt, now, start) && refund.decisionReason?.trim()
        ? { ...common, reason: emailRejectionReason(refund.decisionReason) } : null
    }
    const acknowledged = (refund.status === 'processing' && refund.providerStatus === 'PROCESSING' && payment.status === 'paid')
      || (refund.status === 'succeeded' && refund.providerStatus === 'SUCCESS' && payment.status === 'refunded')
    const fen = refund.refundFen
    if (!acknowledged || !refund.providerRefundId || !refund.refundNo || !refund.observedAt
      || !refund.decisionAt || refund.decisionAt < start || !due(+refund.observedAt, now, start)
      || !fen || fen < 1 || fen > payment.amountFen) return null
    return { ...common, refund_amount: `¥${(fen / 100).toFixed(2)}` }
  }

  await tx.$queryRaw`SELECT user_id FROM credit_accounts WHERE user_id = ${event.userId} FOR SHARE`
  const account = await tx.creditAccount.findUnique({ where: { userId: event.userId } })
  if (!account) return null
  const active = activeMembershipTerm(account, now)
  const scheduled = account.pendingMembershipPlan && account.pendingSubscriptionEndsAt
  if (event.kind === 'activated') {
    if (active.plan === 'free' || !active.startedAt || !due(+active.startedAt, now, start)
      || periodReference(active.plan, active.startedAt) !== event.reference) return null
    const purchase = await tx.billingPayment.findFirst({ where: {
      userId: event.userId, status: 'paid', order: { productId: active.plan, status: 'paid' },
      termStartedAt: active.pending ? { lte: active.startedAt } : active.startedAt,
    }, select: { id: true } })
    return purchase ? { plan: plans[active.plan].name } : null
  }

  const plan = scheduled ? account.pendingMembershipPlan! : account.membershipPlan
  const endsAt = scheduled || account.subscriptionEndsAt
  if (plan === 'free' || !endsAt || periodReference(plan, endsAt) !== event.reference) return null
  if (event.kind === 'expiring') {
    const reminderAt = +endsAt - reminderLead
    if (active.plan !== plan || +endsAt !== active.endsAt?.getTime() || !due(reminderAt, now, start) || reminderAt <= +now - reminderWindow) return null
  } else {
    if (active.plan !== 'free' || !due(+endsAt, now, start)) return null
    // A refund can restore an already expired older term. That was not a natural expiry at this transition.
    const laterRefund = await tx.billingPaymentRefund.findFirst({ where: {
      status: 'succeeded', completedAt: { gt: endsAt },
      payment: { userId: event.userId, termStartedAt: { not: null }, termEndsAt: { gt: endsAt } },
    }, select: { id: true } })
    if (laterRefund) return null
  }
  return { plan: plans[plan].name, expires_at: beijingDate.format(endsAt) }
}
