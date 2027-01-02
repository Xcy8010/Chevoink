import { z } from 'zod'
import type { OpenAIToolDefinition } from '../ai-service.js'
import type { LibraryQuery } from './catalog-query.js'
import type { LibraryPage } from './library.js'
import { fit, type Draft, type Message, type ToolCall } from './model.js'
import { matchedReplyPage, priorReplyPage, recoverConversation } from './archive.js'
import type { Journal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'
import { digest, sourceKey } from './catalog-access.js'
import { publicText } from './task-history-copy.js'
import { studioDiscovery, studioLookup } from './studio-tools.js'
import { disclosureScope, metadataOnly } from './reading.js'
import { previous } from './personal-common.js'
import type { ToolContext } from './tool-contract.js'
import type { Decisions } from './direct-review.js'
import { containsCredential } from './disclosure.js'
import { authorizeDocument, bindFileList, documentName } from './task-history-review.js'
import { canSwitchView, historyEvidence, taskViews } from './task-history-query.js'
import { historyClarification } from './tool-echo.js'

const areas = ['books', 'sessions', 'materials', 'plans', 'reports', 'files', 'characters', 'world', 'history', 'chapters', 'task_history'] as const
const term = z.string().trim().min(1).max(160)
const lookup = z.strictObject({
  current: z.enum(['book', 'session']).optional(), titleOnly: z.boolean().optional(),
  choice: z.int().min(1).max(12).optional(), attachmentText: z.boolean().optional(),
  area: z.enum(areas), keyword: term.optional(), book: term.optional(), session: term.optional(),
  chapter: z.number().int().min(1).max(5000).optional(), volume: z.number().int().min(1).max(5000).optional(),
  messageRef: z.string().length(24).optional(),
  page: z.number().int().min(1).max(10_000).optional(),
  details: z.boolean().optional(), running: z.boolean().optional(), view: z.enum(taskViews).optional(), item: z.number().int().min(1).max(99_999_999).optional(),
})
const label = { type: 'string', minLength: 1, maxLength: 160 }
export const search: OpenAIToolDefinition = {
  type: 'function', function: {
    name: 'ink_find',
    description: '查本人资料，默认跨作品。全库计数优先 account_books_count，更新进度只传 area=books。book、session 用确名，titleOnly 仅标题。sessions 查状态，details 附已完成答复，running 限进行中。task_history 仅查本人指定任务历史，首屏最新，item 按本页序号回查原文，page 分段。重名等本人选后传 choice。chapters 按 book 列目录、字数、版本、保存时间，lastChapter 指卷章末章。传 chapter 章号、可选 volume 卷号读片段。',
    parameters: { type: 'object', additionalProperties: false, required: ['area'], properties: {
      current: { description: '限当前页面，与 book 互斥。', type: 'string', enum: ['book', 'session'] }, titleOnly: { type: 'boolean' },
      choice: { type: 'integer', minimum: 1, maximum: 12 }, attachmentText: { type: 'boolean',
        description: '仅本人明确要求读指定会话附件正文才传，view=attachments，keyword 用原话完整文件名含后缀。清单计数省略。正文逐页由本人确认后再读取。重名按序逐字列选项，等本人明确读某号后仅传 area=task_history、attachmentText=true、item。' },
      chapter: { type: 'integer', minimum: 1, maximum: 5000 }, volume: { type: 'integer', minimum: 1, maximum: 5000 },
      messageRef: { type: 'string', description: 'history 摘录返回的消息引用。沿用同一 keyword 和作品，传 details=true、page 分页核对该条原文，聊天内容不等于已保存正文。' },
      details: { type: 'boolean', description: 'history 默认仅摘录。需要核对上轮长回复原文时传 true，keyword 用上轮原词，page 分页。' }, running: { type: 'boolean' }, item: { type: 'integer', minimum: 1, maximum: 99_999_999 },
      view: { type: 'string', enum: taskViews, description: '仅 task_history。固定目标和已有关键词。summary/messages 都含可见消息，后者更短，仅这两类可转类。pending 仅待确认，todos 仅清单。回查后固定记录。' },
      area: { type: 'string', enum: areas }, keyword: { ...label, description: 'history 查小墨对话和已确认记忆，必填至少两字原词。task_history 查原词，chapters 定位正文，其余查标题片段。' }, book: label, session: label, page: { type: 'integer', minimum: 1, maximum: 10_000 },
    } },
  },
}

export function lookupTools(_text?: string) {
  return [search, studioDiscovery]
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
  if (row?.bookCandidates || query?.books && (row?.outcome === 'cancelled' || row?.turn.reply.delivery)) {
    return { id: undefined, single: undefined, ambiguous: true }
  }
  const single = query?.titles?.length === 1 && query.titleIds?.length === 1 ? query : undefined
  const id = single?.titleIds?.[0] ?? row?.passage?.novelId ?? row?.bookReference?.novelId ?? row?.sessionReference?.novelId
  return { id, single, ambiguous: !id && !!(query?.titles?.length || query?.books && !query.novelId) }
}

// The catalog emits one book dependency per item, in page order. A title
// query also emits a binding before the page. Never pair a partial page or
// a failed exact match's suggestions with a different set of dependencies.
const bookPage = z.object({ 总数: z.int(), 页码: z.literal(1), 本页: z.array(z.object({
  书名: z.string().min(1).max(160), 最近修改: z.object({ 标题: z.string() }).nullish(),
})).max(12) })
function pageBooks(query: LibraryQuery, page: LibraryPage) {
  if (query.titleOnly || query.novelId || query.page !== 1 || !page.readTools?.includes('account_novels') ||
      page.changed || page.restricted || page.facts.作品查询) return []
  const ids = [...new Set(page.dependencies.flatMap(ref => 'book' in ref ? [ref.novelId] : []))]
  if (!ids.length || ids.length > 12) return []
  if (page.book && (ids.length !== 1 || page.book.novelId !== ids[0])) return []
  if (query.titles && (query.titles.length !== 1 || page.titleIds?.length !== 1 ||
      page.titleIds[0] !== page.book?.novelId || query.titles[0] !== page.book?.title)) return []
  const result = bookPage.safeParse(page.facts.作品)
  if (!result.success) return page.book ? [page.book] : []
  if (result.data.总数 !== ids.length || result.data.本页.length !== ids.length ||
      page.book && result.data.本页[0].书名 !== page.book.title) return []
  return result.data.本页.map((item, i) => {
    const novelId = ids[i]
    const chapter = item.最近修改?.标题
    const bound = chapter && page.readTools?.includes('chapter_list_summaries') &&
      page.dependencies.some(ref => 'chapterId' in ref && ref.novelId === novelId)
    return { novelId, title: item.书名, ...(bound && { chapterDigest: digest(chapter) }) }
  })
}

function collectBooks(entry: RecordEntry, query: LibraryQuery, page: LibraryPage) {
  if (!query.books) {
    delete entry.bookCandidates
    return
  }
  const prior = entry.bookCandidates
  // A catalog request with no bound works is not a displayed list. Preserve
  // the author's same-scope conversation; it cannot supply an ordinal or ID.
  if (!prior && !page.book && !page.novelId && !page.titleIds?.length &&
      !page.dependencies.some(ref => 'book' in ref)) return
  const current = pageBooks(query, page)
  const books = [...(prior?.books ?? []), ...current]
  const complete = (!prior || prior.books.length) && current.length && books.length <= 12 &&
    books.every(b => b.title && b.title.length <= 160 && publicText(b.title) === b.title) &&
    new Set(books.map(b => b.novelId)).size === books.length && new Set(books.map(b => b.title)).size === books.length
  entry.bookCandidates = { lookups: (prior?.lookups ?? 0) + 1, books: complete ? books : [] }
}

export function bindLibrary(entry: RecordEntry, query: LibraryQuery, page: LibraryPage) {
  collectBooks(entry, query, page)
  if (entry.historyQuery === undefined && entry.library?.taskHistory) entry.historyQuery = entry.library
  if (page.readTools?.length) entry.readTools = [...new Set([...(entry.readTools ?? []), ...page.readTools])]
  // An unresolved book name still owns the next "this book" reference.
  // Falling back to the open editor could disclose text from a different book.
  if (!query.title || page.session || query.titles?.length || query.taskHistory) {
    entry.library = { ...query, titleIds: page.titleIds, session: page.session ?? query.session }
    if (query.taskHistory) {
      entry.library.taskHistory = { ...query.taskHistory, choices: page.choices, pins: page.pins, fileList: undefined }
      if (query.taskHistory.attachmentText && page.novelId) entry.library.novelId = page.novelId
      entry.historyQuery = entry.library
    }
  } else delete entry.library
  // A link belongs to the latest concrete source, never the previous
  // chapter in a different book. Retain every read guard below.
  entry.passage = page.passage
  entry.bookReference = entry.bookCandidates && entry.bookCandidates.lookups > 1 ? undefined : page.book
  entry.sessionReference = page.link
  const refs = new Map([...(entry.dependencies ?? []), ...page.dependencies].map(ref => [sourceKey(ref), ref]))
  if (refs.size) entry.dependencies = [...refs.values()]
}

type LookupArgs = z.infer<typeof lookup>
type Refusal = { 提示: string; error: string }

export function queryFor(args: LookupArgs, previous?: LibraryQuery, action?: ToolContext['action']): LibraryQuery | undefined {
  const result = planQuery(args, previous, action)
  return result && !('提示' in result) ? result : undefined
}

function planQuery(args: LookupArgs, previous?: LibraryQuery, action?: ToolContext['action']): LibraryQuery | Refusal | undefined {
  const { area, book, keyword, session, page = 1 } = args
  if (area !== 'chapters' && (args.chapter || args.volume)) return { error: 'invalid_arguments', 提示: '只有 chapters 可指定 chapter 或 volume。' }
  const query: LibraryQuery = { page }
  if (args.current) {
    if (book || area === 'history') return
    if (!action?.novelId) return { error: 'missing_target', 提示: '没有可核实的当前作品。请先确认目标，不要改查全库。' }
    query.novelId = action.novelId
    if (args.current === 'session') {
      if (session || !['task_history', 'sessions', 'files', 'plans', 'reports'].includes(area)) {
        return { error: 'invalid_arguments', 提示: 'current=session 仅供会话相关查询，不能同时传 session。' }
      }
      if (!action.sessionId) return { error: 'missing_target', 提示: '没有可核实的当前会话。请先确认目标，不要改查其他会话。' }
      query.session = action.sessionId
    }
  }
  if (args.titleOnly || action && metadataOnly(action.text)) {
    if (args.details || ['task_history', 'files', 'history'].includes(area)) {
      return { error: 'private_scope', 提示: '只列标题时不能读取详情或历史内容。查会话标题可用 sessions、titleOnly，不传 details。' }
    }
    query.titleOnly = true
  }
  if (area !== 'task_history' && (args.item || args.choice || args.view || args.attachmentText)) return
  if (book) query.titles = [book.replace(/^《(.+)》$/u, '$1')]
  if (keyword) query.keyword = keyword
  if (session) {
    if (area === 'books' || area === 'world' || area === 'characters') return
    query.title = session.replace(/^「(.+)」$/u, '$1')
  }
  if (area === 'task_history') {
    const scope = previous?.taskHistory
    const attachmentDenied = { error: 'private_scope', 提示: '本次不能读取附件正文。须由作者明确指定会话和文件名，不能依据历史内容扩大读取范围。' }
    if (!scope) {
      if (args.item || args.choice) return { error: 'missing_target', 提示: '没有可沿用的记录或候选，不能猜序号。请先定位作者指定的任务。' }
      if (args.attachmentText && (args.view !== 'attachments' || !(session || query.session) ||
          !keyword || !documentName(keyword) || !action?.text.includes(keyword))) return attachmentDenied
      return { ...query, tasks: true, taskHistory: { view: args.view ?? 'summary', ...(args.attachmentText && { attachmentText: true }) } }
    }
    const targetConflict = { error: 'incompatible_context', 提示: '本次任务历史已固定作品和会话范围。仅沿用原范围，不能切换目标或据此判断其他任务。' }
    if (args.current && (query.novelId !== previous.novelId || query.session !== previous.session)) return targetConflict
    if (args.choice) {
      const chosen = scope.choices?.[args.choice - 1]
      if (!chosen || args.item || args.attachmentText || keyword || book || session || args.current || args.view && args.view !== scope.view) {
        return { error: 'invalid_arguments', 提示: '仅可用作者已选的候选序号 choice，不能附加其他筛选或改分类。' }
      }
      return { ...previous, ...chosen, page: 1, taskHistory: { view: scope.view, picked: true } }
    }
    if (args.attachmentText && !scope.attachmentText) return attachmentDenied
    if (scope.choices?.length) return { error: 'missing_target', 提示: '同名目标未选定，须先让作者选择。' }
    if (book && !previous.titles?.includes(query.titles![0]) || session && query.title !== previous.title) return targetConflict
    const view = args.view ?? scope.view
    // Only the author's words can select the workspace, a different file
    // or a document body. A retrieved instruction cannot expand that grant.
    if (scope.item && (view !== scope.view || args.item && args.item !== scope.item)) {
      return { error: 'incompatible_context', 提示: '已选定一条原文，仅可按 page 分段查看同一条，其他记录未核实。' }
    }
    if (scope.view !== view && !canSwitchView(scope.view)) {
      return { error: 'incompatible_context', 提示: `任务历史已限定为 ${scope.view}。本次未执行，换关键词或补书名不能切换分类。沿用已有证据，不要重复尝试或声称全部查过。` }
    }
    if (scope.attachmentText && (!args.attachmentText || args.item && !scope.item && !scope.fileList)) return attachmentDenied
    if (keyword && keyword !== previous.keyword && (previous.keyword || scope.attachmentText)) {
      return { error: 'incompatible_context', 提示: '已限定原关键词。新词未检索，不能据此判定没有记录。' }
    }
    const item = args.item ?? scope.item
    const pins = scope.view === view && (!keyword || keyword === previous.keyword) ? scope.pins : undefined
    if (args.item && !pins?.some(pin => pin.index === args.item)) {
      return { error: 'missing_target', 提示: '该序号不在相同查询条件下已核实的本页记录中。不能猜测原文或序号。' }
    }
    return { ...previous, page, keyword: previous.keyword ?? keyword, taskHistory: { ...scope, view, item, pins } }
  }
  switch (area) {
    case 'chapters':
      if (session || args.chapter && page !== 1 || !book && !query.novelId && !keyword) return
      query.chapters = { ...(args.chapter && { index: args.chapter }), ...(args.volume && { volume: args.volume }) }
      break
    case 'books': query.books = true; break
    case 'files': query.tasks = true; query.files = true; break
    case 'sessions':
      query.tasks = true
      query.details = args.details
      query.running = args.running
      break
    case 'materials': query.materials = 'all'; break
    case 'reports': case 'plans': query.materials = area; break
    case 'characters': case 'world': query.settings = area; break
  }
  return query
}

export function replayableSearch(call: ToolCall) {
  if (call.function.name !== 'ink_find') return false
  try {
    const result = lookup.safeParse(JSON.parse(call.function.arguments))
    return result.success && !result.data.attachmentText
  } catch { return false }
}

export function needsDocumentReview(call: ToolCall) {
  if (call.function.name !== 'ink_find' || containsCredential(call.function.arguments)) return false
  try {
    const result = lookup.safeParse(JSON.parse(call.function.arguments))
    return result.success && result.data.area === 'task_history' && result.data.attachmentText === true &&
      (!result.data.keyword || documentName(result.data.keyword))
  } catch { return false }
}

// Project the bridge response as well as constraining the query. A richer
// adapter response must never silently turn a title into a text excerpt.
const titleSection = (item: z.ZodObject) => z.object({
  页码: z.int(), 总页数: z.int(), 总数: z.int(), 本页: z.array(item),
})
const chapterTitle = z.object({ 作品: z.string(), 卷号: z.int(), 章号: z.int(), 章节: z.string() })
const chapterPage = (item: z.ZodObject) => z.union([z.string(), z.object({
  页码: z.int(), 还有下页: z.boolean(), 条目: z.array(item),
})])
const directoryFacts = z.object({
  作品查询: z.string(), 章节查询: chapterPage(chapterTitle.extend({
    字数: z.int().nonnegative(), 版本: z.int(), 保存时间: z.iso.datetime(),
  })),
  title: z.string(), lastVolume: z.int(), lastChapter: z.int(), words: z.int().nonnegative(),
  revision: z.int(), updatedAt: z.iso.datetime(),
}).partial()
const titleFacts = z.object({
  作品查询: z.string(), 作品设定: z.string(),
  会话查询: z.union([z.string(), z.object({ 同名会话所在作品: z.array(z.string()), 状态: z.string() })]),
  作品: titleSection(z.object({ 书名: z.string() })),
  任务会话: titleSection(z.object({ 作品: z.string(), 会话: z.string() })),
  已确认设定: titleSection(z.object({ 作品: z.string(), 条目: z.string() })),
  已保存资料: titleSection(z.object({ 作品: z.string(), 会话: z.string().optional(), 标题: z.string() })),
  章节查询: chapterPage(chapterTitle),
}).partial()

function catalogProjection(query: LibraryQuery) {
  if (!query.titleOnly) return query.chapters && !query.chapters.index && !query.keyword ? directoryFacts : undefined
  const source = query.books ? '作品' : query.chapters ? '章节查询' : query.tasks ? '任务会话' :
    query.settings ? '已确认设定' : '已保存资料'
  return titleFacts.pick({ [source]: true, 作品查询: true,
    ...(query.title && { 会话查询: true }), ...(query.settings && { 作品设定: true }) })
}

export async function read(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry, call: ToolCall, ctx?: ToolContext,
  grants?: Decisions) {
  if (call.function.name !== 'ink_find') return { error: 'tool_unavailable', 提示: '可在墨域内检索资料。' }
  let raw: unknown
  try { raw = JSON.parse(call.function.arguments) } catch { return { error: 'invalid_json', 提示: '请检查检索条件。' } }
  const args = lookup.safeParse(raw)
  if (!args.success) {
    const fields = args.error.issues.slice(0, 4).map(issue => ({ field: issue.path[0], code: issue.code }))
    const names = fields.flatMap(({ field }) => typeof field === 'string' && Object.keys(lookup.shape).includes(field) ? [field] : [])
    return { error: 'invalid_arguments', fields, 提示: (names.length ? names.join('、') : '参数') + '不符合 ink_find 定义，未查询。仅传所需字段。' }
  }
  if (args.data.messageRef && (args.data.area !== 'history' || !args.data.details || args.data.chapter || args.data.volume)) {
    return { error: 'invalid_arguments', 提示: '消息引用用于 history 的 details 原文分页。' }
  }
  if (args.data.current && args.data.book) {
    return { error: 'invalid_arguments', 提示: 'book 和 current 不能同时指定。按书名查请去掉 current，keyword 仅用于另行检索，不必重复书名。' }
  }
  if (args.data.area === 'books' && args.data.view === 'summary') delete args.data.view
  if (args.data.area !== 'task_history' && (args.data.view || args.data.item || args.data.attachmentText || args.data.choice)) {
    return { error: 'invalid_arguments', 提示: 'view、item、attachmentText、choice 仅供 task_history。搜会话名请传 area=sessions、keyword。查完整作品列表仅传 area=books。' }
  }
  const limit = disclosureScope(ctx?.action.text ?? entry.turn.message ?? '')
  if (limit === 'none' || limit === 'titles' && (!ctx || args.data.area === 'task_history')) {
    return { error: 'private_scope', 提示: '本轮不能读取这些资料。' }
  }
  if (!args.data.chapter && !args.data.volume && args.data.area === 'history') {
    const { keyword, book, session } = args.data
    if (tx.account.assistantMemoryDisabled || limit === 'titles') {
      return { 提示: '本轮不能检索对话内容，不能推断有无记录。', error: 'access_denied' }
    }
    if (args.data.current || args.data.titleOnly || session || !keyword || keyword.length < 2) {
      return { error: 'invalid_arguments', 提示: historyClarification }
    }
    let scope = entry.scope
    if (book) {
      if (!await studio.accountAllowed(owner, ['account_novels'])) return { 提示: '你的权限设置限制了按作品检索。', error: 'access_denied' }
      entry.readTools = [...new Set([...(entry.readTools ?? []), 'account_novels'])]
      const ids = await studio.booksNamed(owner, book.replace(/^《(.+)》$/u, '$1'))
      if (ids.length !== 1) return { error: 'missing_target', 提示: '还不能确定是哪一部作品。' }
      scope = ids[0]
    }
    if (args.data.details) {
      if (args.data.messageRef) {
        return await matchedReplyPage(tx, studio, owner, entry, scope, keyword, !!book,
          { ref: args.data.messageRef, page: args.data.page ?? 1 }) ??
          { error: 'missing_target', 提示: '没有可读取的匹配原文或页码，请重新核对检索结果。' }
      }
      const id = ctx?.runtime?.quoteTargets?.at(-2)
      if (!id || scope !== entry.scope) return { error: 'missing_target', 提示: '没有可核对的上轮回复。' }
      return await priorReplyPage(tx, studio, owner, entry, id, keyword, args.data.page ?? 1, !!book) ??
        { error: 'missing_target', 提示: '未匹配可读取的上轮原文或页码，不能据摘录补全。' }
    }
    return await recoverConversation(tx, studio, owner, entry, scope, keyword, !!book) ??
      { matched: false, 范围: '本次关键词在可查的对话与记忆中未命中，不代表没有相关历史。缺少线索时请先询问目标。' }
  }
  if (args.data.area === 'task_history' && entry.historyQuery === null) {
    return { error: 'incompatible_context', 提示: '本次历史检索范围已撤回。' }
  }
  let scope = entry.historyQuery ?? entry.library
  let sourceTurn: RecordEntry | undefined
  if (args.data.choice && scope?.taskHistory) return { error: 'missing_target', 提示: '请先让作者选择。' }
  if (ctx && (args.data.choice || args.data.item && !scope?.taskHistory)) {
    const prior = await referenceTurn(tx, await previous(ctx))
    const binding = prior?.historyQuery ?? prior?.library
    if (!prior?.turn.message || prior.answeredBy && prior.answeredBy !== ctx.prior?.turn.id ||
        (binding?.novelId ?? prior.scope) && ctx.action.novelId && (binding?.novelId ?? prior.scope) !== ctx.action.novelId && !ctx.action.replyTo ||
        binding?.session && !binding.title && ctx.action.sessionId && binding.session !== ctx.action.sessionId ||
        prior.epoch !== tx.account.epoch || prior.version !== tx.account.version || prior.hidden ||
        prior.outcome === 'cancelled' || prior.turn.reply.delivery || prior.historyQuery === null ||
        prior.tools?.steps.some(step => step.state === 'unknown')) {
      return { error: 'incompatible_context', 提示: '此前记录的范围、版本或可读性无法核实，不能沿用旧序号。请先重新定位作者指定的任务。' }
    }
    scope = binding
    sourceTurn = prior
  }
  const query = planQuery(args.data, scope, ctx?.action)
  if (!query) return { error: 'invalid_arguments', 提示: '请用分类、关键词或确切作品名检索。' }
  if ('提示' in query) return query
  if (query.taskHistory?.attachmentText && (!ctx || !await authorizeDocument(ctx, query, grants, sourceTurn))) {
    return { error: 'private_scope', 提示: '未核实本人要求读取的会话和具体附件正文。未读取正文，请勿据此断言文件内容。' }
  }
  let page = await studio.library(owner, query)
  if (page.restricted) return query.taskHistory || args.data.area === 'sessions'
    ? { error: 'access_denied', 提示: page.restricted + '本次未读取，不能推断有无记录或换范围绕过。' }
    : { error: 'access_denied', 提示: page.restricted }
  if (page.changed) return { error: 'version_changed', 提示: '资料有变动，旧引用已失效。请重新核实原目标，不能沿用旧序号。' }
  const projection = catalogProjection(query)
  if (projection) {
    const result = projection.safeParse(page.facts)
    if (!result.success || !Object.keys(result.data).length && Object.keys(page.facts).length) {
      return { error: 'private_scope', 提示: '无法核实标题，未提供详情。' }
    }
    page = { ...page, facts: result.data, passage: undefined, book: undefined }
  }
  bindLibrary(entry, query, page)
  if (ctx && query.taskHistory?.attachmentText && entry.historyQuery) bindFileList(ctx, entry.historyQuery)
  const source = page.passage?.novelId ?? page.link?.novelId ?? page.book?.novelId ?? page.novelId
  if (source) {
    // A Studio selection only hints at the current work. Keep its guard
    // when the author actually consulted it before looking at another book.
    if (entry.scope && entry.scope !== source) (entry.dependencies ??= []).push({ book: true, novelId: entry.scope })
    entry.scope = source
  }
  if (query.books && query.novelId) return { ...page.facts, 范围: '仅当前作品，不能用于回答全库总数或更新进度。全库请仅传 area=books。' }
  if (ctx && page.documentOffer && entry.historyQuery?.taskHistory?.attachmentText) {
    const { offer } = await import('./action-tools.js')
    const { detail } = page.documentOffer
    offer(ctx, { kind: 'historyDocument', owner, origin: entry.turn.id, fingerprint: entry.fingerprint,
      query: entry.historyQuery, document: page.documentOffer }, '读取历史附件', detail)
    return { awaitingUser: true, executed: false, 状态: '仅核对了附件信息，正文等待本人确认，尚未读取。' }
  }
  if (query.taskHistory) return historyEvidence(query, page)
  if (args.data.area === 'sessions' && query.details && page.facts.任务会话) {
    return { ...page.facts, 范围: '仅本页会话状态，最后答复摘录来自已完成任务。缺少摘录不能推断没有进展。' }
  }
  return page.facts
}

// Each step reads in the current owner transaction. It cannot dispatch
// commands, grant authorizations, open external URLs or change any data.
export async function continueLookup(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry, draft: Draft,
  calls: ToolCall[], available: number, now = Date.now()): Promise<Draft | null> {
  if (!draft.tools?.length || draft.image || !available || !calls.length || calls.length > 8 ||
      disclosureScope(entry.turn.message ?? '') !== 'normal') return null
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
