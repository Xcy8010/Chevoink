import type { InkReply, InkTurn } from '../../../shared/contracts/ink-assistant.js'
import { describeActivity } from './activity.js'
import type { RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

export type ReadSet = {
  books: Set<string>
  sessions: Set<string>
  chapters: Set<string>
}
export type Readable = {
  books: Set<string>
  sessions: Map<string, string>
  chapters: Map<string, { novelId: string; savedAt: number }>
}

const inaccessible: InkReply = { text: '这里引用的内容已经变更，或是暂时无法查看。' }

// Persisted UI is a snapshot, never a permission. Resolve one page in at
// most three reads. Preserve the cursor without exposing the original turn.
export async function readableTurns(studio: Pick<StudioBridge, 'readable'>, owner: string, records: RecordEntry[], activity?: { active: ReadonlySet<string>; now?: number }): Promise<InkTurn[]> {
  const refs: ReadSet = { books: new Set(), sessions: new Set(), chapters: new Set() }
  for (const row of records) {
    if (row.scope) refs.books.add(row.scope)
    for (const ref of row.dependencies ?? []) {
      if ('sessionId' in ref) refs.sessions.add(ref.sessionId)
      else refs.chapters.add(ref.chapterId)
    }
    if (row.delivery) refs.sessions.add(row.delivery.target.sessionId)
    const card = row.turn.reply.component
    if (card?.kind === 'books') card.options.forEach(b => refs.books.add(b.id))
    if (card?.kind === 'target') card.options.forEach(t => refs.sessions.add(t.sessionId))
    if (card?.kind === 'task') refs.sessions.add(card.target.sessionId)
    if (card?.kind === 'session') refs.sessions.add(card.sessionId)
    if (card?.kind === 'passage') refs.chapters.add(card.chapterId)
    if (card?.kind === 'applied') refs.books.add(card.novelId)
    if (card?.kind === 'note' && card.scope.kind === 'work') refs.books.add(card.scope.novelId)
  }
  const allow = refs.books.size || refs.sessions.size || refs.chapters.size ? await studio.readable(owner, refs) : null
  return records.map(row => {
    const { turn, scope, hidden, observation, delivery } = row
    const masked = { at: turn.at, id: turn.id, reply: inaccessible }
    if (hidden || (scope && !allow?.books.has(scope))) return masked
    if (delivery && allow?.sessions.get(delivery.target.sessionId) !== delivery.target.novelId) return masked
    for (const ref of row.dependencies ?? []) {
      if ('sessionId' in ref) {
        if (allow?.sessions.get(ref.sessionId) !== ref.novelId) return masked
      } else {
        const current = allow?.chapters.get(ref.chapterId)
        if (!current || current.novelId !== ref.novelId || current.savedAt !== ref.savedAt) return masked
      }
    }
    const card = turn.reply.component
    if (card?.kind === 'task' && allow?.sessions.get(card.target.sessionId) !== card.target.novelId) return masked
    if (card?.kind === 'session' && allow?.sessions.get(card.sessionId) !== card.novelId) return masked
    if (card?.kind === 'applied' && !allow?.books.has(card.novelId)) return masked
    if (card?.kind === 'note' && card.scope.kind === 'work' && !allow?.books.has(card.scope.novelId)) return masked
    if (card?.kind === 'passage') {
      const current = allow?.chapters.get(card.chapterId)
      const saved = observation ?? row.passage
      if (!current || !saved || saved.chapterId !== card.chapterId || saved.novelId !== card.novelId ||
        current.novelId !== card.novelId || current.savedAt !== saved.savedAt) return masked
    }
    if (card?.kind === 'target') {
      const options = card.options.filter(t => allow?.sessions.get(t.sessionId) === t.novelId)
      return options.length ? { ...turn, reply: { ...turn.reply, component: { ...card, options } } } : masked
    }
    // Choices authorize a single action. Do not revive spent or expired
    // controls when reading history on a second device.
    if (card?.kind === 'books') {
      const options = card.options.filter(b => allow?.books.has(b.id))
      if (!options.length) return masked
      if (activity && row.choice && (row.choice.used || row.choice.deadline <= (activity.now ?? 0))) {
        return { ...turn, reply: { text: turn.reply.text } }
      }
      return { ...turn, reply: { ...turn.reply, component: { ...card, options } } }
    }
    if (activity && card?.kind === 'studio-limit' && row.offer &&
        (row.offer.usedBy || row.offer.deadline <= (activity.now ?? 0))) {
      return { ...turn, reply: { ...turn.reply, component: { ...card, next: card.next.filter(n => n !== 'confirm-card') } } }
    }
    const work = activity && describeActivity(row, activity.active)
    if (activity && row.answeredBy) {
      return { ...turn, reply: { text: '' }, answeredBy: row.answeredBy, ...(work && { activity: work }) }
    }
    if (row.phase === 'pending') return { ...turn, pending: true, ...(work && { activity: work }) }
    return work ? { ...turn, activity: work } : turn
  })
}

// Carry the original permission boundaries through replies and subsequent
// context. Never save an excerpt or an expanded copy of the original message.
export function inheritAccess(entry: RecordEntry, rows: RecordEntry[]) {
  const guards = new Map<string, NonNullable<RecordEntry['dependencies']>[number]>()
  for (const row of rows) {
    const card = row.turn.reply.component
    const refs = [...(row.dependencies ?? [])]
    if (card?.kind === 'task') refs.push({ sessionId: card.target.sessionId, novelId: card.target.novelId })
    if (card?.kind === 'passage' && row.observation) {
      refs.push({ chapterId: card.chapterId, novelId: card.novelId, savedAt: row.observation.savedAt })
    }
    for (const ref of refs) {
      const key = 'sessionId' in ref ? 's:' + ref.sessionId : 'c:' + ref.chapterId + ':' + ref.savedAt
      guards.set(key, ref)
    }
  }
  if (guards.size) entry.dependencies = [...guards.values()]
}

export async function contextFor(studio: StudioBridge, owner: string, records: RecordEntry[]) {
  const visible = await readableTurns(studio, owner, records)
  return records.filter((_, i) => visible[i].reply !== inaccessible).slice(-6)
}

export async function readableSource(studio: Pick<StudioBridge, 'readable'>, owner: string, row: RecordEntry) {
  const [turn] = await readableTurns(studio, owner, [row])
  return turn?.reply === inaccessible ? undefined : turn
}
