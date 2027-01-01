import { activityName, activityStep, type ActivityKind, type ActivityState, type InkActivity } from '../../../shared/ink-activity.js'
import { workAction } from './activity-title.js'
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

function completed(title: string): InkActivity['steps'][number] {
  return { side: 'ack', title, state: 'done', nonNavigable: true }
}

// Compute the list from the *readable* original turns. A view never starts,
// replays or polls a job. A withdrawal, retry or reaction has no second row.
export function describeActivity(row: RecordEntry, active: ReadonlySet<string>): InkActivity | undefined {
  const { turn, picture, delivery, phase } = row
  const { component: card } = turn.reply
  if (row.hidden || row.followUp || row.withdrawing || (!turn.message && !turn.attachmentNames?.length && !turn.image && !picture && !delivery) || turn.reply.reaction) return
  if (row.workStage) {
    const state = row.workStage === 'reviewing' ? 'running' : ['paused', 'blocked', 'waiting'].includes(row.workStage)
      ? 'attention' : row.workStage as 'running' | 'done' | 'cancelled'
    const title = ({ running: '正在核对内容', paused: '已暂停', waiting: '等待你的答复', blocked: '需要核对进度',
      reviewing: '正在整理回复', cancelled: '已取消', done: '已整理完成' })[row.workStage]
    return { kind: 'organizing', title: '整理创作资料', summary: title, state,
      steps: [{ side: 'ack', nonNavigable: true, title, state }] }
  }
  let kind: ActivityKind
  let state: ActivityState = phase === 'done' ? 'done' : 'running'
  let stage: string | undefined
  let needsInput: InkActivity['needsInput']
  const milestones: InkActivity['steps'] = []
  const confirmed = row.trace?.kind === 'actionConfirm' || row.trace?.kind === 'studioConfirm' ||
    !!row.confirmedAction || picture?.permission?.kind === 'click'
  if (delivery && card?.kind === 'task') {
    kind = delivery.mode === 'search' ? 'searching' : delivery.mode === 'cover' ? 'cover' : 'assigning'
    state = card.status === 'attention' ? 'attention' : card.status === 'withdrawn' ? 'cancelled' :
      card.status === 'done' ? 'done' : 'running'
    const waiting = !!row.approvalId && row.approvalId === row.answeredBy && state === 'attention'
    if (phase === 'cancel-pending' || card.status === 'pending' || phase === 'unknown') {
      state = 'running'
      stage = phase === 'cancel-pending' ? '正在核对撤回结果' : '尚未确认是否送达'
    } else if (waiting) {
      const status = row.trace?.taskStatus
      if (status === 'approval' || status === 'question') needsInput = status
      stage = needsInput === 'approval' ? '等待你确认' : needsInput === 'question' ? '等待你回答' : '等待你确认或回答'
    } else if (card.status === 'queued') {
      stage = '已排队，尚未开始'
    } else if (state === 'done' && (kind === 'cover' && !card.result?.covers?.length ||
      kind === 'searching' && !card.result?.sources?.length)) {
      state = 'attention'
      stage = kind === 'cover' ? '会话已回复，暂未取到封面' : '会话已回复，暂未取到来源'
    }
    if (confirmed && phase !== 'unknown' && (waiting || card.status === 'running' || card.status === 'done')) {
      milestones.push(completed('已交给创作会话'))
    }
  } else if (picture) {
    kind = picture.shape === 'jacket' ? 'cover' : 'drawing'
    const target = picture.coverTarget
    const bound = kind === 'cover' && target && target.id === row.scope
    if (bound) milestones.push(completed('已核对目标作品'))
    if (row.outcome === 'cancelled') state = 'cancelled'
    else if (row.waitingForPicture) stage = '等待上一张图片返回'
    else if (phase === 'unknown') stage = '尚未收到绘图结果'
    else if (state === 'done' && card?.kind !== 'picture') {
      state = 'attention'
      stage = '未收到可展示的图片'
    } else if (state === 'done' && card?.kind === 'picture' && picture.asset && picture.asset.url === card.url) {
      milestones.push(completed(kind === 'cover' ? '已生成候选封面' : '已生成插图'))
      // The generated asset, delivery and application are distinct receipts.
      // Neither the author's request to apply nor a text response proves a write.
      if (bound && picture.applied === target.id && card.applied?.novelId === target.id) {
        milestones.push(completed('封面已发到对话'))
        stage = '已设为作品封面'
      } else if (bound && picture.apply && !card.applied && turn.reply.statusText) {
        milestones.push(completed('封面已发到对话'))
        state = 'attention'
        stage = '封面未更换'
      }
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
  } else if (phase === 'pending' && turn.modelReadAt && (turn.attachmentNames?.length || turn.image)) {
    kind = 'attachment'
  } else if (phase === 'pending' && row.chatRetry) {
    kind = 'thinking'
  } else return
  const title = kind === 'assigning' && delivery ? '交给「' + delivery.target.title + '」' : activityName(kind)
  const action = !stage && state === 'running' && !turn.reply.failure && (!delivery || card?.kind === 'task' && card.status === 'running')
    ? workAction(row, kind, row.workTitle) : undefined
  const workTitle = action && '正在' + action
  stage ??= workTitle ?? activityStep(kind, state)
  const updates = readUpdates(row)
  if (row.sentMessages && !turn.acknowledgement) updates.unshift(completed('已回应你的请求'))
  updates.push(...milestones)
  if (card?.kind === 'task' && (state === 'done' || state === 'attention')) {
    const count = kind === 'cover' ? card.result?.covers?.length : kind === 'searching' ? card.result?.sources?.length : undefined
    if (count) updates.push({ side: 'ack', title: kind === 'cover' ? '收到候选封面' : '收到资料来源',
      summary: kind === 'cover' ? count + ' 张候选图' : count + ' 条来源', state: 'done', nonNavigable: true })
  }
  const steps: InkActivity['steps'] = [confirmed
    ? { side: 'user', title: picture ? '已确认绘图请求' : '已确认委托', state: 'done', nonNavigable: true }
    : { side: 'user', title: picture ? '已收到绘图请求' : '已收到你的消息', state: 'done' }]
  const ongoingAck = state === 'running' && !updates.length
  if (turn.acknowledgement) steps.push({ side: 'ack', title: ongoingAck ? stage : '已回应你的请求', state: ongoingAck ? 'running' : 'done' })
  steps.push(...updates)
  if (!ongoingAck || !turn.acknowledgement) {
    steps.push({ side: 'ink', title: stage, state })
  }
  return { kind, title, state, summary: stage, steps, ...(workTitle && { workTitle }), ...(needsInput && { needsInput }) }
}
