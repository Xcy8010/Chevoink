import { z } from 'zod'

export const MAX_ADMIN_ACTIVE_DAYS = 365
const activeWithinDays = z.number().int().min(1).max(MAX_ADMIN_ACTIVE_DAYS)

// The first Beijing day of CE 1 starts in UTC year zero, which PostgreSQL
// cannot accept as a four-digit timestamp. Its exclusive end is representable.
export const adminUserTimeFilterFields = {
  registeredSince: z.iso.date().refine(value => value >= '0001-01-02').optional(),
  registeredBefore: z.iso.date().refine(value => value >= '0001-01-01').optional(),
  activeWithinDays: activeWithinDays.optional(),
}

export function orderedAdminRegistrationDates(value: { registeredSince?: string; registeredBefore?: string }): boolean {
  return !value.registeredSince || !value.registeredBefore || value.registeredSince <= value.registeredBefore
}

export const adminUserTimeFilterQuery = z.object({
  ...adminUserTimeFilterFields,
  activeWithinDays: z.string().regex(/^[0-9]{1,3}$/).transform(Number).pipe(activeWithinDays).optional(),
}).refine(orderedAdminRegistrationDates, '注册日期范围无效。')

export type AdminUserTimeFilters = z.output<typeof adminUserTimeFilterQuery>
