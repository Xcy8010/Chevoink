import type { ProductId, PurchaseOrder } from './order.js'

export const refundStatuses = ['requested', 'processing', 'rejected', 'succeeded', 'review'] as const
export const adminMembershipOrderStatuses = ['pending', 'paid', 'expired', 'cancelled', 'checking', 'review', 'refunded'] as const
export type RefundStatus = typeof refundStatuses[number]
export type RefundMode = 'full' | 'prorated'
type RefundOperation = RefundMode | 'reject' | 'retry' | 'cancel'

const confirmationLabels: Record<RefundOperation, string> = {
  full: '全额退款', prorated: '按比例退款', reject: '拒绝退款', retry: '重试退款', cancel: '取消订单',
}

export function refundConfirmation(operation: RefundOperation, id: string, fen?: number | null): string {
  const amount = operation === 'full' || operation === 'prorated' || operation === 'retry'
  const suffix = amount && fen != null ? ' ¥' + (fen / 100).toFixed(2) : ''
  return confirmationLabels[operation] + ' ' + id.slice(-6) + suffix
}

export type RefundApplication = {
  channelClosed?: boolean
  decisionAt?: string | null
  lastSubmittedAt?: string | null
  id: string
  paymentId: string
  status: RefundStatus
  reason: string
  createdAt: string
  quote: { fullFen: number; proratedFen: number | null; termStartedAt: string | null; termEndsAt: string | null }
  refundFen: number | null
  decisionReason: string | null
  reviewReason: string | null
  completedAt: string | null
}

export function billingRefundLabel(refund?: Pick<RefundApplication, 'status' | 'completedAt' | 'channelClosed'> | null, refunded = false) {
  if (refunded || refund?.completedAt || refund?.status === 'succeeded') return '已退款'
  if (!refund) return '已支付'
  if (refund.status === 'rejected' || refund.channelClosed) return '退款失败'
  return '退款申请中'
}

export type AdminMembershipOrder = Omit<PurchaseOrder, 'status'> & {
  status: typeof adminMembershipOrderStatuses[number]
  userId: string
  nickname: string
  maskedContact: string | null
  paymentId: string | null
  paidAt: string | null
  refund: RefundApplication | null
}

export type AdminMembershipOrderDetail = AdminMembershipOrder & { contactPhone?: string | null }

export type AdminMembershipRefund = RefundApplication & {
  userId: string
  nickname: string
  maskedContact: string | null
  orderId: string | null
  orderCreatedAt: string | null
  product: string
  productId: ProductId | null
  amountFen: number
  paidAt: string
  channel: 'wechat' | 'alipay'
  approvalEligible: boolean
  approvalBlockReason: string | null
  decisionAt: string | null
  lastSubmittedAt?: string | null
  decidedById: string | null
  decidedByName: string | null
  refundNo: string | null
  providerStatus: 'SUCCESS' | 'PROCESSING' | 'CLOSED' | 'ABNORMAL' | null
}

export type MembershipAdminPage<T> = { items: T[]; total: number; page: number; pageSize: number }
