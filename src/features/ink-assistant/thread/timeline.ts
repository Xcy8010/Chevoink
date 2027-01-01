import type { InkSource, InkTurn, InkView } from '../../../../shared/contracts/ink-assistant'

export function userTurn(turn: InkTurn) {
  return !!(turn.message || turn.image || turn.attachmentNames?.length)
}

function lastInput(turns: InkTurn[]) {
  for (let i = turns.length - 1; i >= 0; i--) if (userTurn(turns[i])) return turns[i]
}

export function lastUser(turns: InkTurn[]) {
  return lastInput(turns)?.id ?? null
}

function acceptsReceipt(turn: InkTurn) {
  const { reply, pending, withdrawing } = turn
  if (withdrawing || reply.failure || reply.component?.kind === 'task' && reply.component.status === 'withdrawn') return false
  // Only the live, running server placeholder is allowed to carry "unanswered".
  // The same delivery on a terminal/unknown row is never proof of a receipt.
  if (reply.component?.kind === 'recheck' || reply.delivery) {
    return !!pending && reply.delivery === 'unanswered' && reply.component?.kind === 'recheck' && !reply.component.request
  }
  return true
}

// Inspect the unprojected live page before local pacing can mask a failure,
// create a pending state or append an optimistic row with a reused retry id.
export const admissionMs = 360
export function admission(view: Pick<InkView, 'turns' | 'latestUserTurnId'>) {
  const latest = view.latestUserTurnId === undefined ? lastUser(view.turns) : view.latestUserTurnId
  const turn = latest && view.turns.find(row => row.id === latest)
  if (!turn || !userTurn(turn) || !acceptsReceipt(turn)) return { latestUserTurnId: null }
  const at = turn.resentAt ?? turn.at
  return { latestUserTurnId: latest, deliveredAt: Number.isFinite(Date.parse(at)) ? at : undefined }
}

function modelRead(turn: InkTurn) {
  return [turn.modelHandedAt, turn.modelReadAt].find(at => at && Date.parse(at) >= Date.parse(turn.resentAt ?? turn.at))
}

// A confirmed drawing has an execution id but no authored user message.
// It can show real progress without authorizing a model read receipt.
function foregroundWork(turn: InkTurn) {
  if (!turn.pending) return ''
  const { activity, reply } = turn
  // A paid drawing accepted via a button has no authored chat message.
  // Its own pending recheck is distinct from inspecting an older request.
  const drawing = activity?.kind === 'cover' || activity?.kind === 'drawing'
  const liveDraw = drawing && !turn.withdrawing && !reply.failure && !reply.delivery &&
    reply.component?.kind === 'recheck' && !reply.component.request
  if (!liveDraw && !acceptsReceipt(turn)) return ''
  if (activity && (activity.state !== 'running' || activity.kind === 'watch' || activity.kind === 'reminder')) return ''
  if (reply.component?.kind === 'task' && reply.component.status !== 'pending') return ''
  if (drawing) return activity.kind
  if (turn.drawing) return 'drawing'
  if (!userTurn(turn)) return ''
  if (activity && activity.kind !== 'thinking') return activity.kind
  return modelRead(turn) ? 'thinking' : ''
}

export function replying(turn: InkTurn) {
  return !!foregroundWork(turn)
}

// Plain task receipts live in the activity panel. A summary or an asset
// still has its own message in the main conversation.
export function statusOnlyTask(reply?: InkTurn['reply']) {
  const task = reply?.component
  if (!reply?.status || task?.kind !== 'task') return
  const result = task.result
  if (!result?.summary && !result?.covers?.length && !result?.sources?.length) return task
}

// A single live aggregate reuses the header's existing animation. It carries
// no server-provided copy and never enters the transcript's typing clock.
export function backgroundWork(working?: InkView['working']) {
  switch (working) {
    case 'planning': return { work: 'organizing', workTitle: '正在梳理思路' }
    case 'checking': return { work: 'checking', workTitle: '正在核对内容' }
    case 'assembling': return { work: 'information', workTitle: '正在整理回复' }
  }
}

