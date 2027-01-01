import { Prisma } from '@prisma/client'
import type { AdminInkMetrics, AdminInkRunsQuery, AdminInkStats, AdminInkUser } from '../../../shared/contracts/admin-ink.js'
import { inkLookIds, type InkLook } from '../../../shared/ink-profile-look.js'
import { planOrder, type PlanId } from '../../../shared/membership.js'
import { adminCreditEffectiveTerm } from '../admin-credit-accounts.js'
import { abnormal, active, facts, notes } from './facts.js'
import { readInkQuotas } from './quotas.js'
import { displayName, integer, missing, pick, type Reader } from './sql.js'

export type Bucket = AdminInkMetrics & { activeRuns: number; date: string | null; plan: PlanId | null }

export const sampleColumns = Prisma.sql`, traced,kind,duration,first_ms,
  CASE WHEN traced THEN CASE
    WHEN status IN ('failed','attention') THEN 0
    WHEN choice='preview' OR status IN ('cancelled','awaiting','unknown') THEN NULL
    WHEN status='done' AND (error IS NOT NULL OR problem_step OR client_failed IS NOT NULL OR memory_error) THEN 0
    WHEN status='done' AND NOT pending_step AND (NOT coalesce(task,false) OR returned)
      AND (kind NOT IN ('actionConfirm','studioConfirm') OR task AND returned
        OR kind='actionConfirm' AND decision_state='confirmed' AND decision_commit IN ('ok','unchanged')) THEN 100
  END END AS outcome`

// Share the materialized, scalar-only page matches with the summary. A day,
// plan and global rollup do not require another scan of the turn journal.
export function buckets(now: Date) {
  const activePlan = Prisma.sql`coalesce((${adminCreditEffectiveTerm(now).activePlan})::text,'free')`
  return Prisma.sql`(WITH samples AS (
    SELECT owner, (${activePlan}) AS plan, to_char(at::timestamptz AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS date,
      traced, kind, duration, first_ms, outcome
    FROM matches LEFT JOIN credit_accounts a ON a.user_id=owner
  ), rollups AS (SELECT date, plan, count(*)::int AS runs, count(*) FILTER (WHERE traced)::int AS "tracedRuns",
    count(DISTINCT owner) FILTER (WHERE ${active})::int AS "activeUsers",
    avg(outcome)::float8 AS "successRate", count(outcome)::int AS "outcomeSamples",
    avg(duration)::float8 AS "averageDurationMs", count(duration)::int AS "durationSamples",
    avg(first_ms)::float8 AS "averageFirstResponseMs", count(first_ms)::int AS "firstResponseSamples",
    count(*) FILTER (WHERE ${active})::int AS "activeRuns"
    FROM samples GROUP BY GROUPING SETS ((),(date),(plan)))
    SELECT jsonb_agg(rollups ORDER BY date) FROM rollups)`
}

export async function readInkStats(db: Reader, q: AdminInkRunsQuery, now: Date, rows: Bucket[]): Promise<AdminInkStats> {
  const activePlan = Prisma.sql`coalesce((${adminCreditEffectiveTerm(now).activePlan})::text,'free')`
  // Current adoption is independent of activity in the selected period.
  const adopted = await db.$queryRaw<{ plan: PlanId; count: number }[]>`SELECT (${activePlan}) AS plan,count(*)::int AS count
    FROM ink_assistant_accounts i LEFT JOIN credit_accounts a ON a.user_id=i.owner
    WHERE jsonb_typeof(i.data->'profile')='object' ${q.userId ? Prisma.sql`AND i.owner=${q.userId}` : Prisma.empty}
    GROUP BY 1`
  const metrics = (row: Bucket): AdminInkMetrics => ({
    runs: row.runs, tracedRuns: row.tracedRuns, activeUsers: row.activeUsers,
    successRate: row.successRate, outcomeSamples: row.outcomeSamples,
    averageDurationMs: row.averageDurationMs, durationSamples: row.durationSamples,
    averageFirstResponseMs: row.averageFirstResponseMs, firstResponseSamples: row.firstResponseSamples,
  })
  const all = rows.find(row => !row.plan && !row.date)!
  return {
    ...metrics(all), adoptedUsers: adopted.reduce((sum, row) => sum + row.count, 0),
    averageRunsPerActiveUser: all.activeUsers ? all.activeRuns / all.activeUsers : null,
    plans: planOrder.map(plan => ({ plan, adopted: adopted.find(row => row.plan === plan)?.count ?? 0,
      active: rows.find(row => row.plan === plan)?.activeUsers ?? 0 })),
    trend: rows.flatMap(row => row.date ? [{ date: row.date, ...metrics(row) }] : []),
  }
}

