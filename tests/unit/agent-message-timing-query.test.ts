import { beforeEach, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ agentTaskRoot: { findMany: vi.fn() }, agentRun: { findMany: vi.fn() }, agentExecutionOutbox: { findMany: vi.fn() } }))
vi.mock('../../api/lib/prisma.js', () => ({ prisma: db }))
vi.mock('../../api/lib/agent/runtime-child.js', () => ({ MAIN_RUN_FILTER: { incomingChildGrant: { is: null } } }))
import { loadMessageTimings } from '../../api/lib/agent/message-timing.js'
import { advanceRunTiming, runElapsedMs } from '../../shared/agent-timing.js'

const date = (seconds: number) => new Date(Date.UTC(2026, 9, 18) + seconds * 1000)
const transition = (type: string, seq: number, seconds: number) => ({ type, seq, payload: { ts: date(seconds).toISOString() } })
beforeEach(() => vi.resetAllMocks())
it('scopes timing reads to the authenticated session and only the requested run window', async () => {
  db.agentRun.findMany.mockResolvedValue([{ id: 'r', status: 'completed', startedAt: date(0), finishedAt: date(10), runtimeProtocolVersion: 0, taskRootId: null,
    events: [transition('run.started', 1, 0), transition('run.finished', 2, 10)] }])
  const result = await loadMessageTimings('owner', 'session', ['r', 'r'])
  expect(db.agentRun.findMany).toHaveBeenCalledOnce()
  expect(db.agentRun.findMany.mock.calls[0][0].where).toEqual({ userId: 'owner', sessionId: 'session', incomingChildGrant: { is: null }, id: { in: ['r'] } })
  expect(result.get('r')).toMatchObject({ scopeId: 'r', sourceRunId: 'r', elapsedMs: 10000, status: 'finished' })
  expect(result.get('r')?.completedAt).toBe(date(10).toISOString())
  expect(db.agentExecutionOutbox.findMany).not.toHaveBeenCalled()
})
it('includes resumed runs with no message row, using durable pause sources rather than old start replay', async () => {
  const first = { id: 'old', status: 'paused', startedAt: date(0), finishedAt: null, runtimeProtocolVersion: 1, taskRootId: 'root', events: [transition('run.started', 1, 0)] }
  const resumed = { ...first, id: 'new', status: 'running', startedAt: date(100) }
  db.agentRun.findMany.mockResolvedValueOnce([first]).mockResolvedValueOnce([first, resumed])
  db.agentExecutionOutbox.findMany.mockResolvedValue([{ payload: { runIds: ['old'] }, createdAt: date(10) }])
  const result = await loadMessageTimings('owner', 'session', ['old'])
  expect(db.agentRun.findMany.mock.calls[1][0].where).toMatchObject({ userId: 'owner', sessionId: 'session', taskRootId: { in: ['root'] }, runtimeProtocolVersion: 1 })
  expect(result.get('old')).toEqual(result.get('new'))
  expect(result.get('old')).toMatchObject({ scopeId: 'root:root', sourceRunId: 'new', lastSeq: 1 })
  expect(runElapsedMs(result.get('old')!, date(105).getTime())).toBe(15000)
})
it('counts the durable execution intervals around the persisted long question', async () => {
  const parked = { id: 'run', status: 'awaiting_approval', startedAt: date(0), finishedAt: null, runtimeProtocolVersion: 1, taskRootId: 'root',
    events: [transition('run.started', 1, 0), { type: 'run.question_wait', seq: 4, payload: { ts: date(10).toISOString(), waiting: true } }] }
  db.agentRun.findMany.mockResolvedValueOnce([parked]).mockResolvedValueOnce([parked])
  db.agentExecutionOutbox.findMany.mockResolvedValue([])
  const waiting = (await loadMessageTimings('owner', 'session', ['run'])).get('run')!
  expect(waiting).toMatchObject({ status: 'waiting', activeSince: null, elapsedMs: 10000, lastSeq: 4 })
  expect(runElapsedMs(waiting, date(999).getTime())).toBe(10000)

  const completed = { ...parked, status: 'completed', finishedAt: date(1005),
    events: [...parked.events, { type: 'run.question_wait', seq: 5, payload: { ts: date(1000).toISOString(), waiting: false } },
      transition('run.finished', 6, 1005)] }
  db.agentRun.findMany.mockResolvedValue([completed])
  expect((await loadMessageTimings('owner', 'session', ['run'])).get('run')).toMatchObject({
    status: 'finished', elapsedMs: 15000, completedAt: date(1005).toISOString(), lastSeq: 6,
  })
})
it('does not invent durations for malformed legacy events, missing pauses, or unstarted admissions', async () => {
  db.agentRun.findMany.mockResolvedValue([
    { id: 'queued', status: 'queued', startedAt: null, finishedAt: null, events: [] },
    { id: 'broken', status: 'failed', startedAt: date(0), finishedAt: date(10), events: [{ type: 'run.started', seq: 1, payload: null }] },
  ])
  const result = await loadMessageTimings('owner', 'session', ['queued', 'broken'])
  expect(result.has('queued')).toBe(false)
  expect(result.get('broken')?.elapsedMs).toBeNull()
})
it('does not query when the authorized history window is empty', async () => {
  expect(await loadMessageTimings('owner', 'session', [])).toEqual(new Map())
  expect(db.agentRun.findMany).not.toHaveBeenCalled()
})
it.each([true, false])('keeps prior timing evidence while a durable resume is queued (known pause: %s)', async knownPause => {
  const first = { id: 'old', status: 'paused', startedAt: date(0), finishedAt: null, runtimeProtocolVersion: 1, taskRootId: 'root', events: [transition('run.started', 1, 0)] }
  db.agentTaskRoot.findMany.mockResolvedValue([{ id: 'root', executionLocation: knownPause ? 'device' : 'cloud' }])
  const queued = { ...first, id: 'new', status: 'queued', startedAt: null }
  db.agentRun.findMany.mockResolvedValueOnce([first]).mockResolvedValueOnce([first, queued])
  db.agentExecutionOutbox.findMany.mockResolvedValue(knownPause ? [{ payload: { runIds: ['old'] }, createdAt: date(10) }] : [])
  const result = await loadMessageTimings('owner', 'session', ['old'])
  const timing = result.get('old')!
  expect(timing).toMatchObject({ scopeId: 'root:root', sourceRunId: 'new', lastSeq: 1, elapsedMs: knownPause ? 10000 : null, activeSince: null })
  expect(runElapsedMs(timing, date(999).getTime())).toBe(knownPause ? 10000 : null)
  expect(timing.awaitingExecution).toBe(knownPause ? 'device' : 'server')
  expect(db.agentTaskRoot.findMany.mock.calls[0][0].where).toEqual({ userId: 'owner', id: { in: ['root'] } })
  // The resumed stream replays the original root start, not a new activation.
  expect(advanceRunTiming(timing, { type: 'run.started', seq: 1, ts: date(0).toISOString() })).toBe(timing)
})
