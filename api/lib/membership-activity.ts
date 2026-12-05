import { Prisma } from '@prisma/client'
import type { CreditAccountSummary, CreditActivityCount, CreditActivityDay, CreditActivityPayload } from '../../shared/contracts/credits.js'
import { calculateCreditActivityStreaks, getCreditActivityModelLabel } from './credits.js'
import { membershipRemainingPercent } from './membership-wallet.js'
import { prisma } from './prisma.js'
import { loadMessageTimings } from './agent/message-timing.js'

const DAY_MS = 86_400_000
const BEIJING_MS = 28_800_000

function addCount(groups: Map<string, CreditActivityCount>, label: string, calls: bigint, tokens: bigint) {
  const current = groups.get(label) ?? { label, calls: 0, tokens: 0 }
  current.calls += Number(calls)
  current.tokens += Number(tokens)
  groups.set(label, current)
}

const sortCounts = (groups: Map<string, CreditActivityCount>) => [...groups.values()].sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label))

async function longestRecordedTask(userId: string, until: string) {
  const candidates = await prisma.$queryRaw<Array<{ sessionId: string; runId: string; upperSeconds: number }>>(Prisma.sql`
    SELECT r.session_id AS "sessionId",
      (array_agg(r.id ORDER BY r.finished_at DESC, r.id) FILTER (WHERE r.status = 'completed'))[1] AS "runId",
      SUM(GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(r.finished_at, ${until}::timestamp) - r.created_at))))::double precision AS "upperSeconds"
    FROM agent_runs r
    WHERE r.user_id = ${userId} AND r.created_at <= ${until}::timestamp AND NOT EXISTS (
      SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline'
    )
    GROUP BY r.session_id, COALESCE(r.task_root_id, r.id)
    HAVING BOOL_OR(r.status = 'completed')
    ORDER BY "upperSeconds" DESC
  `)
  let longest: number | null = null
  for (let offset = 0; offset < candidates.length; offset += 20) {
    const batch = candidates.slice(offset, offset + 20).filter(row => longest === null || row.upperSeconds * 1000 > longest)
    if (!batch.length) break
    const sessions = new Map<string, string[]>()
    for (const row of batch) {
      const ids = sessions.get(row.sessionId) ?? []
      ids.push(row.runId)
      sessions.set(row.sessionId, ids)
    }
    const timings = await Promise.all([...sessions].map(([sessionId, ids]) => loadMessageTimings(userId, sessionId, ids)))
    for (const group of timings) for (const timing of group.values()) {
      if (timing.completedAt && timing.elapsedMs !== null) longest = Math.max(longest ?? 0, timing.elapsedMs)
    }
  }
  return longest === null ? null : Math.round(longest / 1000)
}

