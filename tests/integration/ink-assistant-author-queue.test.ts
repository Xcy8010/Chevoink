import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { afterAll, describe, expect, it } from 'vitest'
import type { AgentUIMessage } from '../../shared/contracts/agent-events.js'
import type { InkTarget } from '../../shared/contracts/ink-assistant.js'
import { verifyTestDatabase } from '../support/database-preflight.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'
import { prisma } from '../../api/lib/prisma.js'
// Match api/server.ts startup. Load the Agent graph (including the local
// session-title fallback) before opening a short-lived database transaction.
import { queueCanDispatch } from '../../api/lib/agent/request-queue.js'
import '../../api/lib/account-access.js'
import { markRunInputsConsumed, readPendingRunInputs, cancelPendingRunInputs } from '../../api/lib/agent/live-run-input.js'
import { readHumanAdmission } from '../../api/lib/agent/goal-activation-authority.js'
import { orderBinding } from '../../api/lib/ink-assistant/author-queue.js'
import type { Delivery, RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { projectInkSenders } from '../../api/lib/ink-assistant/studio-context.js'
import { studioBridge, queuePayload, type StudioBridge } from '../../api/lib/ink-assistant/workspace.js'

const available = await verifyTestDatabase(isTestDatabaseRequired())
afterAll(async () => { await prisma.$disconnect() })

type Context = {
  tx: Prisma.TransactionClient
  studio: StudioBridge
  owner: string
  book: string
  order(target: InkTarget, prompt: string, route: Pick<Delivery, 'targetRunId' | 'newSession'>): Promise<{
    delivery: Delivery; send: () => ReturnType<StudioBridge['send']>
  }>
}

// Only the caller's turn is stubbed. Real author, novel, session, run,
// queued request and live input tables share a rollback-only transaction.
// Nothing becomes visible to a worker that could dispatch an actual run.
async function isolated(test: (context: Context) => Promise<void>) {
  const rollback = new Error('discard isolated orders')
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_turns (owner text, id uuid, data jsonb) ON COMMIT DROP`
    const owner = randomUUID(), book = randomUUID()
    await tx.user.create({ data: { id: owner, nickname: '交办测试作者', passwordHash: 'synthetic-only', phoneVerifiedAt: new Date() } })
    await tx.novel.create({ data: { id: book, authorId: owner, title: '镜海', slug: book, summary: '' } })
    const db = new Proxy(tx, { get(target, key) {
      if (key === '$transaction') return (fn: (client: Prisma.TransactionClient) => unknown) => fn(tx)
      return Reflect.get(target, key)
    } }) as PrismaClient
    const studio = studioBridge(db)
    await test({ tx, owner, book, studio, async order(target, prompt, route) {
      const id = randomUUID()
      const delivery: Delivery = { ...route, target, sender: '小墨', prompt, mode: 'delegate', queueId: randomUUID() }
      const entry: RecordEntry = { turn: { id, message: prompt, at: new Date().toISOString(), reply: { text: '' } },
        delivery, epoch: 1, version: 1, fingerprint: randomUUID(), phase: 'pending', scope: book }
      entry.approvedOrder = orderBinding(entry, delivery)
      await tx.$executeRaw`INSERT INTO ink_assistant_turns VALUES (${owner}, ${id}::uuid, ${JSON.stringify(entry)}::jsonb)`
      return { delivery, send: () => studio.send(owner, delivery, id) }
    } })
    throw rollback
  }, { timeout: 20_000 }).catch(error => { if (error !== rollback) throw error })
}

async function ongoing({ tx, owner, book, studio }: Context) {
  const sessionId = randomUUID(), runId = randomUUID(), taskRootId = randomUUID()
  const address = { userId: owner, novelId: book, sessionId }
  await tx.agentSession.create({ data: { userId: owner, novelId: book, id: sessionId, title: '改结尾' } })
  await tx.agentTaskRoot.create({ data: { ...address, id: taskRootId, sourceMessageId: randomUUID(), inputHash: '0'.repeat(64),
    specSnapshot: {}, requestSnapshot: {} } })
  const run = { ...address, taskRootId, action: 'workspaceAgent', mode: 'act', engine: 'loop', agentType: 'writingOrchestrator',
    status: 'running', runtimeProtocolVersion: 1 } as const
  await tx.agentRun.create({ data: { ...run, id: runId } })
  const target = await studio.target(owner, book, sessionId)
  return { runId, taskRootId, sessionId, target: target!, run, scope: { ...address, runId } }
}

describe.runIf(available)('author-bound Studio handoff on isolated PostgreSQL', () => {
  it('creates one independent session and queue row, never a fork or an implicit retry', () => isolated(async context => {
    const { tx, studio, owner, book, order } = context
    const prompt = '续写第三章，结尾留下主角丢失的望远镜。'
    const target = (await studio.newTarget(owner, book, prompt))!
    expect(target).toMatchObject({ novelTitle: '镜海', title: '续写第三章正文' })
    expect(await studio.newTarget(randomUUID(), book, prompt)).toBeNull()
    expect(await tx.agentSession.count({ where: { userId: owner } })).toBe(0)
    const { delivery, send } = await order(target, prompt, { newSession: true })
    expect(await studio.inspect(owner, delivery)).toBe('pending')
    expect(await send()).toBe('queued')
    expect(await send()).toBe('queued')
    expect(await tx.agentSession.findMany({ where: { userId: owner } })).toEqual([expect.objectContaining({
      id: target.sessionId, title: target.title, forkedFromSessionId: null, spawnedFromRunId: null, toolPolicy: null,
    })])
    const queued = await tx.agentQueuedRequest.findMany({ where: { userId: owner } })
    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatchObject({ id: delivery.queueId, status: 'pending', runId: null, revision: 0 })
    expect(queueCanDispatch(undefined, queued[0].priority)).toBe(true)
    expect(queueCanDispatch('paused', queued[0].priority)).toBe(false)
    expect(readHumanAdmission(queued[0].payload)?.request).toEqual(queuePayload(delivery))
    expect(await (await order(target, '写别的内容。', { newSession: true })).send()).toBe('uncreated')
    await tx.agentSession.update({ where: { id: target.sessionId }, data: { status: 'archived' } })
    expect(await studio.inspect(owner, delivery)).toBe('attention')
    expect(await tx.agentRun.count({ where: { userId: owner } })).toBe(0)
  }))

  it('keeps independent work separate from the current run and distinguishes a hold from an edit', () => isolated(async context => {
    const { tx, owner, studio, order } = context
    const { target, runId } = await ongoing(context)
    const { delivery, send } = await order(target, '独立校对下一章。', {})
    expect(await send()).toBe('queued')
    await tx.agentRun.update({ where: { id: runId }, data: { status: 'paused' } })
    const where = { id: delivery.queueId }
    const queued = await tx.agentQueuedRequest.findUniqueOrThrow({ where })
    expect(queued).toMatchObject({ runId: null, revision: 0, status: 'pending' })
    expect(queueCanDispatch('paused', queued.priority)).toBe(false)
    await tx.agentQueuedRequest.update({ where, data: { status: 'held', error: '有其他目标。' } })
    expect(await studio.inspect(owner, delivery)).toBe('held')
    await tx.agentQueuedRequest.update({ where, data: { error: '发送失败，已保留。', revision: { increment: 1 } } })
    expect(await studio.inspect(owner, delivery)).toBe('held')
    await tx.agentQueuedRequest.update({ where, data: { payload: { ...queuePayload(delivery), prompt: '改了内容。',
      inkOrigin: { version: 1, name: delivery.sender } } } })
    expect(await studio.inspect(owner, delivery)).toBe('changed')
    expect(await tx.agentRun.count({ where: { userId: owner } })).toBe(1)
  }))

  it('enforces read permissions on the direct task list and the individual status after revocation', () => isolated(async context => {
    const { tx, owner, studio, book } = context
    const { sessionId, runId, target } = await ongoing(context)
    const tasks = () => studio.tasks(owner, { novelId: book, session: sessionId })
    expect(await tasks()).toMatchObject([{ target, status: '还在处理' }])
    expect(await studio.taskState(owner, book, sessionId, runId)).toMatchObject({ target, state: 'live' })
    await tx.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'task_context_list', permission: 'ask' }] } })
    expect(await tasks()).toEqual([])
    expect(await studio.taskState(owner, book, sessionId, runId)).toBeNull()
    await tx.agentPersonalization.update({ where: { userId: owner },
      data: { toolRules: [{ toolName: 'task_context_list', permission: 'deny' }], revision: { increment: 1 } } })
    expect(await tasks()).toEqual([])
    expect(await studio.taskState(owner)).toBeNull()
  }))

  it('tracks only the requested author run and never changes its status', () => isolated(async context => {
    const { tx, studio, owner, book } = context
    const { runId, sessionId } = await ongoing(context)
    expect(await studio.taskState(randomUUID(), book, sessionId, runId)).toBeNull()
    expect(await studio.taskState(owner, randomUUID(), sessionId, runId)).toBeNull()
    expect(await studio.taskState(owner)).toMatchObject({ runId, state: 'live', target: { sessionId, novelId: book } })
    await ongoing(context)
    expect(await studio.taskState(owner)).toBe('ambiguous')
    await tx.agentRun.update({ where: { id: runId }, data: { status: 'completed' } })
    expect(await studio.taskState(owner, book, sessionId, runId)).toMatchObject({ runId, state: 'done' })
    expect(await studio.taskState(owner, book, sessionId)).toBeNull()
    await tx.agentSession.update({ where: { id: sessionId }, data: { status: 'archived' } })
    expect(await studio.taskState(owner, book, sessionId, runId)).toBeNull()
    expect(await tx.agentRun.count({ where: { userId: owner, status: 'running' } })).toBe(1)
    expect(await tx.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
  }))

  it('binds plain live messages to one run, does not forward grants and reports only the later final answer', () =>
    isolated(async context => {
      const { tx, studio, owner, order } = context
      const { runId, sessionId, target, scope } = await ongoing(context)
      expect(await studio.liveRun(owner, target)).toBe(runId)
      expect(await studio.liveRun(randomUUID(), target)).toBeNull()
      const { delivery, send } = await order(target, '别让主角离开码头。', { targetRunId: runId })
      const id = delivery.queueId
      expect(await send()).toBe('running')
      expect(await send()).toBe('running')
      expect(await readPendingRunInputs(tx, scope)).toEqual([{ id, messageId: 'live-' + id, prompt: delivery.prompt, attachments: [] }])
      const row = await tx.agentQueuedRequest.findUniqueOrThrow({ where: { id } })
      expect(row.payload).toEqual({ ...queuePayload(delivery), targetRunId: runId, inkOrigin: { version: 1, name: '小墨', supplement: true } })
      expect(readHumanAdmission(row.payload)).toBeNull()
      const message: AgentUIMessage = { id: 'live-' + id, runId, clientRequestId: id, role: 'user', liveInput: true, parts: [],
        createdAt: new Date().toISOString() }
      const list = [{ ...message }, { ...message, id: 'copied' }, { ...message, runId: 'other' }]
      await projectInkSenders(tx, owner, sessionId, list)
      expect(list.map(m => m.inkSender)).toEqual(['小墨', undefined, undefined])
      await projectInkSenders(tx, randomUUID(), sessionId, [message])
      expect(message.inkSender).toBeUndefined()
      await markRunInputsConsumed(tx, scope, [id])
      const cancel = await order(target, '结尾多留一处疑问。', { targetRunId: runId })
      expect(await cancel.send()).toBe('running')
      await cancelPendingRunInputs(tx, scope)
      expect(await studio.inspect(owner, cancel.delivery)).toBe('withdrawn')
      await tx.agentRun.update({ where: { id: runId }, data: { status: 'completed' } })
      const reply = (text: string, offset: number) => tx.agentMessage.create({ data: {
        sessionId, runId, role: 'assistant', parts: [{ type: 'text', text }], createdAt: new Date(Date.now() + offset),
      } })
      await reply('旧稿沿用此前结局。', -60_000)
      expect(await studio.result(owner, delivery)).toBeNull()
      await reply('结尾他停在码头。', 60_000)
      expect(await studio.inspect(owner, delivery)).toBe('done')
      expect(await studio.result(owner, delivery)).toEqual({ summary: '结尾他停在码头。' })
      expect(await studio.result(owner, cancel.delivery)).toBeNull()
      expect(await tx.agentRun.count({ where: { sessionId } })).toBe(1)
    }))

  it('rejects pending decisions, replaced runs and goal activation without enqueueing or creating a window', () =>
    isolated(async context => {
      const { tx, owner, studio, book, order } = context
      const { runId, taskRootId, target, run } = await ongoing(context)
      const supplement = await order(target, '改成第三人称。', { targetRunId: runId })
      const question = randomUUID()
      await tx.agentExecutionOutbox.create({ data: { id: question, taskRootId, runId, eventKey: randomUUID(),
        type: 'question.requested', payload: { expiresAt: new Date(Date.now() + 60_000).toISOString() } } })
      expect(await studio.liveRun(owner, target)).toBeNull()
      expect(await supplement.send()).toBe('attention')
      await tx.agentRun.update({ where: { id: runId }, data: { status: 'paused' } })
      const next = await tx.agentRun.create({ data: run })
      expect(await studio.liveRun(owner, target)).toBe(next.id)
      expect(await supplement.send()).toBe('attention')
      await tx.agentGoal.create({ data: { userId: owner, novelId: book, sessionId: target.sessionId,
        id: randomUUID(), executionOptions: {} } })
      expect(await studio.liveRun(owner, target)).toBeNull()
      const fresh = (await studio.newTarget(owner, book, '检查第二章'))!
      expect(await (await order(fresh, '开启目标模式，继续写第二章', { newSession: true })).send()).toBe('uncreated')
      expect(await tx.agentSession.count({ where: { userId: owner } })).toBe(1)
      expect(await tx.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
      expect(await tx.agentMessage.count({ where: { sessionId: target.sessionId } })).toBe(0)
    }))
})
