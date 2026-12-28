import { Prisma } from '@prisma/client'
import { membershipRemainingPercent } from '../membership-wallet.js'
import type { UsagePeriod } from './account-insights.js'
import { publicText } from './task-history-copy.js'

const day = 86_400_000
const utc8 = 8 * 60 * 60 * 1000
export const localDate = (date: Date) => new Date(date.getTime() + utc8).toISOString().slice(0, 10)
export const localTime = (date: Date) => new Date(date.getTime() + utc8).toISOString().slice(0, 16).replace('T', ' ') + ' 北京时间'
const groups = ['book', 'task', 'day', 'week', 'month'] as const
export type UsageBy = typeof groups[number]
type Db = Prisma.TransactionClient
const labels = { book: '按作品', task: '按任务', day: '按天', week: '按周', month: '按月' }

export function usageBy(text: string): UsageBy[] {
  const by: UsageBy[] = []
  if (/(?:按|各|每|哪|什么|不同|分|哪些|和|与|、)(?:一|个|本|部)?(?:作品|书)|作品(?:占比|分布|排行|排名|维度|消耗|用量)/u.test(text)) by.push('book')
  if (/(?:按|各|每|哪|什么|不同|分|哪些|和|与|、)(?:一?个)?(?:任务|会话)|(?:任务|会话)(?:占比|分布|排行|排名|维度|消耗|用量)/u.test(text)) by.push('task')
  if (/(?:按|每|逐|分)(?:天|日)|每日|日趋势|哪天/u.test(text)) by.push('day')
  if (/(?:按|每|逐|分)(?:周|星期)|周趋势|哪周/u.test(text)) by.push('week')
  if (/(?:按|每|逐|分)(?:个)?月|月趋势|哪个月/u.test(text)) by.push('month')
  return by
}

function bounds(period: UsagePeriod, today: number) {
  const local = new Date(today + utc8)
  const monday = today - ((local.getUTCDay() + 6) % 7) * day
  const month = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - utc8
  const previousMonth = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1) - utc8
  const starts = { 今天: today, 昨天: today - day, 本周: monday, 上周: monday - 7 * day, 本月: month, 上月: previousMonth,
    近7天: today - 6 * day, 近30天: today - 29 * day }
  const end = period === '昨天' ? today : period === '上周' ? monday : period === '上月' ? month : today + day
  return { period, start: starts[period], end: end - 1 }
}

type Daily = { date: string; amount: bigint; book?: string | null; task?: string | null; work?: string | null; root?: string | null; started?: Date | null }

