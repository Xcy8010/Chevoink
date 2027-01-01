import type { createInkOutbox } from './ink-outbox'
import type { InkInbox, InkTurn, InkView } from '../../../../shared/contracts/ink-assistant'

type Outbox = ReturnType<typeof createInkOutbox>
type Sequence = { turns: InkTurn[]; displayed?: InkInbox; typing?: boolean; composing?: string; opening?: boolean }

// A burst can occupy multiple screens and pages. Keep evidence for this
// surface only. Never infer an unseen delivery from a later visible one.
export function visibleReceipts() {
  let epoch: number | undefined
  let previous: InkView['unread']
  const observed = new Map<number, string>()
  const byKey = new Map<string, number>()
  let through = 0
  return (inbox: InkInbox, rows: InkView['unread'], visible: ReadonlySet<string>) => {
    if (epoch !== inbox.epoch || previous !== rows) {
      if (epoch !== inbox.epoch) observed.clear()
      epoch = inbox.epoch
      previous = rows
      byKey.clear()
      for (const row of rows ?? []) byKey.set(row.key, row.sequence)
      for (const [sequence, key] of observed) {
        if (sequence <= inbox.seen || byKey.get(key) !== sequence) observed.delete(sequence)
      }
      through = inbox.seen
    }
    for (const key of visible) {
      const sequence = byKey.get(key)
      if (sequence && sequence > inbox.seen && sequence <= inbox.received) observed.set(sequence, key)
    }
    through = Math.max(inbox.seen, through)
    while (through < inbox.received && observed.has(through + 1)) through++
    if (through > inbox.seen && through <= inbox.received) return { ...inbox, received: through }
  }
}

// The command response can reach the chat before the refreshed page does.
// Only the unpersisted question may supersede the server's active picker.
export function coverQuestionForDraft(snapshot: string | undefined, provisional?: Pick<InkTurn, 'id' | 'reply'>) {
  return provisional?.reply.component?.kind === 'books' ? provisional.id : snapshot
}

// Server rows are already in their delivery order. Render every committed
// reply immediately, including bundled receipts, proactive messages and
// greetings. The reader acknowledges only what the visible surface renders.
export function useMessageSequence(outbox: Outbox, local: ReturnType<Outbox['read']>, history: InkTurn[], view?: InkView): Sequence {
  const id = local.arrival?.id
  const composing = id && local.slots.get(id)?.turn.pending && !view?.turns.some(row => row.id === id) ? id : undefined
  // A cover click commits before the independent model call finishes.
  // Keep the receipt silent and share the single typing bubble only until
  // the next server message or the end of this exact request.
  const tail = view?.turns.at(-1)
  const typing = !!id && tail?.id === id && tail.reply.component?.kind === 'applied' &&
    !tail.reply.text && !tail.reply.delivery && !tail.reply.failure && outbox.active(id)
  return { turns: history, displayed: view?.inbox, composing, ...(typing && { typing }) }
}
