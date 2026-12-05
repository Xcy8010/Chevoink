import { z } from 'zod'
import { planOrder } from '../membership.js'

const termDate = z.iso.datetime({ precision: 3 }).nullable()
const planVersion = z.strictObject({
  plan: z.enum(planOrder),
  subscriptionEndsAt: termDate,
  revision: z.number().int().nonnegative(),
})

export const adminMembershipPlanChangeSchema = z.strictObject({
  plan: z.enum(planOrder),
  cycle: z.enum(['keep', 'restart']),
  current: planVersion,
  reason: z.string().trim().min(2).max(500),
  requestKey: z.uuid(),
})

export const adminMembershipPlanChangeResultSchema = z.strictObject({
  ...planVersion.shape,
  resetsAt: termDate,
})

export type AdminMembershipPlanVersion = z.infer<typeof planVersion>
export type AdminMembershipPlanChange = z.infer<typeof adminMembershipPlanChangeSchema>
export type AdminMembershipPlanChangeResult = z.infer<typeof adminMembershipPlanChangeResultSchema>
