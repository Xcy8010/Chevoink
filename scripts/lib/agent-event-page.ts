import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { exactDelta, packJournalDelta, readJournalEvent, type JournalRow } from '../../api/lib/agent/event-archive-codec.js'

export type StoredEvent = JournalRow & { bytes: number }
export type Conversion = { row: StoredEvent; next: unknown }
export type ArchiveAction = 'archive' | 'restore' | 'verify'
type Authority = { id: string; text: string[]; reasoning: string[] }

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function planEventPage(rows: StoredEvent[], authority: Authority | undefined, action: ArchiveAction) {
  const changes: Conversion[] = []
  const stats = { archived: 0, retained: 0, invalidShape: 0, missingAuthority: 0, noBenefit: 0 }
  const deltas = rows.filter(row => row.type === 'text.delta' || row.type === 'reasoning.delta')
  const start = rows[0] && readJournalEvent(rows[0])
  const owned = authority && start?.type === 'message.start' && start.role === 'assistant' && start.messageId === authority.id
    && start.runId === rows[0].runId && start.seq === rows[0].seq
  for (const type of ['text.delta', 'reasoning.delta'] as const) {
    const selected = deltas.filter(row => row.type === type)
    if (!selected.length) continue
    const parts = selected.map(row => ({ row, event: exactDelta(row) }))
    stats.archived += selected.filter(row => Array.isArray(row.payload)).length
    if (action === 'verify') continue
    if (!owned || !authority || parts.some(({ row, event }) => !event || event.messageId !== authority.id
      || row.runId !== start.runId || row.seq <= start.seq)) {
      stats.invalidShape += parts.length
      continue
    }
    const original = type === 'text.delta' ? authority.text : authority.reasoning
    const finals = rows.filter(row => row.type === 'text.final')
    const final = finals.length === 1 && readJournalEvent(finals[0])
    if (original.length !== 1 || parts.map(part => part.event?.delta).join('') !== original[0]
      || type === 'text.delta' && (!final || final.type !== 'text.final' || final.messageId !== authority.id || final.asReasoning !== false
        || final.runId !== start.runId || final.seq !== finals[0].seq || final.seq <= selected[selected.length - 1].seq || final.text !== original[0])) {
      stats.missingAuthority += parts.length
      continue
    }
    for (const { row, event } of parts) {
      if (!event || Array.isArray(row.payload) !== (action === 'restore')) continue
      const next = action === 'restore' ? event : packJournalDelta(row, event)
      if (!next) { stats.noBenefit++; continue }
      changes.push({ row, next })
    }
  }
  stats.retained = deltas.length - changes.length
  changes.sort((a, b) => a.row.seq - b.row.seq)
  return { changes, stats }
}

export function verifyEventChange(change: Conversion, saved: StoredEvent) {
  const { row, next } = change
  if (!saved || row.runId !== saved.runId || row.id !== saved.id || row.type !== saved.type || row.seq !== saved.seq
    || row.createdAt.getTime() !== saved.createdAt.getTime() || !isDeepStrictEqual(next, saved.payload)
    || !isDeepStrictEqual(readJournalEvent(saved), readJournalEvent(row))) throw new Error('归档回读与原事件不一致。')
}
