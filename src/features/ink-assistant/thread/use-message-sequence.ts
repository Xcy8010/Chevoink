import { userTurn, visibleAnswer } from './timeline'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { createInkOutbox } from './ink-outbox'
import type { InkInbox, InkTurn, InkView } from '../../../../shared/contracts/ink-assistant'

type Outbox = ReturnType<typeof createInkOutbox>
type Sequence = { turns: InkTurn[]; displayed?: InkInbox; typing?: boolean; composing?: string; opening?: boolean }

// The command response can reach the chat before the refreshed page does.
// Only the unpersisted question may supersede the server's active picker.
export function coverQuestionForDraft(snapshot: string | undefined, provisional?: Pick<InkTurn, 'id' | 'reply'>) {
  return provisional?.reply.component?.kind === 'books' ? provisional.id : snapshot
}

// A new outgoing bubble must not leapfrog an earlier queued answer. Use the
// server page order and delivery cursor, never the local wall clock. Unrelated
// proactive notifications keep their independent pacing.
export function precedingAnswer(history: InkTurn[], unread: InkView['unread'], through: number) {
  if (!unread?.length) return through
  let boundary = history.length - 1
  while (boundary >= 0 && !userTurn(history[boundary])) boundary--
  if (boundary < 1) return through
  const waiting = new Map(unread.filter(item => item.sequence > through).map(item => [item.key, item.sequence]))
  if (!waiting.size) return through
  const linked = new Set<string>()
  for (let i = 0; i < boundary; i++) {
    const turn = history[i]
    if (turn.answeredBy) linked.add(turn.answeredBy)
    through = Math.max(through, waiting.get(turn.id + ':ack') ?? 0)
    if (userTurn(turn) || turn.resultOf || linked.has(turn.id) || turn.replyAt) {
      through = Math.max(through, waiting.get(turn.id + ':ink') ?? 0)
    }
  }
  return through
}

// Only pace new deliveries. Keep the server rows as the source of truth so
// refetches, user messages and history pagination cannot replay a stale copy.
function useDeliveries(outbox: Outbox, shown: ReturnType<Outbox['read']>['shown'], history: InkTurn[], inbox?: InkInbox, unread?: InkView['unread'], outgoing?: string): Sequence {
  const seen = Math.max(inbox?.seen ?? 0, shown?.through ?? 0)
  const through = precedingAnswer(history, unread, seen)
  useLayoutEffect(() => {
    if (through > seen) outbox.reveal(through)
  }, [outbox, through, seen])
  const waiting = unread?.filter(item => item.sequence > through)
  const next = waiting?.[0]
  const [id, side] = next?.key.split(':') ?? []
  const row = next && history.find(turn => turn.id === id)
  // A fast first delivery may share its snapshot with the model receipt.
  // Pace only that live command, never an old unread item on login.
  const source = outgoing && history.find(turn => turn.id === outgoing)
  const observed = useRef<{ box: Outbox; id: string; at: number }>()
  const read = source && source.modelReadAt && Number.isFinite(Date.parse(source.modelReadAt)) ? source.id : undefined
  const bundled = !!(id && read && source && (id === read || id === source.answeredBy))
  useLayoutEffect(() => {
    if (read && (observed.current?.id !== read || observed.current.box !== outbox)) {
      observed.current = { box: outbox, id: read, at: performance.now() }
    }
  }, [read, outbox])
  const copy = side === 'ack' ? row?.acknowledgement : row?.reply.text
  const delay = 650 + Math.min(1450, (copy?.length ?? 0) * 24)
  const sequence = next?.sequence
  const last = shown?.at
  useLayoutEffect(() => {
    if (sequence === undefined || through > seen) return
    const reveal = () => outbox.reveal(sequence)
    let timer: number
    function resume() {
      window.clearTimeout(timer)
      if (document.hidden) return
      const firstFrame = bundled && observed.current ? observed.current.at + 170 - performance.now() : 0
      const remaining = Math.max(firstFrame, last === undefined ? 0 : last + delay - Date.now())
      if (remaining <= 0) reveal()
      else timer = window.setTimeout(reveal, remaining)
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [outbox, sequence, last, delay, bundled, through, seen])

  if (!inbox || !waiting?.length) return { turns: history, displayed: inbox }
  const hidden = new Set(waiting.map(item => item.key))
  const turns: InkTurn[] = []
  for (const turn of history) {
    const ack = hidden.has(turn.id + ':ack')
    const reply = hidden.has(turn.id + ':ink')
    if (!ack && !reply) turns.push(turn)
    else {
      const acknowledgement = ack ? undefined : turn.acknowledgement
      if (turn.message || turn.image || turn.attachmentNames?.length || acknowledgement) {
        turns.push({ ...turn, acknowledgement, reply: reply ? { text: '' } : turn.reply })
      }
    }
  }
  return { turns, displayed: { ...inbox, received: through }, typing: true }
}

// Both greetings are committed together. Reveal each delivery only once,
// and never acknowledge the second one while the dots are still on screen.
export function useMessageSequence(outbox: Outbox, local: ReturnType<Outbox['read']>, history: InkTurn[], view?: InkView): Sequence {
  const outgoing = local.arrival
  const inbox = view?.inbox
  const only = history.length === 1 ? history[0] : undefined
  const greeting = only?.reply.component?.kind === 'greeting' && inbox?.received === 2 ? only : undefined
  const deliveries = useDeliveries(outbox, local.shown, history, inbox, greeting ? undefined : view?.unread, outgoing?.id)
  const [opened, setOpened] = useState<{ id: string; step: number }>()
  const step = greeting ? Math.max(inbox!.seen, opened?.id === greeting.id ? opened.step : 0) : 2
  const intro = step < 2 ? greeting?.id : undefined
  useEffect(() => {
    if (!intro) return
    const id = intro
    let timer: number
    function resume() {
      window.clearTimeout(timer)
      if (!document.hidden) timer = window.setTimeout(() => {
        setOpened({ id, step: step + 1 })
      }, step ? 1150 : 640)
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [intro, step])

  // Let an outgoing bubble settle before appending a fast local answer.
  // This changes presentation only. Dispatch and persistence never wait.
  const arrival = step === 1 ? intro : outgoing?.id
  const until = step === 1 ? undefined : outgoing?.until
  const [settled, setSettled] = useState('')
  useEffect(() => {
    if (!arrival) return
    const timer = window.setTimeout(() => setSettled(arrival), until ? Math.max(0, until - Date.now()) : 350)
    return () => window.clearTimeout(timer)
  }, [arrival, until])
  if (intro && greeting && inbox) {
    const staged = { ...greeting, pending: true, acknowledgement: step ? greeting.acknowledgement : undefined }
    return { turns: [staged], displayed: { ...inbox, received: step }, opening: true,
      composing: step === 1 && settled !== intro ? intro : undefined }
  }
  const last = deliveries.turns.at(-1)
  if (last && last.id === outgoing?.id && settled !== outgoing.id && outgoing.until > Date.now() &&
      !(last.modelReadAt && visibleAnswer(last)) &&
      (last.message !== undefined || last.image || last.attachmentNames?.length)) {
    const sent = { ...last, pending: true, acknowledgement: undefined }
    return { turns: [...deliveries.turns.slice(0, -1), sent], composing: last.id }
  }
  return deliveries
}
