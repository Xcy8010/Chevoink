import type { InkMemories, InkMemory } from '../../../shared/contracts/ink-assistant.js'
import type { Readable } from './history.js'
import type { Account, Note, RecordEntry } from './store.js'
import type { ToolContext } from './tool-contract.js'
import type { StudioBridge } from './workspace.js'
import { communicationNotes, isCommunicationPreference, recallTopicTerms, selectedNotes } from './memory-context.js'
import { visibleNotes } from './memory.js'
import { customInstructionsUndo } from './custom-instructions.js'

type Reader = Pick<StudioBridge, 'readable'>

export function personalLabels(notes: Note[], version: number) {
  return { version, labels: notes.filter(n => n.scope.kind === 'personal' && n.label !== '称呼').map(n => n.label) }
}

// Sealed before shutdown. Never pass this reference, the source turn, or
// even a list of labels to the model. A timestamp alone proves nothing.
export async function previousPersonalNote({ tx, entry, now, owner, action }: ToolContext) {
  const { account } = tx
  const ticket = account.syncReceipt
  if (account.assistantMemoryDisabled || !ticket?.memory || ticket.until <= now || ticket.request === entry.turn.id ||
      ticket.epoch !== account.epoch || entry.epoch !== account.epoch || ticket.version !== account.version ||
      entry.version !== account.version || action.replyTo && action.replyTo.turnId !== ticket.request) return
  const source = await tx.entry(ticket.request)
  if (!source || source.phase !== 'done' || source.epoch !== ticket.epoch || source.version !== ticket.version ||
      source.trace?.memoryWrite !== 'ok' || source.outcome === 'cancelled' || source.turn.reply.delivery ||
      source.trace.startedAt > now || source.turn.id !== ticket.request) return
  const manual = source.trace.kind === 'remember'
  const [prior] = await tx.recent(1, entry.turn.id)
  if (manual && prior && prior.turn.id !== source.turn.id && prior.version >= source.version) return
  if (!manual && (source.hidden || source.trace.kind !== 'chat' || prior?.turn.id !== source.turn.id ||
      !source.tools?.steps.some(s => s.state === 'ok' && s.commit === 'ok' &&
        (s.name === 'assistant_memory_save' || s.name === 'user_address_preference_update')))) return
  // Private settings edits have no chat origin. Only the exact interval of
  // the last committed settings operation can identify such an item.
  const { startedAt, finishedAt } = source.trace
  const matches = account.notes.filter(note => manual
    ? !note.origin && note.updated >= startedAt && note.updated <= (finishedAt ?? -1)
    : note.origin === source.turn.id)
  const [note] = matches
  if (matches.length !== 1 || note.scope.kind !== 'personal' || note !== account.notes.at(-1) ||
      note.updated > now || account.notes.some(n => n !== note && (n.id === note.id || n.updated > note.updated))) return
  return { owner, epoch: entry.epoch, turn: entry.turn.id, version: account.version, id: note.id, updated: note.updated,
    kind: 'previous' as const, scope: note.scope }
}

function current(note: Note, available: Readable) {
  if (!note.basis) return true
  const { chapterId, savedAt } = note.basis
  const chapter = available.chapters.get(chapterId)
  return note.scope.kind === 'work' && chapter?.novelId === note.scope.novelId && chapter.savedAt === savedAt
}

