import { filterSelection } from './admin-filter.js'
import { z } from 'zod'
import { planOrder } from '../membership.js'
import { adminUserTimeFilterFields, orderedAdminRegistrationDates } from './admin-user-time-filters.js'
import { MAX_CREDIT_MILLI, adminCreditReasonFields } from './admin-credit-adjustment.js'

const userId = z.string().trim().min(1).max(64)
export const adminCreditBatchSelectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('users'), userIds: z.array(userId).min(1).max(10_000) }).strict(),
  z.object({ ...adminUserTimeFilterFields, kind: z.literal('filtered'), search: z.string().trim().max(160).optional(), plan: filterSelection(planOrder).optional(),
    excludedUserIds: z.array(userId).max(10_000) }).strict().refine(orderedAdminRegistrationDates, '注册日期范围无效。'),
])

export const adminCreditBatchActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reset'), mode: z.enum(['regular', 'restart']), ...adminCreditReasonFields }).strict(),
  z.object({ kind: z.literal('adjust'), mode: z.enum(['add', 'subtract', 'set']),
    amountMilli: z.number().int().min(0).max(MAX_CREDIT_MILLI), ...adminCreditReasonFields }).strict(),
  z.object({ kind: z.literal('grant'), quantity: z.number().int().min(1).max(100),
    expiresAt: z.iso.datetime().optional(),
    validity: z.union([z.literal('month'), z.number().int().min(1).max(36500)]).optional(), ...adminCreditReasonFields }).strict()
    .refine(value => (value.expiresAt === undefined) !== (value.validity === undefined)),
  z.object({ kind: z.literal('pause'), paused: z.boolean() }).strict(),
]).refine(action => action.kind !== 'adjust' || action.mode === 'set' || action.amountMilli > 0, '增减金额必须大于零。')

export const adminCreditBatchPreviewSchema = z.object({
  selection: adminCreditBatchSelectionSchema,
  action: adminCreditBatchActionSchema,
}).strict()
export const adminCreditBatchConfirmation = 'APPLY_CREDITS'
export type AdminCreditBatchSelection = z.infer<typeof adminCreditBatchSelectionSchema>
export type AdminCreditBatchAction = z.infer<typeof adminCreditBatchActionSchema>
export type AdminCreditBatchPreview = { id: string; targetCount: number }
export type AdminCreditBatchProgress = AdminCreditBatchPreview & {
  processed: number; applied: number; skipped: number; done: boolean
}
export type PendingAdminCreditBatch = AdminCreditBatchProgress & { action: AdminCreditBatchAction }
