import type { InkScope } from '../../../shared/contracts/ink-assistant.js'
import { digest } from './catalog-access.js'
import { visibleContext, inheritAccess, privateReceipt } from './history.js'
import { matchedExcerpt, recallTopicTerms } from './memory-context.js'
import { relevantNotes, includeNoteSources } from './memory-notebook.js'
import type { Account, ControlAccount, Journal, Recall, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

export { recoverableWritingTurn } from './memory-context.js'
export const contextRevision = (a: ControlAccount) => a.memoryRevision ?? a.version

export function advanceMemory(account: Account, previous: number, revoked?: InkScope) {
  const floor = account.recallFloor ??= { personal: previous, works: [] }
  account.memoryRevision = account.version
  if (!revoked) return
  delete account.dreams
  delete account.observedEvidence
  if (revoked.kind === 'personal') {
    floor.personal = account.version
    floor.works = []
  } else {
    floor.works = floor.works.filter(row => row.novelId !== revoked.novelId)
    floor.works.push({ novelId: revoked.novelId, since: account.version })
  }
}

function earliest(account: ControlAccount, scope?: string) {
  const floor = account.recallFloor
  return floor?.works.find(item => item.novelId === scope)?.since ?? floor?.personal ?? contextRevision(account)
}

// In-flight inference still requires the exact revision. For completed
// history, appending a new note does not invalidate preceding conversations.
export function recallable(account: ControlAccount, row: RecordEntry, scope?: string, namedBook = false) {
  // A turn can contain a lookup from another readable book. Its answer is
  // stored as a whole, so a book-only search cannot safely excerpt it.
  if (namedBook && row.dependencies?.some(ref => ref.novelId !== scope)) return false
  return !privateReceipt(row) && !row.noArchive && currentContextRevision(account, row, scope)
}

// A visible book link can identify an object without archiving or replaying the private turn.
export function currentContextRevision(account: ControlAccount, row: RecordEntry, scope?: string) {
  if (account.assistantMemoryDisabled || row.epoch !== account.epoch || row.scope !== scope || row.hidden || row.accountContext) return false
  const stamp = row.memoryRevision ?? row.version
  return stamp >= earliest(account, scope) &&
    !row.dependencies?.some(ref => stamp < earliest(account, ref.novelId))
}

function historyReference(row: RecordEntry) {
  return digest([row.turn.id, row.turn.at, row.epoch, row.turn.message, row.turn.reply.text]).slice(0, 24)
}

export function recallExcerpt(matched: RecordEntry[], terms: string[]) {
  return matched.map(row => {
    const { turn } = row
    return { 时间: turn.at, 作者: matchedExcerpt(turn.message ?? '', terms, 190), 助理: matchedExcerpt(turn.reply.text, terms, 110),
      ...(turn.reply.text && { 消息引用: historyReference(row) }) }
  })
}

// Deliberate recall is one bounded query: prefer the original literal phrase,
// then a few segmented entities. Unrelated two-character fragments should
// not become a hit merely because one appears in an old conversation.
export function recallTerms(query: string): Pick<Recall, 'terms' | 'exact' | 'minimumMatches'> | undefined {
  const exact = query.trim().toLowerCase()
  if (exact.length < 2) return
  const fragments = [...new Set(recallTopicTerms(exact).map(part => part.toLowerCase()))].filter(part => part !== exact)
  const quoted = new Set([...exact.matchAll(/[“「『"]([^”」』"\n]{2,36})[”」』"]/gu)].map(match => match[1]))
  const strong = fragments.filter(part => part.length >= 3 || quoted.has(part))
  const partial = strong.length ? strong : fragments
  return { terms: [exact, ...partial], exact, minimumMatches: strong.length || partial.length <= 1 ? 1 : 2 }
}

export function recallScore(search: Pick<Recall, 'terms' | 'exact' | 'minimumMatches'>, text?: string, reply = '') {
  const message = text?.toLowerCase(), answer = reply.toLowerCase()
  let score = 0, matches = 0, exact = false
  for (const term of search.terms) {
    const weight = message?.includes(term) ? 3 : answer.includes(term) ? 1 : 0
    if (!weight) continue
    if (term === search.exact) { exact = true; score += weight * 8 }
    else { matches++; score += weight }
  }
  return exact || matches >= (search.minimumMatches ?? 1) ? score : 0
}

// The caller binds the previous visible turn. Never substitute a ranked
// search hit, or let older matches push this reply out of the search window.
export async function priorReplyPage(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  id: string, keyword: string, page: number, namedBook = false) {
  const row = await tx.entry(id)
  if (!row?.context || row.phase !== 'done' || row.communityPrivate || !row.turn.reply.text ||
      !recallable(tx.account, row, entry.scope, namedBook) || !(await visibleContext(studio, owner, [row])).length) return
  const term = keyword.toLowerCase()
  if (![row.turn.message, row.turn.reply.text].some(s => s?.toLowerCase().includes(term))) return
  return replyPage(entry, row, page)
}

function replyPage(entry: RecordEntry, row: RecordEntry, page: number) {
  const chars = Array.from(row.turn.reply.text)
  const size = 2800, start = (page - 1) * size
  if (start >= chars.length) return
  inheritAccess(entry, [row])
  return { 时间: row.turn.at, 助理原文: chars.slice(start, start + size).join(''), 页码: page,
    总页数: Math.ceil(chars.length / size), ...(row.outputLimit && { 输出截断: row.outputLimit }) }
}

async function matchingHistory(tx: Journal, studio: StudioBridge, owner: string,
  scope: string | undefined, query: string, namedBook: boolean) {
  if (tx.account.assistantMemoryDisabled) return
  const search = recallTerms(query)
  if (!search) return
  const { terms } = search
  const { account } = tx
  const rows = await tx.recall({ scope, epoch: account.epoch, floor: earliest(account, scope), ...search })
  const candidates = rows.filter(row => recallable(account, row, scope, namedBook))
    .map(row => ({ row, score: recallScore(search, row.turn.message, row.turn.reply.text) }))
    .filter(item => item.score > 0).sort((a, b) => a.score - b.score).map(item => item.row)
  const visible = await visibleContext(studio, owner, candidates)
  const unique = new Set<string>()
  const matched = visible.reverse().filter(({ turn }) => {
    const key = JSON.stringify([turn.message, turn.reply.text])
    if (unique.has(key)) return false
    unique.add(key)
    return true
  }).slice(0, 3).reverse()
  return { matched, terms, search }
}

export async function matchedReplyPage(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  scope: string | undefined, query: string, namedBook: boolean, citation: { ref: string; page: number }) {
  // Resolve only among fresh, access-checked matches for this same query.
  const result = await matchingHistory(tx, studio, owner, scope, query, namedBook)
  const row = result?.matched.find(item => historyReference(item) === citation.ref)
  if (!row?.context || row.phase !== 'done' || row.communityPrivate || !row.turn.reply.text) return
  return replyPage(entry, row, citation.page)
}

export async function recoverConversation(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  scope: string | undefined, query: string, namedBook = false) {
  const result = await matchingHistory(tx, studio, owner, scope, query, namedBook)
  if (!result) return
  const { matched, terms, search } = result
  const { account } = tx
  // A named book is an explicit search boundary, even if it happens to
  // match the current editor. Only ambient recall includes personal notes.
  const notes = await relevantNotes(studio, owner, account.notes.filter(n =>
    recallScore(search, n.label, n.value) > 0), query, scope, 4, namedBook)
  if (!matched.length && !notes.length) return
  inheritAccess(entry, matched)
  includeNoteSources(entry, notes)
  if (notes.length && scope && scope !== entry.scope) (entry.dependencies ??= []).push({ book: true, novelId: scope })
  return {
    ...(notes.length && { 已确认: notes.map(n => [n.label, matchedExcerpt(n.value, terms, 200), { 范围: n.scope.kind === 'work' ? '作品' : '个人',
      来源: n.basis ? '已核对章节版本' : n.origin ? '对话' : '笔记', 更新时间: new Date(n.updated).toISOString() }]) }),
    之前的对话: recallExcerpt(matched, terms),
  }
}
