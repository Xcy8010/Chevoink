import {localContextLabels} from '../../studio/context-display'
import type { InkAction, InkCommand, InkReply, InkTurn } from '../../../../shared/contracts/ink-assistant'
import { choiceMessage } from '../../../../shared/ink-dialogue'

export type Submission = {
  command: InkCommand
  prepare?: (approval: InkReply) => Promise<InkAction | undefined>
  deviceApplied?: true
}
type Local = { turn: InkTurn; awaitingEcho?: true; retry?: Submission; sending?: Submission }
type Arrival = { id: string }
type Snapshot = { shown?: { through: number; at: number }; slots: ReadonlyMap<string, Local | undefined>; checking: ReadonlySet<string>; sending: boolean; arrival?: Arrival; restored?: true }

// Text, including instructions to draw a new picture, can be sent while
// another request runs. Explicit actions and image revisions stay single-use.
export function ordinaryChat(action: InkAction) {
  return action.kind === 'chat' && !action.image?.revise && !action.coverQuestionId && !action.attachments
}

// Carry the authoring order over HTTP independently of response order and
// keep the same marker if a disconnected submission is retried.
export function bindDrawing(command: InkCommand, rows: InkTurn[]) {
  const { action } = command
  if (action.kind !== 'chat' || action.document || action.attachments || action.localOriginals || action.replyTo || action.image || action.coverQuestionId) return
  let latest: InkTurn | undefined
  for (let index = rows.length - 1; index >= 0; index--) {
    if (rows[index].pending && rows[index].drawing) { latest = rows[index]; break }
  }
  if (!latest?.drawing) return
  const { root, rank } = latest.drawing
  action.drawing = { root, rank: Math.max(rank + 1, Date.now()) }
}

function outgoing({ id, action }: InkCommand): InkTurn {
  return {
    ...(action.kind==='chat'&&action.contextRefs?.length?{contextLabels:localContextLabels(action.contextRefs)}:{}),
    attachmentNames: action.kind === 'chat' ? action.document ? [action.document.name] : action.attachments?.map(file => file.name) : undefined,
    drawing: action.kind === 'chat' ? action.drawing : undefined,
    id, at: new Date().toISOString(), message: 'text' in action ? action.text : choiceMessage(action),
    ...((action.kind === 'chat' ? action.buttonReply : choiceMessage(action)) && { buttonReply: true as const }),
    replyTo: action.kind === 'chat' ? action.replyTo : undefined,
    pending: true, reply: { text: '' },
  }
}

