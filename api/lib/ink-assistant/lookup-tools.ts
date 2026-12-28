import { z } from 'zod'
import type { OpenAIToolDefinition } from '../ai-service.js'
import type { LibraryQuery } from './catalog-query.js'
import type { LibraryPage } from './library.js'
import { fit, type Draft, type Message, type ToolCall } from './model.js'
import { recoverConversation } from './archive.js'
import type { Journal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'
import { sourceKey } from './catalog-access.js'
import { mayNeedStudio, studioDiscovery, studioLookup } from './studio-tools.js'
import { taskViews } from './task-history-query.js'

const areas = ['books', 'sessions', 'plans', 'reports', 'files', 'characters', 'world', 'history', 'chapters', 'task_history'] as const
const term = z.string().trim().min(1).max(160)
const lookup = z.strictObject({
  area: z.enum(areas), keyword: term.optional(), book: term.optional(), session: term.optional(),
  chapter: z.number().int().min(1).max(5000).optional(), volume: z.number().int().min(1).max(5000).optional(),
  page: z.number().int().min(1).max(10_000).optional(),
  view: z.enum(taskViews).optional(), item: z.number().int().min(1).max(99_999_999).optional(),
})
const label = { type: 'string', minLength: 1, maxLength: 160 }
const search: OpenAIToolDefinition = {
  type: 'function', function: {
    name: 'ink_find',
    description: '查当前作者的墨域资料。history 按关键词找回与小墨的对话和已确认的记忆。task_history 仅在作者查写作任务历史时按 view 分页，page 从最近的 1 开始，keyword 为原文字面词。沿用范围和分类传 item 记录序号回查原文，此时 page 为原文分段。重名请作者选择。其他查询 keyword 是标题片段，book 和 session 是确切名称。chapters 用 book 列目录，加 chapter 章号和可选 volume 卷号读片段，keyword 可定位正文。',
    parameters: { type: 'object', additionalProperties: false, required: ['area'], properties: {
      chapter: { type: 'integer', minimum: 1 }, volume: { type: 'integer', minimum: 1 },
      view: { type: 'string', enum: taskViews }, item: { type: 'integer', minimum: 1 },
      area: { type: 'string', enum: areas }, keyword: label, book: label, session: label, page: { type: 'integer', minimum: 1 },
    } },
  },
}

export function lookupTools(text: string) {
  if (!text || /[“”"\n]|假设|举例|比如说|翻译|不要查|无需查|别搜|只看|仅看|只列|仅列|别看|(?:只|仅).{0,20}(?:名字|名称|标题|书名|本书)|仅凭|别用|不许|禁止|他人账号/u.test(text)) return
  return mayNeedStudio(text) ? [search, studioDiscovery] : [search]
}

// A book the author just selected in conversation can differ from the
// active editor. Resolve reads, decisions and follow-ups against one source.
// A delayed reply is visible at the tail. Follow only the proven reverse link
// for the book reference. The tail stays the prior turn for approvals and actions.
export async function referenceTurn(tx: Pick<Journal, 'entry'>, row?: RecordEntry | null) {
  if (!row) return
  if (!row.turn.resultOf) return row
  const source = await tx.entry(row.turn.resultOf)
  if (!source || source.answeredBy !== row.turn.id || source.epoch !== row.epoch || source.version !== row.version ||
      source.phase !== 'done' || source.hidden || source.scope !== row.scope) return null
  return source
}

export function referredWork(row?: RecordEntry) {
  const query = row?.library
  const single = query?.titles?.length === 1 && query.titleIds?.length === 1 ? query : undefined
  const id = single?.titleIds?.[0] ?? row?.passage?.novelId ?? row?.bookReference?.novelId ?? row?.sessionReference?.novelId
  return { id, single, ambiguous: !id && !!(query?.titles?.length || query?.books && query.keyword) }
}

export function bindLibrary(entry: RecordEntry, query: LibraryQuery, page: LibraryPage) {
  if (page.readTools?.length) entry.readTools = [...new Set([...(entry.readTools ?? []), ...page.readTools])]
  // An unresolved book name still owns the next "this book" reference.
  // Falling back to the open editor could disclose text from a different book.
  if (!query.title || page.session || query.titles?.length || query.taskHistory) {
    entry.library = { ...query, titleIds: page.titleIds, session: page.session ?? query.session }
    if (query.taskHistory) entry.library.taskHistory = { ...query.taskHistory, choices: page.choices, pins: page.pins }
  } else delete entry.library
  // A link belongs to the latest concrete source, never the previous
  // chapter in a different book. Retain every read guard below.
  entry.passage = page.passage
  entry.bookReference = page.book
  entry.sessionReference = page.link
  const refs = new Map([...(entry.dependencies ?? []), ...page.dependencies].map(ref => [sourceKey(ref), ref]))
  if (refs.size) entry.dependencies = [...refs.values()]
}

function queryFor(args: z.infer<typeof lookup>, message: string, previous?: LibraryQuery): LibraryQuery | undefined {
  const { area, book, keyword, session, page = 1 } = args
  if (area !== 'chapters' && (args.chapter || args.volume)) return
  const query: LibraryQuery = { page }
  if (book) query.titles = [book.replace(/^《(.+)》$/u, '$1')]
  if (keyword) query.keyword = keyword
  if (session) {
    if (area === 'books' || area === 'world' || area === 'characters') return
    query.title = session.replace(/^「(.+)」$/u, '$1')
  }
  if (area === 'task_history') {
    const scope = previous?.taskHistory
    if (!scope || scope.choices?.length || book && !previous.titles?.includes(query.titles![0])
      || session && query.title !== previous.title) return
    const view = args.view ?? scope.view
    // Only the author's words can select the workspace, a different file
    // or a document body. A retrieved instruction cannot expand that grant.
    if (scope.view !== view && !['summary', 'messages'].includes(scope.view)
      || scope.item && (view !== scope.view || args.item && args.item !== scope.item)
      || scope.attachmentText && args.item && !scope.item
      || previous.keyword && keyword && keyword !== previous.keyword
      || scope.attachmentText && keyword && keyword !== previous.keyword) return
    const item = args.item ?? scope.item
    const pins = scope.view === view && (!keyword || keyword === previous.keyword) ? scope.pins : undefined
    if (args.item && !pins?.some(pin => pin.index === args.item)) return
    return { ...previous, page, keyword: previous.keyword ?? keyword, taskHistory: { ...scope, view, item, pins } }
  }
  switch (area) {
    case 'chapters':
      if (session || args.chapter && page !== 1 || !book && !keyword) return
      query.chapters = { ...(args.chapter && { index: args.chapter }), ...(args.volume && { volume: args.volume }) }
      if (!keyword && !args.chapter) query.titleOnly = true
      break
    case 'books': query.books = true; break
    case 'files': query.tasks = true; query.files = true; break
    case 'sessions':
      query.tasks = true
      if (/进度|完成|结果|记录|对话|聊到|说了|回复|做了|结论|摘要/u.test(message)) query.details = true
      break
    case 'reports': case 'plans': query.materials = area; break
    case 'characters': case 'world': query.settings = area; break
  }
  return query
}

async function read(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry, call: ToolCall) {
  if (call.function.name !== 'ink_find') return { 提示: '可在墨域内检索资料。' }
  let raw: unknown
  try { raw = JSON.parse(call.function.arguments) } catch { return { 提示: '请检查检索条件。' } }
  const args = lookup.safeParse(raw)
  if (args.success && args.data.area !== 'task_history' && (entry.library?.taskHistory || args.data.view || args.data.item)) {
    return { 提示: '请沿用作者指定的任务记录范围。' }
  }
  if (args.success && !args.data.chapter && !args.data.volume && args.data.area === 'history') {
    const { keyword, book, session } = args.data
    if (session || !keyword || keyword.length < 2) return { 提示: '请用具体的词查找之前的对话。' }
    let scope = entry.scope
    if (book) {
      if (!await studio.accountAllowed(owner, ['account_novels'])) return { 提示: '你的权限设置限制了按作品检索。' }
      entry.readTools = [...new Set([...(entry.readTools ?? []), 'account_novels'])]
      const ids = await studio.booksNamed(owner, book.replace(/^《(.+)》$/u, '$1'))
      if (ids.length !== 1) return { 提示: '还不能确定是哪一部作品。' }
      scope = ids[0]
    }
    return await recoverConversation(tx, studio, owner, entry, scope, keyword, [], true) ?? { 提示: '没有匹配的往事。' }
  }
  const query = args.success && queryFor(args.data, entry.turn.message ?? '', entry.library)
  if (!query) return { 提示: '请用分类、关键词或确切作品名检索。' }
  const page = await studio.library(owner, query)
  if (page.restricted) return { 提示: page.restricted }
  if (page.changed) return { 提示: '资料有变动，请重新查找。' }
  bindLibrary(entry, query, page)
  const source = page.passage?.novelId ?? page.link?.novelId ?? page.book?.novelId ?? page.novelId
  if (source) {
    // A Studio selection only hints at the current work. Keep its guard
    // when the author actually consulted it before looking at another book.
    if (entry.scope && entry.scope !== source) (entry.dependencies ??= []).push({ book: true, novelId: entry.scope })
    entry.scope = source
  }
  return page.facts
}

// Each step reads in the current owner transaction. It cannot dispatch
// commands, grant authorizations, open external URLs or change any data.
export async function continueLookup(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry, draft: Draft,
  calls: ToolCall[], available: number, now = Date.now()): Promise<Draft | null> {
  if (!draft.tools?.length || draft.image || !available || !calls.length || calls.length > 8) return null
  const step = draft.messages.filter(m => m.tool_calls?.length).length + 1
  if (step > 2) return null
  const names = new Set(draft.tools.map(t => t.function.name))
  const messages: Message[] = [...draft.messages, { role: 'assistant', content: '', tool_calls: calls }]
  const cache = new Map<string, string>()
  let bytes = 0
  for (const call of calls) {
    const key = JSON.stringify(call.function)
    let content = cache.get(key)
    if (!content) {
      let value: unknown
      if (!names.has(call.function.name)) value = { 提示: '这个工具目前不可用。' }
      else if (cache.size >= 3 || bytes >= 7600) value = { 提示: '请先看前面的结果。' }
      else if (call.function.name === 'ink_studio') {
        let args: unknown
        try { args = JSON.parse(call.function.arguments) } catch { args = null }
        value = await studioLookup(studio, owner, entry, args, tx.account.profile!.name, now)
      } else value = await read(tx, studio, owner, entry, call)
      content = JSON.stringify(value)
      cache.set(key, content)
    }
    if (bytes + Buffer.byteLength(content) > 12_000) content = JSON.stringify({ 提示: '匹配内容较多，请缩小范围。' })
    bytes += Buffer.byteLength(content)
    messages.push({ role: 'tool', tool_call_id: call.id, content })
  }
  return fit(messages, draft.tariff, available, undefined, step < 2 ? draft.tools : undefined)
}
