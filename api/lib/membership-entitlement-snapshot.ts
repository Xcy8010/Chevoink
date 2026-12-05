import type { CreditAccount } from '@prisma/client'
import { z } from 'zod'
import { planOrder } from '../../shared/membership.js'

export const membershipEntitlementSelect = {
  membershipPlan: true,
  subscriptionStartedAt: true,
  subscriptionEndsAt: true,
  subscriptionAnchorDay: true,
  pendingMembershipPlan: true,
  pendingSubscriptionEndsAt: true,
} as const

type Entitlement = Pick<CreditAccount, keyof typeof membershipEntitlementSelect>

const snapshot = z.object({
  membershipPlan: z.enum(planOrder),
  subscriptionStartedAt: z.iso.datetime().nullable(),
  subscriptionEndsAt: z.iso.datetime().nullable(),
  subscriptionAnchorDay: z.number().int().min(1).max(31).nullable(),
  pendingMembershipPlan: z.enum(planOrder).nullable(),
  pendingSubscriptionEndsAt: z.iso.datetime().nullable(),
})

export function snapshotMembershipEntitlement(account: Entitlement): z.infer<typeof snapshot> {
  return {
    membershipPlan: account.membershipPlan,
    subscriptionStartedAt: account.subscriptionStartedAt?.toISOString() ?? null,
    subscriptionEndsAt: account.subscriptionEndsAt?.toISOString() ?? null,
    subscriptionAnchorDay: account.subscriptionAnchorDay,
    pendingMembershipPlan: account.pendingMembershipPlan,
    pendingSubscriptionEndsAt: account.pendingSubscriptionEndsAt?.toISOString() ?? null,
  }
}

export function reversibleMembershipEntitlement(account: Entitlement, before: unknown, after: unknown, now = new Date()) {
  const prior = snapshot.safeParse(before)
  const purchased = snapshot.safeParse(after)
  if (!prior.success || !purchased.success) return { status: 'changed' } as const
  const current = snapshotMembershipEntitlement(account)
  if (!Object.keys(current).every(key => current[key as keyof typeof current] === purchased.data[key as keyof typeof current])) {
    return { status: 'changed' } as const
  }
  const value = prior.data
  const subscriptionEndsAt = value.subscriptionEndsAt ? new Date(value.subscriptionEndsAt) : null
  if (value.pendingMembershipPlan && value.pendingMembershipPlan === purchased.data.pendingMembershipPlan
    && subscriptionEndsAt && subscriptionEndsAt < now && value.subscriptionEndsAt !== purchased.data.subscriptionEndsAt) {
    return { status: 'backdating' } as const
  }
  const entitlement: Entitlement = { ...value, subscriptionStartedAt: value.subscriptionStartedAt ? new Date(value.subscriptionStartedAt) : null,
    subscriptionEndsAt, pendingSubscriptionEndsAt: value.pendingSubscriptionEndsAt ? new Date(value.pendingSubscriptionEndsAt) : null }
  return { status: 'reversible', entitlement } as const
}