export async function getFormalCreditActivity(userId: string, account: CreditAccountSummary, now: Date, days = 365): Promise<CreditActivityPayload> {
  const local = new Date(now.getTime() + BEIJING_MS)
  const todayKey = local.toISOString().slice(0, 10)
  const startKey = new Date(local.getTime() - (days - 1) * DAY_MS).toISOString().slice(0, 10)
  const start = new Date(Date.parse(startKey) - BEIJING_MS)
  const until = now.toISOString()
  const usage = Prisma.sql`(
    SELECT created_at, provider_type::text AS provider, model_tier AS tier,
      CASE WHEN provider_type::text = 'image' THEN '生图' WHEN agent_run_id IS NOT NULL THEN 'Agent'
        WHEN action = 'generateOutline' THEN '大纲生成' WHEN action = 'chapterAssist' THEN '章节辅助'
        WHEN action = 'generateCoverPrompt' THEN '封面提示词' WHEN action = 'generatePublishAdvice' THEN '发布建议'
        ELSE '独立模型功能' END AS function_label,
      COALESCE(request_tokens, 0)::bigint + COALESCE(response_tokens, 0)::bigint AS tokens,
      COALESCE(prompt_cache_hit_tokens, 0)::bigint AS hit, COALESCE(prompt_cache_miss_tokens, 0)::bigint AS miss, membership_window_id
    FROM ai_usage_logs
    WHERE user_id = ${userId} AND created_at <= ${until}::timestamp AND
      (request_tokens IS NOT NULL OR response_tokens IS NOT NULL OR usage_source = 'fixed_unit'
        OR billing_status NOT IN ('prepared', 'not_dispatched', 'authorized_pending'))
    UNION ALL
    SELECT a.dispatched_at AS created_at, 'text' AS provider, o.input_snapshot->'input'->'billing'->>'modelTier' AS tier,
      'Agent' AS function_label,
      COALESCE(r.prompt_tokens, 0)::bigint + COALESCE(r.completion_tokens, 0)::bigint AS tokens,
      COALESCE(r.cache_hit_tokens, 0)::bigint AS hit, COALESCE(r.cache_miss_tokens, 0)::bigint AS miss, a.membership_window_id
    FROM agent_provider_attempts a
    JOIN agent_operations o ON o.id = a.operation_id
    JOIN agent_task_roots t ON t.id = o.task_root_id
    JOIN agent_provider_usage_receipts r ON r.attempt_id = a.id
    WHERE t.user_id = ${userId} AND a.dispatched_at <= ${until}::timestamp AND o.input_snapshot->'input'->'billing'->>'modelTier' IS NOT NULL
  )`
  const [daily, breakdown, tools, messages, agentRuns, longestTaskSeconds, periods] = await Promise.all([
    prisma.$queryRaw<Array<{ date: string; calls: bigint; tokens: bigint; hit: bigint; miss: bigint }>>(Prisma.sql`
      SELECT to_char((created_at + interval '8 hours')::date, 'YYYY-MM-DD') AS date,
        COUNT(*)::bigint AS calls, SUM(tokens)::bigint AS tokens, SUM(hit)::bigint AS hit, SUM(miss)::bigint AS miss
      FROM ${usage} u GROUP BY 1 ORDER BY 1
    `),
    prisma.$queryRaw<Array<{ date: string; provider: 'text' | 'image'; tier: string | null; function: string; calls: bigint; tokens: bigint }>>(Prisma.sql`
      SELECT to_char((created_at + interval '8 hours')::date, 'YYYY-MM-DD') AS date,
        provider, tier, function_label AS "function", COUNT(*)::bigint AS calls, SUM(tokens)::bigint AS tokens
      FROM ${usage} u WHERE created_at >= ${start.toISOString()}::timestamp GROUP BY 1,2,3,4 ORDER BY 1
    `),
    prisma.$queryRaw<Array<{ date: string; label: string; calls: bigint }>>(Prisma.sql`
      SELECT to_char((w.created_at + interval '8 hours')::date, 'YYYY-MM-DD') AS date,
        CASE w.kind WHEN 'search' THEN '联网搜索' WHEN 'fetch' THEN '网页读取' ELSE '联网工具' END AS label, COUNT(*)::bigint AS calls
      FROM web_tool_calls w JOIN agent_runs r ON r.id = w.run_id
      WHERE r.user_id = ${userId} AND w.created_at BETWEEN ${start.toISOString()}::timestamp AND ${until}::timestamp
      GROUP BY 1,2
    `),
    prisma.$queryRaw<Array<{ date: string; tier: string; calls: bigint }>>(Prisma.sql`
      SELECT to_char((m.created_at + interval '8 hours')::date, 'YYYY-MM-DD') AS date,
        r.model_tier AS tier, COUNT(*)::bigint AS calls
      FROM agent_messages m JOIN agent_runs r ON r.id = m.run_id
      WHERE r.user_id = ${userId} AND m.role = 'user'
        AND m.created_at BETWEEN ${start.toISOString()}::timestamp AND ${until}::timestamp
      GROUP BY 1,2
    `),
    prisma.agentRun.count({ where: { userId, createdAt: { lte: now } } }),
    longestRecordedTask(userId, until),
    prisma.$queryRaw<Array<{ startedAt: Date; endsAt: Date; allowance: number; used: number; calls: bigint; tokens: bigint }>>(Prisma.sql`
      SELECT GREATEST(w.cycle_started_at, w.started_at) AS "startedAt", LEAST(w.ends_at, w.closed_at) AS "endsAt", w.allowance_milli AS allowance, w.used_milli AS used,
        COUNT(l.created_at)::bigint AS calls, COALESCE(SUM(l.tokens), 0)::bigint AS tokens
      FROM (SELECT * FROM membership_windows WHERE user_id = ${userId} AND cycle_started_at IS NOT NULL ORDER BY started_at DESC LIMIT 24) w
      LEFT JOIN ${usage} l ON l.membership_window_id = w.id
      GROUP BY w.id, w.started_at, w.cycle_started_at, w.closed_at, w.ends_at, w.allowance_milli, w.used_milli ORDER BY w.started_at DESC
    `),
  ])
  const models = new Map<string, CreditActivityCount>()
  const functions = new Map<string, CreditActivityCount>()
  const byDate = new Map<string, { models: Map<string, CreditActivityCount>; functions: Map<string, CreditActivityCount> }>()
  for (const row of breakdown) {
    const model = account.models.find(option => option.tier === row.tier)?.label ?? getCreditActivityModelLabel(row.provider, row.tier)
    const day = byDate.get(row.date) ?? { models: new Map(), functions: new Map() }
    addCount(day.models, model, row.calls, row.tokens)
    addCount(day.functions, row.function, row.calls, row.tokens)
    addCount(models, model, row.calls, row.tokens)
    addCount(functions, row.function, row.calls, row.tokens)
    byDate.set(row.date, day)
  }
  const activity: CreditActivityDay[] = daily.filter(row => row.date >= startKey && row.date <= todayKey).map(row => {
    const day = byDate.get(row.date)
    return { date: row.date, eventCount: Number(row.calls), tokens: Number(row.tokens),
      models: day ? sortCounts(day.models) : [], functions: day ? sortCounts(day.functions) : [] }
  })
  const totals = daily.reduce((totals, row) => ({
    calls: totals.calls + Number(row.calls), tokens: totals.tokens + Number(row.tokens),
    peakCalls: Math.max(totals.peakCalls, Number(row.calls)), peakTokens: Math.max(totals.peakTokens, Number(row.tokens)),
    hit: totals.hit + Number(row.hit), miss: totals.miss + Number(row.miss),
  }), { calls: 0, tokens: 0, peakCalls: 0, peakTokens: 0, hit: 0, miss: 0 })
  const streaks = calculateCreditActivityStreaks(daily.map(row => row.date), todayKey)
  const toolTotals = new Map<string, CreditActivityCount>()
  const dailyCounts: NonNullable<CreditActivityPayload['stats']['dailyCounts']> = []
  for (const row of tools) {
    addCount(toolTotals, row.label, row.calls, 0n)
    dailyCounts.push({ kind: 'tool', date: row.date, label: row.label, calls: Number(row.calls) })
  }
  for (const row of messages) {
    const label = account.models.find(model => model.tier === row.tier)?.label ?? getCreditActivityModelLabel('text', row.tier)
    dailyCounts.push({ kind: 'message', date: row.date, label, calls: Number(row.calls) })
  }
  for (const [date, day] of byDate) {
    const calls = day.functions.get('生图')?.calls
    if (calls) dailyCounts.push({ kind:'tool', date, label:'生图', calls })
  }
  const toolActivity = sortCounts(toolTotals)
  const images = functions.get('生图')
  if (images) toolActivity.push(images)
  return { account, stats: {
    generatedAt: now.toISOString(), ledgerStartedAt: daily[0]?.date ?? null, activityStartedAt: startKey, activityEndsAt: todayKey,
    totalTokens: totals.tokens, totalModelCalls: totals.calls, agentRuns, activeDays: daily.length,
    longestTaskSeconds,
    peakDailyRequests: totals.peakCalls, peakDailyTokens: totals.peakTokens,
    currentStreakDays: streaks.current, longestStreakDays: streaks.longest,
    cacheHitRate: totals.hit + totals.miss > 0 ? Math.round(totals.hit / (totals.hit + totals.miss) * 1000) / 10 : null,
    activity, modelUsage: sortCounts(models), functionUsage: sortCounts(functions), toolActivity, dailyCounts,
    periodHistory: periods.map(row => ({ startedAt: row.startedAt.toISOString(), endsAt: row.endsAt.toISOString(),
      calls: Number(row.calls), tokens: Number(row.tokens), remainingPercent: membershipRemainingPercent(row.allowance, row.used) })),
  } }
}
