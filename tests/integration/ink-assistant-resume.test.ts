import { discover, nativeCall, queueTools } from '../unit/ink-assistant-native.fixture.js'
import type { Prisma, PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import * as boundary from '../../api/lib/agent/ink-resume.js'
import { pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { initializeExecutionState } from '../../api/lib/agent/runtime-state.js'
import { orderBinding } from '../../api/lib/ink-assistant/author-queue.js'
import { resumeCandidate, type ResumePoint } from '../../api/lib/ink-assistant/resume.js'
import { postgresInkStore, type Delivery, type RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'
import { command, fixture as assistant } from '../unit/ink-assistant.fixture.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

type Work = Parameters<Parameters<typeof fixture>[0]>[0]
const originalRate = { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 7300 } as const

// Use an actual paused checkpoint. All Ink receipts and any candidate
// continuation are rollback-only, invisible to the queue/recovery workers.
async function pause(f: Work) {
  const lease = await claim(f)
  await initializeExecutionState(lease, {
    configuration: {
      version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64), tokenPrice: originalRate },
      tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
    },
    snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] },
  })
  await pauseDurableTask(f.userId, f.runId)
}

async function isolated(f: Work, test: (ctx: {
  tx: Prisma.TransactionClient; studio: ReturnType<typeof studioBridge>; point: ResumePoint
  order: (override?: Partial<Delivery>) => Promise<Delivery>
}) => Promise<void>) {
  const { userId: owner, novelId, sessionId, runId } = f
  await pause(f)
  const discard = new Error('discard isolated continuation')
  const dispatch = vi.spyOn(boundary, 'dispatchInkCheckpoint').mockResolvedValue(undefined)
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_accounts (owner text PRIMARY KEY, data jsonb) ON COMMIT DROP`
    await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_turns (owner text, id uuid, data jsonb, PRIMARY KEY(owner, id)) ON COMMIT DROP`
    await tx.$executeRaw`INSERT INTO ink_assistant_accounts VALUES (${owner}, '{"epoch":1,"profile":{"name":"小墨","look":"ink"}}'::jsonb)`
    await tx.user.update({ where: { id: owner }, data: { phoneVerifiedAt: new Date() } })
    const db = new Proxy(tx, { get(target, key) {
      if (key === '$transaction') return (fn: (client: Prisma.TransactionClient) => unknown) => fn(tx)
      return Reflect.get(target, key)
    } }) as PrismaClient
    const studio = studioBridge(db)
    const target = (await studio.target(owner, novelId, sessionId))!
    const point = await resumeCandidate(tx, owner, target)
    if (typeof point === 'string') throw new Error('expected a paused checkpoint, got ' + point)
    expect(point).toMatchObject({ kind: 'durable', sourceRunId: runId, taskRootId: f.rootId })
    await test({ tx, studio, point, async order(override = {}) {
      const id = randomUUID()
      const delivery: Delivery = { target, sender: '小墨', prompt: '接手原会话，继续未完成的任务', mode: 'delegate', queueId: id, resume: point, ...override }
      if (!delivery.resume) delete delivery.resume
      const entry: RecordEntry = { turn: { id, message: delivery.prompt, at: new Date().toISOString(), reply: { text: '' } },
        delivery, epoch: 1, version: 1, fingerprint: randomUUID(), phase: 'pending', scope: novelId }
      entry.approvedOrder = orderBinding(entry, delivery)
      await tx.$executeRaw`INSERT INTO ink_assistant_turns VALUES (${owner}, ${id}::uuid, ${JSON.stringify(entry)}::jsonb)`
      return delivery
    } })
    expect(dispatch).not.toHaveBeenCalled()
    throw discard
  }, { isolationLevel: 'Serializable', timeout: 20_000 }).catch(error => { if (error !== discard) throw error })
  expect(await prisma.agentRun.count({ where: { userId: owner } })).toBe(1)
}

