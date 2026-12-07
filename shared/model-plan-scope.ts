import { z } from 'zod'
import { planOrder, type PlanId } from './membership.js'

export const modelPlanScopeSchema = z.array(z.enum(planOrder)).min(1).max(planOrder.length)
  .refine(plans => new Set(plans).size === plans.length, '套餐不能重复').nullable()

export function readModelPlanScope(metadata: unknown): PlanId[] | null {
  return metadata && typeof metadata === 'object' && 'allowedPlans' in metadata && metadata.allowedPlans !== undefined
    ? modelPlanScopeSchema.parse(metadata.allowedPlans) : null
}

export function modelPlanFlags(metadata: unknown, plan: PlanId) {
  const allowed = readModelPlanScope(metadata)
  return { membershipOnly: allowed !== null && !allowed.includes('free'), planRestricted: allowed !== null && !allowed.includes(plan) }
}
