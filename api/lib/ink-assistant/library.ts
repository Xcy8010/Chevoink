import type { Prisma } from '@prisma/client'
import { MAIN_RUN_FILTER } from '../agent/main-run-filter.js'
import { digest, filesFor, materialScope, memoryScope, owned, visible, type Dependency } from './catalog-access.js'
import { chapterSearch } from './chapter-search.js'
import type { LibraryQuery } from './catalog-query.js'
import type { TaskBrief, TaskQuery } from './reading.js'
import type { TaskHistory } from './task-history-query.js'
import { publicText } from './task-history-copy.js'
import { queryReadTools, readRules, restriction } from './read-policy.js'

type Db = Prisma.TransactionClient
export type LibraryPage = {
  documentOffer?: import('./task-history-review.js').DocumentOffer
  facts: Record<string, unknown>
  dependencies: Dependency[]
  readTools?: string[]
  restricted?: string
  novelId?: string
  titleIds?: string[]
  passage?: import('./store.js').RecordEntry['passage']
  session?: string
  book?: { novelId: string; title: string }
  changed?: boolean
  link?: { sessionId: string; novelId: string }
  choices?: TaskHistory['choices']
  pins?: TaskHistory['pins']
}

export function pageSize(focus: TaskQuery) {
  return focus.files ? 3 : focus.details ? 5 : 12
}

export function sessionsWhere(userId: string, focus: TaskQuery): Prisma.AgentSessionWhereInput {
  const { session: id, title, novelId, titles, files, running } = focus
  const where: Prisma.AgentSessionWhereInput = { ...visible(userId), id, title: title ?? (focus.keyword ? contains(focus.keyword) : undefined), novelId }
  if (titles?.length) where.novel = { ...owned(userId), id: { in: focus.titleIds }, title: { in: titles } }
  if (files || running) where.runs = { some: {
    ...MAIN_RUN_FILTER, userId, novelId,
    ...(running && { status: { in: ['queued', 'running', 'awaiting_approval'] } }),
    ...(files && { messages: { some: { role: 'user', parts: { array_contains: [{ type: 'attachment', kind: 'file' }] } } } }),
  } }
  return where
}

// Prisma uses LIKE for contains. Escape pattern characters in user and
// model-supplied keywords, so a literal percent is not a catalog wildcard.
function contains(text: string) {
  return { contains: text.replace(/[\\_%]/gu, '\\$&'), mode: 'insensitive' as const }
}

function section(total: number, page: number, size: number, items: object[]) {
  return { 总数: total, 页码: page, 总页数: Math.ceil(total / size), 本页: items }
}

async function books(db: Db, owner: string, query: LibraryQuery, page: LibraryPage) {
  const { novelId: id, titles } = query
  // An author may remember a clue from a session title without knowing the
  // book name. Exact book selections and title-only searches stay literal.
  const keyword = query.keyword && !titles?.length ? contains(query.keyword) : undefined
  const sessions = !query.titleOnly && page.readTools?.includes('task_context_list')
  const chapters = !query.titleOnly && page.readTools?.includes('chapter_list_summaries')
  const clue = keyword && sessions ? { ...visible(owner), title: keyword } : undefined
  const where: Prisma.NovelWhereInput = { ...owned(owner), id: id ?? (query.titleIds && { in: query.titleIds }),
    ...(clue ? { OR: [{ title: keyword }, { agentSessions: { some: clue } }] } : { title: titles?.length ? { in: titles } : keyword }) }
  const size = pageSize(query)
  const chapter = { authorId: owner, archivedAt: null, volume: { archivedAt: null } }
  const [count, rows] = await Promise.all([
    db.novel.count({ where }),
    db.novel.findMany({
      where, skip: (query.page - 1) * size, take: size, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true, title: true, _count: chapters || sessions ? {
          select: { chapters: chapters ? { where: chapter } : false, agentSessions: sessions ? { where: visible(owner) } : false },
        } : false,
        agentSessions: clue ? { where: clue, select: { id: true }, orderBy: { id: 'asc' }, take: 1 } : false,
        chapters: { where: chapters ? chapter : { id: { in: [] } }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 1,
          select: { id: true, updatedAt: true, title: true, orderInVolume: true, volume: { select: { novelId: true, orderIndex: true } } } },
      },
    }),
  ])
  if (count === 1 && rows.length === 1 && !query.titleOnly && (id || query.keyword)) {
    page.novelId = rows[0].id
    page.book = { novelId: rows[0].id, title: rows[0].title }
  }
  page.facts.作品 = section(count, query.page, size, rows.map(row => {
    page.dependencies.push({ book: true, novelId: row.id })
    if (query.titleOnly) return { 书名: row.title }
    const match = clue && row.agentSessions?.[0]
    if (match && !row.title.toLowerCase().includes(query.keyword!.toLowerCase())) {
      page.dependencies.push({ novelId: row.id, sessionId: match.id })
    }
    const chapter = chapters && row.chapters[0]
    const latest = chapter && chapter.volume.novelId === row.id ? chapter : undefined
    if (latest) page.dependencies.push({ novelId: row.id, chapterId: latest.id, savedAt: latest.updatedAt.getTime() })
    return { 书名: row.title, ...(sessions && { 创作会话数: row._count.agentSessions }),
      ...(chapters && { 章节数: row._count.chapters,
        最近修改: latest && { 卷: latest.volume.orderIndex, 章: latest.orderInVolume, 标题: latest.title, 时间: latest.updatedAt } }) }
  }))
}

