import { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { AdminInkAdopters, adminInkAdoptersQuery } from '../../../shared/contracts/admin-ink.js'
import { inkLookIds, type InkLook } from '../../../shared/ink-profile-look.js'
import { minimumChat } from '../ink-assistant/model.js'
import { adminCreditAccountFilters } from '../admin-credit-accounts.js'
import { displayName, integer, pagination, type Reader } from './sql.js'
import { balances, inkCapSql, quotaRow, studioProjection, type QuotaRow } from './quotas.js'
import { inkAllowanceSnapshot, isInkFunding } from './adjustments.js'

type Row = QuotaRow & {
  adopted: boolean; name: string; look: InkLook; since: number | null; latest: string | null
  enrolled: number; exhausted: number; budget: unknown; proof: boolean
}

export async function readAdopters(db: Reader, q: z.output<typeof adminInkAdoptersQuery>, now: Date, canManage: boolean): Promise<AdminInkAdopters> {
  const studio = await studioProjection(db, now)
  const filters = adminCreditAccountFilters(undefined, q.plan, {}, now)
  if (q.userId) filters.push(Prisma.sql`id=${q.userId}`)
  if (q.search) {
    const [match] = adminCreditAccountFilters(q.search, undefined, {}, now)
    filters.push(Prisma.sql`(${match} OR name ILIKE ${'%' + q.search + '%'})`)
  }
  const where = filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}` : Prisma.empty
  const empty = Prisma.sql`state IN ('exhausted','trialEnded')`
  const filter = q.filter === 'unadopted' ? Prisma.sql`NOT adopted` :
    q.filter === 'empty' ? empty : q.filter === 'low' ? Prisma.sql`state='normal' AND ratio<=0.2` : Prisma.sql`adopted`
  const order = q.sort === 'balance' ? Prisma.sql`ratio ASC NULLS LAST, id` : Prisma.sql`latest DESC NULLS LAST, id`
  // No conversation payloads are returned by the directory query.
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`WITH effective AS (
    SELECT u.id,u.nickname,u.email,u.phone,u.banned_at IS NOT NULL OR a.suspended_at IS NOT NULL AS suspended,
      (${studio.activePlan}) AS membership_plan, ${studio.allowance} AS studio,${studio.used} AS spent,
      i.data->'budget' AS budget, coalesce(i.data->'proof' IS NOT NULL AND i.data->'proof'<>'null'::jsonb,false) AS proof,
      i.data#>>'{profile,name}' AS name,i.data#>>'{profile,look}' AS look,
      (${integer(Prisma.sql`i.data->>'adoptedAt'`)})::float8 AS since,
      coalesce(jsonb_typeof(i.data#>'{profile,name}')='string' AND length(trim(i.data#>>'{profile,name}')) BETWEEN 1 AND 24,false) AS adopted,
      i.data->>'epoch' AS epoch
    FROM users u LEFT JOIN credit_accounts a ON a.user_id=u.id ${studio.join}
    LEFT JOIN ink_assistant_accounts i ON i.owner=u.id
  ), budgets AS (SELECT *, ${inkCapSql} AS cap FROM effective ${where}),
  projected AS (
    SELECT b.*, membership_plan::text AS plan, amounts.*,
      CASE WHEN NOT adopted THEN 'unadopted' WHEN used IS NULL OR cap IS NULL THEN 'unknown'
        WHEN disputed>0 THEN 'disputed' WHEN pending>0 OR proof THEN 'pending'
        WHEN greatest(0,cap-used-held)+bonus>=${minimumChat} THEN 'normal'
        WHEN membership_plan='free' THEN 'trialEnded' ELSE 'exhausted' END AS state,
      CASE WHEN adopted AND used IS NOT NULL THEN (greatest(0,cap-used-held)+bonus)/nullif(cap,0) END AS ratio
    FROM budgets b ${balances(+now)}
  ), counts AS (
    SELECT count(*) FILTER (WHERE adopted)::int AS enrolled,count(*) FILTER (WHERE ${empty})::int AS exhausted,
      count(*) FILTER (WHERE ${filter})::int AS total FROM projected
  ), listed AS (
    SELECT p.*, (SELECT t.data#>>'{turn,at}' FROM ink_assistant_turns t
      WHERE p.adopted AND t.owner=p.id AND t.data->>'epoch'=p.epoch AND t.data->>'hidden' IS DISTINCT FROM 'true'
        AND t.data#>>'{turn,buttonReply}' IS DISTINCT FROM 'true' AND t.data#>>'{turn,message}' IS NOT NULL
      ORDER BY seq DESC LIMIT 1) AS latest
    FROM projected p WHERE ${filter} ORDER BY ${order} LIMIT ${q.pageSize}
    OFFSET (SELECT least(${q.page-1}::bigint,greatest(total-1,0)/${q.pageSize}::bigint)*${q.pageSize} FROM counts)
  )
  SELECT c.*,l.id,l.nickname,l.name,l.look,l.plan,l.suspended,l.studio,l.spent,l.adopted,l.since,l.latest,
    l.budget,l.proof,l.state,l.cap,l.used,l.held,l.next,l.pending,l.disputed,l.bonus,l.ratio
  FROM counts c LEFT JOIN listed l ON true ORDER BY ${order}`)
  return {
    adoptedCount: rows[0].enrolled, exhaustedCount: rows[0].exhausted, canManage,
    pagination: pagination(q.page, q.pageSize, rows[0].total),
    items: rows.filter(row => row.id).map(row => {
      const allowance = row.adopted && isInkFunding(row) ? inkAllowanceSnapshot(row, row.plan, +now) : null
      const quota = quotaRow(row, studio.beta)
      return { ...quota, identifier: 'ID ···' + row.id.slice(-8), adopted: row.adopted, allowance,
        inkRemainingPercent: allowance ? allowance.remaining / allowance.cap * 100 : null,
        adoptedAt: row.adopted && row.since ? new Date(row.since).toISOString() : null,
        profile: row.adopted ? { name: displayName(row.name), look: inkLookIds.includes(row.look) ? row.look : 'ink' } : null,
        lastChatAt: row.latest }
    }),
  }
}
