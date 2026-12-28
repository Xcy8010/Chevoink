import { describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { orderBinding } from '../../api/lib/ink-assistant/author-queue.js'
import { resumeCandidate, inspectResume, resumeResult, type ResumePoint } from '../../api/lib/ink-assistant/resume.js'
import type { Delivery, RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { inkResumePrice } from '../../api/lib/agent/ink-resume-price.js'

const deleted = vi.hoisted(() => vi.fn(async () => false))
const completedQuestion = vi.hoisted(() => vi.fn<() => Promise<{ requestId: string } | null>>(async () => null))
vi.mock('../../api/lib/agent/task-lineage.js', () => ({ isRetryTurnDeleted: deleted }))
vi.mock('../../api/lib/agent/runtime-question-followup.js', () => ({ readPendingCompletedQuestion: completedQuestion }))

const target = { novelId: 'book', novelTitle: '雾港', sessionId: 'session', title: '雨夜' }
const point: ResumePoint = { sourceRunId: 'original', taskRootId: 'root', pauseEventId: 'pause', kind: 'durable' }
const source = { id: 'original', status: 'paused', engine: 'loop', runtimeProtocolVersion: 1, sessionId: 'session',
  taskRootId: 'root', taskRoot: { novelId: 'book', userId: 'alice', sessionId: 'session', protocolVersion: 1, status: 'paused' },
  goalExecution: null, incomingChildGrant: null, scheduleRuns: [] }
const older = { ...source, runtimeProtocolVersion: 0, taskRoot: null, taskRootId: null }

function fake() {
  const main = vi.fn().mockResolvedValue(source)
  const log = vi.fn().mockResolvedValue({ id: 'pause', type: 'run.paused', eventKey: 'pause:pause', payload: { runIds: ['original'] } })
  const raw = vi.fn().mockResolvedValue([])
  const session = vi.fn().mockResolvedValue({ goals: [] })
  const queued = vi.fn().mockResolvedValue(null)
  const terminal = vi.fn().mockResolvedValue({ id: 'stop', type: 'run.paused', seq: 8 })
  const frame = vi.fn().mockResolvedValue({ taskRootId: 'root' })
  const last = vi.fn().mockResolvedValue({ parts: [{ type: 'text', text: '已补上信件的落款。' }] })
  const db = { agentRun: { findFirst: main }, $queryRaw: raw, agentExecutionOutbox: { findFirst: log },
    agentSession: { findFirst: session }, agentQueuedRequest: { findFirst: queued }, agentExecutionState: { findUnique: frame },
    agentRunEvent: { findFirst: terminal }, agentMessage: { findFirst: last } } as unknown as Prisma.TransactionClient
  return { db, main, log, raw, session, queued, terminal, frame, last, candidate: () => resumeCandidate(db, 'alice', target) }
}

describe('resume candidates', () => {
  it('pins the newest main task, its original root and the current paused checkpoint', async () => {
    const f = fake()
    expect(await f.candidate()).toEqual(point)
    expect(f.main).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'alice', sessionId: target.sessionId, novelId: target.novelId }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }))
    f.log.mockResolvedValueOnce({ id: 'pause', type: 'run.paused', eventKey: 'pause:pause', payload: { runIds: ['other'] } })
    expect(await f.candidate()).toBe('attention')
    f.frame.mockResolvedValueOnce(null)
    f.log.mockResolvedValueOnce({ id: 'boot', type: 'execution.bootstrap.paused', eventKey: 'bootstrap-pause:boot' })
    expect(await f.candidate()).toEqual({ ...point, kind: 'bootstrap', pauseEventId: 'boot' })
    deleted.mockResolvedValueOnce(true)
    expect(await f.candidate()).toBe('attention')
  })

  it.each([
    [{ status: 'completed' }, 'completed'], [{ status: 'running' }, 'running'], [{ status: 'queued' }, 'queued'],
    [{ status: 'awaiting_approval' }, 'approval'], [{ status: 'cancelled' }, 'ended'],
    [{ usage: { authorEnded: { fulfilled: false } } }, 'ended'], [{ status: 'failed' }, 'attention'],
    [{ engine: 'legacy' }, 'attention'], [{ taskRoot: { ...source.taskRoot, userId: 'mallory' } }, 'attention'],
    [{ goalExecution: { id: 'goal' } }, 'attention'], [{ scheduleRuns: [{}] }, 'attention'],
    [{ incomingChildGrant: { kind: 'parallel' } }, 'attention'], [{ taskRoot: null }, 'attention'],
  ] as const)('does not read an older failure behind %j', async (patch, expected) => {
    const f = fake()
    f.main.mockResolvedValueOnce({ ...source, ...patch })
    expect(await f.candidate()).toBe(expected)
    expect(f.main).toHaveBeenCalledTimes(1)
    expect(f.frame).not.toHaveBeenCalled()
  })

  it('refuses hidden sessions, active goals, outstanding author choices and held work', async () => {
    const f = fake()
    f.session.mockResolvedValueOnce(null).mockResolvedValueOnce({ goals: [{}] })
    expect(await f.candidate()).toBe('missing')
    expect(await f.candidate()).toBe('attention')
    f.queued.mockResolvedValueOnce({ status: 'pending' }).mockResolvedValueOnce({ status: 'held' })
    expect(await f.candidate()).toBe('queued')
    expect(await f.candidate()).toBe('attention')
    f.raw.mockResolvedValueOnce([{ id: 'question', version: '2', type: 'question.requested' }])
      .mockResolvedValueOnce([{ id: 'approve', type: 'approval.requested', deadline: '2025-06-10', at: new Date(0) }])
    expect(await f.candidate()).toBe('question')
    expect(await f.candidate()).toBe('approval')
    f.raw.mockResolvedValueOnce([{ id: source.id }])
    completedQuestion.mockResolvedValueOnce({ requestId: 'creative' })
    f.main.mockResolvedValueOnce({ ...source, status: 'completed' })
    expect(await f.candidate()).toBe('question')
  })

  it('only reopens a completed question after both the offer lookup and native ownership checks', async () => {
    const f = fake()
    f.main.mockResolvedValue({ ...source, status: 'completed' })
    completedQuestion.mockClear()
    f.raw.mockResolvedValueOnce([{ id: 'other' }])
    expect(await f.candidate()).toBe('completed')
    expect(completedQuestion).not.toHaveBeenCalled()
    f.raw.mockResolvedValueOnce([{ id: source.id }])
    completedQuestion.mockResolvedValueOnce(null)
    expect(await f.candidate()).toBe('completed')
    expect(completedQuestion).toHaveBeenCalledWith(f.db, { userId: 'alice', sessionId: 'session', runId: source.id })
  })

  it('accepts only the specific terminal event of a legacy pause or interruption', async () => {
    const f = fake()
    f.main.mockResolvedValue(older)
    expect(await f.candidate()).toEqual({ ...point, kind: 'legacy', taskRootId: null, pauseEventId: 'stop' })
    f.main.mockResolvedValue({ ...older, status: 'failed' })
    f.terminal.mockResolvedValueOnce({ id: 'lost', type: 'run.finished', payload: { status: 'failed' } })
      .mockResolvedValueOnce({ id: 'stale', type: 'run.started' })
    expect(await f.candidate()).toMatchObject({ kind: 'legacy', pauseEventId: 'lost' })
    expect(await f.candidate()).toBe('attention')
  })
})