export function taskPage(page: LibraryPage, query: LibraryQuery, total: number, tasks: TaskBrief[]) {
  if (total === 1 && tasks.length === 1) {
    const { sessionId, novelId } = tasks[0].target
    page.link = { sessionId, novelId }
  }
  const items = tasks.map(({ target, status }) => {
    page.dependencies.push({ novelId: target.novelId, sessionId: target.sessionId })
    return { 作品: target.novelTitle, 会话: target.title, ...(!query.titleOnly && { 状态: status }) } as Record<string, unknown>
  })
  page.facts.任务会话 = section(total, query.page, pageSize(query), items)
  return items
}

async function taskDetails(db: Db, owner: string, query: LibraryQuery, page: LibraryPage, tasks: TaskBrief[], items: Record<string, unknown>[]) {
  const { finalCopy } = await import('./results.js')
  for (const [i, { target, completedRun }] of tasks.entries()) {
    const { sessionId: thread, novelId } = target
    if (query.files) {
      const refs = await filesFor(db, owner, novelId, thread)
      items[i].近期附件名 = refs.map(file => publicText(file.name))
      if (refs.length) page.dependencies.push({ asset: 'files', thread, novelId, id: thread, digest: digest(refs) })
    }
    if (!query.details || !completedRun) continue
    const message = await db.agentMessage.findFirst({
      where: { sessionId: thread, runId: completedRun, role: 'assistant',
        run: { ...MAIN_RUN_FILTER, userId: owner, novelId, sessionId: thread, status: 'completed', session: visible(owner) } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, parts: true },
    })
    const text = message && finalCopy(message.parts)
    if (text) {
      items[i].最后答复摘录 = publicText(text)
      page.dependencies.push({ asset: 'message', thread, novelId, id: message.id, digest: digest(message.parts) })
    }
  }
}

async function materials(db: Db, owner: string, query: LibraryQuery, page: LibraryPage) {
  const showSession = !!page.readTools?.includes('task_context_list')
  const where = materialScope(owner, query.novelId, query.materials)
  if (query.keyword) where.title = contains(query.keyword)
  where.AND = { run: {
    sessionId: query.session, session: { title: query.title },
    ...(query.titles?.length && { novel: { id: { in: query.titleIds }, title: { in: query.titles } } }),
  } }
  const size = 8
  const [count, rows] = await Promise.all([
    db.agentArtifact.count({ where }),
    db.agentArtifact.findMany({
      where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * size, take: size,
      select: { id: true, title: true, summary: !query.titleOnly, updatedAt: true, artifactType: true,
        run: { select: { novelId: true, novel: { select: { title: true } }, session: { select: { novelId: true, title: showSession } } } } },
    }),
  ])
  const items = rows.filter(r => r.run.session.novelId === r.run.novelId).map(({ run, id, title, updatedAt, artifactType, summary }) => {
    page.dependencies.push({ asset: 'material', novelId: run.novelId, id, savedAt: updatedAt.getTime() })
    return { 作品: run.novel.title, ...(showSession && { 会话: run.session.title }), 类型: artifactType === 'chapterPlan' ? '章节计划' : '调研报告',
      标题: title, ...(!query.titleOnly && { 摘要: summary?.slice(0, 240) }) }
  })
  page.facts.已保存资料 = section(count, query.page, size, items)
}

async function settings(db: Db, owner: string, query: LibraryQuery, page: LibraryPage, novelId: string) {
  const where = await memoryScope(db, owner, novelId)
  if (query.keyword) where.title = contains(query.keyword)
  if (query.settings === 'characters') where.memoryType = { in: ['characterCard', 'relationshipState'] }
  else if (query.settings === 'world') where.memoryType = { in: ['worldbuilding', 'locationCard'] }
  else where.memoryType = { notIn: ['authorProfile', 'stylePreference'] }
  const size = 8
  const [count, rows] = await Promise.all([
    db.projectMemoryEntry.count({ where }),
    db.projectMemoryEntry.findMany({
      where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * size, take: size,
      select: { id: true, title: true, content: !query.titleOnly, updatedAt: true, novel: { select: { title: true } } },
    }),
  ])
  page.facts.已确认设定 = section(count, query.page, size, rows.map(({ id, updatedAt, title, content, novel }) => {
    page.dependencies.push({ asset: 'memory', id, novelId, savedAt: updatedAt.getTime() })
    return { 作品: novel.title, 条目: title, ...(!query.titleOnly && { 摘录: content.slice(0, 280) }) }
  }))
}