// The ledger is authoritative. Token receipts, reservations and retry attempts
// cannot stand in for settled use. Match the original key once per charge and
// omit refunds, unresolved fixed-price calls and every non-Studio source.
function usageRows(db: Db, owner: string, start: Date, end: Date, by: UsageBy[]) {
  const task = by.includes('task'), book = by.includes('book') || task
  return db.$queryRaw<Daily[]>(Prisma.sql`
    WITH paid AS (
      SELECT l.user_id, l.created_at, -l.delta_milli::bigint AS amount,
        COALESCE(u.agent_run_id, op.origin_run_id, pic.agent_run_id, l.reference_id) AS run,
        COALESCE(u.novel_id, pic.novel_id) AS novel
      FROM credit_ledger_entries l
      LEFT JOIN ai_usage_logs u ON l.source_type = 'model_tokens' AND l.idempotency_key LIKE 'usage:%'
        AND u.id = substr(l.idempotency_key, 7) AND u.user_id = l.user_id
      LEFT JOIN agent_operations op ON l.source_type = 'model_tokens' AND l.idempotency_key = 'operation:' || l.reference_id
        AND op.id = l.reference_id AND op.status = 'succeeded'
      LEFT JOIN LATERAL (
        SELECT a.novel_id, a.agent_run_id FROM ai_usage_logs a
        WHERE l.source_type = 'image_generation' AND a.user_id = l.user_id AND a.target_type = 'imageCharge'
          AND a.target_id = l.idempotency_key AND a.billing_status IN ('observed','settled')
        ORDER BY a.created_at, a.id LIMIT 1
      ) pic ON TRUE
      WHERE l.user_id = ${owner} AND l.kind = 'usage' AND l.delta_milli < 0 AND l.created_at BETWEEN ${start} AND ${end}
        AND (l.source_type = 'model_tokens'
          OR (l.source_type = 'image_generation' AND (pic.novel_id IS NOT NULL OR pic.agent_run_id IS NOT NULL))
          OR (l.source_type IN ('web_search','web_fetch') AND EXISTS (
            SELECT 1 FROM web_tool_calls w WHERE w.id = l.metadata->>'webToolCallId'
            AND w.run_id = l.reference_id AND w.status = 'completed')))
        AND NOT EXISTS (SELECT 1 FROM credit_ledger_entries f WHERE f.user_id = l.user_id AND f.kind = 'refund'
          AND f.idempotency_key = 'refund:' || l.idempotency_key)
        AND NOT EXISTS (SELECT 1 FROM credit_refund_intents i WHERE i.original_entry_id = l.id)
    )
    SELECT to_char(p.created_at + interval '8 hours', 'YYYY-MM-DD') AS date, SUM(p.amount)::bigint AS amount
      ${book ? Prisma.sql`, n.id AS work, n.title AS book` : Prisma.empty}
      ${task ? Prisma.sql`, s.title AS task, CASE WHEN s.id IS NOT NULL THEN COALESCE(r.task_root_id,r.id) END AS root,
        MIN(r.created_at) FILTER (WHERE s.id IS NOT NULL) AS started` : Prisma.empty}
    FROM paid p
      ${book ? Prisma.sql`LEFT JOIN agent_runs r ON r.id = p.run AND r.user_id = p.user_id
        LEFT JOIN novels n ON n.id = COALESCE(p.novel,r.novel_id) AND n.author_id = p.user_id AND n.status <> 'archived'` : Prisma.empty}
      ${task ? Prisma.sql`LEFT JOIN agent_sessions s ON s.id = r.session_id AND s.novel_id = n.id AND s.user_id = p.user_id
        AND s.status = 'active' AND s.spawned_from_run_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline')` : Prisma.empty}
    GROUP BY 1 ${book ? Prisma.sql`, n.id, n.title` : Prisma.empty}
      ${task ? Prisma.sql`, s.title, CASE WHEN s.id IS NOT NULL THEN COALESCE(r.task_root_id,r.id) END` : Prisma.empty}
    ORDER BY 1 ASC`)
}

const total = (rows: Daily[]) => rows.reduce((sum, row) => sum + row.amount, 0n)
function trend(value: bigint, baseline: bigint) {
  if (!baseline) return value ? '从无到有' : '均未记录'
  if (!value) return '本段未记录'
  if (value * 100n > baseline * 105n) return '上升'
  if (value * 100n < baseline * 95n) return '下降'
  return '基本持平'
}

function bucket(row: Daily, group: UsageBy) {
  if (group === 'book') return row.work ?? ''
  if (group === 'task') return row.root ?? ''
  if (group === 'month') return row.date.slice(0, 7)
  if (group === 'day') return row.date
  const date = new Date(row.date)
  return new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * day).toISOString().slice(0, 10)
}

// Round relative weights. Never project ledger totals, exact transaction
// counts, a plan denominator, or any combination of those fields.
function breakdown(rows: Daily[], group: UsageBy, page: number, denominator: bigint, size: number) {
  const buckets = new Map<string, { row: Daily; amount: bigint }>()
  for (const row of rows) {
    const key = bucket(row, group)
    const value = buckets.get(key) ?? { row, amount: 0n }
    value.amount += row.amount
    buckets.set(key, value)
  }
  const named = group === 'task' || group === 'book'
  const sorted = [...buckets.entries()].sort(([a, x], [b, y]) =>
    named && x.amount !== y.amount ? x.amount > y.amount ? -1 : 1 : b.localeCompare(a))
  const start = (page - 1) * size
  const items = sorted.slice(start, start + size).map(([key, { row, amount }], index) => {
    const prior = sorted[start + index + 1]?.[1]
    const ratio = Number((amount * 200n + denominator) / (2n * denominator))
    const share = amount === denominator ? '100%' : ratio < 5 ? '不足5%' : ratio > 95 ? '超过95%' : '约' + Math.round(ratio / 5) * 5 + '%'
    if (!named) return { [group === 'week' ? '周一日期' : group === 'month' ? '月份' : '日期']: key,
      消耗占比: share, ...(prior && { 较上一有记录时段: trend(amount, prior.amount) }) }
    const work = publicText(row.book).slice(0, 80)
    const task = publicText(row.task).slice(0, 80)
    return { 作品: group === 'task' && !key ? '未关联可见任务' : work || '未关联可见作品',
      ...(group === 'task' && key && { 任务会话: task, ...(row.started && { 任务开始: localTime(row.started) }) }), 消耗占比: share }
  })
  return { 分类: labels[group], 页码: page, 还有下一页: sorted.length > start + size, 本页: items }
}

export async function usage(db: Db, owner: string, page: number, now: Date, ranges: UsagePeriod[], selected: UsageBy[] = [],
  pageSize = 7) {
  const size = Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 50 ? pageSize : 7
  const today = Date.parse(localDate(now)) - utc8
  const by = groups.filter(group => selected.includes(group))
  if (!by.length) by.push('day')
  const windows = ranges.map(range => bounds(range, today))
  if (!windows.length) windows.push(bounds('近30天', today))
  const start = new Date(Math.min(...windows.map(w => w.start)))
  const end = new Date(Math.min(now.getTime(), Math.max(...windows.map(w => w.end))))
  const rows = await usageRows(db, owner, start, end, by)
  const slices = windows.map(window => {
    const first = localDate(new Date(window.start))
    const last = localDate(new Date(window.end))
    const subset = rows.filter(row => row.date >= first && row.date <= last && row.amount > 0n)
    return { window, first, last, subset, amount: total(subset) }
  })
  const intervals = slices.map(({ window, first, last, subset, amount }) => {
    const groups = by.map(group => breakdown(subset, group, page, amount, size))
    const prior = slices.filter(s => s.window.start < window.start).sort((a, b) => b.window.start - a.window.start)[0]
    return { 范围: window.period, 北京时间: first + ' 至 ' + last, 有已结算消耗: amount > 0n,
      ...(prior && { 对比区间: prior.window.period, 消耗趋势: trend(amount, prior.amount) }),
      ...(groups.length === 1 ? groups[0] : { 分组: groups }) }
  })
  return { 口径: '各组占本区间已结算创作消耗的比例，已排除退款，只展示相对占比和趋势。',
    ...(intervals.length === 1 ? intervals[0] : { 区间: intervals }) }
}

export async function periods(db: Db, owner: string, page: number, now: Date) {
  const size = 6
  const rows = await db.$queryRaw<{ start: Date; end: Date; allowance: number; used: number }[]>(Prisma.sql`
    SELECT GREATEST(cycle_started_at, started_at) AS "start", LEAST(ends_at, closed_at) AS "end",
      allowance_milli AS allowance, used_milli AS used FROM membership_windows
    WHERE user_id = ${owner} AND cycle_started_at <= ${now}
    ORDER BY started_at DESC, id DESC LIMIT ${size + 1} OFFSET ${(page - 1) * size}`)
  return { 页码: page, 还有下一页: rows.length > size, 本页: rows.slice(0, size).map(row => ({
    周期开始: localTime(row.start), 周期结束: localTime(row.end), 剩余: membershipRemainingPercent(row.allowance, row.used) + '%',
  })) }
}