function tracking(resume = point) {
  const f = fake()
  const id = randomUUID()
  const runId = resume.kind === 'durable' ? 'resumed' : 'original'
  const delivery: Delivery = { queueId: id, sender: '小墨', mode: 'delegate', target, resume, prompt: '恢复上次任务' }
  const entry: RecordEntry = { delivery, turn: { id, message: delivery.prompt, at: '2026-01-01', reply: { text: '' } },
    phase: 'queued', epoch: 1, version: 1, fingerprint: 'key', scope: target.novelId,
    resumeReceipt: { queueId: id, runId, pauseEventId: resume.pauseEventId } }
  entry.approvedOrder = orderBinding(entry, delivery)
  f.raw.mockImplementation(async (statement: TemplateStringsArray) =>
    statement.join('').includes('ink_assistant_turns') ? [{ data: entry }] : [])
  f.main.mockResolvedValue({ id: runId, sessionId: 'session', taskRootId: resume.taskRootId, status: 'completed' })
  f.log.mockResolvedValue({ eventKey: 'resume:pause', payload: { sourceRunId: 'original', runId, pauseEventId: 'pause' } })
  return { ...f, entry, delivery, inspect: () => inspectResume(f.db, 'alice', delivery), result: () => resumeResult(f.db, 'alice', delivery) }
}

