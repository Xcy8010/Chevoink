import type { AdminUserTimeFilters } from '../../shared/contracts/admin-user-time-filters.js'
import { adminUserTimeBounds } from './admin-user-time-filters.js'
import type { PlanId } from '../../shared/membership.js'
import { isFormalMembership, membershipAllowanceMilli, membershipLabel, presentMembershipTag } from './membership-wallet.js'
import { Prisma } from '@prisma/client'
import type { AdminCreditsManagementPayload } from '../../shared/contracts/index.js'
import { creditTransaction, lockCreditPolicy } from './credit-policy.js'
import { getCreditWindow } from './credits.js'

export function adminCreditEffectiveTerm(now: Date) {
  const timestamp = Prisma.sql`${now.toISOString()}::timestamp`
  const activeTerm = Prisma.sql`a.subscription_ends_at > ${timestamp} AND (a.subscription_started_at IS NULL OR a.subscription_started_at <= ${timestamp})`
  const pendingTerm = Prisma.sql`a.subscription_ends_at <= ${timestamp} AND a.pending_subscription_ends_at > ${timestamp}`
  const activePlan = Prisma.sql`CASE WHEN ${activeTerm} THEN a.membership_plan
    WHEN ${pendingTerm} THEN a.pending_membership_plan ELSE 'free'::"MembershipPlan" END`
  return { timestamp, activeTerm, pendingTerm, activePlan }
}

export function adminCreditAccountFilters(search: string | undefined, plan: PlanId | PlanId[] | undefined, time: AdminUserTimeFilters, now: Date) {
  const keyword = search?.trim()
  const pattern = `%${keyword ?? ''}%`
  const { registeredStart, registeredEnd, activeSince } = adminUserTimeBounds(time, now)
  return [
    ...(keyword ? [Prisma.sql`(id ILIKE ${pattern} OR nickname ILIKE ${pattern} OR email ILIKE ${pattern} OR phone ILIKE ${pattern})`] : []),
    ...(Array.isArray(plan) ? [Prisma.sql`membership_plan IN (${Prisma.join(plan.map(id => Prisma.sql`${id}::"MembershipPlan"`))})`]
      : plan ? [Prisma.sql`membership_plan = ${plan}::"MembershipPlan"`] : []),
    ...(registeredStart ? [Prisma.sql`created_at >= ${registeredStart.toISOString()}::timestamp`] : []),
    ...(registeredEnd ? [Prisma.sql`created_at < ${registeredEnd.toISOString()}::timestamp`] : []),
    ...(activeSince ? [Prisma.sql`last_active_at >= ${activeSince.toISOString()}::timestamp`] : []),
  ]
}

type AccountRow = { id: string; nickname: string; avatarUrl: string | null; dailyAllowanceMilli: number; dailyUsedMilli: number; bonusBalanceMilli: number; packBalanceMilli: number; resetsAt: Date | null; suspended: boolean; membershipPlan: PlanId; membershipRevision: number; subscriptionEndsAt: Date | null; createdAt: Date }
type Totals = { users: bigint; dailyAllowance: bigint; dailyUsed: bigint; bonusBalance: bigint; exhaustedUsers: bigint }

/** Bounded, read-only projection of the same daily-window policy used on admission.
 * Viewing an account never resets it or creates every user's account. */