export async function readLibrary(db: Db, owner: string, query: LibraryQuery, readTasks: (focus: TaskQuery) => Promise<TaskBrief[]>): Promise<LibraryPage> {
  const readTools = queryReadTools(query)
  const rules = await readRules(db, owner)
  const restricted = restriction(rules, readTools)
  if (restricted) return { dependencies: [], facts: {}, restricted }
  // Counts and session-title matching are optional for a book lookup. Do
  // not select, match or expose disabled sources just to return a book name.
  if (query.books && !query.titleOnly) {
    for (const name of ['task_context_list', 'chapter_list_summaries']) {
      if (!rules.has(name) && !readTools.includes(name)) readTools.push(name)
    }
  }
  if (query.materials && !rules.has('task_context_list') && !readTools.includes('task_context_list')) {
    readTools.push('task_context_list')
  }
  const page: LibraryPage = { dependencies: [], facts: {}, novelId: query.novelId, readTools }
  if (query.titles?.length) {
    const rows = await db.novel.findMany({
      where: { ...owned(owner), title: { in: query.titles }, ...(query.taskHistory?.picked && { id: query.novelId }) },
      take: query.taskHistory ? 12 : query.titles.length + 1, select: { id: true, title: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    const ids = new Map(rows.map(r => [r.title, r.id]))
    if (ids.size !== query.titles.length || rows.length !== ids.size) {
      page.changed = !!query.titleIds
      page.facts.作品查询 = rows.length !== ids.size ? '有同名的作品，尚未选定。' : '账号内没有完全匹配的书名。'
      if (query.taskHistory && rows.length > 1 && query.titles.length === 1) {
        page.choices = rows.map(row => ({ novelId: row.id }))
        page.facts.候选作品 = rows.map((row, i) => ({ 序号: i + 1, 作品: publicText(row.title), 创建时间: row.createdAt }))
        for (const row of rows) page.dependencies.push({ novelId: row.id, book: true })
      }
      if (!page.changed && !rows.length && query.books && query.titles.length === 1 && query.titles[0].length >= 2) {
        await books(db, owner, { page: 1, books: true, keyword: query.titles[0], titleOnly: true }, page)
      }
      return page
    }
    page.titleIds = query.titles.map(title => ids.get(title)!)
    if (query.titleIds && query.titleIds.some((id, i) => page.titleIds![i] !== id)) return { ...page, changed: true }
    for (const novelId of page.titleIds) page.dependencies.push({ book: true, novelId })
    if (page.titleIds.length === 1) page.novelId = page.titleIds[0]
    query = { ...query, novelId: page.novelId, titleIds: page.titleIds }
  }
  if (query.title) {
    const rows = await db.agentSession.findMany({
      where: sessionsWhere(owner, { ...query, session: query.taskHistory?.picked ? query.session : undefined, files: false, running: false }),
      select: { id: true, novelId: true, createdAt: true, novel: { select: { title: true } } }, take: query.taskHistory ? 12 : 6,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    if (query.session && (rows.length !== 1 || rows[0].id !== query.session)) return { ...page, changed: true }
    if (rows.length !== 1) {
      page.facts.会话查询 = rows.length ? { 同名会话所在作品: rows.map(r => publicText(r.novel.title)), 状态: '尚未选定' } : '没有找到对应的会话。'
      if (query.taskHistory && rows.length) {
        page.choices = rows.map(row => ({ novelId: row.novelId, session: row.id }))
        page.facts.候选会话 = rows.map((row, i) => ({ 序号: i + 1, 作品: publicText(row.novel.title), 创建时间: row.createdAt }))
      }
      for (const row of rows) page.dependencies.push({ sessionId: row.id, novelId: row.novelId })
      return page
    }
    const [row] = rows
    page.session = row.id
    page.novelId = row.novelId
    page.dependencies.push({ sessionId: row.id, novelId: row.novelId })
    query = { ...query, session: row.id, novelId: row.novelId }
  }
  if (query.taskHistory) {
    const { readTaskHistory } = await import('./task-history.js')
    await readTaskHistory(db, owner, query, page, rules)
    return page
  }
  if (query.chapters) await chapterSearch(db, owner, query, page)
  if (query.books) await books(db, owner, query, page)
  if (query.tasks) {
    const [count, rows] = await Promise.all([db.agentSession.count({ where: sessionsWhere(owner, query) }), readTasks(query)])
    const items = taskPage(page, query, count, rows)
    if (query.details || query.files) await taskDetails(db, owner, query, page, rows, items)
  }
  if (query.materials) await materials(db, owner, query, page)
  if (query.settings) {
    if (page.novelId) await settings(db, owner, query, page, page.novelId)
    else page.facts.作品设定 = '需要先选定作品。'
  }
  return page
}