// Only the current live page can supply lower-priority statuses, never a
// historical page. The foreground turn always keeps its own read timing.
export function threadWork(live: InkTurn[], pending: InkTurn | undefined, considering: boolean, working?: InkView['working']) {
  if (pending) {
    const work = foregroundWork(pending)
    return { work, workTitle: work && work === pending.activity?.kind ? pending.activity.workTitle : undefined }
  }
  if (considering) return { work: 'thinking' }
  const background = backgroundWork(working)
  if (background) return background
  for (let i = live.length - 1; i >= 0; i--) {
    const row = live[i]
    const card = row.reply.component
    if (card?.kind !== 'task' || row.withdrawing || row.reply.failure || row.reply.delivery ||
        row.activity && row.activity.state !== 'running') continue
    if (card.status === 'running') return { work: 'taskRunning', workTitle: row.activity?.workTitle }
    if (card.status === 'queued') return { work: 'taskQueued' }
  }
  return { work: '' }
}

export function receiptFor(turns: InkTurn[], latest: string | null, _phone: boolean, deliveredAt?: string) {
  if (!latest || lastUser(turns) !== latest) return
  const turn = turns.find(row => row.id === latest)
  if (!turn || !acceptsReceipt(turn) || deliveredAt && deliveredAt !== (turn.resentAt ?? turn.at)) return
  const at = modelRead(turn)
  if (at) {
    return { id: latest, at, label: '已读' }
  }
  if (deliveredAt) return { id: latest, at: deliveredAt, label: '已送达' }
}

export type Playback = { head: InkTurn[]; live: boolean; paused: boolean; hidden?: boolean; scope?: object; full?: boolean }
type Handoff = {
  full?: boolean; input?: string; read: string; queued: Set<string>; dotsAt: number; revealAt: number; reading: boolean
}
// Only an in-flight interval can cross from the popup to the workspace.
// Never retain the old surface, the repaint callback or a running timer.
const handoffs = new WeakMap<object, Handoff>()
const typingInterval = 420

// Separate deliveries can share one server snapshot or even one turn.
// Keep only keys, never text, so a withdrawal or replacement wins immediately.
function speechKeys(head: InkTurn[]) {
  const keys = new Set<string>()
  for (const { id, acknowledgement, reply, pending, withdrawing } of head) {
    if (withdrawing || reply.failure || !pending && reply.delivery) continue
    if (acknowledgement) keys.add(id + ':ack')
    if (pending || reply.component?.kind === 'greeting' || reply.component?.kind === 'books') continue
    if (reply.component?.kind === 'picture' || !reply.status && (reply.text.trim() || reply.links?.length)) {
      keys.add(id + ':ink')
    }
  }
  return keys
}

