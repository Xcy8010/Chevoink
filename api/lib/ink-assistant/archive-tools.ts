import { Prisma } from '@prisma/client'
import { publicText } from './task-history-copy.js'
import { digest } from './catalog-access.js'
import { localTime } from './usage-insights.js'
import type { StudioOverviewRequest, StudioOverviewResult, StudioOverviewState } from './studio-overview.js'

type Request = StudioOverviewRequest
type Db = Prisma.TransactionClient
const pageSize = 6

type Archived = { book: string; novel: string; title: string | null; thread: string | null; at: Date; created: Date; parentArchived: boolean; total: number }
function candidates(db: Db, owner: string, req: Request) {
  const { book, title } = req
  const binding = req.unique ? undefined : req.binding
  const id = binding?.novelId ?? req.novelId
  const scope = Prisma.sql`n.author_id = ${owner}
    ${id ? Prisma.sql`AND n.id = ${id}` : Prisma.empty}
    ${book ? Prisma.sql`AND (n.title = ${book} OR n.display_title = ${book})` : Prisma.empty}`
  const queries: Prisma.Sql[] = []
  if (req.view !== 'sessions' && !binding?.sessionId) queries.push(Prisma.sql`
    SELECT n.id AS novel, COALESCE(NULLIF(trim(n.display_title),''),n.title) AS book,
      NULL::text AS thread, NULL::text AS title, n.updated_at AS at, n.created_at AS created, false AS "parentArchived"
    FROM novels n WHERE ${scope} AND n.status = 'archived'`)
  if (req.view !== 'books') queries.push(Prisma.sql`
    SELECT n.id AS novel, COALESCE(NULLIF(trim(n.display_title),''),n.title) AS book,
      s.id AS thread, s.title, s.updated_at AS at, s.created_at AS created, n.status = 'archived' AS "parentArchived"
    FROM agent_sessions s JOIN novels n ON n.id = s.novel_id AND n.author_id = s.user_id
    WHERE ${scope} AND s.status = 'archived' AND s.spawned_from_run_id IS NULL
      ${binding?.sessionId ? Prisma.sql`AND s.id = ${binding.sessionId}` : Prisma.empty}
      ${title ? Prisma.sql`AND s.title = ${title}` : Prisma.empty}`)
  return db.$queryRaw<Archived[]>(Prisma.sql`SELECT *, (count(*) OVER ())::int AS total
    FROM (${Prisma.join(queries, ' UNION ALL ')}) a
    ORDER BY at DESC,novel,thread NULLS FIRST LIMIT ${pageSize} OFFSET ${(req.page - 1) * pageSize}`)
}

function label(row: Archived) {
  const book = '《' + publicText(row.book) + '》'
  return row.thread ? book + '的任务「' + publicText(row.title) + '」' : book
}

const changed = '这条归档已变化或不再可用，请重新查询归档列表。'
async function restore(db: Db, owner: string, row: Archived): Promise<StudioOverviewResult> {
  // Author settings restore a draft or a session. No publication, queued
  // request, existing run, permission or other work is modified here.
  const touched = row.thread
    ? await db.$executeRaw`UPDATE agent_sessions s SET status = 'active', updated_at = CURRENT_TIMESTAMP
        WHERE s.id = ${row.thread} AND s.user_id = ${owner} AND s.novel_id = ${row.novel}
          AND s.status = 'archived' AND s.spawned_from_run_id IS NULL AND s.updated_at = ${row.at}
          AND EXISTS (SELECT 1 FROM novels n WHERE n.id = s.novel_id AND n.author_id = s.user_id)`
    : await db.$executeRaw`UPDATE novels SET status = 'draft', published_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${row.novel} AND author_id = ${owner} AND status = 'archived' AND updated_at = ${row.at}`
  if (touched !== 1) return { text: changed }
  const name = label(row)
  const link = { novelId: row.novel, title: name, ...(row.thread && { sessionId: row.thread }) }
  return { text: '已恢复' + name + (row.thread ? '。任务没有重新运行。' : '，已回到草稿列表。') +
    (row.parentArchived ? '所属作品仍在归档中。' : ''), changed: row.thread ? 'session' : 'book',
    ...(row.parentArchived ? {} : { links: [link] }) }
}

export async function readArchive(db: Db, owner: string, req: Request): Promise<StudioOverviewResult> {
  const { binding } = req
  if (!['all', 'books', 'sessions'].includes(req.view) || binding && (!binding.novelId ||
    (req.view === 'sessions') !== !!binding.sessionId)) return { text: changed }
  if (req.restore && (!binding || binding.updatedAt == null || req.page !== 1)) return { text: changed }
  const rows = await candidates(db, owner, req)
  const count = rows[0]?.total ?? 0
  if (!rows.length) return { text: binding ? changed : '没有找到匹配的归档记录。' }
  if (binding?.updatedAt != null && binding.updatedAt !== rows[0].at.getTime()) return { text: changed }
  const named = req.view === 'sessions' ? !!req.title : req.view === 'books' && !!req.book
  if (req.restore) {
    if (count !== 1 || !binding || rows[0].novel !== binding.novelId || (rows[0].thread ?? undefined) !== binding.sessionId ||
      binding.bookKey !== digest(rows[0].book) || req.unique && !named) return { text: changed }
    return restore(db, owner, rows[0])
  }
  const state: StudioOverviewState = { ...req, choose: count > 1 && named, bindings: rows.map(row => ({
    novelId: row.novel, updatedAt: row.at.getTime(), bookKey: digest(row.book), ...(row.thread && { sessionId: row.thread }),
  })) }
  const heading = '找到了 ' + count + ' 条归档。'
  const lines = rows.map((row, i) => (i + 1) + '. ' + label(row) + '，创建于 ' + localTime(row.created))
  return { text: [heading, ...lines, ...(count > pageSize ? ['第 ' + req.page + ' 页，共 ' + Math.ceil(count / pageSize) + ' 页。'] : [])].join('\n'), state, archiveLabel: count === 1 ? lines[0].slice(3) : undefined }
}