export async function getPagedAdminCreditAccounts(search: string | undefined, page: number, pageSize: number, plan?: PlanId | PlanId[], time: AdminUserTimeFilters = {}): Promise<AdminCreditsManagementPayload> {
  return creditTransaction(async tx => {
    const setting = await lockCreditPolicy(tx)
    const now = new Date()
    const window = getCreditWindow(now, setting.resetHourUtc8)
    const formal = isFormalMembership(setting.formalMembershipAt, now)
    const { timestamp, activeTerm, pendingTerm, activePlan } = adminCreditEffectiveTerm(now)
    const activeStart = Prisma.sql`CASE WHEN ${activeTerm} THEN a.subscription_started_at WHEN ${pendingTerm} THEN a.subscription_ends_at END`
    const activeEnd = Prisma.sql`CASE WHEN ${activeTerm} THEN a.subscription_ends_at WHEN ${pendingTerm} THEN a.pending_subscription_ends_at END`
    const expired = Prisma.sql`(a.user_id IS NULL OR (${setting.publicBetaEnabled} AND a.period_ends_at <= ${timestamp}))`
    const planBudget = Prisma.sql`CASE (${activePlan})
      WHEN 'plus' THEN ${membershipAllowanceMilli.plus} WHEN 'pro69' THEN ${membershipAllowanceMilli.pro69}
      WHEN 'pro149' THEN ${membershipAllowanceMilli.pro149} WHEN 'pro299' THEN ${membershipAllowanceMilli.pro299}
      WHEN 'ultra' THEN ${membershipAllowanceMilli.ultra} ELSE ${membershipAllowanceMilli.free} END`
    const allowance = formal ? Prisma.sql`CASE WHEN a.free_daily_withheld AND (${activePlan}) = 'free' THEN 0
      ELSE LEAST(w.allowance_milli, ${planBudget}) END`
      : Prisma.sql`CASE WHEN a.free_daily_withheld THEN 0 WHEN ${expired} THEN ${setting.dailyAllowanceMilli} ELSE a.daily_allowance_milli END`
    const used = formal ? Prisma.sql`COALESCE(w.used_milli, 0)` : Prisma.sql`CASE WHEN ${expired} THEN 0 ELSE a.daily_used_milli END`
    const resetsAt = formal ? Prisma.sql`CASE WHEN w.cycle_started_at IS NOT NULL THEN w.ends_at END`
      : Prisma.sql`CASE WHEN ${expired} THEN ${window.endsAt.toISOString()}::timestamp ELSE a.period_ends_at END`
    const currentWindow = formal ? Prisma.sql`LEFT JOIN LATERAL (
      SELECT allowance_milli, used_milli, ends_at, cycle_started_at FROM membership_windows mw
      WHERE mw.user_id = u.id AND mw.closed_at IS NULL AND mw.started_at <= ${timestamp}
        AND (mw.cycle_started_at IS NULL OR mw.ends_at > ${timestamp})
        AND mw.plan = (${activePlan}) AND ((${activeStart}) IS NULL OR mw.started_at >= (${activeStart}))
      ORDER BY mw.started_at DESC LIMIT 1
    ) w ON true` : Prisma.empty
    const projection = Prisma.sql`WITH effective AS (
      SELECT u.id, u.nickname, u.avatar_url, u.email, u.phone, u.created_at, u.last_active_at,
        (${activePlan}) AS membership_plan, (${activeEnd}) AS subscription_ends_at, COALESCE(a.membership_revision, 0) AS membership_revision,
        (${allowance})::integer AS allowance, (${used})::integer AS used,
        COALESCE(a.bonus_balance_milli, 0) AS bonus, CASE WHEN ${formal} THEN COALESCE(a.pack_balance_milli, 0) ELSE 0 END AS packs, ${resetsAt} AS resets_at,
        CASE WHEN a.user_id IS NULL THEN ${setting.globallyPaused} ELSE a.suspended_at IS NOT NULL END AS suspended
      FROM users u LEFT JOIN credit_accounts a ON a.user_id = u.id ${currentWindow}
    )`
    const filters = adminCreditAccountFilters(search, plan, time, now)
    const where = filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}` : Prisma.empty
    const [totals] = await tx.$queryRaw<Totals[]>(Prisma.sql`${projection}
      SELECT count(*)::bigint AS users, COALESCE(sum(allowance),0)::bigint AS "dailyAllowance",
        COALESCE(sum(used),0)::bigint AS "dailyUsed", COALESCE(sum(bonus),0)::bigint AS "bonusBalance",
        count(*) FILTER (WHERE GREATEST(0,allowance-used)+GREATEST(0,bonus)+packs<=0)::bigint AS "exhaustedUsers" FROM effective`)
    const [matching] = await tx.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`${projection} SELECT count(*)::bigint AS count FROM effective ${where}`)
    const currentPage = Math.min(page, Math.max(1,Math.ceil(Number(matching.count)/pageSize)))
    const rows = await tx.$queryRaw<AccountRow[]>(Prisma.sql`${projection}
      SELECT id,nickname,avatar_url AS "avatarUrl",allowance AS "dailyAllowanceMilli",used AS "dailyUsedMilli",bonus AS "bonusBalanceMilli",packs AS "packBalanceMilli",resets_at AS "resetsAt",suspended, membership_plan AS "membershipPlan", subscription_ends_at AS "subscriptionEndsAt", membership_revision AS "membershipRevision", created_at AS "createdAt"
      FROM effective ${where} ORDER BY used DESC,id ASC OFFSET ${(currentPage-1)*pageSize} LIMIT ${pageSize}`)
    return {
      snapshotAt: now.toISOString(), summaryScope: 'global', pagination: { page: currentPage, pageSize, total: Number(matching.count), hasMore: currentPage*pageSize<Number(matching.count), totalPages: Math.max(1,Math.ceil(Number(matching.count)/pageSize)) },
      summary: { globallyPaused: setting.globallyPaused, publicBetaEnabled: !formal && setting.publicBetaEnabled, publicBetaRevision: setting.publicBetaRevision, ...(formal ? { formalMembershipEnabled: true } : {}),
        users: Number(totals.users), dailyAllowance: Number(totals.dailyAllowance)/1000, dailyUsed: Number(totals.dailyUsed)/1000,
        bonusBalance: Number(totals.bonusBalance)/1000, exhaustedUsers: Number(totals.exhaustedUsers) },
      users: rows.map(row => {
        const remaining = Math.max(0,row.dailyAllowanceMilli-row.dailyUsedMilli)
        return { user: { id: row.id,nickname: row.nickname,avatarUrl: row.avatarUrl },planLabel: formal ? membershipLabel(row.membershipPlan) : setting.publicBetaEnabled ? '公测版' : '免费版',
          membership: presentMembershipTag(row, row.createdAt, setting.formalMembershipAt, now),
          ...(formal ? { planAdjustment: { plan: row.membershipPlan, subscriptionEndsAt: row.subscriptionEndsAt?.toISOString() ?? null, revision: row.membershipRevision } } : {}),
          dailyAllowance: row.dailyAllowanceMilli/1000,dailyUsed: row.dailyUsedMilli/1000,dailyRemaining: remaining/1000,bonusBalance: row.bonusBalanceMilli/1000,
          totalRemaining: (remaining+Math.max(0,row.bonusBalanceMilli)+row.packBalanceMilli)/1000,usedPercent: row.dailyAllowanceMilli>0?Math.min(100,Math.round(row.dailyUsedMilli/row.dailyAllowanceMilli*1000)/10):100,
          resetsAt: row.resetsAt?.toISOString() ?? null,suspended: row.suspended }
      })
    }
  })
}
