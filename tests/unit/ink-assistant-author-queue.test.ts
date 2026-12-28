import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { matchesAuthor, orderBinding } from '../../api/lib/ink-assistant/author-queue.js'
import type { Delivery, RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { newSessionTitle, ownsDraft, queuePayload, studioBridge, supplementTarget } from '../../api/lib/ink-assistant/workspace.js'

const lock = vi.hoisted(() => vi.fn())
const question = vi.hoisted(() => vi.fn().mockResolvedValue(null))
vi.mock('../../api/lib/agent/runtime-question-followup.js', () => ({ readPendingCompletedQuestion: question }))
vi.mock('../../api/lib/agent/runtime-common.js', () => ({ lockOwnedRun: lock }))

const target = { novelId: 'n', novelTitle: '镜海', sessionId: randomUUID(), title: '改写结尾' }
const plain: Delivery = { target, prompt: '改用第一人称叙述。', mode: 'delegate', sender: '小墨', queueId: randomUUID() }
const live = { ...plain, targetRunId: 'live' }
function authorize(delivery: Delivery) {
  const entry: RecordEntry = { phase: 'pending', epoch: 2, version: 3, fingerprint: 'turn', delivery, scope: target.novelId,
    turn: { id: randomUUID(), at: new Date(0).toISOString(), message: '小墨，' + delivery.prompt, reply: { text: '' } } }
  entry.approvedOrder = orderBinding(entry, delivery)
  return entry
}
const payload = { ...queuePayload(live), targetRunId: live.targetRunId, inkOrigin: { name: '小墨', version: 1, supplement: true } }
const json = (x: unknown): Prisma.JsonValue => JSON.parse(JSON.stringify(x))

describe('server-only author order identity', () => {
  it('preserves pending pre-rollout orders and binds the exact destination of newer orders', () => {
    const old = authorize(plain)
    expect(old.approvedOrder).toBe(createHash('sha256').update(JSON.stringify([
      old.epoch, old.turn.id, old.fingerprint, old.turn.message, old.targetFrom,
      plain.queueId, target.novelId, target.sessionId, target.novelTitle, target.title, plain.prompt, plain.sender, plain.mode, plain.query,
    ])).digest('hex'))
    for (const order of [plain, live, { ...plain, newSession: true as const }]) {
      const entry = authorize(order)
      expect(matchesAuthor(entry, order)).toBe(true)
      const changed = { ...order, targetRunId: 'other' }
      expect(matchesAuthor({ ...entry, delivery: changed }, changed)).toBe(false)
      expect(matchesAuthor({ ...entry, delivery: plain }, plain)).toBe(order === plain)
      expect(matchesAuthor({ ...entry, hidden: true }, order)).toBe(false)
    }
  })
  it.each<Partial<Delivery>>([
    { targetRunId: '' }, { targetRunId: ' other ' }, { targetRunId: 'x'.repeat(65) }, { newSession: true },
    { mode: 'cover' }, { mode: 'search', query: '天气' }, { query: '天气' }, { prompt: '使用重置卡' },
    { prompt: '确认授权' }, { prompt: '同意执行' }, { prompt: '请继续。' }, { prompt: 'continue' },
  ])('denies ambiguous or authority-bearing supplements even on a matching record %j', patch => {
    const delivery = { ...live, ...patch }
    expect(matchesAuthor(authorize(delivery), delivery)).toBe(false)
  })
  it('requires a reserved session UUID and a bounded, visible title', () => {
    expect(newSessionTitle(' \t改写\n结尾\u202E ')).toBe('改写 结尾')
    expect(Array.from(newSessionTitle('🐟'.repeat(161)))).toHaveLength(160)
    for (const patch of [{ sessionId: 'existing' }, { title: ' ' }, { title: '换行\n注入' }, { title: '鱼'.repeat(161) }]) {
      const delivery = { ...plain, newSession: true as const, target: { ...target, ...patch } }
      expect(matchesAuthor(authorize(delivery), delivery)).toBe(false)
    }
  })
  it('cannot mistake a moved, edited or grant-bearing queue row for the accepted supplement', () => {
    expect(ownsDraft(json(payload), live)).toBe(true)
    for (const patch of [{ deliveryRunId: 'resume' }, { targetRunId: 'older' }, { taskApprovalTools: ['edit'] },
      { humanAdmission: { origin: 'http' } }, { mode: 'plan' }, { configurationConsent: {} }, { prompt: '别的' },
      { inkOrigin: { version: 1, name: '小墨' } }]) {
      expect(ownsDraft(json({ ...payload, ...patch }), live)).toBe(false)
    }
    expect(ownsDraft(json(payload), plain)).toBe(false)
  })
})

describe('supplement routing and observation', () => {
  const run = { id: 'live', engine: 'loop', novelId: 'n', sessionId: target.sessionId,
    status: 'running', taskRootId: 'root', goalExecution: null, incomingChildGrant: null, scheduleRuns: [] }
  const candidate = (rows: unknown[], questions: unknown[] = []) => ({
    agentRun: { findMany: vi.fn(async () => rows) }, agentTaskRoot: { findFirst: vi.fn(async () => ({ id: 'root' })) },
    $queryRaw: vi.fn(async () => questions),
  }) as unknown as Prisma.TransactionClient
  it('declines ambiguous, paused, replaced, scheduled, delegated and goal tasks', async () => {
    for (const rows of [[], [run, run], [{ ...run, status: 'queued' }], [{ ...run, status: 'awaiting_approval' }],
      [{ ...run, scheduleRuns: [{}] }], [{ ...run, goalExecution: {} }], [{ ...run, incomingChildGrant: { kind: 'spawn' } }]]) {
      expect(await supplementTarget(candidate(rows), 'a', target)).toBeNull()
    }
    lock.mockClear()
    expect(await supplementTarget(candidate([run]), 'a', target, 'replaced')).toBeNull()
    expect(lock).not.toHaveBeenCalled()
  })
  it('checks for open approvals and long-wait questions before and after locking the original run', async () => {
    const db = candidate([run])
    expect(await supplementTarget(db, 'a', target)).toBe('live')
    lock.mockResolvedValueOnce({ ...run, status: 'paused' }).mockResolvedValue(run)
    expect(await supplementTarget(db, 'a', target, 'live')).toBeNull()
    expect(await supplementTarget(db, 'a', target, 'live')).toBe('live')
    for (const q of [{ id: 'approval', type: 'approval.requested', deadline: '2099-01-01', at: new Date() },
      { id: 'long', type: 'question.requested', deadline: null, version: '2' }]) {
      expect(await supplementTarget(candidate([run], [q]), 'a', target)).toBeNull()
      expect(await supplementTarget(candidate([run], [q]), 'a', target, 'live')).toBeNull()
    }
  })
  it('checks the actual message and its consumption before reporting completion', async () => {
    const row = { sessionId: target.sessionId, payload, runId: null, revision: 0, status: 'in_run' }
    const findFirst = vi.fn().mockResolvedValue({ createdAt: new Date(0) })
    const pendingOffers = vi.fn().mockResolvedValue([])
    const studio = studioBridge({
      agentSession: { findFirst: async () => ({ id: target.sessionId, title: target.title, novelId: target.novelId,
        novel: { title: target.novelTitle } }) },
      $queryRaw: pendingOffers,
      agentQueuedRequest: { findFirst: async () => row }, agentMessage: { findFirst },
      agentRun: { findFirst: async () => ({ ...run, status: 'completed' }) },
    } as unknown as PrismaClient)
    expect(await studio.inspect('a', live)).toBe('attention')
    row.status = 'in_run_consumed'
    row.revision++
    expect(question).not.toHaveBeenCalled()
    pendingOffers.mockResolvedValueOnce([{ id: run.id }])
    question.mockResolvedValueOnce({ requestId: 'choice' })
    expect(await studio.inspect('a', live)).toEqual({ kind: 'question', key: 'choice' })
    expect(await studio.inspect('a', live)).toBe('done')
    expect(question).toHaveBeenCalledOnce()
    findFirst.mockResolvedValueOnce(null)
    expect(await studio.inspect('a', live)).toBe('changed')
    row.status = 'in_run_cancelled'
    expect(await studio.inspect('a', live)).toBe('withdrawn')
    expect(await studio.result('a', live)).toBeNull()
  })
})
