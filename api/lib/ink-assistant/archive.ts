import type { InkScope } from '../../../shared/contracts/ink-assistant.js'
import { contextFor, inheritAccess, privateReceipt } from './history.js'
import { compact } from './memory-context.js'
import { relevantNotes, includeNoteSources } from './memory-notebook.js'
import type { Account, ControlAccount, Journal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

export const contextRevision = (a: ControlAccount) => a.memoryRevision ?? a.version

export function advanceMemory(account: Account, previous: number, revoked?: InkScope) {
  const floor = account.recallFloor ??= { personal: previous, works: [] }
  account.memoryRevision = account.version
  if (!revoked) return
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
export function recallable(account: ControlAccount, row: RecordEntry, scope?: string) {
  if (account.assistantMemoryDisabled || row.epoch !== account.epoch || row.scope !== scope || row.hidden || privateReceipt(row) || row.noArchive || row.accountContext) return false
  const stamp = row.memoryRevision ?? row.version
  return stamp >= earliest(account, scope) &&
    !row.dependencies?.some(ref => stamp < earliest(account, ref.novelId))
}

function centered(text: string, terms: string[], length: number) {
  const lower = text.toLowerCase()
  const term = terms.find(t => lower.includes(t))
  if (!term || text.length <= length) return compact(text, length)
  const start = Math.max(0, lower.indexOf(term) - Math.floor(length / 3))
  return (start ? '…' : '') + text.slice(start, start + length).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '') +
    (start + length < text.length ? '…' : '')
}

export function recallExcerpt(matched: RecordEntry[], terms: string[]) {
  return matched.map(({ turn }) => ({
    时间: turn.at, 作者: centered(turn.message ?? '', terms, 190), 助理: centered(turn.reply.text, terms, 110),
  }))
}

export async function recoverConversation(tx: Journal, studio: StudioBridge, owner: string, entry: RecordEntry,
  scope: string | undefined, query: string) {
  if (tx.account.assistantMemoryDisabled) return
  const term = query.trim().toLowerCase()
  if (term.length < 2) return
  const terms = [term]
  const { account } = tx
  const rows = await tx.recall({ scope, epoch: account.epoch, floor: earliest(account, scope), terms })
  const candidates = rows.filter(row => recallable(account, row, scope))
  const scored = (record: RecordEntry) => {
    const message = record.turn.message?.toLowerCase()
    const answer = record.turn.reply.text.toLowerCase()
    return terms.reduce((n, term) => n + (message?.includes(term) ? 3 : answer.includes(term) ? 1 : 0), 0)
  }
  const ordered = candidates.map(row => ({ row, score: scored(row) })).sort((a, b) => a.score - b.score).map(s => s.row)
  const matched = (await contextFor(studio, owner, ordered)).slice(-3)
  const notes = await relevantNotes(studio, owner, account.notes.filter(n =>
    terms.some(t => n.label.toLowerCase().includes(t) || n.value.toLowerCase().includes(t))), query, scope, 4)
  if (!matched.length && !notes.length) return
  inheritAccess(entry, matched)
  includeNoteSources(entry, notes)
  if (notes.length && scope && scope !== entry.scope) (entry.dependencies ??= []).push({ book: true, novelId: scope })
  return {
    ...(notes.length && { 已确认: notes.map(n => [n.label, centered(n.value, terms, 200)]) }),
    之前的对话: recallExcerpt(matched, terms),
  }
}
