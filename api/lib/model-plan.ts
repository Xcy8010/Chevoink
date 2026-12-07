import type { Prisma } from '@prisma/client'
import type { PlanId } from '../../shared/membership.js'
import { readModelActivities } from '../../shared/model-activity.js'
import { modelPlanFlags, readModelPlanScope } from '../../shared/model-plan-scope.js'
import { activePlan } from './membership-wallet.js'
import { DataAccessError, prisma } from './prisma.js'

export async function readCurrentPlan(userId: string, now: Date, db: Prisma.TransactionClient = prisma): Promise<PlanId> {
  const entitlement = await db.creditAccount.findUnique({ where: { userId }, select: {
    membershipPlan: true, subscriptionStartedAt: true, subscriptionEndsAt: true,
    pendingMembershipPlan: true, pendingSubscriptionEndsAt: true,
  } })
  return activePlan(entitlement, now)
}

export async function readCurrentModelPlan(metadata: unknown, userId: string | undefined, now: number) {
  return userId && (readModelPlanScope(metadata) || readModelActivities(metadata)?.rules.some(rule => rule.allowedPlans))
    ? readCurrentPlan(userId, new Date(now)) : 'free'
}

export function assertModelPlanAccess(metadata: unknown, plan: PlanId) {
  if (modelPlanFlags(metadata, plan).planRestricted)
    throw new DataAccessError(403, 'MODEL_PLAN_REQUIRED', '当前套餐无法使用此模型。')
}
