import type { Prisma } from '@prisma/client'
import { DataAccessError, prisma } from './prisma.js'

export async function lockAccountOrders(tx: Prisma.TransactionClient, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`membership-orders:${userId}`}, 0))`
}

export function orderTransaction<T>(userId: string, run: (tx: Prisma.TransactionClient) => Promise<T>) {
  // Order cancellation can close an external payment. Never retry this transaction automatically.
  return prisma.$transaction(async tx => {
    await lockAccountOrders(tx, userId)
    return run(tx)
  }, { timeout: 28_000 })
}

export async function membershipRefundInFlight(tx: Prisma.TransactionClient, userId: string) {
  return tx.billingPaymentRefund.findFirst({
    where: { payment: { userId }, refundNo: { not: null }, status: { in: ['processing', 'review'] }, completedAt: null,
      OR: [{ providerStatus: null }, { providerStatus: { not: 'CLOSED' } }] },
    select: { id: true },
  })
}

export async function assertNoOngoingMembershipRefund(tx: Prisma.TransactionClient, userId: string) {
  if (await membershipRefundInFlight(tx, userId)) {
    throw new DataAccessError(409, 'MEMBERSHIP_REFUND_IN_PROGRESS', '会员退款正在核对，请在退款确认后再购买。')
  }
}