describe('waiting and results', () => {
  it('returns only the result of the exact acknowledged run, with readable and filtered copy', async () => {
    const f = tracking()
    expect(await f.inspect()).toBe('done')
    expect(await f.result()).toEqual({ summary: '已补上信件的落款。' })
    expect(f.last).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ runId: 'resumed', sessionId: 'session' }) }))
    f.last.mockResolvedValueOnce({ parts: [{ type: 'text', text: 'runId=internal' }] })
    expect(await f.result()).toBeNull()
    f.log.mockResolvedValue({ eventKey: 'resume:pause', payload: { sourceRunId: 'unrelated', runId: 'resumed', pauseEventId: 'pause' } })
    expect(await f.inspect()).toBe('changed')
    expect(await f.result()).toBeNull()
    f.entry.turn.message = '篡改后的任务'
    expect(await f.inspect()).toBe('attention')
  })

  it('does not confuse a later bootstrap with this same run id', async () => {
    const f = tracking({ ...point, kind: 'bootstrap' })
    f.log.mockResolvedValueOnce({ eventKey: 'bootstrap-resume:pause', payload: { pauseId: 'pause' } })
    expect(await f.inspect()).toBe('done')
    f.log.mockResolvedValueOnce({ eventKey: 'bootstrap-resume:other', payload: { pauseId: 'other' } })
    expect(await f.inspect()).toBe('changed')
    delete f.entry.resumeReceipt
    expect(await f.inspect()).toBe('pending')
  })

  it('waits for durable evidence of the original legacy start and ignores unrelated later starts', async () => {
    const f = tracking({ ...point, kind: 'legacy', taskRootId: null })
    const pause = { seq: 15 }
    f.terminal.mockResolvedValueOnce(pause).mockResolvedValueOnce(null)
      .mockResolvedValueOnce(pause).mockResolvedValueOnce({ seq: 17, payload: { authorContinue: { eventId: 'pause', afterSeq: 16 } } })
      .mockResolvedValueOnce(pause).mockResolvedValueOnce({ seq: 22, payload: { authorContinue: { eventId: 'other', afterSeq: 21 } } })
    expect(await f.inspect()).toBe('pending')
    expect(await f.inspect()).toBe('done')
    expect(await f.inspect()).toBe('changed')
  })

  it('keeps the original frozen rate and rejects a silent tier, card, route, or custom model change', () => {
    const card = { modelTier: 'speed', version: 'credits-v2-itemized', multiplierBps: 6100,
      rateCardId: 'original', rates: { inputNano: 30, cacheNano: 5, outputNano: 60 } } as const
    const run = { modelTier: 'speed', modelConfigId: 'bound', customModelId: null, modelPriceSnapshot: card }
    const route = { tier: 'speed', customModelId: null, modelConfigId: 'bound' }
    expect(inkResumePrice(run, route)).toEqual({ price: card })
    expect(inkResumePrice({ ...run, modelPriceSnapshot: null }, { ...route, tokenPrice: card })).toEqual({ price: card })
    expect(inkResumePrice(run, { ...route, tokenPrice: { ...card, rateCardId: 'new' } })).toBeNull()
    expect(inkResumePrice(run, { ...route, modelConfigId: 'new' })).toBeNull()
    expect(inkResumePrice(run, { ...route, tier: 'lite' })).toBeNull()
    expect(inkResumePrice(run, { ...route, customModelId: 'changed' })).toBeNull()
    expect(inkResumePrice({ ...run, modelPriceSnapshot: { broken: true } }, route)).toBeNull()
  })
})