// The session owns this in-memory outbox, so replacing a popup with the
// workspace neither resends nor forgets its outstanding commands. Once the
// server echoes a row, only its id may still be needed as an ordering anchor.
export function createInkOutbox(owner: string | null, epoch?: number) {
  const observers = new Set<() => void>()
  const flights = new Set<string>()
  const checks = new Set<string>()
  const offers = new Map<string, string>()
  const settings = new Set<string>()
  const acknowledged = new Set<string>()
  const slots = new Map<string, Local | undefined>()
  let shown: Snapshot['shown']
  let arrival: Arrival | undefined
  let generation = 0
  let restored: true | undefined
  const snapshot = (): Snapshot => ({ slots: new Map(slots), checking: new Set(checks), sending: flights.size > 0, arrival, restored, shown })
  let state = snapshot()
  function update() {
    state = snapshot()
    for (const observe of observers) observe()
  }
  return {
    owner, epoch,
    read: () => state,
    generation: () => generation,
    // The popup and workspace share the same delivery clock across remounts.
    reveal(sequence: number) {
      if (shown && sequence <= shown.through) return
      shown = { through: sequence, at: Date.now() }
      update()
    },
    restore(rows: { command: InkCommand; at: string; before?: string }[]) {
      if (!rows.length) return
      const live = new Map(slots)
      slots.clear()
      for (const { command, at, before } of rows) {
        if (live.has(command.id)) continue
        const turn = { ...outgoing(command), at, pending: false, reply: { text: '', delivery: 'unanswered' as const } }
        slots.set(command.id, { turn, retry: { command } })
        if (before && !live.has(before)) {
          // A group of failed sends can share one later, successful anchor.
          slots.delete(before)
          slots.set(before, undefined)
        }
      }
      for (const [id, row] of live) slots.set(id, row)
      restored = true
      update()
    },
    subscribe(observe: () => void) {
      observers.add(observe)
      return () => { observers.delete(observe) }
    },
    start(submission: Submission, retry: boolean) {
      const { command } = submission
      const { id } = command
      const prior = slots.get(id)
      if (flights.has(id) || (retry && prior?.retry !== submission)) return false
      const action = command.action
      if (action.kind === 'actionCancel') {
        // A cancellation must reach the server while the original drawing
        // POST is still open. Never race a decision for the same offer, or
        // replace an unresolved submission with a different command ID.
        if (offers.has(action.offerId)) return false
        for (const item of slots.values()) {
          const other = item?.retry?.command
          if (other && other.id !== id && (other.action.kind === 'actionConfirm' || other.action.kind === 'actionCancel' ||
            other.action.kind === 'apply-cover') && other.action.offerId === action.offerId) return false
        }
      } else if (!ordinaryChat(action) && (flights.size || !retry && [...slots.values()].some(item => item?.retry))) return false
      if (action.kind === 'actionCancel' || action.kind === 'actionConfirm' || action.kind === 'apply-cover') offers.set(action.offerId, id)
      flights.add(id)
      if (!retry) arrival = { id }
      // Status checks and retransmission have no durable result yet. Keep
      // the failed submission recoverable across a reload until it settles.
      slots.set(id, prior
        ? { ...prior, turn: { ...prior.turn, pending: true, reply: { text: '' } } }
        : { turn: outgoing(command), sending: command.action.kind === 'chat' ? submission : undefined })
      update()
      return true
    },
    active: (id: string) => flights.has(id),
    // A saved turn already has its place in the transcript. Reserve only its
    // id across popup/workspace switches, without adding another local turn.
    check(id: string) {
      if (flights.has(id)) return false
      flights.add(id)
      checks.add(id)
      update()
      return true
    },
    checked(id: string, receipt?: InkReply) {
      if (!flights.delete(id)) return
      checks.delete(id)
      const local = slots.get(id)
      if (local && receipt && !local.retry && !receipt.absent && !receipt.deviceReady && !receipt.failure) {
        slots.set(id, receipt.delivery ? { turn: { ...local.turn, reply: receipt } }
          : { turn: { ...local.turn, reply: { text: '' } }, awaitingEcho: true })
      }
      update()
    },
    receiveSettings(id: string) {
      if (settings.has(id)) return false
      settings.add(id)
      if (settings.size > 128) settings.delete(settings.values().next().value!)
      return true
    },
    finish(submission: Submission, result: InkReply | 'uncertain' | undefined) {
      const { id, action } = submission.command
      if (!flights.delete(id)) return
      if ('offerId' in action && action.offerId && offers.get(action.offerId) === id) offers.delete(action.offerId)
      const local = slots.get(id)
      if (local) {
        if (!result) slots.delete(id)
        else if (result === 'uncertain' || result.delivery === 'not-sent' && !result.retryAttempt &&
          result.failure !== 'unknown' && result.failure !== 'stale' && result.component?.kind !== 'recheck' ||
          action.kind === 'chat' && !submission.prepare && !submission.deviceApplied &&
          (result.failure === 'unknown' || !result.failure &&
            (result.delivery === 'unanswered' || result.component?.kind === 'recheck'))) {
          if (arrival?.id === id) arrival = undefined
          const reply: InkReply = result === 'uncertain' ? { text: '', delivery: 'unanswered' } : result
          slots.set(id, { turn: { ...local.turn, pending: false, reply }, retry: submission })
        } else if (result.delivery || result.failure || result.component?.kind === 'recheck') {
          slots.set(id, { turn: { ...local.turn, pending: false, reply: result } })
        } else {
          // The POST identifies the command, not the position or id of its
          // reply. The next authoritative page may carry a separate tail row.
          slots.set(id, { turn: { ...local.turn, pending: false, reply: { text: '' } }, awaitingEcho: true })
        }
      }
      update()
    },
    reconcile(turns: ReadonlyMap<string, InkTurn>, receive?: (id: string, reply: InkReply) => void) {
      // A quick acknowledgement retires the provisional row, but a lost POST
      // may leave the final settings or inbox receipt to a later snapshot.
      for (const id of acknowledged) {
        const turn = turns.get(id)
        if (turn && !turn.pending) {
          acknowledged.delete(id)
          receive?.(id, turn.reply)
        }
      }
      let changed = false, anchor = false
      for (const [id, local] of slots) {
        const turn = turns.get(id)
        if (local && !turn) { anchor = true; continue }
        if (local && turn && receive) {
          if (!turn.pending) receive(id, turn.reply)
          else {
            acknowledged.add(id)
            if (acknowledged.size > 128) acknowledged.delete(acknowledged.values().next().value!)
          }
        }
        if (!anchor) { slots.delete(id); changed = true }
        else if (local) { slots.set(id, undefined); changed = true }
        anchor = false
      }
      if (changed) update()
    },
    clear() {
      generation++
      restored = undefined
      shown = undefined
      flights.clear()
      checks.clear()
      offers.clear()
      settings.clear()
      acknowledged.clear()
      slots.clear()
      arrival = undefined
      update()
    },
  }
}

// A younger command may already have a server acknowledgement while an
// earlier one is still on its way. Place the missing rows before that echo,
// preserving every server turn (including independent follow-ups) verbatim.
export function projectOutbox(history: InkTurn[], persisted: ReadonlyMap<string, InkTurn>, state: Snapshot) {
  const ephemeral = new Set<string>()
  const retries: Submission[] = []
  const before = new Map<string, InkTurn[]>()
  let tail: InkTurn[] = []
  for (const [id, local] of state.slots) {
    if (persisted.has(id)) {
      if (tail.length) { before.set(id, tail); tail = [] }
    } else if (local) {
      ephemeral.add(id)
      tail.push(local.turn)
      if (local.retry && !local.turn.pending) retries.push(local.retry)
    }
  }
  const checking = state.checking
  const visible = checking.size ? history.map(turn =>
    checking.has(turn.id) && !turn.pending && (turn.reply.delivery || turn.reply.component?.kind === 'recheck')
      ? { ...turn, pending: true, reply: { text: '' }, modelHandedAt: undefined, modelReadAt: undefined, drawing: undefined, activity: undefined } : turn) : history
  const rows = before.size ? visible.flatMap(turn => before.get(turn.id)?.concat(turn) ?? turn) : visible
  return { rows: tail.length ? rows.concat(tail) : rows, ephemeral, retries }
}
