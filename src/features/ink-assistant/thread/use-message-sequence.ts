import { admission, receiptFor, visibleAnswer } from './timeline'
import { useEffect, useState } from 'react'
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
  const outgoing = local.arrival
  const deadline = outgoing?.until
  const last = history.at(-1)
  const proof = view && admission(view)
  const [settled, setSettled] = useState<{ box: Outbox; id: string }>()
  // Only the local outgoing animation may suppress its own unadmitted
  // processing indicator. Never hide or rewrite a received acknowledgement,
  // reply, greeting or independent server delivery.
  const composing = outgoing && last?.id === outgoing.id && last.pending &&
    !visibleAnswer(last) && outgoing.until > Date.now() &&
    !(settled?.box === outbox && settled.id === outgoing.id) &&
    receiptFor(history, proof?.latestUserTurnId ?? null, true, proof?.deliveredAt)?.label !== '已读'
    ? outgoing.id : undefined
  useEffect(() => {
    if (!composing || deadline === undefined) return
    const timer = window.setTimeout(() => setSettled({ box: outbox, id: composing }), Math.max(0, deadline - Date.now()))
    return () => window.clearTimeout(timer)
  }, [composing, deadline, outbox])
  return { turns: history, displayed: view?.inbox, composing }
}
