import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
const execution = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../api/lib/agent/loop.js', () => ({ executeAgentRun: execution }))
vi.mock('../../api/lib/credits.js', () => ({ assertCreditAccess: vi.fn(async () => {}), getDefaultAgentModelTier: vi.fn(async () => 'speed'), getModelTierRuntime: vi.fn(async () => ({ reasoningEffort: 'high', multiplierBps: 10000 })) }))
vi.mock('../../api/lib/agent/writing-experiments.js', () => ({ recordSevenDayContinuation: vi.fn(async () => {}) }))
import { prisma } from '../../api/lib/prisma.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'
import { actOnQueuedRequest, dispatchQueuedRequests, enqueueRequest, listQueuedRequests } from '../../api/lib/agent/request-queue.js'
import { continueLoopRun, startLoopRun } from '../../api/lib/agent/run-service.js'
import { hasPendingRunInputs, markRunInputsConsumed, readPendingRunInputs } from '../../api/lib/agent/live-run-input.js'
import { historyClientRequest } from '../../api/lib/agent/message-client-request.js'
import { env } from '../../api/config/env.js'
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
afterAll(async () => { await prisma.$disconnect() })

describe.skipIf(!dbAvailable)('queue database transactions (isolated test DB)', () => {
  let userId = '', novelId = '', sessionId = ''
  beforeEach(async () => {
    execution.mockClear()
    const user = await prisma.user.create({ data: { nickname: 'queue-test', passwordHash: 'not-a-real-password' } })
    userId = user.id
    const novel = await prisma.novel.create({ data: { authorId: userId, title: '队列测试', slug: randomUUID(), summary: '' } })
    novelId = novel.id
    const session = await prisma.agentSession.create({ data: { userId, novelId, title: '源会话' } })
    sessionId = session.id
  })
  const enqueue = async (prompt = '第20章完整要求') => {
    const id = randomUUID()
    await enqueueRequest(userId, id, { sessionId, novelId, mode: 'build', prompt, creativeFreedom: 'bold', qualityMode: 'premium', pinnedSkillIds: ['skill-a'] })
    return id
  }
  it('delivers ordinary author input to one live run in send order across duplicate HTTP retries', async () => {
    const { runId } = await startLoopRun(userId, { sessionId, novelId, mode: 'build', prompt: '整理开头' })
    const scope = { runId, sessionId, novelId, userId }
    const id = randomUUID(), clientRequestId = randomUUID()
    const first = { sessionId, novelId, mode: 'build' as const, prompt: '开头用第一人称。', clientRequestId }
    const replies = await Promise.all([enqueueRequest(userId, id, first, 'http', runId), enqueueRequest(userId, id, first, 'http', runId)])
    expect(replies[0]).toMatchObject({ id, messageId: 'live-' + clientRequestId, targetRunId: runId })
    expect(replies[0]).toEqual(replies[1])
    const secondId = randomUUID()
    await enqueueRequest(userId, secondId, { ...first, clientRequestId: undefined, prompt: '第一段写短些。' }, 'http')
    expect(await listQueuedRequests(userId, sessionId)).toMatchObject({ items: [], liveInputMessageId: 'live-' + secondId })
    expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(1)
    const history = await prisma.agentMessage.findMany({ where: { runId, role: 'user' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    expect(history.map(row => row.parts)).toEqual(['整理开头', first.prompt, '第一段写短些。'].map(text => [{ type: 'text', text }]))
    expect(replies[0].messageCreatedAt).toBe(history[1].createdAt.toISOString())
    expect(historyClientRequest({ ...history[1], run: { userId, startRequest: null, messages: history } }, userId)).toEqual({ liveInput: true, clientRequestId })
    await prisma.$transaction(async tx => {
      expect(await readPendingRunInputs(tx, { ...scope, novelId: randomUUID() })).toEqual([])
      expect(await hasPendingRunInputs(tx, scope)).toBe(true)
      const pending = await readPendingRunInputs(tx, scope)
      expect(pending.map(item => item.id)).toEqual([id, secondId])
      await markRunInputsConsumed(tx, scope, pending.map(item => item.id))
      expect(await readPendingRunInputs(tx, scope)).toEqual([])
    })
    await prisma.agentRun.update({ where: { id: runId }, data: { status: 'completed' } })
    expect(await enqueueRequest(userId, id, first, 'http', runId)).toEqual(replies[0])
    await expect(enqueueRequest(userId, randomUUID(), first, 'http', runId)).rejects.toMatchObject({ code: 'LIVE_RUN_ENDED' })
    await expect(enqueueRequest(userId, randomUUID(), first, 'http', undefined, true)).rejects.toMatchObject({ code: 'LIVE_RUN_ENDED' })
    await dispatchQueuedRequests()
    expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(1)
  })
  it('keeps the referenced chapter and selected passage with the input without changing the original task', async () => {
    const volume = await prisma.volume.create({ data: { novelId, title: '第一卷', orderIndex: 1 } })
    const chapter = await prisma.chapter.create({ data: { novelId, authorId: userId, title: '测试正文', orderIndex: 1,
      volumeId: volume.id, orderInVolume: 1, content: '船停在北岸。' } })
    const { runId } = await startLoopRun(userId, { sessionId, novelId, mode: 'build', prompt: '讨论开头。' })
    const selection = { text: '北岸', start: 3, end: 5 }
    const input = { sessionId, novelId, chapterId: chapter.id, selection, mode: 'build' as const, prompt: '我指的是这处地名。' }
    const id = randomUUID()
    await enqueueRequest(userId, id, input, 'http', undefined, true)
    const pending = await prisma.$transaction(tx => readPendingRunInputs(tx, { userId, novelId, sessionId, runId }))
    expect(pending).toMatchObject([{ id, chapterId: chapter.id, selection }])
    await expect(enqueueRequest(userId, id, { ...input, selection: { text: '别处' } }, 'http', runId)).rejects.toMatchObject({ code: 'QUEUE_CHANGED' })
    await expect(enqueueRequest(userId, randomUUID(), { ...input, chapterId: randomUUID() }, 'http', runId)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
    expect(run.chapterId).toBeNull()
    expect(run.startRequest).toMatchObject({ prompt: '讨论开头。' })
    const plain = await enqueueRequest(userId, randomUUID(), { ...input, prompt: '请继续', selection: undefined }, 'http', runId)
    expect(await listQueuedRequests(userId, sessionId)).toMatchObject({ liveInputContinuationId: plain.messageId })
    const selected = await enqueueRequest(userId, randomUUID(), { ...input, prompt: '请继续' }, 'http', runId)
    const queue = await listQueuedRequests(userId, sessionId)
    expect(queue.liveInputMessageId).toBe(selected.messageId)
    expect(queue.liveInputContinuationId).toBeUndefined()
    const editId = randomUUID()
    const edit = await enqueueRequest(userId, editId, { ...input, prompt: '只改选区。' }, 'http')
    expect(edit.targetRunId).toBeUndefined()
    await actOnQueuedRequest(userId, sessionId, editId, 'steer', 0)
    expect(await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id: editId } })).toMatchObject({
      status: 'pending', payload: { chapterId: chapter.id, selection },
    })
    expect((await listQueuedRequests(userId, sessionId)).liveInputMessageId).toBe(selected.messageId)
  })
  it('delivers an explicit steer of a pending request to the active task in place', async () => {
    const id = await enqueue()
    const { runId } = await startLoopRun(userId, { sessionId, novelId, mode: 'build', prompt: '补充本章。' })
    await actOnQueuedRequest(userId, sessionId, id, 'steer', 0)
    expect(await prisma.agentQueuedRequest.findUnique({ where: { id } })).toMatchObject({ runId: null, status: 'in_run', payload: { targetRunId: runId } })
    expect(await prisma.agentRun.findUnique({ where: { id: runId } })).toMatchObject({ status: 'queued' })
  })
  it('checks the locked run after a concurrent finish wins and never queues the late text', async () => {
    const { runId } = await startLoopRun(userId, { sessionId, novelId, mode: 'build', prompt: '写一段' })
    const input = { sessionId, novelId, mode: 'build' as const, prompt: '补充一句。' }
    const id = randomUUID()
    let delivery: Promise<PromiseSettledResult<unknown>[]> | undefined
    await prisma.$transaction(async tx => {
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid FROM agent_runs WHERE id = ${runId} FOR UPDATE`
      delivery = Promise.allSettled([enqueueRequest(userId, id, input, 'http', runId)])
      await vi.waitFor(async () => {
        const [wait] = await tx.$queryRaw<Array<{ blocked: boolean }>>`SELECT EXISTS(
          SELECT 1 FROM pg_stat_activity WHERE ${backend.pid}::int = ANY(pg_blocking_pids(pid))
        ) AS blocked`
        expect(wait.blocked).toBe(true)
      }, { timeout: 4000, interval: 25 })
      await tx.agentRun.update({ where: { id: runId }, data: { status: 'completed' } })
    }, { timeout: 8000 })
    expect(await delivery).toMatchObject([{ status: 'rejected', reason: { code: 'LIVE_RUN_ENDED' } }])
    expect(await prisma.agentQueuedRequest.count({ where: { id } })).toBe(0)
    expect(await prisma.agentMessage.count({ where: { sessionId, id: { startsWith: 'live-' } } })).toBe(0)
  })
  it('restores the admitted original prompt when only a later author supplement remains visible', async () => {
    const prompt = '这是原始作者任务。'
    const { runId } = await startLoopRun(userId, { sessionId, novelId, mode: 'build', prompt })
    await prisma.agentMessage.deleteMany({ where: { runId, role: 'user' } })
    await enqueueRequest(userId, randomUUID(), { sessionId, novelId, mode: 'build', prompt: '补充写作口吻。' }, 'http', runId)
    await prisma.agentRun.update({ where: { id: runId }, data: { status: 'paused' } })
    await continueLoopRun(userId, runId)
    expect(execution).toHaveBeenLastCalledWith(expect.objectContaining({ runId, prompt, resume: true }))
  })
  it('parallel duplicate admission and dispatch create exactly one run, with atomic linkage', async () => {
    const id = randomUUID(), input = { sessionId, novelId, mode: 'build' as const, prompt: '写第20章' }
    await Promise.all([enqueueRequest(userId, id, input), enqueueRequest(userId, id, input)])
    await Promise.all([dispatchQueuedRequests(), dispatchQueuedRequests()])
    const row = await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id } })
    expect(row.status).toBe('dispatched')
    expect(row.runId).toBeTruthy()
    expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(1)
    expect(await prisma.agentMessage.count({ where: { runId: row.runId!, role: 'user' } })).toBe(1)
    await dispatchQueuedRequests()
    expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(1)
  })
  it('direct admission saves the full request before the asynchronous executor starts', async () => {
    const prompt = '只处理第19章，不继承旧任务。'.repeat(100)
    const result = await startLoopRun(userId, { sessionId, novelId, mode: 'build', prompt })
    const original = await prisma.agentMessage.findFirstOrThrow({ where: { runId: result.runId, sessionId, role: 'user' } })
    expect(original.parts).toEqual([{ type: 'text', text: prompt }])
    expect(execution).toHaveBeenCalledWith(expect.objectContaining({ runId: result.runId, admittedMessageId: original.id, prompt }))
    expect(await prisma.agentMessage.count({ where: { runId: result.runId, role: 'user' } })).toBe(1)
  })
  it.each(['legacy-direct', 'current-direct', 'current-queued'] as const)('freezes question support from the admitted client: %s', async path => {
    const input = { sessionId, novelId, mode: 'build' as const, prompt: '讨论两种剧情方向',
      ...(path === 'legacy-direct' ? {} : { agentQuestionProtocol: 1 as const }) }
    let runId: string
    if (path === 'current-queued') {
      const id = randomUUID()
      await enqueueRequest(userId, id, input, 'http')
      await dispatchQueuedRequests()
      const row = await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id } })
      if (!row.runId) throw new Error('Expected the admitted queue item to dispatch')
      runId = row.runId
    } else {
      runId = (await startLoopRun(userId, input, { humanOrigin: 'http' })).runId
    }
    const stored = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
    const spec = stored.taskSpec as { scope: { agentQuestionProtocol?: 1 } }
    expect(spec.scope.agentQuestionProtocol).toBe(input.agentQuestionProtocol)
  })
  it('serializes direct starts even before a queued run has a local controller', async () => {
    const input = { sessionId, novelId, mode: 'build' as const, prompt: '只执行一次' }
    const results = await Promise.allSettled([startLoopRun(userId, input), startLoopRun(userId, input)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'RUN_IN_PROGRESS' } })
    expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(1)
    expect(execution).toHaveBeenCalledTimes(1)
  })
  it.each(['queued', 'running', 'awaiting_approval'] as const)('counts stored %s work in new-start and continue limits', async status => {
    // This concurrency fixture has an explicit frozen target. Missing author
    // decisions have their own admission tests and must not mask RUN_LIMIT.
    const input = { sessionId, novelId, mode: 'build' as const, prompt: '写第一章正文' }
    const original = await startLoopRun(userId, input)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: original.runId } })).taskSpec)
      .toMatchObject({ scope: { writing: { kind: 'bounded', targets: [{ orderIndex: 1, chapterId: null }] } } })
    await prisma.agentRun.update({ where: { id: original.runId }, data: { status: 'paused' } })
    const other = await prisma.agentSession.create({ data: { userId, novelId, title: '其他会话' } })
    for (let index = 0; index < env.agentUserMaxConcurrent; index++) {
      await prisma.agentRun.create({ data: { sessionId: other.id, userId, novelId, engine: 'loop', mode: 'act',
        action: 'workspaceAgent', agentType: 'writingOrchestrator', status } })
    }
    execution.mockClear()
    await expect(startLoopRun(userId, input)).rejects.toMatchObject({ code: 'RUN_LIMIT' })
    await expect(continueLoopRun(userId, original.runId)).rejects.toMatchObject({ code: 'RUN_LIMIT' })
    expect(execution).not.toHaveBeenCalled()
    expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(1)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: original.runId } })).status).toBe('paused')
  })
  it('direct resume preserves selection, skills and internal profile/budget without a queue row', async () => {
    const prefix = '前文'.repeat(6), selected = '不能从摘要丢失的选区'
    const volume = await prisma.volume.create({ data: { novelId, title: '第一卷', orderIndex: 1 } })
    const chapter = await prisma.chapter.create({ data: { novelId, authorId: userId, volumeId: volume.id, title: '原选区章节',
      orderIndex: 1, orderInVolume: 1, content: prefix + selected + '后文' } })
    const input = { sessionId, novelId, chapterId: chapter.id, mode: 'build' as const, prompt: '修改第一章正文中选中的原文',
      selection: { text: selected, start: prefix.length, end: prefix.length + selected.length }, creativeFreedom: 'stable' as const,
      qualityMode: 'balanced' as const, pinnedSkillIds: ['skill-a'], agentProfile: 'continuity' as const, tokenBudget: 1200 }
    const result = await startLoopRun(userId, input)
    const stored = await prisma.agentRun.findUniqueOrThrow({ where: { id: result.runId } })
    expect(stored.modelTier).toBe('speed')
    expect(stored.startRequest).toEqual({ ...input, modelTier: 'speed' })
    expect(stored.taskSpec).toMatchObject({ scope: { writing: { kind: 'bounded', targets: [{ orderIndex: 1, chapterId: chapter.id }] },
      selectionBoundary: { chapterId: chapter.id, start: input.selection.start, end: input.selection.end } } })
    expect(await prisma.agentQueuedRequest.count({ where: { runId: result.runId } })).toBe(0)
    await prisma.agentRun.update({ where: { id: result.runId }, data: { status: 'paused' } })
    await continueLoopRun(userId, result.runId)
    expect(execution).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: input.prompt, selection: input.selection,
      creativeFreedom: 'stable', qualityMode: 'balanced', pinnedSkillIds: ['skill-a'], agentType: 'continuity', tokenBudget: 1200, resume: true }))
  })
  it.each(['scope', 'message', 'malformed'] as const)('refuses %s corruption rather than falling back to a display summary', async kind => {
    const input = { sessionId, novelId, mode: 'build' as const, prompt: '本次第19章要求' }
    const result = await startLoopRun(userId, input)
    await prisma.agentRun.update({ where: { id: result.runId }, data: { status: 'paused',
      ...(kind === 'scope' ? { startRequest: { ...input, novelId: randomUUID() } } : {}),
      ...(kind === 'malformed' ? { startRequest: { prompt: input.prompt } } : {}),
    } })
    if (kind === 'message') await prisma.agentMessage.updateMany({ where: { runId: result.runId, role: 'user' }, data: { parts: [{ type: 'text', text: '旧任务要求' }] } })
    execution.mockClear()
    await expect(continueLoopRun(userId, result.runId)).rejects.toMatchObject({ code: 'RUN_INPUT_MISMATCH' })
    expect(execution).not.toHaveBeenCalled()
  })
  it('FIFO waits for terminal completion; paused work requires explicit steer', async () => {
    const first = await enqueue('先完成第20章')
    const second = await enqueue('再完成第21章')
    await dispatchQueuedRequests()
    const runId = (await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id: first } })).runId!
    await prisma.agentRun.update({ where: { id: runId }, data: { status: 'paused' } })
    await dispatchQueuedRequests()
    expect((await listQueuedRequests(userId, sessionId)).items[0].id).toBe(second)
    await actOnQueuedRequest(userId, sessionId, second, 'steer', 0)
    await dispatchQueuedRequests()
    expect((await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id: second } })).status).toBe('dispatched')
    expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(2)
  })
  it.each(['new', 'fork'] as const)('moves to %s window atomically and stale retries cannot create extra windows', async action => {
    const id = await enqueue()
    const result = await actOnQueuedRequest(userId, sessionId, id, action, 0)
    expect(result.session?.id).not.toBe(sessionId)
    const row = await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id } })
    expect(row.sessionId).toBe(result.session?.id)
    expect((row.payload as { sessionId: string }).sessionId).toBe(row.sessionId)
    await expect(actOnQueuedRequest(userId, sessionId, id, action, 0)).rejects.toMatchObject({ code: 'QUEUE_CHANGED' })
    expect(await prisma.agentSession.count({ where: { userId } })).toBe(2)
  })
  it('a stale queue claim rolls back run creation, and delete cascades pending entries', async () => {
    const id = await enqueue()
    await actOnQueuedRequest(userId, sessionId, id, 'edit', 0, '修改后的要求')
    await expect(startLoopRun(userId, { sessionId, novelId, mode: 'build', prompt: '旧要求' }, { queuedRequest: { id, revision: 0 } })).rejects.toMatchObject({ code: 'QUEUE_CHANGED' })
    expect(await prisma.agentRun.count({ where: { sessionId } })).toBe(0)
    expect(await prisma.agentMessage.count({ where: { sessionId } })).toBe(0)
    await prisma.agentSession.delete({ where: { id: sessionId } })
    expect(await prisma.agentQueuedRequest.count({ where: { id } })).toBe(0)
  })
  it('resumes full queued input even if a crash preceded the first user message', async () => {
    const prompt = '写第一章正文。' + '原始完整要求'.repeat(120)
    const id = await enqueue(prompt)
    await dispatchQueuedRequests()
    const runId = (await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id } })).runId!
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).taskSpec)
      .toMatchObject({ scope: { writing: { kind: 'bounded', targets: [{ orderIndex: 1, chapterId: null }] } } })
    await prisma.agentRun.update({ where: { id: runId }, data: { status: 'failed' } })
    await continueLoopRun(userId, runId)
    expect(execution).toHaveBeenLastCalledWith(expect.objectContaining({ prompt, creativeFreedom: 'bold', qualityMode: 'premium', pinnedSkillIds: ['skill-a'], resume: true }))
  })
  it('names a new queued window by its task while preserving the full request and source name', async () => {
    const prompt = '## 第一章 压酱油瓶的那枚铜钱\n林辰这天走过巷口。\n请修订第二章正文。'
    const id = await enqueue(prompt)
    const result = await actOnQueuedRequest(userId, sessionId, id, 'new', 0)
    expect(result.session?.title).toBe('修订第二章正文')
    expect((await prisma.agentSession.findUniqueOrThrow({ where: { id: sessionId } })).title).toBe('源会话')
    const queued = await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id } })
    expect(queued.payload).toMatchObject({ prompt, sessionId: result.session?.id })
    await expect(actOnQueuedRequest(userId, sessionId, id, 'new', 0)).rejects.toMatchObject({ code: 'QUEUE_CHANGED' })
    expect(await prisma.agentSession.count({ where: { userId } })).toBe(2)
    expect(execution).not.toHaveBeenCalled()
    expect(await prisma.aiUsageLog.count({ where: { userId } })).toBe(0)
  })
})
