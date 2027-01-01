import { Prisma } from '@prisma/client'
import type { AdminInkQuota, AdminInkQuotas, AdminInkQuotasQuery } from '../../../shared/contracts/admin-ink.js'
import { planOrder } from '../../../shared/membership.js'
import { adminCreditAccountFilters, adminCreditEffectiveTerm } from '../admin-credit-accounts.js'
import { isFormalMembership, membershipAllowanceMilli, membershipLabel } from '../membership-wallet.js'
import { day, inkPolicy, paidCaps } from '../ink-assistant/allowance.js'
import { minimumChat } from '../ink-assistant/model.js'
import { arrayOf, displayName, holds, integer, pagination, type Reader } from './sql.js'

export type QuotaRow = Pick<AdminInkQuota, 'plan' | 'state' | 'suspended'> & {
  bonus?: number; total: number; id: string; nickname: string
  studio: number | null; spent: number | null; cap: number | null
  used: number | null; held: number | null; next: number | null; pending: number; disputed: number
}

function percent(amount: number, cap: number) {
  return Math.max(0, Math.min(100, amount / cap * 100))
}

export function quotaRow(row: QuotaRow, beta: boolean): AdminInkQuota {
  const cap = row.state === 'unadopted' || row.state === 'unknown' ? null : row.cap
  const balance = row.used !== null && row.held !== null && cap ? Math.max(0, cap - row.used - row.held) + (row.bonus ?? 0) : null
  return {
    user: { id: row.id, nickname: displayName(row.nickname) }, plan: row.plan,
    planLabel: beta && row.plan === 'free' ? '公测版' : membershipLabel(row.plan), suspended: row.suspended,
    studioRemainingPercent: row.studio === null || row.spent === null ? null :
      row.studio > 0 ? percent(row.studio - row.spent, row.studio) : 0,
    inkRemainingPercent: cap && balance !== null ? balance / cap * 100 : null,
    inkUsedPercent: cap && row.used !== null ? percent(row.used, cap) : null,
    inkHeldPercent: cap && row.held !== null ? percent(row.held, cap) : null,
    recoversAt: cap && row.plan !== 'free' && row.next ? new Date(row.next).toISOString() : null,
    state: row.state, pendingCount: row.pending, disputedCount: row.disputed,
  }
}

// Mirror the current daily membership window without creating the global
// policy, a wallet, or a window. Bonus and pack balances have no daily cap.
export async function studioProjection(db: Reader, now: Date) {
  const [setting] = await db.$queryRaw<{
    formalMembershipAt: Date | null; publicBetaEnabled: boolean; dailyAllowanceMilli: number; globallyPaused: boolean
  }[]>`SELECT formal_membership_at AS "formalMembershipAt", public_beta_enabled AS "publicBetaEnabled",
      daily_allowance_milli AS "dailyAllowanceMilli", globally_paused AS "globallyPaused"
    FROM credit_system_settings WHERE id='global'`
  const formal = isFormalMembership(setting?.formalMembershipAt, now)
  const { activePlan: term, activeTerm, pendingTerm, timestamp } = adminCreditEffectiveTerm(now)
  const activePlan = Prisma.sql`coalesce((${term}),'free'::"MembershipPlan")`
  const start = Prisma.sql`CASE WHEN ${activeTerm} THEN a.subscription_started_at WHEN ${pendingTerm} THEN a.subscription_ends_at END`
  const expired = Prisma.sql`(a.user_id IS NULL OR (${setting?.publicBetaEnabled ?? false} AND a.period_ends_at <= ${timestamp}))`
  const planLimit = Prisma.sql`CASE (${activePlan}) ${Prisma.join(planOrder.map(id =>
    Prisma.sql`WHEN ${id}::"MembershipPlan" THEN ${membershipAllowanceMilli[id]}::int`), ' ')} END`
  const allowance = !setting ? Prisma.sql`NULL::int` :
    formal ? Prisma.sql`CASE WHEN a.free_daily_withheld AND (${activePlan}) = 'free' THEN 0 ELSE LEAST(w.allowance_milli, ${planLimit}) END` :
    Prisma.sql`CASE WHEN a.free_daily_withheld THEN 0 WHEN ${expired} THEN ${setting.dailyAllowanceMilli}::int ELSE a.daily_allowance_milli END`
  const used = formal ? Prisma.sql`coalesce(w.used_milli,0)` : Prisma.sql`CASE WHEN ${expired} THEN 0 ELSE a.daily_used_milli END`
  const join = formal ? Prisma.sql`LEFT JOIN LATERAL (
    SELECT allowance_milli,used_milli FROM membership_windows mw WHERE mw.user_id=u.id AND mw.closed_at IS NULL
      AND mw.started_at <= ${timestamp} AND (mw.cycle_started_at IS NULL OR mw.ends_at > ${timestamp})
      AND mw.plan=(${activePlan}) AND ((${start}) IS NULL OR mw.started_at >= (${start}))
      ORDER BY mw.started_at DESC LIMIT 1
  ) w ON true` : Prisma.empty
  return { beta: !formal && !!setting?.publicBetaEnabled, activePlan, allowance, used, join, paused: setting?.globallyPaused ?? false }
}