type Counts = Pick<AdminInkUser, 'chatCount' | 'toolCount' | 'taskCount' | 'errorCount' | 'lastActiveAt'>
  & Omit<AdminInkUser['coverage'], 'reset'>
type Profile = Pick<AdminInkUser, 'memoryCount' | 'memoryEnabled' | 'adopted'> & {
  name: string | null; look: InkLook | null; adoptedAt: number | null; reset: boolean
}

export async function readInkUser(db: Reader, userId: string, now: Date): Promise<AdminInkUser> {
  const [quota] = (await readInkQuotas(db, { page: 1, pageSize: 1, userId }, now)).items
  if (!quota) throw missing()
  const [profile] = await db.$queryRaw<Profile[]>`SELECT jsonb_typeof(i.data->'profile')='object' AS adopted,
    (${integer(Prisma.sql`i.data->>'adoptedAt'`)})::float8 AS "adoptedAt",
    CASE WHEN char_length(i.data#>>'{profile,name}') BETWEEN 1 AND 24 AND jsonb_typeof(i.data#>'{profile,name}')='string'
      THEN i.data#>>'{profile,name}' END AS name,
    ${pick(Prisma.sql`i.data#>>'{profile,look}'`, inkLookIds)} AS look,
    ${notes} AS "memoryCount", (i.data->>'assistantMemoryDisabled' IS DISTINCT FROM 'true') AS "memoryEnabled",
    coalesce((${integer(Prisma.sql`i.data->>'epoch'`)})>0,false) AS reset
    FROM ink_assistant_accounts i WHERE i.owner=${userId}`
  const [counts] = await db.$queryRaw<Counts[]>`WITH ${facts({ tab: 'runs', page: 1, pageSize: 1, userId }, undefined, undefined, now)}
    SELECT count(*)::int AS "retainedRuns", count(*) FILTER (WHERE traced)::int AS "tracedRuns",
      min(at) AS "oldestAt", max(at) FILTER (WHERE ${active}) AS "lastActiveAt",
      count(*) FILTER (WHERE kind='chat')::int AS "chatCount", coalesce(sum(tool_count),0)::int AS "toolCount",
      count(*) FILTER (WHERE delegated)::int AS "taskCount", count(*) FILTER (WHERE ${abnormal})::int AS "errorCount"
    FROM facts`
  const { retainedRuns, tracedRuns, oldestAt, lastActiveAt } = counts
  const partial = retainedRuns > tracedRuns || !!profile?.reset
  return {
    ...quota, snapshotAt: now.toISOString(), adopted: !!profile?.adopted,
    adoptedAt: profile?.adoptedAt ? new Date(profile.adoptedAt).toISOString() : null,
    profile: profile?.name && profile.look ? { name: displayName(profile.name), look: profile.look } : null,
    lastActiveAt, memoryCount: profile?.memoryCount ?? null, memoryEnabled: profile?.adopted ? profile.memoryEnabled : null,
    coverage: { retainedRuns, tracedRuns, oldestAt, reset: !!profile?.reset },
    chatCount: counts.chatCount || !partial ? counts.chatCount : null,
    toolCount: counts.toolCount || !partial ? counts.toolCount : null,
    taskCount: counts.taskCount || !partial ? counts.taskCount : null,
    errorCount: counts.errorCount || !partial ? counts.errorCount : null,
  }
}
