import type { InkSource, InkTurn, InkView } from '../../../../shared/contracts/ink-assistant'

export function userTurn(turn: InkTurn) {
  return !!(turn.message || turn.image || turn.attachmentNames?.length)
}

export function lastUser(turns: InkTurn[]) {
  for (let i = turns.length - 1; i >= 0; i--) if (userTurn(turns[i])) return turns[i].id
  return null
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

// A delegated job updates its card in place. Only the current live page can
// supply this lower-priority status, never a cached history page or a timer.
export function threadWork(live: InkTurn[], pending: InkTurn | undefined, considering: boolean) {
  if (pending) {
    const work = foregroundWork(pending)
    return { work, workTitle: work && work === pending.activity?.kind ? pending.activity.workTitle : undefined }
  }
  if (considering) return { work: 'thinking' }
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

// One clock per live transcript. Timers only request a fresh render; they
// never introduce a reply or authorize a read. A repeated snapshot cannot
// restart the delay, and a completed turn cannot leave a timer behind.
export function replyRhythm(repaint: () => void) {
  let phase = ''
  let timer: number | undefined
  function clear() {
    window.clearTimeout(timer)
    timer = undefined
  }
  return {
    dispose: clear,
    update(turns: InkTurn[], receipt: ReturnType<typeof receiptFor>, waiting: boolean) {
      const read = receipt?.label === '已读' ? receipt : undefined
      const current = read && turns.find(t => t.id === read.id)
      let next = ''
      if (waiting && read && current?.pending) {
        let speech: InkTurn | undefined
        for (let i = turns.length - 1; i >= 0; i--) {
          const row = turns[i]
          if (row === current) break
          if (row.modelMessageOf === current.id && !row.reply.status && row.reply.text) {
            speech = row
            break
          }
        }
        if (speech || current.acknowledgement) next = 'answer:' + (speech?.id ?? current.id + ':' + current.ackAt)
        else next = 'read:' + current.id + ':' + read.at
      }
      if (phase !== next) {
        clear()
        phase = next
        if (next) timer = window.setTimeout(() => {
          timer = undefined
          repaint()
        }, next.startsWith('read:') ? 720 : 920)
      }
      return {
        waiting: waiting && timer === undefined,
        hideRead: !!current && (!current.pending || next.startsWith('answer:') || waiting && timer === undefined),
      }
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
