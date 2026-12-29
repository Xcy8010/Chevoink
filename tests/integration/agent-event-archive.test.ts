import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { createRunEventBus, disposeRunEventBus, loadPersistedEvents, readReplayFallback } from '../../api/lib/agent/events.js'
import { streamLoopRun } from '../../api/lib/agent/run-service.js'
import { maintainEventPage } from '../../scripts/lib/agent-event-archive.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'

const available = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
const fixtureIds: string[] = []
const old = new Date('2020-02-01T00:00:00Z')
const usage = { promptTokens: 10, completionTokens: 320, totalTokens: 330 }
let scope: { runId: string; userId: string; novelId: string; sessionId: string }
let messageId: string
async function makeFixture() {
  const userId = randomUUID(), novelId = randomUUID(), sessionId = randomUUID(), runId = randomUUID()
  fixtureIds.push(userId)
  scope = { userId, novelId, sessionId, runId }
  messageId = randomUUID()
  const event = (seq: number, type: string, payload: object) => ({ id: randomUUID(), runId, seq, type, createdAt: old,
    payload: { runId, seq, type, ts: old.toISOString(), ...payload } })
  const data = [event(1, 'run.started', { mode: 'build', agent: { type: 'writingOrchestrator', title: 'test', model: 'speed' }, title: 'test' }),
    event(2, 'message.start', { role: 'assistant', messageId }), event(3, 'reasoning.delta', { messageId, delta: ' ', activity: true }),
    ...Array.from({ length: 300 }, (_, i) => event(5 + i, 'text.delta', { messageId, delta: '甲' })),
    event(305, 'text.final', { messageId, text: '甲'.repeat(300), asReasoning: false }),
    event(306, 'step.finish', { turn: 1, usage }), event(307, 'run.finished', { status: 'succeeded', usage, artifacts: [], outputSummary: '' })]
  await prisma.$transaction(async tx => {
    await tx.user.create({ data: { id: userId, nickname: 'archive-fixture', passwordHash: 'fixture' } })
    await tx.novel.create({ data: { id: novelId, authorId: userId, title: 'archive-fixture', slug: randomUUID(), summary: '' } })
    await tx.agentSession.create({ data: { id: sessionId, userId, novelId, title: 'archive-fixture' } })
    await tx.agentRun.create({ data: { id: runId, sessionId, userId, novelId, engine: 'loop', mode: 'act', action: 'workspaceAgent',
      agentType: 'writingOrchestrator', status: 'completed', createdAt: old, startedAt: old, finishedAt: old, updatedAt: old, currentTurn: 1, usage } })
    await tx.agentRunEvent.createMany({ data })
    await tx.agentMessage.create({ data: { id: messageId, sessionId, runId, role: 'assistant',
      parts: [{ type: 'reasoning', text: ' ' }, { type: 'text', text: '甲'.repeat(300) }] } })
    const log = await tx.aiUsageLog.create({ data: { userId, novelId, targetType: 'agentRun', targetId: runId, agentRunId: runId,
      providerType: 'text', providerMode: 'fixture', modelName: 'fixture', action: 'agentLoopTurn', modelTier: 'speed',
      billingSnapshot: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 },
      turn: 1, usageSource: 'reported', billingStatus: 'settled', creditChargeMilli: 320, durationMs: 1, requestTokens: 10, responseTokens: 320 } })
    await tx.creditLedgerEntry.create({ data: { userId, deltaMilli: -320, dailyDeltaMilli: -320, kind: 'usage', sourceType: 'model_tokens',
      referenceId: runId, idempotencyKey: 'usage:' + log.id, modelTier: 'speed', requestTokens: 10, responseTokens: 320 } })
  })
}

async function preview(action: 'archive' | 'restore' = 'archive') {
  const report = await maintainEventPage(prisma, { scope, action })
  const drill = await maintainEventPage(prisma, { scope, action: 'verify' })
  if (!('manifest' in report) || !report.manifest || !('original' in drill) || !drill.original) throw new Error('missing verified preview')
  return { scope, action, confirm: report.manifest, backupDrill: drill.original }
}
function rows() {
  return prisma.agentRunEvent.findMany({ where: { runId: scope.runId }, orderBy: { seq: 'asc' } })
}
function observer() {
  const pendingWrites: Array<() => void> = []
  const events: { seq: number; type: string }[] = []
  const response = { events, pendingWrites, writeHead: vi.fn(), end: vi.fn(), on: vi.fn(), write: (chunk: string, onFlushed?: () => void) => {
    if (chunk.startsWith('data: ')) events.push(JSON.parse(chunk.slice(6)))
    if (onFlushed) pendingWrites.push(onFlushed)
    return true
  } }
  return response
}
type Response = Parameters<typeof streamLoopRun>[3]

