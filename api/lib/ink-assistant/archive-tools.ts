import { Prisma } from '@prisma/client'
import { publicText } from './task-history-copy.js'
import { digest } from './catalog-access.js'
import { localTime } from './usage-insights.js'
import type { StudioOverviewBinding, StudioOverviewRequest, StudioOverviewResult, StudioOverviewState } from './studio-overview.js'

type Request = StudioOverviewRequest
type Db = Prisma.TransactionClient
const pageSize = 6
const question = /(?:怎么|怎样|如何|哪里|哪儿|能不能|能否|可以|是否|如果|会不会|是什么|为什么|可以吗|能吗|后果|恢复后|恢复了|恢复过|算不算|(?:能|会|可|要|想)恢复|吗$|别|不要|不要再|暂不|不恢复|都恢复|全部恢复|批量|一并|一键|全都|所有|一起|并且|然后|再帮|同时|[;,])/u
const bookNoun = /作品|这本|那本|小说|书籍|书$/u
const taskNoun = /任务|会话|窗口/u
const restoreVerb = /恢复|取消归档|移出归档|从归档.{0,12}(?:取出|拿出来|移出|找回)/u
const exactAction = /^(?:请你?|麻烦你?|帮我|替我|给我|我想|我要|直接|把|将|从|对|一下|一下子|就|这|那|本|部|条|个|项|上面|刚才|刚刚|第一|我|的|已|被|之前|里|中|里边|里面|归档|作品|书籍|书|小说|任务|写作|创作|会话|窗口|恢复|移出|找回|取出|拿出来|取消|出来|回来|吧|下|它|这个|那个|你|指|是|选){1,22}$/u

export function archiveRequest(text: string, book?: string, title?: string, novelId?: string,
  previous?: StudioOverviewState, reference?: StudioOverviewBinding): Request | undefined {
  const prior = previous?.area === 'archive' ? previous : undefined
  const named = !!book || !!title
  const present = /归档/u.test(text)
  const restore = restoreVerb.test(text)
  const pointing = /这(?:本|个|部|条|项)|那(?:本|个|部|条|项)|上面|刚[才刚]|它/u.test(text)
  if (!present && !prior && !(reference && pointing && restore)) return
  if (prior?.choose && prior.restore && book && !title && /^(?:是|就|选|指|我说的是|我要)?(?:里|中)?的?(?:任务|会话)?$/u.test(text)) {
    const matching = prior.bindings?.filter(item => item.bookKey === digest(book))
    if (matching?.length !== 1) return { area: 'archive', view: prior.view, page: 1, issue: '请按上页序号选定一条归档记录。' }
    return { area: 'archive', view: prior.view, binding: matching[0], page: 1, restore: true }
  }
  const session = !!title || taskNoun.test(text)
  const both = !restore && !named && /(?:作品|小说|书)(?:和|及|与|、)(?:任务|会话)|(?:任务|会话)(?:和|及|与|、)(?:作品|小说|书)/u.test(text)
  const view = both ? 'all' : session ? 'sessions' : book || bookNoun.test(text) ? 'books' : 'all'
  if (restore) {
    if (question.test(text) || !exactAction.test(text) || !named && !pointing) return
    const target = !named && pointing ? reference ?? (prior?.bindings?.length === 1 ? prior.bindings[0] : undefined) : undefined
    if (target) {
      if (session && !target.sessionId || view === 'books' && target.sessionId) {
        return { area: 'archive', view, page: 1, issue: '请明确要恢复的书名或任务会话名。' }
      }
      return { area: 'archive', view: target.sessionId ? 'sessions' : 'books', page: 1, restore: true, binding: target }
    }
    if (!named || session && !title) return { area: 'archive', view, page: 1, issue: '请告诉我要恢复的确切书名或任务会话名。' }
    return { area: 'archive', page: 1, view, book, title, restore: true }
  }
  if (!present && !(prior && /^(?:那|再看|还有|看看)?(?:作品|任务|会话|这本书)(?:呢|的呢|有哪些)?$/u.test(text))) return
  if (/^(?:把|将|帮我把|请把|帮我归档|请归档|归档(?:这|那|书|作品|任务|会话)?$)|归档(?:掉|一下|起来|到|这本|它)|怎么归档|如何归档|不归档|不要归档/u.test(text)) return
  if (!/查|看|找|列|哪些|有什么|多少|几本|几个|有没有|有吗|在哪|我的|记录|清单|列表|已归档|归档里|归档内容|呢$|第\d+页/u.test(text)) return
  const request: Request = { area: 'archive', page: Number(/第([1-9]\d{0,4})页/u.exec(text)?.[1] ?? 1), view, book, title }
  if (!book && /这本书|本书|当前作品/u.test(text)) {
    if (novelId) request.novelId = novelId
    else request.issue = '你要查看哪本书的归档任务？'
  }
  return request
}

type Archived = { book: string; novel: string; title: string | null; thread: string | null; at: Date; created: Date; parentArchived: boolean; total: number }
function candidates(db: Db, owner: string, req: Request) {
  const { binding, book, title } = req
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
  const rows = await candidates(db, owner, req)
  const count = rows[0]?.total ?? 0
  if (!rows.length) return { text: binding ? changed : '没有找到匹配的归档记录。' }
  if (binding?.updatedAt != null && binding.updatedAt !== rows[0].at.getTime()) return { text: changed }
  const named = req.view === 'sessions' ? !!req.title : req.view === 'books' && !!req.book
  if (req.restore && count === 1 && (named || binding)) return restore(db, owner, rows[0])
  const state: StudioOverviewState = { ...req, choose: !!req.restore && (named || !!binding), bindings: rows.map(row => ({
    novelId: row.novel, updatedAt: row.at.getTime(), bookKey: digest(row.book), ...(row.thread && { sessionId: row.thread }),
  })) }
  const heading = req.restore ? '同名归档有多条。请按序号选定要恢复的一条。' : '找到了 ' + count + ' 条归档。'
  const lines = rows.map((row, i) => (i + 1) + '. ' + label(row) + '，创建于 ' + localTime(row.created))
  return { text: [heading, ...lines, ...(count > pageSize ? ['第 ' + req.page + ' 页，共 ' + Math.ceil(count / pageSize) + ' 页。'] : [])].join('\n'), state }
}
