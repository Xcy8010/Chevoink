import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { InkAction, InkReply, InkTarget } from '../../../shared/contracts/ink-assistant.js'
import { MAIN_RUN_FILTER } from '../agent/main-run-filter.js'
import { visible } from './catalog-access.js'
import { accountToolsAllowed } from './account-context.js'
import type { Agreement, ControlJournal, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'
import { publish } from './inbox.js'

type Waiting = { kind: 'approval' | 'question'; key: string }
type State = { runId: string; queueId?: string; target: InkTarget; state: 'live' | 'done' | 'stopped'; waiting?: Waiting }
const taskList = ['task_context_list']
const active = ['queued', 'running', 'awaiting_approval'] as const
const prompt = (title: string, request: Waiting) => request.kind === 'question'
  ? '「' + title + '」有个问题等你回答。'
  : '「' + title + '」有一步需要你确认。'

// Bind to a specific main run, not a session's changing "latest" pointer.
// Rechecking cannot activate a paused run, authorize a tool or submit work.
export async function readTaskState(db: Prisma.TransactionClient, owner: string, novelId?: string,
  sessionId?: string, id?: string): Promise<State | 'ambiguous' | null> {
  if (!await accountToolsAllowed(db, owner, taskList)) return null
  const rows = await db.agentRun.findMany({
    where: { ...MAIN_RUN_FILTER, id, userId: owner, engine: 'loop', novelId, sessionId,
      ...(!id && !sessionId && { status: { in: [...active] } }),
      session: { ...visible(owner), novelId } },
    select: { id: true, status: true, novelId: true, taskRootId: true, session: { select: {
      id: true, title: true, novelId: true, novel: { select: { title: true } },
    } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: sessionId || id ? 1 : 2,
  })
  if (rows.length > 1) return 'ambiguous'
  const row = rows[0]
  if (!row || row.novelId !== row.session.novelId) return null
  const { session } = row
  const executing = active.some(status => status === row.status)
  const waiting = executing || row.status === 'completed'
    ? await (await import('./resume-points.js')).waitingForAuthor(db, owner, { ...row, sessionId: session.id }) : undefined
  if (!id && !executing && !waiting) return null
  const queue = (executing || waiting) && await db.agentQueuedRequest.findFirst({
    where: { userId: owner, sessionId: session.id, runId: row.id }, select: { id: true },
  })
  return { runId: row.id, ...(queue && { queueId: queue.id }), ...(waiting && { waiting }),
    target: { sessionId: session.id, novelId: session.novelId, title: session.title, novelTitle: session.novel.title },
    state: executing || waiting ? 'live' : row.status === 'completed' ? 'done' : 'stopped' }
}

type Chat = Extract<InkAction, { kind: 'chat' }>
const completion = /^(?:请|帮我|麻烦你)?(?:等)?(?:「([^「」\r\n]{1,160})」|(?:当前|这个|刚才的|这次|这[一]?章|原来?的?)?(?:创作|写作)?(?:任务|会话)?)?(?:写完|处理完|完成|结束|跑完|有结果|做好|做完|写好)(?:了|之后|以后|后|时)?[，,\s]*(?:记得|就|再)?(?:提醒我|叫我|跟我说|告诉我|通知我)(?:一声|一下|吧)?[。！!]*$/u
export async function taskWatch(tx: ControlJournal, studio: StudioBridge, owner: string, input: Chat, text: string,
  entry: RecordEntry, previous: RecordEntry | undefined, now: number): Promise<InkReply | undefined> {
  const match = completion.exec(text)
  if (!match) return
  if (!await studio.accountAllowed(owner, taskList)) return { text: '跟进任务需要查看会话列表，请先核对创作区权限。',
    links: [{ kind: 'settings', page: 'permissions' }] }
  entry.readTools = taskList
  let specific: string | undefined
  let { sessionId, novelId } = input
  const prior = previous?.delivery?.target
  if (prior && (!input.novelId || input.novelId === prior.novelId) && (!match[1] || match[1] === prior.title) && (!input.sessionId || input.sessionId === prior.sessionId)) {
    entry.dependencies = [{ novelId: prior.novelId, sessionId: prior.sessionId }]
    entry.scope = prior.novelId
    if (previous?.delivery?.targetRunId) {
      specific = previous.delivery.targetRunId
      sessionId = prior.sessionId
      novelId = prior.novelId
    } else if (previous?.phase === 'queued' && previous.delivery?.mode === 'delegate') return { text: '好，等「' + prior.title + '」有结果，我会在这里告诉你。' }
    const card = previous?.turn.reply.component
    if (card?.kind === 'task' && card.status === 'done') return { text: '「' + prior.title + '」已经完成了。', component: {
      kind: 'session', novelId: prior.novelId, sessionId: prior.sessionId,
    } }
  }
  if (match[1] && !specific) {
    const found = await studio.lookup(owner, match[1])
    if (found.length !== 1) return { text: found.length ? '有几个同名的会话，想跟进哪本书里的？' : '没找到这个会话。' }
    sessionId = found[0].sessionId
    novelId = found[0].novelId
  } else if (/刚才的|原(?:来的|会话|任务)/u.test(text) && !specific) {
    return { text: '想跟进的是哪个会话？' }
  }
  const task = await studio.taskState(owner, novelId, sessionId, specific)
  if (task === 'ambiguous') return { text: '现在有几件事都在进行。想等哪个会话的结果？' }
  if (specific && task?.runId === specific && task.state === 'done') return {
    text: '「' + task.target.title + '」已经完成了。',
    component: { kind: 'session', novelId: task.target.novelId, sessionId: task.target.sessionId },
  }
  if (!task || task.state !== 'live' || specific && task.runId !== specific) return { text: '这里暂时没有正在进行的任务。' }
  const { runId, target } = task
  entry.scope = target.novelId
  entry.dependencies = [{ novelId: target.novelId, sessionId: target.sessionId }]
  // A previously delegated run already has a durable result delivery.
  // It remains the only producer even if a few other turns intervened.
  if (task.queueId && await tx.tracking(task.queueId)) return { text: '好，「' + target.title + '」有结果我就告诉你。' }
  const { account } = tx
  let watch = account.agreements.find(item => item.kind === 'watch' && item.follow?.runId === runId)
  if (!watch) {
    watch = { id: randomUUID(), kind: 'watch', novelId: target.novelId, anchor: entry.turn.id,
      text: '「' + target.title + '」完成时提醒我',
      follow: { sessionId: target.sessionId, runId, next: now + 30000, interval: 30000 } }
    account.agreements.push(watch)
    account.version++
  } else entry.followUp = true
  if (task.waiting && watch.kind === 'watch' && watch.follow) {
    watch.follow.waitingKey = task.waiting.key
    return { text: prompt(target.title, task.waiting) + '有结果我再告诉你。',
      component: { kind: 'session', novelId: target.novelId, sessionId: target.sessionId } }
  }
  return { text: '好，等「' + target.title + '」完成我就告诉你。',
    component: { kind: 'watch', agreementId: watch.id, text: watch.text } }
}

export async function checkTaskWatch(tx: ControlJournal, studio: StudioBridge, owner: string,
  item: Extract<Agreement, { kind: 'watch' }>, now: number) {
  const { account } = tx
  const follow = item.follow!
  const current = await studio.taskState(owner, item.novelId, follow.sessionId, follow.runId)
  if (current && current !== 'ambiguous' && current.runId === follow.runId && current.state === 'live') {
    // Back off without loading a transcript or waking any model.
    follow.interval = Math.min(180000, follow.interval * 2)
    follow.next = now + follow.interval
    const waiting = current.waiting
    if (!waiting || follow.waitingKey === waiting.key) return { keep: true }
    follow.waitingKey = waiting.key
    const { title, novelId, sessionId } = current.target
    const id = randomUUID()
    const turn = { id, at: new Date(now).toISOString(), reply: { text: prompt(title, waiting),
      component: { kind: 'session' as const, novelId, sessionId } } }
    await publish(tx, { turn, version: account.version, epoch: account.epoch, phase: 'done', scope: novelId,
      watchId: item.id, approvalKey: waiting.key, readTools: taskList, notification: 'attention', fingerprint: 'waiting:' + id })
    return { keep: true, id }
  }
  const done = current && current !== 'ambiguous' && current.runId === follow.runId && current.state === 'done'
  if (item.anchor) {
    const origin = await tx.entry(item.anchor)
    if (origin && origin.epoch === account.epoch) {
      origin.outcome = done ? 'done' : 'cancelled'
      await tx.save(origin)
    }
  }
  if (!done) return { keep: false }
  const id = randomUUID()
  const { sessionId, novelId, title } = current.target
  const turn = { id, at: new Date(now).toISOString(), reply: { text: '「' + title + '」已经完成了。', component: {
    kind: 'session' as const, novelId, sessionId,
  } } }
  await publish(tx, { turn, version: account.version, epoch: account.epoch, phase: 'done', scope: novelId,
    completedRun: follow.runId, readTools: taskList, notification: 'result', fingerprint: 'complete:' + id })
  return { keep: false, id }
}
