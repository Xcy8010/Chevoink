import { Prisma } from '@prisma/client'
import { publicText } from './task-history-copy.js'
import { localDate, localTime } from './usage-insights.js'
import type { ProgressPeriod, StudioOverviewRequest, StudioOverviewResult, StudioOverviewState } from './studio-overview.js'

type Db = Prisma.TransactionClient
type Request = StudioOverviewRequest
const size = 6
const day = 86_400_000
const zone = 8 * 60 * 60 * 1000
const sql = Prisma.sql

function interval(period: ProgressPeriod, now: number) {
  const today = Date.parse(localDate(new Date(now))) - zone
  const date = new Date(today + zone)
  const monday = today - (date.getUTCDay() + 6) % 7 * day
  const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) - zone
  const prior = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1) - zone
  const start = { 今天: today, 昨天: today - day, 本周: monday, 上周: monday - 7 * day, 本月: month, 上月: prior,
    近7天: today - 6 * day, 近30天: today - 29 * day }[period]
  const end = period === '上周' ? monday : period === '上月' ? month : period === '昨天' ? today : now + 1
  return { start: new Date(start), end: new Date(end) }
}

type Work = { novel: string; book: string; at: Date; created: Date }
type Row = Work & { total: number; chapter?: string; orderNo?: number; title?: string; words?: number; session?: string
  status?: string; workWords?: bigint; workCount?: number; newWords?: bigint; newCount?: number; oldCount?: number }
const name = sql`COALESCE(NULLIF(trim(n.display_title),''),n.title)`
function active(owner: string, request: Request) {
  return sql`n.author_id = ${owner} AND n.status <> 'archived'
    ${request.novelId ? sql`AND n.id = ${request.novelId}` : Prisma.empty}
    ${request.book ? sql`AND (n.title = ${request.book} OR n.display_title = ${request.book})` : Prisma.empty}`
}

function chapters(owner: string, req: Request, now: number) {
  return sql`SELECT n.id AS novel, ${name} AS book,c.id AS chapter,c.title,c.word_count AS words,
      c.order_index AS "orderNo",c.created_at AS created,c.updated_at AS at
    FROM novels n JOIN chapters c ON c.novel_id = n.id AND c.author_id = n.author_id AND c.archived_at IS NULL
    JOIN volumes v ON v.id = c.volume_id AND v.novel_id = c.novel_id AND v.archived_at IS NULL
    WHERE ${active(owner, req)} AND c.created_at <= ${new Date(now)}`
}

function updated(owner: string, req: Request, now: number) {
  const { start, end } = interval(req.period ?? '今天', now)
  const created = sql`created >= ${start} AND created < ${end}`
  return sql`WITH c AS (${chapters(owner, req, now)})
    SELECT *, (${created}) AS fresh, (sum(CASE WHEN ${created} THEN words ELSE 0 END) OVER ())::bigint AS "newWords",
      (count(*) FILTER (WHERE ${created}) OVER ())::int AS "newCount",
      (count(*) FILTER (WHERE created < ${start}) OVER ())::int AS "oldCount"
    FROM c WHERE words > 0 AND ((${created}) OR (at >= ${start} AND at < ${end}))`
}

function recent(owner: string, req: Request, now: number) {
  const cutoff = new Date(now - Math.min(3650, Math.max(1, req.days ?? 30)) * day)
  return sql`WITH c AS (${chapters(owner, req, now)}), latest AS (
      SELECT DISTINCT ON (novel) novel,chapter,title,words,"orderNo",at,
        (sum(words) OVER (PARTITION BY novel))::bigint AS "workWords",
        (count(*) OVER (PARTITION BY novel))::int AS "workCount"
      FROM c WHERE words > 0 ORDER BY novel,at DESC,"orderNo" DESC,chapter
    )
    SELECT n.id AS novel,${name} AS book,n.created_at AS created,COALESCE(c.at,n.created_at) AS at,
      c.chapter,c.title,c.words,c."orderNo",c."workWords",c."workCount"
    FROM novels n LEFT JOIN latest c ON c.novel = n.id WHERE ${active(owner, req)}
      ${req.view === 'stale' ? sql`AND COALESCE(c.at,n.created_at) <= ${cutoff} AND n.status <> 'completed'` : sql`AND c.chapter IS NOT NULL`}`
}

// A saved, linked detail can refer to a real chapter or its future order
// number. A similarly named outline, an unsaved draft and a todo are distinct.
function missing(owner: string, req: Request, now: number) {
  return sql`WITH c AS (${chapters(owner, req, now)}), targets AS (
      SELECT r.novel_id AS novel, a.metadata->'target' AS target
      FROM agent_artifacts a JOIN agent_runs r ON r.id = a.run_id
      JOIN agent_sessions s ON s.id = r.session_id AND s.user_id = r.user_id AND s.novel_id = r.novel_id
      WHERE r.user_id = ${owner} AND s.spawned_from_run_id IS NULL AND s.status = 'active'
        AND a.artifact_type = 'chapterPlan' AND a.metadata->'savedAsPlan' = 'true'::jsonb
        AND a.metadata->>'planKind' = 'detail' AND length(trim(a.content)) > 0
        AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline')
    ) SELECT * FROM c WHERE NOT EXISTS (
      SELECT 1 FROM targets t WHERE t.novel = c.novel AND (
        t.target = jsonb_build_object('kind','chapter','chapterId',c.chapter)
        OR t.target = jsonb_build_object('kind','future','targetOrderIndex',c."orderNo")
      ))`
}

