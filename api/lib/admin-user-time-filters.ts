import type { Prisma } from '@prisma/client'
import type { AdminUserTimeFilters } from '../../shared/contracts/admin-user-time-filters.js'

const DAY_MS = 86_400_000

// A Beijing date denotes midnight in UTC+8. An inclusive end date is
// expressed as a strict upper bound at the next midnight.
export function adminUserTimeBounds(filters: AdminUserTimeFilters, now: Date) {
  const { registeredSince, registeredBefore, activeWithinDays } = filters
  const registeredStart = registeredSince ? new Date(`${registeredSince}T00:00:00+08:00`) : undefined
  const registeredEnd = registeredBefore ? new Date(Date.parse(`${registeredBefore}T00:00:00+08:00`) + DAY_MS) : undefined
  const activeSince = activeWithinDays === undefined ? undefined : new Date(now.getTime() - activeWithinDays * DAY_MS)
  return { registeredStart, registeredEnd, activeSince }
}

export function adminUserTimeWhere(filters: AdminUserTimeFilters, now: Date): Prisma.UserWhereInput {
  const { registeredStart, registeredEnd, activeSince } = adminUserTimeBounds(filters, now)
  return {
    ...(registeredStart || registeredEnd ? { createdAt: { gte: registeredStart, lt: registeredEnd } } : {}),
    ...(activeSince ? { lastActiveAt: { gte: activeSince } } : {}),
  }
}
