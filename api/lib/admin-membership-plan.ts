import { createHash } from 'node:crypto'
import {
  adminMembershipPlanChangeResultSchema,
  type AdminMembershipPlanChange,
  type AdminMembershipPlanChangeResult,
} from '../../shared/contracts/admin-membership-plan.js'
import { planOrder } from '../../shared/membership.js'
import { notifyMembershipCommitted } from './live-configuration.js'
import { creditTransaction } from './credit-policy.js'
import { ensureCreditAccount } from './credits.js'
import { snapshotMembershipEntitlement } from './membership-entitlement-snapshot.js'
import { lockAccountOrders, membershipRefundInFlight } from './membership-order-lock.js'
import {
  activeMembershipTerm, beijingMonthDay, isFormalMembership, membershipAllowanceMilli, paidMembershipTermEndsAt,
  readMembershipWindow,
} from './membership-wallet.js'
import { DataAccessError, prisma } from './prisma.js'

const subscriptionProducts = planOrder.filter(plan => plan !== 'free')
const action = 'credits.change_membership_plan'

function hash(values: readonly unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

export async function changeAdminMembershipPlan(
  adminId: string, userId: string, input: AdminMembershipPlanChange, ip: string | null = null,
): Promise<AdminMembershipPlanChangeResult> {
  const { plan, cycle, current, reason, requestKey } = input
  const receiptId = hash([action, adminId, requestKey])
  const requestHash = hash([userId, plan, cycle, current.plan, current.subscriptionEndsAt, current.revision, reason])
  const result = await creditTransaction(async tx => {
    await lockAccountOrders(tx, userId)
    const admin = await tx.user.findUnique({ where: { id: adminId }, select: { role: true, isSuperAdmin: true, bannedAt: true } })
    if (admin?.role !== 'admin' || !admin.isSuperAdmin || admin.bannedAt) {
      throw new DataAccessError(403, 'SUPER_ADMIN_REQUIRED', '该操作仅限超级管理员。')
    }
    const receipt = await tx.adminAuditLog.findUnique({ where: { id: receiptId } })
    if (receipt) {
      const detail = receipt.detail as { requestHash?: string; result?: unknown } | null
      const result = adminMembershipPlanChangeResultSchema.safeParse(detail?.result)
      if (receipt.adminId !== adminId || receipt.action !== action || receipt.targetId !== userId || detail?.requestHash !== requestHash || !result.success) {
        throw new DataAccessError(409, 'MEMBERSHIP_PLAN_REQUEST_CONFLICT', '同一请求的目标或调整内容已变化。')
      }
      return result.data
    }
    if (!await tx.user.findUnique({ where: { id: userId }, select: { id: true } })) {
      throw new DataAccessError(404, 'NOT_FOUND', '用户不存在。')
    }
    const now = new Date()
    const { account, setting } = await ensureCreditAccount(userId, now, tx)
    if (!isFormalMembership(setting.formalMembershipAt, now)) {
      throw new DataAccessError(409, 'MEMBERSHIP_UNAVAILABLE', '正式会员尚未启用。')
    }
    const active = activeMembershipTerm(account, now)
    if (current.plan !== active.plan || current.subscriptionEndsAt !== (active.endsAt?.toISOString() ?? null)
      || current.revision !== account.membershipRevision) {
      throw new DataAccessError(409, 'MEMBERSHIP_PLAN_CHANGED', '用户套餐或额度周期已变化，请关闭窗口并刷新后重试。')
    }
    if (plan === active.plan) throw new DataAccessError(400, 'MEMBERSHIP_PLAN_UNCHANGED', '请选择不同的目标套餐。')
    if (!active.pending && account.pendingSubscriptionEndsAt && account.pendingSubscriptionEndsAt > now) {
      throw new DataAccessError(409, 'MEMBERSHIP_CHANGE_SCHEDULED', '该用户已有下期套餐安排，请先核对原订单。')
    }
    // Use a fresh read under the transaction's order lock. Its serializable
    // snapshot can predate a checkout or refund that committed while waiting.
    if (await prisma.membershipOrder.findFirst({
      where: { userId, productId: { in: subscriptionProducts }, status: { in: ['pending', 'review'] } }, select: { id: true },
    })) {
      throw new DataAccessError(409, 'MEMBERSHIP_ORDER_PENDING', '该用户有待处理的套餐订单，请先在订单管理中核对。')
    }
    if (await membershipRefundInFlight(prisma, userId)) {
      throw new DataAccessError(409, 'MEMBERSHIP_REFUND_IN_PROGRESS', '该用户有退款正在核对，请在退款确认后再调整套餐。')
    }

    const previous = await readMembershipWindow(tx, account, now)
    const carried = cycle === 'keep' && previous?.cycleStartedAt ? previous : null
    if (cycle === 'keep' && previous) {
      // Keeping the window also keeps its ID for refunds of earlier usage. Wait
      // for outstanding bookings before changing the allowance they rely on.
      const [usageHold, providerHold] = await Promise.all([
        tx.aiUsageLog.findFirst({ where: {
          userId, membershipWindowId: previous.id, reservedCreditMilli: { gt: 0 },
        }, select: { id: true } }),
        tx.agentProviderAttempt.findFirst({ where: {
          membershipWindowId: previous.id, membershipReservedMilli: { gt: 0 }, operation: { taskRoot: { userId } },
        }, select: { id: true } }),
      ])
      if (usageHold || providerHold || (!previous.cycleStartedAt && previous.usedMilli > 0)) {
        throw new DataAccessError(409, 'MEMBERSHIP_CYCLE_BUSY', '本期额度仍有用量待结算，请完成结算后再保留周期调整。')
      }
    }
    const endsAt = plan === 'free' ? null : cycle === 'keep' && active.endsAt ? active.endsAt : paidMembershipTermEndsAt(now)
    const nextEntitlement = {
      membershipPlan: plan,
      subscriptionStartedAt: endsAt ? (cycle === 'keep' ? active.startedAt ?? carried?.startedAt ?? now : now) : null,
      subscriptionEndsAt: endsAt,
      subscriptionAnchorDay: endsAt ? beijingMonthDay(endsAt) : null,
      pendingMembershipPlan: null,
      pendingSubscriptionEndsAt: null,
    }

    // A dormant wallet for the target tier must not return when this tier is
    // selected again. Historic charges and refunds still address their old IDs.
    await tx.membershipWindow.updateMany({
      where: { userId, plan, closedAt: null, OR: [{ cycleStartedAt: null }, { endsAt: { gt: now } }] },
      data: { closedAt: now },
    })
    if (previous) {
      await tx.membershipWindow.update({
        where: { id: previous.id },
        // Keep actual spend even when the new plan would already be exhausted.
        // The database requires the stored ceiling to cover the used amount.
        data: carried ? { plan, allowanceMilli: Math.max(membershipAllowanceMilli[plan], carried.usedMilli) } : { closedAt: now },
      })
    }
    const updated = await tx.creditAccount.update({
      where: { userId }, data: { ...nextEntitlement, membershipRevision: { increment: 1 } },
    })
    const result = {
      plan, subscriptionEndsAt: endsAt?.toISOString() ?? null, revision: updated.membershipRevision,
      resetsAt: plan === 'free' && account.freeDailyWithheld ? null : carried?.endsAt.toISOString() ?? null,
    }
    await tx.adminAuditLog.create({ data: {
      id: receiptId, adminId, action, targetType: 'user', targetId: userId, ip,
      detail: {
        requestHash, requestKey, reason, cycle, result,
        before: snapshotMembershipEntitlement(account), after: snapshotMembershipEntitlement(updated),
        previousWindow: previous ? { id: previous.id, usedMilli: previous.usedMilli, resetsAt: previous.cycleStartedAt ? previous.endsAt.toISOString() : null } : null,
      },
    } })
    return result
  })
  notifyMembershipCommitted(userId)
  return result
}
