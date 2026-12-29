import { activityCopy, type ActivityState, type InkActivity } from '../../../../shared/ink-activity'
import type { InkTurn } from '../../../../shared/contracts/ink-assistant'
import { repeatLabels } from './use-activity-panel'

export type EventItem = {
  row: InkTurn
  title: string
  state?: ActivityState
  summary: string
  queued?: boolean
  reply?: InkTurn
}
export const stateLabels = { running: '进行中', done: '已完成', attention: '需要关注', cancelled: '已取消' }
const clock = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
export function timestamp(at: string) {
  const time = Date.parse(at)
  return Number.isFinite(time) ? clock.format(time) : undefined
}

export function eventItem(row: InkTurn, activity: InkActivity, reply?: InkTurn): EventItem {
  const component = row.reply.component
  const queued = activity.state === 'running' && component?.kind === 'task' && component.status === 'queued'
  const repeat = component?.kind === 'reminder' && component.repeat
  const summary = row.withdrawing ? '正在撤回…' : queued ? '排队中，尚未开始' : activity.summary
  return { row, state: activity.state, title: activity.title, queued, reply,
    summary: repeat ? repeatLabels[repeat] + ' · ' + summary : summary }
}

export function activityItems(rows: InkTurn[], indexed: Map<string, InkTurn>) {
  const items: EventItem[] = []
  for (const row of rows) {
    const card = row.reply.component
    if (row.activity) items.push(eventItem(row, row.activity, row.answeredBy ? indexed.get(row.answeredBy) : undefined))
    // A late reply can precede its request in the loaded history. Its existence
    // alone does not tell us whether the underlying task succeeded.
    else if (row.resultOf && !indexed.has(row.resultOf) && (card?.kind === 'task' || card?.kind === 'picture')) {
      items.push({ row, title: card.kind === 'task' ? card.target.title : '插图', summary: activityCopy(row.reply.text) })
    }
  }
  return items
}

// A quoted ancestor does not bring along its other replies or an entire novel.
export function activityConversation(turns: InkTurn[], selected: string) {
  const indexed = new Map(turns.map(row => [row.id, row]))
  const root = indexed.get(selected)
  if (!root) return
  const item = activityItems([root], indexed)[0]
  if (!item) return
  const related = new Set([selected])
  const children = new Map<string, string[]>()
  for (const row of turns) {
    const parent = row.resultOf ?? row.replyTo?.turnId
    if (!parent || row.activity) continue
    if (row.resultOf && indexed.get(parent)?.answeredBy !== row.id) continue
    const group = children.get(parent) ?? []
    group.push(row.id)
    children.set(parent, group)
  }
  for (const id of related) {
    for (const child of children.get(id) ?? []) related.add(child)
  }
  const source = root.replyTo
  const messages: InkTurn[] = []
  for (const row of turns) {
    if (related.has(row.id)) messages.push(row)
    else if (row.id === source?.turnId) {
      // A quote targets a single side, never the other participant's message,
      // the ancestor's card controls, or another pending operation.
      const { id, at, reactions } = row
      const quote: InkTurn = { id, at, reactions, reply: { text: '' } }
      if (source.side === 'user') {
        const { message, image, attachmentNames, contextLabels } = row
        messages.push({ ...quote, message, image, attachmentNames, contextLabels })
      } else if (source.side === 'ack') messages.push({ ...quote, acknowledgement: row.acknowledgement, ackAt: row.ackAt })
      else if (!row.pending) messages.push({ ...quote, reply: row.reply, replyAt: row.replyAt })
    }
  }
  return { id: selected, title: item.title, turns: messages }
}
