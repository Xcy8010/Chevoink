import { activityName, activityStep, type ActivityKind, type ActivityState, type InkActivity } from '../../../shared/ink-activity.js'
import type { RecordEntry } from './store.js'

// A successful query may return zero matches. Publish only the receipt, never
// its arguments, results, identifiers or the reason for a rejected call.
function readUpdates(row: RecordEntry): InkActivity['steps'] {
  const updates: InkActivity['steps'] = []
  if (!row.tools || row.tools.private || row.privateReceipt || row.accountContext) return updates
  for (const step of row.tools.steps) {
    if (step.source !== 'model' || !step.readOnly || step.state !== 'ok' || step.error || step.commit === 'failed') continue
    let title: string
    switch (step.name) {
      case 'ink_find': title = step.subject === 'chapter' ? '已查询章节' : '已收到检索结果'; break
      case 'chapter_read':
        title = step.reading === 'title' ? '已查询章节标题' : step.reading === 'selection' ? '已查询章节选区' :
          step.reading === 'excerpt' ? '已查询章节原文' : '已查询章节'
        break
      case 'account_books_count': title = '已查询作品数量'; break
      case 'workspace_context': title = '已查询创作环境'; break
      case 'studio_progress': title = '已查询创作进度'; break
      case 'studio_task_status': title = '已查询任务状态'; break
      default: continue
    }
    updates.push({ side: 'ack', title, state: 'done', nonNavigable: true })
  }
  return updates
}

// Compute the list from the *readable* original turns. A view never starts,
// replays or polls a job. A withdrawal, retry or reaction has no second row.
export function describeActivity(row: RecordEntry, active: ReadonlySet<string>): InkActivity | undefined {
  const { turn, picture, delivery, phase } = row
  const { component: card } = turn.reply
  if (row.hidden || row.followUp || row.withdrawing || !turn.message || turn.reply.reaction) return
  let kind: ActivityKind
  let state: ActivityState = phase === 'done' ? 'done' : 'running'
  let stage: string | undefined
  if (delivery && card?.kind === 'task') {
    kind = delivery.mode === 'search' ? 'searching' : delivery.mode === 'cover' ? 'cover' : 'assigning'
    state = card.status === 'attention' ? 'attention' : card.status === 'withdrawn' ? 'cancelled' :
      card.status === 'done' ? 'done' : 'running'
    if (phase === 'cancel-pending' || card.status === 'pending' || phase === 'unknown') {
      state = 'running'
      stage = phase === 'cancel-pending' ? '正在核对撤回结果' : '尚未确认是否送达'
    } else if (row.approvalId && row.approvalId === row.answeredBy && state === 'attention') {
      stage = '等待你确认或回答'
    } else if (card.status === 'queued') {
      stage = '已排队，尚未开始'
    } else if (state === 'done' && (kind === 'cover' && !card.result?.covers?.length ||
      kind === 'searching' && !card.result?.sources?.length)) {
      state = 'attention'
      stage = kind === 'cover' ? '会话已回复，暂未取到封面' : '会话已回复，暂未取到来源'
    }
  } else if (picture) {
    kind = picture.shape === 'jacket' ? 'cover' : 'drawing'
    if (row.outcome === 'cancelled') state = 'cancelled'
    else if (row.waitingForPicture) stage = '等待上一张图片返回'
    else if (phase === 'unknown') stage = '尚未收到绘图结果'
    else if (state === 'done' && card?.kind !== 'picture') {
      state = 'attention'
      stage = '未收到可展示的图片'
    }
  } else if (card?.kind === 'reminder' || card?.kind === 'watch') {
    kind = card.kind
    // The clock passing the due time alone is never evidence of delivery.
    state = row.outcome ?? (active.has(card.agreementId) ? 'running' : 'cancelled')
  } else if (row.tools && row.work) {
    // Transient tool rounds are neither durable tasks nor proof of success.
    // Never derive a public status from prompt text, call arguments or data.
    if (phase !== 'pending') return
    kind = row.work
  } else if (row.work && (phase === 'pending' || phase === 'done' && row.context && !turn.reply.delivery)) {
    kind = row.work
  } else if (phase === 'pending' && row.chatRetry) {
    kind = 'thinking'
  } else return
  const title = kind === 'assigning' && delivery ? '交给「' + delivery.target.title + '」' : activityName(kind)
  stage ??= activityStep(kind, state)
  const updates = readUpdates(row)
  if (card?.kind === 'task' && (state === 'done' || state === 'attention')) {
    const count = kind === 'cover' ? card.result?.covers?.length : kind === 'searching' ? card.result?.sources?.length : undefined
    if (count) updates.push({ side: 'ack', title: kind === 'cover' ? '收到候选封面' : '收到资料来源',
      summary: kind === 'cover' ? count + ' 张候选图' : count + ' 条来源', state: 'done', nonNavigable: true })
  }
  const steps: InkActivity['steps'] = [{ side: 'user', title: '已收到你的消息', state: 'done' }]
  const ongoingAck = state === 'running' && !updates.length
  if (turn.acknowledgement) steps.push({ side: 'ack', title: ongoingAck ? stage : '已回应你的请求', state: ongoingAck ? 'running' : 'done' })
  steps.push(...updates)
  if (!ongoingAck || !turn.acknowledgement) {
    steps.push({ side: 'ink', title: stage, state })
  }
  return { kind, title, state, summary: stage, steps }
}