describe.runIf(available)('小墨从原任务工作点恢复', () => {
  it('consumes one author request and one real pause, even across a lost response and concurrent requests', () => fixture(f =>
    isolated(f, async ({ tx, studio, point, order }) => {
      const owner = f.userId
      const originalFrame = await tx.agentExecutionState.findUniqueOrThrow({ where: { taskRootId: f.rootId } })
      const grant = await order()
      const another = await order()
      const send = (delivery: Delivery) => studio.send(owner, delivery, delivery.queueId)
      expect(await studio.inspect(owner, grant)).toBe('pending')
      expect(await Promise.all([send(grant), send(grant), send(another)])).toEqual(['running', 'running', 'attention'])
      const receipt = await tx.agentExecutionOutbox.findUniqueOrThrow({ where: { eventKey: 'resume:' + point.pauseEventId } })
      expect(receipt).toMatchObject({ taskRootId: f.rootId, type: 'run.resume.queued',
        payload: { sourceRunId: f.runId, pauseEventId: point.pauseEventId, runId: receipt.runId } })
      expect(receipt.runId).not.toBe(f.runId)
      expect(await tx.agentRun.findUniqueOrThrow({ where: { id: receipt.runId } })).toMatchObject({
        status: 'queued', sessionId: f.sessionId, taskRootId: f.rootId, novelId: f.novelId, userId: owner, modelTier: 'speed', modelPriceSnapshot: originalRate,
      })
      expect(await tx.agentExecutionState.findUniqueOrThrow({ where: { taskRootId: f.rootId } })).toEqual(originalFrame)
      expect(await tx.agentSession.count({ where: { userId: owner } })).toBe(1)
      expect(await tx.agentMessage.count({ where: { sessionId: f.sessionId, role: 'user' } })).toBe(1)
      expect(await tx.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
      expect(await tx.agentRun.count({ where: { userId: owner } })).toBe(2)
      expect(await studio.inspect(owner, grant)).toBe('running')
      expect(await studio.result(owner, grant)).toBeNull()
      expect(await studio.inspect(randomUUID(), grant)).toBe('attention')
      await tx.agentSession.update({ where: { id: f.sessionId }, data: { status: 'archived' } })
      expect(await studio.inspect(owner, grant)).toBe('attention')
    })))

  it('resumes the exact authorized task through a duplicate title and a second numbered choice', () => fixture(async f => {
    await pause(f)
    const owner = f.userId
    const discard = new Error('discard isolated choice')
    await temporaryJournal(owner, async db => {
      await db.user.update({ where: { id: owner }, data: { phoneVerifiedAt: new Date() } })
      const a = assistant()
      const studio = studioBridge(db)
      const service = createInkService({ ...a, store: postgresInkStore(db),
        studio: { ...studio, plan: a.studio.plan, check: a.studio.check }, now: () => a.state.now })
      const target = (await studio.target(owner, f.novelId, f.sessionId))!
      const other = await db.agentSession.create({ data: { title: target.title, userId: owner,
        novelId: f.novelId, updatedAt: new Date(Date.now() + 10000) } })
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      const original = '帮我继续《' + target.novelTitle + '》「' + target.title + '」暂停的任务'
      const first = command({ kind: 'chat', text: original })
      queueTools(a, [[discover('studio_task_manage')], [nativeCall('studio_task_manage', {
        action: 'resume', book: target.novelTitle, session: target.title,
      })]], '请选择会话。')
      expect((await service.execute(owner, first)).component).toMatchObject({ kind: 'target', options: [{ sessionId: other.id }, target] })
      await service.execute(owner, command({ kind: 'chat', text: target.title }))
      expect(await db.agentRun.count({ where: { userId: owner } })).toBe(1)
      queueTools(a, [[discover('studio_target_choose')], [nativeCall('studio_target_choose', { index: 2 })]], '请确认。')
      const select = command({ kind: 'chat', text: '第二个', replyTo: { turnId: first.id, side: 'ink' } })
      expect((await service.execute(owner, select)).component).toMatchObject({ kind: 'action' })
      expect(await db.agentRun.count({ where: { userId: owner } })).toBe(1)
      const choice = command({ kind: 'actionConfirm', offerId: select.id })
      const reply = await service.execute(owner, choice)
      expect(reply.component).toMatchObject({ kind: 'task', status: 'running', target })
      expect(await service.execute(owner, choice)).toEqual(reply)
      expect(await db.agentRun.count({ where: { userId: owner, sessionId: other.id } })).toBe(0)
      expect(await db.agentRun.count({ where: { userId: owner, sessionId: f.sessionId, taskRootId: f.rootId } })).toBe(2)
      expect(await db.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
      expect(a.post).toHaveBeenCalledTimes(7)
      throw discard
    }).catch(error => { if (error !== discard) throw error })
    expect(await prisma.agentRun.count({ where: { userId: owner } })).toBe(1)
  }))

  it('restores the original checkpoint ahead of independent pending and held work without consuming either request', () => fixture(f =>
    isolated(f, async ({ tx, studio, point, order }) => {
      const owner = f.userId
      const resume = await order()
      const send = (delivery: Delivery) => studio.send(owner, delivery, delivery.queueId)
      const pending = await order({ resume: undefined, prompt: '列出重要人物。' })
      const held = await order({ resume: undefined, prompt: '给结尾提一些建议。' })
      expect(await send(pending)).toBe('queued')
      expect(await send(held)).toBe('queued')
      await tx.agentQueuedRequest.update({ where: { id: held.queueId },
        data: { status: 'held', error: '发送失败，请稍后重试。', revision: { increment: 1 } } })
      expect(await studio.inspect(owner, held)).toBe('held')
      const candidate = () => resumeCandidate(tx, owner, resume.target)
      expect(await candidate()).toEqual(point)
      const queued = () => tx.agentQueuedRequest.findMany({ where: { userId: owner, sessionId: f.sessionId }, orderBy: { sequence: 'asc' } })
      const before = await queued()
      expect(await send(resume)).toBe('running')
      expect(await send(resume)).toBe('running')
      expect(await queued()).toEqual(before)
      expect(await studio.inspect(owner, pending)).toBe('queued')
      expect(await studio.inspect(owner, held)).toBe('held')
      expect(await tx.agentRun.count({ where: { taskRootId: f.rootId } })).toBe(2)
      expect(await tx.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.resume.queued' } })).toBe(1)
      expect(await tx.agentMessage.count({ where: { sessionId: f.sessionId, role: 'user' } })).toBe(1)
    })))

  it('does not preempt a manually promoted request or bypass an outstanding task consent', () => fixture(f =>
    isolated(f, async ({ tx, studio, order }) => {
      const owner = f.userId
      const resume = await order()
      const id = randomUUID()
      const candidate = () => resumeCandidate(tx, owner, resume.target)
      await tx.agentQueuedRequest.create({ data: { id, userId: owner, sessionId: f.sessionId, priority: 1, payload: {} } })
      expect(await candidate()).toBe('queued')
      for (const key of ['goalConsent', 'configurationConsent']) {
        await tx.agentQueuedRequest.update({ where: { id }, data: { priority: 0, status: 'held', payload: { [key]: { sourceRunId: f.runId } } } })
        expect(await candidate()).toBe('attention')
        expect(await studio.send(owner, resume, resume.queueId)).toBe('attention')
      }
      expect(await tx.agentRun.count({ where: { taskRootId: f.rootId } })).toBe(1)
      expect(await tx.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.resume.queued' } })).toBe(0)
    })))

  it('rejects stale pauses, mismatched accounts, altered orders, ignored supplements and revoked context', () => fixture(f =>
    isolated(f, async ({ tx, studio, point, order }) => {
      const owner = f.userId
      const grant = await order()
      const send = (delivery: Delivery) => studio.send(owner, delivery, delivery.queueId)
      expect(await send({ ...grant, sender: '陌生人' })).toBe('attention')
      expect(await send(await order({ prompt: '接管原会话' }))).toBe('attention')
      expect(await send(await order({ prompt: '恢复上次任务，改成第一人称' }))).toBe('attention')
      expect(await send(await order({ resume: { ...point, pauseEventId: randomUUID() } }))).toBe('attention')
      expect(await studio.send(randomUUID(), grant, grant.queueId)).toBe('attention')
      expect(await studio.send(owner, grant, randomUUID())).toBe('attention')
      await tx.$executeRaw`UPDATE ink_assistant_accounts SET data = jsonb_set(data, '{epoch}', '2'::jsonb) WHERE owner = ${owner}`
      expect(await send(grant)).toBe('attention')
      expect(await tx.agentRun.count({ where: { userId: owner } })).toBe(1)
      expect(await tx.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.resume.queued' } })).toBe(0)
      expect(await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).toMatchObject({ status: 'paused' })
    })))
})