describe.skipIf(!available)('isolated PostgreSQL event retention', () => {
  beforeEach(makeFixture)
  afterAll(async () => {
    try {
      await prisma.$transaction([
        prisma.governanceCase.deleteMany({ where: { reporterId: { in: fixtureIds } } }),
        prisma.aiUsageLog.deleteMany({ where: { userId: { in: fixtureIds } } }),
        prisma.agentRun.deleteMany({ where: { userId: { in: fixtureIds } } }),
        prisma.agentSession.deleteMany({ where: { userId: { in: fixtureIds } } }),
        prisma.novel.deleteMany({ where: { authorId: { in: fixtureIds } } }),
        prisma.user.deleteMany({ where: { id: { in: fixtureIds } } }),
      ])
    } finally { await prisma.$disconnect() }
  })
  it('preserves all keys, streaming order, cursors, terminal and original rows across archive and restore', async () => {
    const original = await rows()
    const request = await preview()
    expect(await rows()).toEqual(original)
    await expect(maintainEventPage(prisma, { ...request, backupDrill: '0'.repeat(64) })).rejects.toThrow('演练')
    expect(await rows()).toEqual(original)
    const results = await Promise.allSettled([maintainEventPage(prisma, request), maintainEventPage(prisma, request)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const report = await maintainEventPage(prisma, { scope })
    expect(report).toMatchObject({ candidates: 0, archived: 301, summary: { packed: 301 } })
    expect(await maintainEventPage(prisma, { scope, action: 'verify' })).toMatchObject({ original: request.backupDrill })
    expect(JSON.stringify(report)).not.toContain('甲')
    const compact = await rows()
    expect(compact.filter(event => !Array.isArray(event.payload))).toEqual(original.filter(event => !event.type.endsWith('.delta')))
    expect(await loadPersistedEvents(scope.runId)).toEqual(original.map(row => row.payload))
    expect(await loadPersistedEvents(scope.runId, 255)).toEqual(original.filter(row => row.seq > 255).map(row => row.payload))
    const response = observer()
    await streamLoopRun(scope.userId, scope.runId, 3, response as unknown as Response)
    expect(response.events.map(event => event.seq)).toEqual(original.filter(row => row.seq > 3).map(row => row.seq))
    expect(response.events.filter(event => event.type === 'run.finished')).toHaveLength(1)
    await expect(maintainEventPage(prisma, request)).rejects.toThrow()
    const restore = await preview('restore')
    expect(restore.backupDrill).toBe(request.backupDrill)
    await expect(maintainEventPage(prisma, restore)).resolves.toMatchObject({ changed: 301 })
    expect(await rows()).toEqual(original)
    expect(await prisma.creditLedgerEntry.count({ where: { userId: scope.userId } })).toBe(1)
  })
  it('checks ownership, current settlement and source versions at application time', async () => {
    const request = await preview()
    await expect(maintainEventPage(prisma, { scope: { ...scope, userId: randomUUID() } })).rejects.toThrow('范围')
    await expect(streamLoopRun(randomUUID(), scope.runId, 0, observer() as unknown as Response)).rejects.toMatchObject({ status: 404 })
    await prisma.aiUsageLog.updateMany({ where: { agentRunId: scope.runId }, data: { billingStatus: 'pending_settlement' } })
    await expect(maintainEventPage(prisma, request)).resolves.toMatchObject({ hold: 'settlement', changed: 0 })
    await prisma.aiUsageLog.updateMany({ where: { agentRunId: scope.runId }, data: { billingStatus: 'settled', creditChargeMilli: 10 } })
    await prisma.creditLedgerEntry.updateMany({ where: { userId: scope.userId }, data: { deltaMilli: -10, dailyDeltaMilli: -10 } })
    await expect(maintainEventPage(prisma, request)).resolves.toMatchObject({ hold: 'settlement', changed: 0 })
    await prisma.aiUsageLog.updateMany({ where: { agentRunId: scope.runId }, data: { creditChargeMilli: 320 } })
    await prisma.creditLedgerEntry.updateMany({ where: { userId: scope.userId }, data: { deltaMilli: -320, dailyDeltaMilli: -320 } })
    await prisma.agentMessage.update({ where: { id: messageId }, data: { parts: [{ type: 'text', text: 'changed' }] } })
    await expect(maintainEventPage(prisma, request)).rejects.toThrow('预演')
    await prisma.agentRun.update({ where: { id: scope.runId }, data: { status: 'awaiting_approval' } })
    await expect(maintainEventPage(prisma, request)).resolves.toMatchObject({ hold: 'unfinished-or-recovery', changed: 0 })
    expect((await rows()).every(row => !Array.isArray(row.payload))).toBe(true)
  })
  it('blocks disputes, pending leases and exceptional history even with a completed database status', async () => {
    const { userId, runId } = scope
    const request = await preview()
    const dispute = await prisma.governanceCase.create({ data: { requestKey: randomUUID(), kind: 'appeal', targetKind: 'run', targetId: runId,
      reporterId: userId, requesterKey: userId, category: 'test', acknowledgeBy: old, feedbackBy: old } })
    await expect(maintainEventPage(prisma, request)).resolves.toMatchObject({ hold: 'evidence', changed: 0 })
    await prisma.governanceCase.delete({ where: { id: dispute.id } })
    await prisma.agentRunLease.create({ data: { runId } })
    await expect(maintainEventPage(prisma, request)).resolves.toMatchObject({ hold: 'busy', changed: 0 })
    await prisma.agentRunLease.delete({ where: { runId } })
    await prisma.agentRunEvent.create({ data: { runId, seq: 4, type: 'permission.ask', payload: {}, createdAt: old } })
    await expect(maintainEventPage(prisma, request)).resolves.toMatchObject({ hold: 'exception-or-approval', changed: 0 })
  })
  it('fails closed after corruption and never resurrects a deleted task', async () => {
    await maintainEventPage(prisma, await preview())
    const saved = (await rows())[2]
    await prisma.agentRunEvent.update({ where: { id: saved.id }, data: { payload: ['ae2'] } })
    await expect(loadPersistedEvents(scope.runId)).rejects.toThrow('归档校验失败')
    await expect(maintainEventPage(prisma, { scope, action: 'restore' })).rejects.toThrow('归档校验失败')
    await prisma.agentRun.delete({ where: { id: scope.runId } })
    await expect(maintainEventPage(prisma, { scope, action: 'restore' })).rejects.toThrow('范围')
    expect(await rows()).toEqual([])
  })
  it('does not forge a late terminal or chase a writer past the captured tail while draining', async () => {
    const { runId, userId } = scope
    await prisma.agentRunEvent.update({ where: { runId_seq: { runId, seq: 307 } }, data: { type: 'step.finish',
      payload: { runId, seq: 307, type: 'step.finish', turn: 1, usage, ts: old.toISOString() } } })
    const response = Object.assign(new EventEmitter(), observer(), { writableNeedDrain: true, on: EventEmitter.prototype.on })
    const waiting = new Promise<void>(resolve => response.on('newListener', name => { if (name === 'drain') resolve() }))
    const streaming = streamLoopRun(userId, runId, 0, response as unknown as Response)
    await waiting
    expect(response.events).toHaveLength(256)
    await prisma.agentRunEvent.create({ data: { runId, seq: 308, type: 'run.finished',
      payload: { type: 'run.finished', seq: 308, runId, ts: old.toISOString(), status: 'succeeded', artifacts: [], outputSummary: '', usage } } })
    response.writableNeedDrain = false
    response.emit('drain')
    await streaming
    expect(response.listenerCount('close')).toBe(0)
    expect(response.events.at(-1)?.seq).toBe(307)
    expect(response.events.some(event => event.type === 'run.finished')).toBe(false)
    const next = observer()
    await streamLoopRun(userId, runId, 307, next as unknown as Response)
    expect(next.events).toEqual([expect.objectContaining({ seq: 308, type: 'run.finished' })])
  })
  it.each(['empty', 'private', 'public', 'recoverable', 'invalid', 'mismatched', 'restart', 'finished'] as const)(
    'handles acknowledged errors and %s tails without crossing ownership or duplicating a terminal', async scenario => {
      const { runId, userId } = scope
      const ts = old.toISOString()
      const ack = { runId: scenario === 'mismatched' ? 'other' : runId, seq: 307, type: 'error', ts,
        code: 'synthetic', message: 'test', recoverable: scenario === 'invalid' ? 'true' : ['recoverable', 'mismatched'].includes(scenario) }
      await prisma.agentRun.update({ where: { id: runId }, data: { status: 'failed' } })
      await prisma.agentRunEvent.update({ where: { runId_seq: { runId, seq: 307 } }, data: { type: 'error', payload: ack } })
      if (scenario !== 'empty') {
        await prisma.agentRunEvent.createMany({ data: Array.from({ length: 257 }, (_, i) => ({
          runId, seq: 308 + i, type: 'review.replacement.observed', payload: { value: 'private', hash: 'internal' },
        })) })
      }
      if (scenario === 'public') await prisma.agentRunEvent.create({ data: { runId, seq: 567, type: 'step.finish',
        payload: { runId, seq: 567, ts, type: 'step.finish', usage, turn: 2 } } })
      if (scenario === 'restart' || scenario === 'finished') await prisma.agentRunEvent.create({ data: {
        runId, seq: 567, type: 'run.started', payload: { runId, seq: 567, ts, type: 'run.started',
          mode: 'build', agent: { type: 'writingOrchestrator', title: 'test', model: 'speed' }, title: 'test' },
      } })
      if (scenario === 'finished') await prisma.agentRunEvent.create({ data: { runId, seq: 570, type: 'run.finished',
        payload: { runId, seq: 570, ts, type: 'run.finished', status: 'failed', usage, outputSummary: '', artifacts: [] } } })
      const unauthorized = observer()
      await expect(streamLoopRun(randomUUID(), runId, 307, unauthorized as unknown as Response)).rejects.toMatchObject({ status: 404 })
      expect(unauthorized.events).toEqual([])
      const response = observer()
      await streamLoopRun(userId, runId, 307, response as unknown as Response)
      expect(JSON.stringify(response.events)).not.toMatch(/private|internal|review\.replacement/)
      const actual = response.events.map(event => [event.seq, event.type])
      if (scenario === 'recoverable') expect(actual).toEqual([[565, 'run.finished']])
      else if (scenario === 'public') {
        expect(actual).toEqual([[567, 'step.finish']])
        const again = observer()
        await streamLoopRun(userId, runId, 567, again as unknown as Response)
        expect(again.events).toEqual([])
      }
      else if (scenario === 'restart' || scenario === 'finished') {
        expect(actual).toEqual([[567, 'run.started'], [scenario === 'finished' ? 570 : 568, 'run.finished']])
      } else expect(actual).toEqual([])
      expect(response.end).toHaveBeenCalledOnce()
    })

  it.each(['run.finished', 'run.paused', 'error', 'string-true', 'string-false'] as const)(
    'keeps %s terminal through repeated reconnects until a later start', async scenario => {
      const { userId, runId, sessionId, novelId } = scope
      const ts = old.toISOString()
      const event = (seq: number, type: string, data: object) => ({ runId, seq, type, payload: { runId, seq, type, ts, ...data } })
      if (scenario === 'run.finished') {
        await maintainEventPage(prisma, await preview())
        expect((await rows()).some(row => Array.isArray(row.payload))).toBe(true)
      } else {
        const terminal = scenario === 'run.paused' ? event(307, 'run.paused', { reason: 'user_stop' })
          : event(307, 'error', { code: 'test', message: 'test', recoverable: scenario === 'error' ? false : scenario.slice(7) })
        await prisma.agentRun.update({ where: { id: runId }, data: { status: scenario === 'run.paused' ? 'paused' : 'failed' } })
        await prisma.agentRunEvent.update({ where: { runId_seq: { runId, seq: 307 } },
          data: { type: terminal.type, payload: terminal.payload } })
      }
      await prisma.agentRunEvent.createMany({ data: [
        event(308, 'error', { code: 'retryable', message: 'test', recoverable: true }),
        ...Array.from({ length: 257 }, (_, index) => event(index + 311, 'step.finish', { usage, turn: index + 2 })),
        { runId, seq: 569, type: 'review.replacement.observed', payload: { value: 'private', hash: 'internal' } },
      ] })
      const replay = async (since: number) => {
        const response = observer()
        await streamLoopRun(userId, runId, since, response as unknown as Response)
        expect(response.end).toHaveBeenCalledOnce()
        expect(JSON.stringify(response.events)).not.toMatch(/private|internal|review\.replacement/)
        return response.events.map(e => [e.seq, e.type])
      }
      expect(await replay(307)).toEqual([[308, 'error'], ...Array.from({ length: 257 }, (_, i) => [i + 311, 'step.finish'])])
      expect(await replay(308)).toHaveLength(257)
      expect(await replay(567)).toEqual([])
      expect(await replay(567)).toEqual([])
      await prisma.agentRunEvent.createMany({ data: [
        event(570, 'run.started', { mode: 'build', agent: { type: 'writingOrchestrator', title: 'test', model: 'speed' }, title: 'test' }),
        event(571, 'step.finish', { usage, turn: 260 }),
      ] })
      const owner = { id: runId, sessionId, novelId, userId, taskRootId: null }
      for (const invalid of [{ userId: randomUUID() }, { novelId: randomUUID() }, { sessionId: randomUUID() }, { taskRootId: 'other' }])
        expect(await readReplayFallback({ ...owner, ...invalid }, 571, 571)).toBeNull()
      expect(await readReplayFallback(owner, 569, 569)).toBeNull()
      expect(await replay(571)).toEqual([[572, scenario === 'run.paused' ? 'run.paused' : 'run.finished']])
      expect(await replay(572)).toEqual([])
    })

  it('does not duplicate an acknowledged terminal when a private receipt follows it', async () => {
    const { runId, userId } = scope
    await prisma.agentRunEvent.create({ data: { runId, seq: 312, type: 'review.replacement.completed',
      payload: { value: { response: 'private' }, hash: 'internal' } } })
    const response = observer()
    await streamLoopRun(userId, runId, 307, response as unknown as Response)
    expect(response.events).toEqual([])
    expect(response.end).toHaveBeenCalledOnce()
  })

  it('uses the scanned private tail only for the fallback cursor and never substitutes zero for missing usage', async () => {
    const { runId, userId } = scope
    await prisma.agentRunEvent.update({ where: { runId_seq: { runId, seq: 307 } }, data: {
      type: 'review.replacement.observed', payload: { value: { response: 'private' }, hash: 'internal' } } })
    const replay = async (seq: number) => {
      const response = observer()
      await streamLoopRun(userId, runId, seq, response as unknown as Response)
      return response.events
    }
    expect(await replay(306)).toEqual([expect.objectContaining({ seq: 308, type: 'run.finished', usage })])
    expect(await replay(308)).toEqual([])
    await prisma.agentRun.update({ where: { id: runId }, data: { usage: { promptTokens: 1 } } })
    expect(await replay(306)).toEqual([])
    expect((await rows()).at(-1)?.payload).toEqual({ value: { response: 'private' }, hash: 'internal' })
  })

  it('rejects a forged terminal in a later page even with a valid run status', async () => {
    const { runId, userId } = scope
    await prisma.agentRunEvent.update({ where: { runId_seq: { runId, seq: 299 } }, data: {
      payload: { runId, type: 'run.finished', status: 'succeeded', seq: 999, usage, outputSummary: '', artifacts: [] } } })
    const response = { ...observer(), headersSent: true, destroy: vi.fn() }
    await streamLoopRun(userId, runId, 0, response as unknown as Response)
    expect(response.destroy).toHaveBeenCalledOnce()
    expect(response.events).toHaveLength(256)
    expect(response.events.some(event => event.type === 'run.finished')).toBe(false)
  })

  it('aborts an already started replay on corrupt data without publishing the envelope or a terminal', async () => {
    const { runId, userId } = scope
    await prisma.agentRunEvent.update({ where: { runId_seq: { runId, seq: 299 } }, data: { payload: ['unexpected'] } })
    const response = { ...observer(), headersSent: true, destroy: vi.fn() }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await streamLoopRun(userId, runId, 0, response as unknown as Response)
      expect(response.events).toHaveLength(256)
      expect(response.destroy).toHaveBeenCalledOnce()
      expect(response.end).not.toHaveBeenCalled()
      expect(JSON.stringify(logged.mock.calls)).not.toContain('甲')
    } finally { logged.mockRestore() }
  })
  it('does not replay database pages over a local bus with a terminal already in memory', async () => {
    const { runId, userId } = scope
    const bus = createRunEventBus(runId, 307)
    try {
      bus.emit({ type: 'run.finished', status: 'succeeded', usage, artifacts: [], outputSummary: '' })
      await bus.persist()
      const response = observer()
      await streamLoopRun(userId, runId, 0, response as unknown as Response)
      expect(response.events.map(event => event.seq)).toEqual([308])
      expect(response.end).not.toHaveBeenCalled()
      expect(response.pendingWrites).toHaveLength(1)
      response.pendingWrites[0]()
      expect(response.end).toHaveBeenCalledOnce()
    } finally { await disposeRunEventBus(runId) }
  })
})