function unfinished(owner: string, req: Request) {
  return sql`SELECT n.id AS novel,${name} AS book,s.id AS session,s.title,s.created_at AS created,
      GREATEST(q.updated_at,r.updated_at) AS at,COALESCE(q.status, r.status) AS status
    FROM agent_sessions s JOIN novels n ON n.id = s.novel_id AND n.author_id = s.user_id
    LEFT JOIN LATERAL (
      SELECT r.status::text AS status,r.updated_at FROM agent_runs r
      WHERE r.session_id = s.id AND r.user_id = s.user_id AND r.novel_id = n.id
        AND NOT EXISTS (SELECT 1 FROM agent_child_execution_grants g WHERE g.child_run_id = r.id AND g.kind = 'inline')
      ORDER BY r.created_at DESC,r.id DESC LIMIT 1
    ) r ON TRUE
    LEFT JOIN LATERAL (
      SELECT q.status,q.updated_at FROM agent_queued_requests q
      WHERE q.session_id = s.id AND q.user_id = s.user_id AND q.status IN ('pending','held')
      ORDER BY q.priority DESC,q.sequence LIMIT 1
    ) q ON TRUE
    WHERE ${active(owner, req)} AND s.status = 'active' AND s.spawned_from_run_id IS NULL
      AND (q.status IS NOT NULL OR r.status IN ('running','queued','awaiting_approval','paused','failed'))`
}

function summary(req: Request, first?: Row) {
  const count = first?.total ?? 0
  switch (req.view) {
    case 'words': case 'chapters': return (req.period ?? '今天') + '（北京时间）新建的非空章节有 ' +
      (first?.newCount ?? 0) + ' 章，目前共 ' + (first?.newWords ?? 0) + ' 字。' +
      (first?.oldCount ? '另有 ' + first.oldCount + ' 章旧稿最后更新于这段时间。旧稿没有逐日字数记录，无法核算净增。' : '')
    case 'unfinished': return '有 ' + count + ' 个任务会话的最近一轮尚未完成，或仍有排队、待处理的请求。'
    case 'missing': return '有 ' + count + ' 章还没关联可见的已保存细纲。'
    case 'stale': return '有 ' + count + ' 部未完结作品至少 ' + (req.days ?? 30) + ' 天没有更新非空章节。'
    default: return count ? '最近更新的作品（按非空章节的最后修改时间排序）' : '暂时没有更新过的非空章节。'
  }
}

const statuses: Record<string, string> = { pending: '在排队', held: '待处理', running: '进行中', queued: '在排队',
  awaiting_approval: '等你确认', paused: '已暂停', failed: '上次执行未完成' }
function line(row: Row, req: Request) {
  const book = '《' + publicText(row.book) + '》'
  const chapter = '第' + row.orderNo + '章「' + publicText(row.title) + '」'
  const title = row.session ? book + '的「' + publicText(row.title) + '」' : row.chapter ? book + chapter : book
  const link = { novelId: row.novel, title, ...(row.session && { sessionId: row.session }), ...(row.chapter && { chapterId: row.chapter }) }
  const note = row.session ? statuses[row.status!] : !row.chapter ? '尚无非空章节' : req.view === 'recent' || req.view === 'stale'
    ? '全书 ' + row.workCount + ' 章有正文，共 ' + row.workWords + ' 字' : '当前 ' + row.words + ' 字'
  return { link, text: title + '，' + note + '，' + (row.chapter || row.session ? '最后更新于 ' : '创建于 ') + localTime(row.at) }
}

export async function readProgress(db: Db, owner: string, req: Request, now: number): Promise<StudioOverviewResult> {
  const state: StudioOverviewState = { ...req }
  if (req.book || req.novelId) {
    const works = await db.$queryRaw<Work[]>`SELECT n.id AS novel,${name} AS book,n.created_at AS created,n.updated_at AS at
      FROM novels n WHERE ${active(owner, req)} ORDER BY n.created_at,n.id LIMIT ${size}`
    if (!works.length) return { text: '没有找到这部未归档的作品。' }
    if (works.length > 1) {
      state.choose = true
      state.bindings = works.map(row => ({ novelId: row.novel, updatedAt: row.at.getTime() }))
      return { text: ['有同名作品，请先按序号选一本。', ...works.map((row, i) =>
        (i + 1) + '. 《' + publicText(row.book) + '》，创建于 ' + localTime(row.created))].join('\n'), state }
    }
    if (req.binding && (req.binding.novelId !== works[0].novel ||
        req.binding.updatedAt !== works[0].at.getTime())) return { text: '候选作品已变化，请重新查询。' }
    state.novelId = works[0].novel
  }
  const body = req.view === 'unfinished' ? unfinished(owner, state) : req.view === 'missing' ? missing(owner, state, now)
    : req.view === 'stale' || req.view === 'recent' ? recent(owner, state, now) : updated(owner, state, now)
  const order = req.view === 'stale' ? sql`at ASC,novel` : req.view === 'missing' ? sql`book,novel,"orderNo",chapter`
    : req.view === 'unfinished' ? sql`at DESC,session` : sql`at DESC,novel,chapter`
  const rows = await db.$queryRaw<Row[]>(sql`SELECT *, (count(*) OVER ())::int AS total FROM (${body}) matches
    ORDER BY ${order} LIMIT ${size} OFFSET ${(req.page - 1) * size}`)
  if (!rows.length && req.page > 1) return { text: '这一页没有更多记录。', state }
  const items = rows.map(row => line(row, req))
  const last = Math.ceil((rows[0]?.total ?? 0) / size)
  return { text: [summary(req, rows[0]), ...items.map((item, i) => (i + 1) + '. ' + item.text),
    ...(last > 1 ? ['第 ' + req.page + ' 页，共 ' + last + ' 页。'] : [])].join('\n'), state,
  ...(items.length && { links: items.map(item => item.link) }) }
}