// Only live paid debits and matching reservations reduce this window. A
// dispute can remain unresolved after expiry or plan change without using
// the new pool. Platform inferences never occupy a personal slot.
export function balances(now: number) {
  const until = Prisma.sql`(coalesce(${integer(Prisma.sql`h->>'dispatchedAt'`)},${integer(Prisma.sql`h->>'started'`)}) + ${day}::bigint)`
  return Prisma.sql`LEFT JOIN LATERAL (
    WITH claims AS (
      SELECT h->>'pool' AS pool, ${integer(Prisma.sql`h->>'ceiling'`)} - coalesce(${integer(Prisma.sql`h->>'bonusReserved'`)},0) AS amount,
        coalesce(${integer(Prisma.sql`h->>'bonusReserved'`)},0) AS gift, ${until} AS expires,
        jsonb_typeof(h->'disputed')='object' AS disputed
      FROM jsonb_array_elements(${holds(Prisma.sql`b.budget`)}) h WHERE h->>'pool' IN ('paid','free')
    ), events AS (
      SELECT ${integer(Prisma.sql`d->>'value'`)} AS amount, ${integer(Prisma.sql`d->>'until'`)} AS expires, false AS held
      FROM jsonb_array_elements(${arrayOf(Prisma.sql`b.budget->'paid'`)}) d WHERE b.membership_plan <> 'free'
      UNION ALL
      SELECT amount, CASE WHEN pool='paid' THEN expires END, true FROM claims
      WHERE pool=CASE WHEN b.membership_plan='free' THEN 'free' ELSE 'paid' END
    ), live AS (SELECT * FROM events WHERE expires > ${now} OR b.membership_plan='free'),
    totals AS (SELECT
      CASE WHEN EXISTS (SELECT FROM events WHERE amount IS NULL OR (expires IS NULL AND b.membership_plan <> 'free'))
          THEN NULL
        WHEN b.membership_plan='free' THEN ${integer(Prisma.sql`b.budget->>'trialUsed'`)}
        WHEN jsonb_typeof(b.budget->'paid')='array' THEN coalesce(sum(amount) FILTER (WHERE NOT held),0) END AS used,
      coalesce(sum(amount) FILTER (WHERE held),0) AS held FROM live)
    SELECT used::float8, held::float8, (CASE WHEN ${integer(Prisma.sql`b.budget#>>'{bonus,until}'`)} > ${now}
      THEN greatest(0,${integer(Prisma.sql`b.budget#>>'{bonus,value}'`)}-coalesce((SELECT sum(gift) FROM claims),0))
      ELSE 0 END)::float8 AS bonus, (SELECT count(*)::int FROM claims) AS pending,
      (SELECT count(*)::int FROM claims WHERE disputed) AS disputed,
      (SELECT min(expires)::float8 FROM (
        SELECT expires, sum(amount) OVER (ORDER BY expires) AS restored FROM live
      ) releases WHERE b.cap-used-held+restored >= ${minimumChat}) AS next
    FROM totals
  ) amounts ON true`
}

export const inkCapSql = Prisma.sql`CASE membership_plan WHEN 'free' THEN ${inkPolicy.trial}::int
  ${Prisma.join(Object.entries(paidCaps).map(([key, value]) =>
    Prisma.sql`WHEN ${key}::"MembershipPlan" THEN ${value}::int`), ' ')} END`

export async function readInkQuotas(db: Reader, q: AdminInkQuotasQuery, now: Date, owners?: string[]): Promise<AdminInkQuotas> {
  const studio = await studioProjection(db, now)
  const filters = adminCreditAccountFilters(q.search, q.plan, q, now)
  if (q.userId) filters.push(Prisma.sql`id=${q.userId}`)
  if (owners) filters.push(owners.length ? Prisma.sql`id IN (${Prisma.join(owners)})` : Prisma.sql`false`)
  const where = filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}` : Prisma.empty
  const cap = inkCapSql
  // In the common unfiltered view expand budgets for the current page only.
  const page = Prisma.sql`ORDER BY id LIMIT ${q.pageSize} OFFSET
    (SELECT LEAST(${q.page - 1}::bigint, greatest(total-1,0)/${q.pageSize}::bigint)*${q.pageSize} FROM counts)`
  const rows = await db.$queryRaw<QuotaRow[]>(Prisma.sql`WITH effective AS (
    SELECT u.id,u.nickname,u.email,u.phone,u.created_at,u.last_active_at, (${studio.activePlan}) AS membership_plan,
      CASE WHEN a.user_id IS NULL THEN ${studio.paused} ELSE a.suspended_at IS NOT NULL END AS suspended,
      ${studio.allowance} AS studio,${studio.used} AS spent
    FROM users u LEFT JOIN credit_accounts a ON a.user_id=u.id ${studio.join}
  ), candidates AS (SELECT id,nickname,membership_plan,suspended,studio,spent FROM effective ${where}),
  ${q.state ? Prisma.empty : Prisma.sql`counts AS (SELECT count(*)::int AS total FROM candidates),`}
  selected AS (SELECT * FROM candidates ${q.state ? Prisma.empty : page}),
  budgets AS (
    SELECT s.*, ${cap} AS cap, i.data->'budget' AS budget,
      coalesce(jsonb_typeof(i.data->'profile')='object',false) AS adopted
    FROM selected s LEFT JOIN ink_assistant_accounts i ON i.owner=s.id
  ), projected AS (
    SELECT b.id,b.nickname,b.suspended,b.studio,b.spent,b.membership_plan::text AS plan,b.cap, amounts.*,
      CASE WHEN NOT adopted THEN 'unadopted' WHEN used IS NULL OR cap IS NULL THEN 'unknown'
        WHEN disputed > 0 THEN 'disputed' WHEN pending > 0 THEN 'pending'
        WHEN greatest(0,cap-used-held)+bonus >= ${minimumChat} THEN 'normal' WHEN membership_plan='free' THEN 'trialEnded'
        ELSE 'exhausted' END AS state
    FROM budgets b ${balances(+now)}
  )
  ${q.state ? Prisma.sql`, matching AS (SELECT * FROM projected WHERE state=${q.state}),
    counts AS (SELECT count(*)::int AS total FROM matching), paged AS (SELECT * FROM matching ${page})` : Prisma.empty}
  SELECT total,p.* FROM counts LEFT JOIN ${q.state ? Prisma.sql`paged` : Prisma.sql`projected`} p ON true ORDER BY p.id`)
  return { snapshotAt: now.toISOString(), pagination: pagination(q.page, q.pageSize, rows[0].total),
    items: rows.filter(row => row.id).map(row => quotaRow(row, studio.beta)) }
}
