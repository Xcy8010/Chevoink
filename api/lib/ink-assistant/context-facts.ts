import { contextRevision, currentContextRevision, recallable, recoverableWritingTurn } from './archive.js'
import { interruptedChat } from './memory-context.js'
import { reservations } from './allowance.js'
import { digest, sourceKey } from './catalog-access.js'
import { recordReadTools } from './read-policy.js'
import { deviceUndo } from './device-tools.js'
import { visibleContext } from './history.js'
import { publicText } from './task-history-copy.js'
import type { Account, ControlAccount, ControlJournal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'
import type { ChatInput } from './tool-contract.js'
import { disclosureScope } from './reading.js'
import { ianaZone, pendingClock } from './schedule-clock.js'

// Normalize once before any scope, memory, retry or tool binding. The
// launcher (including the pet) says nothing about the active surface.
export function chatSurface(input: ChatInput): ChatInput {
  const env = input.situation
  if (!env) return input
  const full = env.mode === 'full' || env.page === 'assistant'
  // A clean legacy assistant page has no mode field. Preserve its exact
  // fact shape for a verified unsent retry while stripping stale bindings.
  const situation: NonNullable<ChatInput['situation']> = full
    ? { ...(env.mode && { mode: 'full' as const }), page: 'assistant', entry: env.entry } : { ...env }
  const action = { ...input, situation }
  if (situation.page !== 'settings') delete situation.setting
  if (situation.page !== 'studio' && situation.page !== 'editor') delete action.novelId
  if (!action.novelId) {
    delete action.sessionId
    delete situation.recent
  } else if (situation.mode === 'window' && situation.recent &&
      (situation.recent.novelId !== action.novelId || situation.recent.sessionId && situation.recent.sessionId !== action.sessionId)) {
    delete situation.recent
  }
  if (!action.novelId || situation.page !== 'editor') delete situation.chapter
  return action
}

// No identifiers, selected text, document contents, private records, or
// device state in surface hints. All marked targets require a fresh read.
export function recentObject(action: ChatInput, at: number) {
  const recent = chatSurface(action).situation?.recent
  return recent && recent.at <= at && at - recent.at <= 1800000 ? recent : undefined
}

type Book = NonNullable<RecordEntry['bookCandidates']>['books'][number]
type DiscussionHint = { 时间: string } & ({ 作品名: string; 建书回执?: true; 指代?: string } | { 上轮答复顺序: string[]; 指代: string })
const candidateOnly = '仅作待核候选，不授权操作。当次明确指定优先；未指定时结合原话核实，不能因页面打开了其他作品就换书。'

async function sameDiscussionBooks(studio: StudioBridge, owner: string, books: Book[]) {
  if (studio.booksWithTitles) {
    const rows = await studio.booksWithTitles(owner, books.map(book => book.title))
    if (rows.length !== books.length) return false
    // Database order has no bearing on display order. A duplicate title
    // can mask a missing work even when the row count happens to match.
    const ids = new Map(rows.map(row => [row.title, row.id]))
    return ids.size === books.length && books.every(book => ids.get(book.title) === book.novelId)
  }
  for (const book of books) {
    const ids = await studio.booksNamed(owner, book.title)
    if (ids.length !== 1 || ids[0] !== book.novelId) return false
  }
  return true
}

// Accept explicit title delimiters or entire standalone list items only.
// A substring in prose, a file path or a hidden link is not a displayed work.
function displayedTitles(text: string, books: Book[]) {
  if (/[\p{Cf}`<>[\]\\]|~~~|:\/\/|www\.|》\.[\p{L}\d]|(?:^|\n)(?: {4}|\t)/iu.test(text)) return []
  const titles: string[] = []
  const bracketed = text.includes('《') || text.includes('》')
  let numbered = 0
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const marker = /^(?:(\d+)[.．、)）]|[-•]|\*\s)\s*/u.exec(line)
    if (marker?.[1] && Number(marker[1]) !== ++numbered) return []
    const item = line.slice(marker?.[0].length ?? 0).trim()
    if (bracketed) {
      const names = [...item.matchAll(/《([^《》]+)》/gu)]
      if (item.split('《').length !== names.length + 1 ||
          item.split('》').length !== names.length + 1 || /(?:^|\s)\d+[.．、)）]/u.test(item)) return []
      // A book heading can be followed by its latest chapter. Only consume
      // the second title as a detail if the same bound catalog row proves it.
      if (names.length === 2 && /^(?:\*\*)?《/u.test(item)) {
        const work = books.find(b => b.title === names[0][1])
        if (work?.chapterDigest === digest(names[1][1]) && !books.some(b => b.title === names[1][1])) names.pop()
      }
      if (marker && names.length !== 1) return []
      titles.push(...names.map(m => m[1]))
    } else {
      if (!marker && !titles.length && /[：:]$/u.test(item)) continue
      for (const part of item.split(/[、，,]/u)) titles.push(part.trim().replace(/^\*\*(.+)\*\*$/u, '$1'))
    }
  }
  return numbered && numbered !== titles.length ? [] : titles
}

// A list is an observation about the visible reply, never a selection.
// All displayed titles must correspond to distinct, complete lookups.
function displayedBooks(row: RecordEntry, books: Book[]) {
  const titles = displayedTitles(row.turn.reply.text, books)
  if (titles.length !== books.length || new Set(titles).size !== titles.length) return []
  const result: Book[] = []
  for (const title of titles) {
    const book = books.find(b => b.title === title)
    if (!book || !title || publicText(title) !== title ||
        book.chapterDigest && (!row.readTools?.includes('chapter_list_summaries') ||
          !row.dependencies?.some(ref => 'chapterId' in ref && ref.novelId === book.novelId)) ||
        !row.dependencies?.some(ref => 'book' in ref && ref.novelId === book.novelId)) return []
    result.push(book)
  }
  return result
}

export function finishBookCandidates(row: RecordEntry) {
  const list = row.bookCandidates
  if (!list) return
  // An exact, dependency-bound title can identify one work even if the
  // projection did not include a public book card. It is not list evidence.
  const query = row.library
  const exact = query?.titles?.length === 1 && query.titleIds?.length === 1 &&
    query.titleIds[0] === row.scope && row.dependencies?.some(ref => 'book' in ref && ref.novelId === row.scope)
  if (list.lookups === 1 && (row.bookReference || list.books.length === 1 || exact)) {
    delete row.bookCandidates
    return
  }
  // Keep an empty marker for an ambiguous list. Its raw conversation must
  // not re-enter ordinary history just because the last result is open.
  list.books = row.context && !row.noArchive && !row.turn.reply.delivery && !row.turn.reply.component
    ? displayedBooks(row, list.books) : []
}

// A verified creation or exact single-work receipt may span midnight.
// Never refresh its clock on follow-up, or disclose its conversation or IDs.
export async function recentDiscussion(account: ControlAccount, studio: StudioBridge, owner: string,
  row: RecordEntry | null | undefined, at: number, scope?: string, updates?: DiscussionBinding['updates']) {
  const saved = row?.proseReceipt
  const book = saved ?? row?.bookReference
  const interrupted = row && (saved || row.createdBook) && interruptedChat(row)
  const query = row?.library
  if (!row ||
      row.phase !== 'done' || !interrupted && (!row.context || row.turn.reply.delivery) || row.answeredBy || row.turn.resultOf ||
      row.outcome === 'cancelled' || row.version !== account.version ||
      !(row.createdBook || saved ? currentContextRevision : recallable)(account, row, row.scope)) return
  const lookups = row.tools?.steps.filter(step => step.name === 'ink_find')
  const time = Date.parse(row.turn.at)
  const list = row.bookCandidates
  const exact = !list && !!book?.title && query?.titles?.length === 1 && query.titles[0] === book.title &&
    query.titleIds?.length === 1 && query.titleIds[0] === book.novelId &&
    row.dependencies?.some(ref => 'book' in ref && ref.novelId === book.novelId)
  if (!Number.isFinite(time) || time > at || at - time > (saved || row.createdBook || exact ? 86400000 : 1800000)) return
  let books: Book[]
  let hint: DiscussionHint
  const 时间 = new Date(time).toISOString()
  if (saved) {
    // A private studio write can still provide a verified destination,
    // never the original author message, assistant text or manuscript.
    if (row.privateReceipt || row.communityPrivate || row.bookCandidates ||
        (row.tools?.private || row.noArchive) && (row.contextRefs || row.turn.image || row.turn.attachmentNames ||
          row.tools?.steps.some(step => !['ink_tools', 'novel_blank_create', 'assistant_message_send', 'ink_find',
            'prose_read', 'prose_save', 'setting_read', 'setting_save', 'plan_read', 'plan_save'].includes(step.name))) ||
        row.contentSaved?.novelId !== saved.novelId || row.contentSaved.chapterId !== saved.chapterId ||
        publicText(saved.title) !== saved.title || row.bookReference && row.bookReference.novelId !== saved.novelId ||
        !row.dependencies?.some(ref => 'chapterId' in ref && ref.novelId === saved.novelId &&
          ref.chapterId === saved.chapterId && ref.savedAt === saved.savedAt) ||
        !await studio.accountAllowed(owner, ['account_novels', 'chapter_read'])) return
    books = [saved]
    hint = { 作品名: saved.title, 时间, 指代: candidateOnly + '第' + saved.orderIndex + '章已写入版本' + saved.revision +
      '，继续前核对最新正文和作者修订。' }
  } else if (row.createdBook) {
    if (row.privateReceipt || row.communityPrivate || row.bookCandidates ||
        row.tools?.steps.some(step => step.state === 'unknown' || step.state === 'pending' ||
          !['ink_tools', 'novel_blank_create', 'assistant_message_send', 'ink_find', 'prose_read', 'prose_save'].includes(step.name) ||
          step.name === 'novel_blank_create' && step.state !== 'ok') ||
        !book?.title || row.scope !== book.novelId || publicText(book.title) !== book.title ||
        !interrupted && !row.turn.reply.links?.some(link => link.kind === 'book' && link.novelId === book.novelId && link.title === book.title) ||
        !await studio.accountAllowed(owner, ['account_novels'])) return
    books = [book]
    hint = { 作品名: book.title, 时间, 建书回执: true, 指代: candidateOnly + '完善此书先读原书补缺，保留有效资料，不另建或默认写章。' }
  } else if (!query?.books || query.titleOnly || query.novelId || !row.readTools?.includes('account_novels') ||
      !lookups?.length || lookups.some(step => step.state !== 'ok')) return
  else if (list) {
    if (book || list.lookups !== lookups.length || list.books.length < 2 || list.books.length > 12 ||
        row.turn.reply.component || row.tools?.steps.some(step => step.state !== 'ok' || step.source !== 'model') ||
        new Set(list.books.map(b => b.novelId)).size !== list.books.length) return
    books = displayedBooks(row, list.books)
    if (books.length !== list.books.length || books.some((b, i) => b !== list.books[i])) return
    hint = { 上轮答复顺序: books.map(b => b.title), 时间,
      指代: '序号按上轮显示顺序理解，勿用当前页面或重新检索的排序替代。仅供定位，按确切书名核实，不授权操作。' }
  } else {
    if (!book?.title || book.novelId !== row.scope || row.scope === scope && !exact || lookups.length !== 1 ||
        !query.keyword && !query.titles?.length || publicText(book.title) !== book.title ||
        query.titles && !exact) return
    books = [book]
    hint = { 作品名: book.title, 时间, ...(exact && { 指代: candidateOnly }) }
  }
  // A verified local save can advance a dependency of the originating
  // discussion. Check the new stamp without altering or replaying that row.
  const observed = updates?.length ? { ...row, dependencies: row.dependencies?.map(ref => {
    if (!('savedAt' in ref)) return ref
    let current = ref
    for (const update of updates) {
      if (sourceKey(current) === update.key) current = { ...current, savedAt: update.after }
    }
    return current
  }) } : row
  if (!(await visibleContext(studio, owner, [observed])).length) return
  // A title can be reused, renamed, archived or ambiguous since the lookup.
  if (!await sameDiscussionBooks(studio, owner, books)) return
  // Bind the original receipt, not merely the displayed titles. Reactions
  // and presentation timestamps are not changes of authority or content.
  const proof = digest([owner, row.turn.id, row.turn.at, row.turn.message, row.turn.reply, row.fingerprint,
    row.epoch, row.version, row.memoryRevision, row.scope, row.library, row.bookReference, row.bookCandidates,
    row.tools?.steps, row.readTools, row.dependencies, row.contextRefs, row.referenceSources, ...(row.createdBook ? [true] : []), ...(saved ? [saved] : [])])
  const binding: DiscussionBinding = { id: row.turn.id, scope, proof }
  if (book) binding.book = { novelId: book.novelId, title: book.title }
  return { source: row, binding, hint }
}

export type DiscussionBinding = {
  id: string; scope?: string; proof: string; book?: { novelId: string; title: string }
  updates?: { key: string; after: number }[]
}

// A plain conversational turn can continue a topic, but is not itself
// evidence of a target. Older rows without a pointer must have inherited
// the original book's read guard. Never infer a selection from prose.
function continuesBook(row: RecordEntry, account: ControlAccount, at: number, source: RecordEntry) {
  const book = source.proseReceipt ?? source.bookReference
  const interrupted = recoverableWritingTurn(row)
  if (!book || row.phase !== 'done' || !interrupted && !row.context || !row.chatBubbles || !row.turn.message || row.turn.replyTo ||
      !interrupted && row.turn.reply.delivery || row.answeredBy || row.outcome === 'cancelled' || row.version !== account.version ||
      !(Date.parse(row.turn.at) <= at) || !currentContextRevision(account, row, row.scope) ||
      row.bookCandidates || row.createdBook || row.contextRefs || row.communityPrivate || row.tools?.private ||
      row.turn.image || row.turn.attachmentNames || row.passage || row.sessionReference || row.picture) return false
  if (row.discussionSource ? row.discussionSource.id !== source.turn.id :
    !(source.createdBook || source.proseReceipt) || !row.readTools?.includes('account_novels') ||
      row.scope !== book.novelId && !row.dependencies?.some(ref => 'book' in ref && ref.novelId === book.novelId)) return false
  if (row.library || row.bookReference) {
    const query = row.library
    if (!query?.books || query.titleOnly || row.scope !== book.novelId ||
        row.bookReference?.novelId !== book.novelId || row.bookReference.title !== book.title ||
        query.titles?.length !== 1 || query.titles[0] !== book.title ||
        query.titleIds?.length !== 1 || query.titleIds[0] !== book.novelId) return false
  }
  const action = row.actionOffer?.action
  const sameTask = action?.kind === 'submit' && action.delivery.mode === 'delegate' &&
    !action.delivery.initialize && action.delivery.target.novelId === book.novelId
  if (action && !sameTask) return false
  const card = row.turn.reply.component
  if (card && !(card.kind === 'action' && sameTask || card.kind === 'book' && card.novelId === book.novelId)) return false
  if (interrupted) return !row.tools?.steps.some(step =>
    !['ink_tools', 'assistant_message_send', 'prose_read', 'prose_save'].includes(step.name))
  return !row.tools?.steps.some(step => step.name === 'studio_delegate' ? !sameTask || step.state !== 'pending' :
    step.state !== 'ok' || !['ink_tools', 'assistant_message_send'].includes(step.name) && !(step.name === 'ink_find' && row.library))
}

// Consult just one receipt from the already bounded, server-ordered page.
// A newer ambiguous, invalid or inaccessible work fences off older books.
export async function conversationDiscussion(account: ControlAccount, studio: StudioBridge, owner: string,
  recent: RecordEntry[], at: number, scope?: string): Promise<{
    discussion?: Awaited<ReturnType<typeof recentDiscussion>>; discussionUnresolved?: true
  }> {
  if (account.assistantMemoryDisabled) return {}
  const unresolved = { discussionUnresolved: true as const }
  const rows = recent.filter(row => row.turn.message || !(row.notification || row.trace?.kind === 'notice')).reverse()
  const index = rows.findIndex(row => row.proseReceipt || row.createdBook || row.bookCandidates || row.bookReference && !row.privateReceipt)
  if (index < 0) return rows.some(row => row.discussionSource) ? unresolved : {}
  const source = rows[index]
  // A same-page keyword lookup uses the ordinary, access-filtered history.
  // A failed cross-work check must not advertise its older page as "latest".
  if (!index) {
    const discussion = await recentDiscussion(account, studio, owner, source, at, scope)
    if (discussion) return { discussion }
    return source.proseReceipt || source.createdBook || source.bookCandidates || source.scope !== scope || source.library?.titles?.length ? unresolved : {}
  }
  const follow = rows.slice(0, index)
  if (follow.some(row => row.discussionSource && row.discussionSource.id !== source.turn.id)) return unresolved
  if (!source.proseReceipt && !source.createdBook && !source.library?.titles?.length) return source.bookCandidates || source.scope !== scope ? unresolved : {}
  if (!follow.every(row => continuesBook(row, account, at, source))) return unresolved
  const discussion = await recentDiscussion(account, studio, owner, source, at, scope)
  if (!discussion?.binding.book || follow.some(row => row.discussionSource && row.discussionSource.proof !== discussion.binding.proof) ||
      (await visibleContext(studio, owner, follow)).length !== follow.length) return unresolved
  return { discussion }
}

export async function liveDiscussion(tx: Pick<ControlJournal, 'entry' | 'account'>, studio: StudioBridge, owner: string,
  binding: DiscussionBinding, now: number) {
  const source = await tx.entry(binding.id)
  const current = await recentDiscussion(tx.account, studio, owner, source, now, binding.scope, binding.updates)
  return !!current && current.binding.proof === binding.proof && current.binding.id === binding.id &&
    current.binding.book?.novelId === binding.book?.novelId && current.binding.book?.title === binding.book?.title
}

// Only a concurrent plain chat can contribute wording to a follow-up.
// A missing receipt or an active business operation supplies metadata only.
export function concurrentChat(account: Account, row: RecordEntry) {
  return row.phase === 'pending' && row.turn.message && !row.turn.image && !row.turn.attachmentNames &&
    !row.picture && !row.delivery && !row.pendingDevice &&
    (!row.tools && !row.work || row.sentMessages && row.tools?.steps.every(step => step.name === 'assistant_message_send')) && !row.waitingForPicture &&
    row.memoryRevision === contextRevision(account) && row.version === account.version &&
    reservations(account).some(({ hold }) => hold.phase === 'dispatched' && (hold.request === row.turn.id || row.sentMessages && hold.turnId === row.turn.id) &&
      hold.epoch === account.epoch && hold.version === row.memoryRevision && !hold.disputed)
}

function studioOperation(row: RecordEntry) {
  return !!(row.delivery || row.pause || row.withdrawing || row.turn.reply.component?.kind === 'task')
}

export function activityKind(row: RecordEntry) {
  if (row.picture || row.waitingForPicture) return '图像'
  if (row.pendingDevice) return '设备设置'
  if (studioOperation(row)) return '创作任务'
  if (row.redemption) return '额度操作'
  return row.phase === 'unknown' ? '请求类型未核实' : '消息'
}

// The small recent page is already in the owner's transaction. Revalidate
// references and carry their read restrictions forward just like history.
export async function recentActivity(account: Account, studio: StudioBridge, owner: string,
  rows: RecordEntry[], at: number, scope?: string) {
  const active = rows.filter(row => {
    const card = row.turn.reply.component
    const running = card?.kind === 'task' && ['queued', 'pending', 'running'].includes(card.status)
    // A settled request can have accepted a background task that is still
    // running. Settings changes do not revoke that receipt or resolve it.
    const committed = running || (studioOperation(row) || !!row.picture) &&
      (row.phase === 'queued' || row.phase === 'unknown' || row.phase === 'cancel-pending')
    return (row.phase !== 'done' || running) && !row.answeredBy && !row.outcome &&
      !row.notification && !row.actionConsumedBy &&
      (committed ? row.version <= account.version : row.version === account.version) &&
      (row.memoryRevision ?? row.version) === contextRevision(account) && Date.parse(row.turn.at) <= at &&
      (!row.pendingDevice || row.pendingDevice.deadline > at && account.activeDevice?.request === row.turn.id) &&
      recallable(account, row, scope)
  }).slice(-4)
  if (!active.length) return []
  return visibleContext(studio, owner, active.map(row => {
    if (!studioOperation(row)) return row
    const card = row.turn.reply.component
    const target = row.delivery?.target ?? row.pause?.target ?? (card?.kind === 'task' ? card.target : undefined)
    return { ...row, readTools: [...new Set([...recordReadTools(row), 'task_context_list'])],
      dependencies: target ? [...row.dependencies ?? [], { novelId: target.novelId, sessionId: target.sessionId }] : row.dependencies }
  }))
}

export function activityFacts(active: RecordEntry[]) {
  if (!active.length) return
  return { 核对: '可用 assistant_tasks 核对原请求。unknown 未收到确定结果，不代表已执行或未执行。不能重发或用另一创作会话代替。',
    记录: active.map(row => ({ 时间: row.turn.at, 类型: activityKind(row), 状态: row.phase !== 'unknown' && row.phase !== 'cancel-pending' && row.turn.reply.component?.kind === 'task' ? row.turn.reply.component.status : row.phase, 步骤: row.work })) }
}

export function undoFacts(account: Account, action: ChatInput, at: number, session?: string) {
  const status = !account.assistantMemoryDisabled && deviceUndo(account, action, at, session)
  if (status) return { 可申请撤销: status.undo, 已变更不可撤销: status.conflict, 须原窗口核验: status.checkWindow,
    操作: 'device_settings_apply.undo，仅按授权范围，冲突时不自动部分撤销。' }
}

export function contextFacts(account: Account, input: ChatInput, history: RecordEntry[], at: number, scope?: string,
  subject?: RecordEntry['privateQuestion'], discussion?: DiscussionHint, active: RecordEntry[] = [], session?: string, discussionUnresolved?: true) {
  const action = chatSurface(input)
  const env = action.situation
  const zone = ianaZone(action.zone) ?? null
  if (!action.text) return { 当前时间: new Date(at).toISOString(), 时区: zone, 直接附图: !!action.image }
  const scopeLimit = disclosureScope(action.text)
  if (scopeLimit !== 'normal') return {
    当前时间: new Date(at).toISOString(), 时区: zone, 长期记忆开启: !account.assistantMemoryDisabled,
    可查当前作品: scopeLimit === 'titles' && !!action.novelId, 可查当前会话: scopeLimit === 'titles' && !!action.sessionId,
    资料范围: scopeLimit === 'titles' ? '仅标题，不提供正文或历史资料' : '本轮不读取作品、记忆或历史资料',
    直接附图: !!action.image,
  }
  const chapter = action.novelId ? env?.chapter : undefined
  const recent = recentObject(action, at)
  return {
    当前时间: new Date(at).toISOString(), 时区: zone,
    ...(account.work?.length && { 小墨在办: '有独立任务在后台运行或等待。用 ink_work list 核对进度或补充、暂停、取消。不同的新要求自行处理，不能替换旧任务。' }),
    ...(action.locale && { 客户端语言: action.locale }),
    界面线索: env && { mode: env.mode, page: env.page, entry: env.entry, previous: env.previous, setting: env.setting,
      编辑章节: chapter && { savedAt: chapter.savedAt, 选中字符数: chapter.start !== undefined && chapter.end !== undefined &&
        chapter.end > chapter.start ? chapter.end - chapter.start : undefined },
      最近浏览: recent && { at: recent.at, task: !!recent.sessionId } },
    可查当前作品: !!action.novelId, 可查当前会话: !!action.sessionId,
    长期记忆开启: !account.assistantMemoryDisabled, 图像待回执: account.drawing ? true : undefined, 待确认封面: !!account.coverQuestionId,
    未决请求: activityFacts(active),
    本机最近更改: undoFacts(account, action, at, session),
    约定数: account.agreements.filter(a => !a.novelId || a.novelId === scope).length,
    待补提醒: subject?.kind === 'subject' ? subject :
      subject?.kind === 'time' ? { ...pendingClock(subject, action.zone), text: subject.text } : undefined,
    最近引用: discussion || discussionUnresolved ? undefined : history.at(-1)?.bookReference?.title,
    最近明确讨论: discussion,
    直接附图: !!action.image, 改图参考: !!action.image?.reference, 附件: action.attachments?.map(a => a.name),
    ...(action.localOriginals && { 本机原件: { 数量: action.localOriginals, 状态: '原件尚未上传。导入作品用 novel_import，作者核对并确认后才解析追加。仅明确委派并确认后才转交写作助手。未读不声称已读。' } }),
  }
}
