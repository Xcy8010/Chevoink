import { activityCopy, activityName, activityStep, type ActivityKind, type ActivityState, type InkActivity } from '../../../shared/ink-activity.js'
import type { RecordEntry } from './store.js'

// Compute the list from the *readable* original turns. A view never starts,
// replays or polls a job. A withdrawal, retry or reaction has no second row.
export function describeActivity(row: RecordEntry, active: ReadonlySet<string>): InkActivity | undefined {
  const { turn, picture, delivery, phase } = row
  const { component: card } = turn.reply
  if (row.hidden || row.followUp || row.withdrawing || !turn.message || turn.reply.reaction) return
  let kind: ActivityKind
  let state: ActivityState = phase === 'done' ? 'done' : 'running'
  let summary = turn.reply.text
  if (delivery && card?.kind === 'task') {
    kind = delivery.mode === 'search' ? 'searching' : delivery.mode === 'cover' ? 'cover' : 'assigning'
    state = card.status === 'attention' ? 'attention' : card.status === 'withdrawn' ? 'cancelled' :
      card.status === 'done' ? 'done' : 'running'
    if (card.result?.summary) summary = card.result.summary
  } else if (picture) {
    kind = picture.shape === 'jacket' ? 'cover' : 'drawing'
    if (state === 'done' && card?.kind !== 'picture') state = 'cancelled'
  } else if (card?.kind === 'reminder' || card?.kind === 'watch') {
    kind = card.kind
    // The clock passing the due time alone is never evidence of delivery.
    state = row.outcome ?? (active.has(card.agreementId) ? 'running' : 'cancelled')
    summary = card.text
  } else if (row.work && (row.context || phase !== 'done')) {
    kind = row.work
  } else return
  const title = kind === 'assigning' && delivery ? '交给「' + delivery.target.title + '」' : activityName(kind, turn.message)
  const stage = activityStep(kind, state)
  if (card?.kind === 'recheck' || phase === 'pending' || card?.kind === 'picture') summary = stage
  const steps: InkActivity['steps'] = [{ side: 'user', title: '已收到你的消息', state: 'done' }]
  if (turn.acknowledgement) steps.push({ side: 'ack', title: activityStep(kind, 'running'), state: state === 'running' ? 'running' : 'done' })
  if (state !== 'running' || !turn.acknowledgement) {
    steps.push({ side: 'ink', title: stage, state })
  }
  return { kind, title, state, summary: activityCopy(summary) || stage, steps }
}
