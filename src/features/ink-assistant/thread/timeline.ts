import type { InkSource, InkTurn, InkView } from '../../../../shared/contracts/ink-assistant'

export function userTurn(turn: InkTurn) {
  return !!(turn.message || turn.image || turn.attachmentNames?.length)
}

export function lastUser(turns: InkTurn[]) {
  for (let i = turns.length - 1; i >= 0; i--) if (userTurn(turns[i])) return turns[i].id
  return null
}

export function visibleAnswer(turn: InkTurn) {
  return !!(turn.acknowledgement || !turn.pending && (turn.reply.text.trim() || turn.reply.component || turn.reply.links?.length))
}

export function hasVisibleAnswer(turns: InkTurn[], turn: InkTurn) {
  return visibleAnswer(turn) || turns.some(row => !userTurn(row) && visibleAnswer(row) &&
    (row.id === turn.answeredBy || row.resultOf === turn.id || row.modelMessageOf === turn.id) &&
    (!turn.resentAt || Date.parse(row.replyAt ?? row.at) >= Date.parse(turn.resentAt)))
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

export function receiptFor(turns: InkTurn[], latest: string | null, phone: boolean, deliveredAt?: string) {
  if (!latest || lastUser(turns) !== latest) return
  const turn = turns.find(row => row.id === latest)
  if (!turn || !acceptsReceipt(turn) || deliveredAt && deliveredAt !== (turn.resentAt ?? turn.at)) return
  if (turn.modelReadAt && Number.isFinite(Date.parse(turn.modelReadAt)) &&
      (!turn.resentAt || Date.parse(turn.modelReadAt) >= Date.parse(turn.resentAt))) {
    return { id: latest, at: turn.modelReadAt, label: '已读' }
  }
  if (deliveredAt && (phone || !hasVisibleAnswer(turns, turn))) return { id: latest, at: deliveredAt, label: '已送达' }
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