// One clock for the whole live transcript, including a batch whose parent
// has already finished. Only a repaint can advance it, one bubble at a time.
export function replyRhythm(repaint: () => void) {
  let known: Set<string> | undefined
  let queued = new Set<string>()
  let input: string | undefined
  let read = ''
  let dotsAt = 0
  let revealAt = 0
  let reading = false
  let resuming = false
  let timer: number | undefined
  let deadline = 0
  function schedule(at = 0) {
    if (deadline === at) return
    window.clearTimeout(timer)
    deadline = at
    if (at) timer = window.setTimeout(() => {
      deadline = 0
      repaint()
    }, Math.max(0, at - Date.now()))
  }
  return {
    dispose: () => schedule(),
    update(turns: InkTurn[], receipt: ReturnType<typeof receiptFor>, waiting: boolean, admitted?: string, playback?: Playback) {
      const now = Date.now()
      const current = lastInput(turns)
      const author = current && current.id + ':' + (current.resentAt ?? '') + ':' + acceptsReceipt(current)
      const nextRead = receipt?.label === '已读' ? receipt.id + ':' + receipt.at : ''
      const keys = speechKeys(playback?.head ?? turns)
      const scope = playback?.scope
      const previous = known
      const live = previous && (!playback || playback.live && !playback.paused && !playback.hidden)
      const saved = !previous && scope && handoffs.get(scope)
      if (live || playback?.paused) resuming = false
      else if (playback?.hidden && previous && queued.size) resuming = true
      else if (saved && saved.full !== playback?.full && saved.input === author && now < saved.dotsAt + typingInterval) {
        // A cached head may render several times before revalidation.
        resuming = true
        ;({ input, queued, read, dotsAt, revealAt, reading } = saved)
      }
      const sameRead = reading && read === nextRead && !queued.size && !playback?.paused
      if (input !== author || !resuming && !live && !sameRead) {
        resuming = false
        queued = new Set()
        dotsAt = revealAt = 0
        reading = false
      }
      input = author
      const continuing = previous && (live || resuming && queued.size)
      queued = new Set([...keys].filter(key => queued.has(key) || continuing && !previous.has(key)))
      known = playback?.paused ? undefined : keys

      if (playback?.paused) waiting = false
      if (nextRead && nextRead !== read && (current?.pending && waiting || queued.size)) {
        dotsAt = now + 720
        revealAt = 0
        reading = true
      }
      read = nextRead
      const first = queued.values().next().value
      // A coalesced admission has its own brief delivered frame. Wait for
      // the real read timestamp before starting this request's clock.
      const hold = playback?.hidden || admitted && current?.id === admitted
      const ready = revealAt ? now >= revealAt : !dotsAt
      if (!hold && first && ready) {
        queued.delete(first)
        dotsAt = now + 920
        revealAt = 0
        reading = false
      }
      const more = !hold && (waiting || !!queued.size)
      const dots = more && now >= dotsAt
      // Start from the actual dots frame. A throttled timeout (or a hidden
      // tab) cannot count as time the reader saw the indicator.
      if (!dots) revealAt = 0
      else if (!revealAt) revealAt = now + typingInterval
      schedule(more && !dots ? dotsAt : dots && queued.size ? revealAt : 0)
      if (scope && !playback.paused) {
        if (now < (revealAt || dotsAt + typingInterval)) handoffs.set(scope, { full: playback.full, input, read, queued, dotsAt, revealAt, reading })
        else handoffs.delete(scope)
      }
      return { waiting: dots, hideRead: !!read && !(reading && more && !dots), queued }
    },
  }
}

export function timeOf(turn: InkTurn, side: InkSource['side']) {
  return (side === 'ink' ? turn.replyAt : side === 'ack' ? turn.ackAt : undefined) ?? turn.resentAt ?? turn.at
}

export function lastTime(turn?: InkTurn) {
  if (!turn) return
  return timeOf(turn, !turn.pending && !turn.reply.delivery && (turn.reply.text || turn.reply.component || turn.reply.links?.length)
    ? 'ink' : turn.acknowledgement ? 'ack' : 'user')
}

const two = (n: number) => String(n).padStart(2, '0')
export function clock(date: Date) {
  return Number.isFinite(date.getTime()) ? two(date.getHours()) + ':' + two(date.getMinutes()) : ''
}

export function groupLabel(date: Date, phone: boolean, now: Date) {
  const time = clock(date)
  if (!time) return ''
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const day = date.toDateString() === now.toDateString() ? '今天' : date.toDateString() === yesterday.toDateString() ? '昨天'
    : (now.getFullYear() === date.getFullYear() ? '' : date.getFullYear() + '年') + (date.getMonth() + 1) + '月' + date.getDate() + '日'
  const hour = date.getHours()
  return day + ' ' + (phone ? (hour % 12 || 12) + ':' + two(date.getMinutes()) + (hour < 12 ? ' 上午' : ' 下午') : time)
}

export function startsGroup(previous: Date | undefined, date: Date) {
  return Number.isFinite(date.getTime()) && (!previous || date.toDateString() !== previous.toDateString() ||
    date.getTime() - previous.getTime() > 300_000)
}