// Validate only the best candidates in the common path. If a chapter
// changed, keep looking for the next usable note, never the stale revision.
export async function relevantNotes(studio: Reader, owner: string, notes: Note[], text: string,
  novelId?: string, limit = 10, onlyWork = false, includeUnmatched = true, includeCommunication = false) {
  const permitted = visibleNotes(notes, novelId, onlyWork)
  const pinned = includeCommunication ? communicationNotes(permitted).reverse() : []
  const visible = includeCommunication ? permitted.filter(note => !isCommunicationPreference(note)) : permitted
  const lookupTerms = !includeUnmatched && !includeCommunication ? recallTopicTerms(text.toLowerCase()) : undefined
  const ranked = selectedNotes(visible, text, limit, includeUnmatched, lookupTerms)
  const chapters = new Set(ranked.flatMap(n => n.basis ? [n.basis.chapterId] : []))
  if (!chapters.size) return [...pinned, ...ranked]
  const read = (ids: Set<string>) => studio.readable(owner, { books: new Set(), sessions: new Set(), chapters: ids })
  const available = await read(chapters)
  if (ranked.every(n => current(n, available))) return [...pinned, ...ranked]
  // Fill holes from a second bounded shortlist. Do not read the chapters of
  // every unrelated note merely because one top entry was superseded.
  const reserve = selectedNotes(visible.filter(n => !ranked.includes(n)), text, Math.max(limit * 3, 12), includeUnmatched, lookupTerms)
  const missing = new Set(reserve.flatMap(n => n.basis && !chapters.has(n.basis.chapterId) ? [n.basis.chapterId] : []))
  if (missing.size) {
    const other = await read(missing)
    for (const [id, chapter] of other.chapters) available.chapters.set(id, chapter)
  }
  return [...pinned, ...[...ranked, ...reserve].filter(n => current(n, available)).slice(0, limit)]
}

// A remembered decision can point to a specific revision without copying
// manuscript text. A correction from the notebook is a fresh author statement.
export function recordOrigin(note: Note, entry: RecordEntry, parent?: RecordEntry) {
  delete note.origin
  delete note.basis
  if (!entry.turn.message) return
  note.origin = entry.turn.id
  const source = parent?.passage ?? parent?.observation
  if (note.scope.kind === 'work' && source?.novelId === note.scope.novelId) {
    note.basis = { chapterId: source.chapterId, savedAt: source.savedAt, source: parent?.turn.id }
  }
}

export function includeNoteSources(entry: RecordEntry, notes: Note[]) {
  for (const note of notes) {
    if (!note.basis || note.scope.kind !== 'work') continue
    const { chapterId, savedAt } = note.basis
    const refs = entry.dependencies ??= []
    if (!refs.some(ref => 'chapterId' in ref && ref.chapterId === chapterId && ref.savedAt === savedAt)) {
      refs.push({ chapterId, savedAt, novelId: note.scope.novelId })
    }
  }
}

export async function memoryPage(studio: Reader, owner: string, account: Account, before?: string): Promise<InkMemories> {
  const { version, epoch, profile } = account
  const page: InkMemories = { epoch, version, items: [], ...(!before && { customInstructions: account.customInstructions ?? '', customInstructionsUndo: customInstructionsUndo(account) }) }
  if (!profile) return page
  const ordered = account.notes.slice().reverse().sort((a, b) => Number(isCommunicationPreference(b)) - Number(isCommunicationPreference(a)) || b.updated - a.updated)
  const applied = new Set(account.assistantMemoryDisabled ? [] : communicationNotes(visibleNotes(account.notes)).map(note => note.id))
  const start = before ? ordered.findIndex(n => n.id === before) + 1 : 0
  if (before && !start) return page
  for (let i = start; i < ordered.length; i += 40) {
    const rows = ordered.slice(i, i + 40)
    const books = new Set(rows.flatMap(n => n.scope.kind === 'work' ? [n.scope.novelId] : []))
    const chapters = new Set(rows.flatMap(n => n.basis ? [n.basis.chapterId] : []))
    const live = books.size ? await studio.readable(owner, { books, chapters, sessions: new Set() }) : undefined
    for (const { basis, ...note } of rows) {
      if (note.scope.kind === 'work' && !live?.books.has(note.scope.novelId)) continue
      if (page.items.length === 30) return { ...page, before: page.items[29].id }
      const item: InkMemory = { ...note, ...(isCommunicationPreference({ ...note, basis }) && { preference: 'communication', preferenceActive: applied.has(note.id) }) }
      if (note.scope.kind === 'work') item.workTitle = live?.names?.get(note.scope.novelId)
      if (basis && live && !current({ ...note, basis }, live)) item.stale = true
      page.items.push(item)
    }
  }
  return page
}
