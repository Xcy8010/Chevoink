import { Prisma } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { historyClientRequest } from '../../api/lib/agent/message-client-request'
import { startAgentLoopRunSchema } from '../../shared/contracts/schemas'
import { agentGoalExecutionOptionsSchema } from '../../shared/contracts/agent-goal'
import { withHumanAdmission, readHumanAdmission } from '../../api/lib/agent/goal-activation-authority'

const marker = 'c92a0a12-3af7-4e28-bd14-22ec51f7834c'
const request = { sessionId: 'session', novelId: 'novel', mode: 'build' as const, prompt: '合成作者请求', clientRequestId: marker }
const record = (overrides: Partial<Parameters<typeof historyClientRequest>[0]> = {}): Parameters<typeof historyClientRequest>[0] => ({ id: 'author', role: 'user', run: { userId: 'owner', startRequest: request, messages: [{ id: 'author' }] }, ...overrides })
it('validates only a UUID at the public boundary and leaves legacy requests optional', () => {
  expect(startAgentLoopRunSchema.parse(request).clientRequestId).toBe(marker)
  expect(startAgentLoopRunSchema.safeParse({ ...request, clientRequestId: 'not-a-uuid' }).success).toBe(false)
  const { clientRequestId: _marker, ...legacy } = request
  expect(startAgentLoopRunSchema.parse(legacy)).not.toHaveProperty('clientRequestId')
})
it('binds supplemental generation to the admitted author request and excludes unattended goals', () => {
  const legacy = withHumanAdmission({ ...request, predictNextPrompt: true })
  expect(readHumanAdmission(legacy)?.request.supplementNextPrompt).toBeUndefined()
  expect(readHumanAdmission({ ...legacy, supplementNextPrompt: true })).toBeNull()
  const enabled = withHumanAdmission({ ...request, predictNextPrompt: true, supplementNextPrompt: true })
  expect(readHumanAdmission(enabled)?.request.supplementNextPrompt).toBe(true)
  expect(agentGoalExecutionOptionsSchema.parse({ mode: 'build', supplementNextPrompt: true })).not.toHaveProperty('supplementNextPrompt')
})
it('preserves the original server admission envelope while persisting display correlation', () => {
  const saved = withHumanAdmission(startAgentLoopRunSchema.parse(request))
  expect(saved.clientRequestId).toBe(marker)
  expect(saved.humanAdmission.origin).toBe('http')
  expect(readHumanAdmission(JSON.parse(JSON.stringify(saved)))?.request.clientRequestId).toBe(marker)
  expect(readHumanAdmission(request)).toBeNull()
  expect(agentGoalExecutionOptionsSchema.parse({ mode: 'build', clientRequestId: marker })).not.toHaveProperty('clientRequestId')
})
it('projects only the owned first author message and never an assistant, later author, or foreign run', () => {
  expect(historyClientRequest(record(), 'owner')).toEqual({ clientRequestId: marker })
  expect(historyClientRequest(record({ role: 'assistant' }), 'owner')).toEqual({})
  expect(historyClientRequest(record({ id: 'later-author' }), 'owner')).toEqual({})
  expect(historyClientRequest(record(), 'another-user')).toEqual({})
  expect(historyClientRequest(record({ run: { userId: 'owner', messages: [{ id: 'author' }], startRequest: {} } }), 'owner')).toEqual({})
})
it('projects the original public model only on the owned request and skips non-model commands', () => {
  const startRequest = { ...request, modelTier: 'custom', customModelId: 'mine', modelSelectionExplicit: true, composerModelPicked: true, modelName: 'internal' }
  const run = { ...record().run, modelTier: 'standard', startRequest }
  const author = record({ run })
  expect(historyClientRequest(author, 'owner')).toEqual({ clientRequestId: marker, requestModel: { modelTier: 'custom', customModelId: 'mine', picked: true } })
  expect(historyClientRequest(author, 'another')).toEqual({})
  expect(historyClientRequest({ ...author, id: 'live-extra' }, 'owner')).not.toHaveProperty('requestModel')
  expect(historyClientRequest(record({ run: { ...run, startRequest: { ...startRequest, prompt: '查询重置卡' } } }), 'owner')).not.toHaveProperty('requestModel')
  expect(historyClientRequest(record({ run: { ...run, startRequest: null } }), 'owner').requestModel).toEqual({ modelTier: 'standard' })
})
it('binds an explicit steering message to its own saved source id without leaking it onto automatic goal input', () => {
  const steering = record({ id: 'steering', run: { userId: 'owner', messages: [{ id: 'system-auto' }], startRequest: { mode: 'build', authorSteering: { sourceMessageId: 'steering', admission: request } } } })
  expect(historyClientRequest(steering, 'owner')).toEqual({ clientRequestId: marker })
  expect(historyClientRequest({ ...steering, id: 'system-auto', role: 'system' }, 'owner')).toEqual({})
  expect(historyClientRequest({ ...steering, id: 'another-author' }, 'owner')).toEqual({})
})

const db = vi.hoisted(() => ({ $queryRaw: vi.fn(), agentRunEvent: { findFirst: vi.fn() }, agentSession: { findFirst: vi.fn() }, agentRun: { findMany: vi.fn(), findFirst: vi.fn() }, agentMessage: { findMany: vi.fn(), findFirst: vi.fn() }, agentExecutionOutbox: { findMany: vi.fn() }, $transaction: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => ({ prisma: db, DataAccessError: class extends Error { constructor(public status: number, public code: string, message: string) { super(message) } } }))
vi.mock('../../api/lib/agent/events.js', () => ({ loadServerRunNotices: async () => new Set() }))
vi.mock('../../api/lib/agent/message-timing.js', () => ({ loadMessageTimings: async () => new Map() }))
vi.mock('../../api/lib/agent/quality-body-change-history.js', () => ({ projectLegacyQualityBodyChanges: async (_user: string, records: unknown[]) => records }))
vi.mock('../../api/lib/agent/runtime-event-projection.js', () => ({ publishCommittedHistory: vi.fn() }))
vi.mock('../../api/lib/agent/active-runs.js', () => ({ getActiveRun: () => undefined, getActiveRunIdBySession: () => null, hasActiveRunInSession: () => false }))
vi.mock('../../api/lib/agent/runtime-child.js', () => ({ MAIN_RUN_FILTER: { incomingChildGrant: { is: null } }, prepareChildGrantDeletion: vi.fn() }))
import { listLoopSessionMessages } from '../../api/lib/agent/session-messages'
import { publishCommittedHistory } from '../../api/lib/agent/runtime-event-projection.js'

beforeEach(() => {
  vi.clearAllMocks()
  db.$queryRaw.mockReset().mockResolvedValue([])
  db.agentSession.findFirst.mockResolvedValue({ id: 'session', updatedAt: new Date(0), forkedFromSessionId: null })
  db.agentRun.findFirst.mockResolvedValue(null)
  db.agentRunEvent.findFirst.mockResolvedValue(null)
  db.agentExecutionOutbox.findMany.mockResolvedValue([])
  vi.mocked(publishCommittedHistory).mockReset()
  db.agentRun.findMany.mockImplementation(async (query: { where: { runtimeProtocolVersion?: number } }) => query.where.runtimeProtocolVersion === 1 ? [] : [{ id: 'run', runtimeProtocolVersion: 0, taskRootId: null, createdAt: new Date('2026-11-05T00:00:00Z') }])
  db.$transaction.mockReset().mockImplementation(async (body: (tx: typeof db) => unknown) => body(db))
  const run = { userId: 'owner', startRequest: request, runtimeProtocolVersion: 0, taskRoot: null, status: 'completed', finishedAt: null, goalExecution: null, messages: [{ id: 'author' }] }
  const author = { id: 'author', role: 'user', runId: 'run', parts: [{ type: 'text', text: request.prompt }], createdAt: new Date('2026-11-05T00:00:00Z'), run }
  const assistant = { ...author, id: 'assistant', role: 'assistant', createdAt: new Date('2026-11-05T00:00:01Z') }
  db.agentMessage.findMany.mockImplementation(async (query: { orderBy: Array<{ createdAt?: string }> }) => query.orderBy[0].createdAt === 'desc' ? [assistant, author] : [author, assistant])
  db.agentMessage.findFirst.mockResolvedValue({ id: 'author' })
})
it.each([undefined, 20])('attributes only the original queued author request in history (runLimit=%s)', async runLimit => {
  db.$queryRaw.mockResolvedValueOnce([{ run: 'run', request: marker, name: '小岚' }])
  const history = await listLoopSessionMessages('owner', 'session', { runLimit })
  expect(history.messages.map(m => m.inkSender)).toEqual(['小岚', undefined])
  expect(db.$queryRaw.mock.calls[0].slice(1)).toEqual(expect.arrayContaining(['owner', 'session']))
  db.$queryRaw.mockResolvedValueOnce([{ run: 'run', request: 'different', name: '小岚' }])
  const unrelated = await listLoopSessionMessages('owner', 'session', { runLimit })
  expect(unrelated.messages.every(m => m.inkSender === undefined)).toBe(true)
})
it.each([false, true])('keeps the page readable when looking up the previous model (timeout=%s)', async timeout => {
  const createdAt = new Date('2026-11-05T00:00:00Z')
  const run = { ...record().run, modelTier: 'standard', startRequest: { ...request, modelTier: 'standard', composerModelPicked: true, modelSelectionExplicit: true },
    status: 'completed', runtimeProtocolVersion: 0, taskRoot: null, goalExecution: null }
  db.agentRun.findMany.mockResolvedValueOnce([{ id: 'run', createdAt }, { id: 'old', createdAt: new Date(0) }])
  db.agentMessage.findMany.mockResolvedValueOnce([{ ...record({ run }), runId: 'run', parts: [], createdAt }])
  if (timeout) db.agentMessage.findFirst.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('expired', { code: 'P2028', clientVersion: 'test' }))
  else db.agentMessage.findFirst.mockResolvedValueOnce({ run: { modelTier: 'speed', startRequest: { prompt: 'earlier' } } })
  const history = await listLoopSessionMessages('owner', 'session', { runLimit: 1 })
  expect(history.messages[0].requestModel).toEqual({ modelTier: 'standard', picked: true })
  expect(history.messages[0].previousRequestModel).toEqual(timeout ? undefined : { modelTier: 'speed' })
  expect(JSON.stringify(history)).not.toContain('earlier')
})
it.each([undefined, 20])('returns correlation only on the author in actual owned history projection (runLimit=%s)', async runLimit => {
  const history = await listLoopSessionMessages('owner', 'session', { runLimit })
  expect(history.messages.map(message => message.clientRequestId)).toEqual([marker, undefined])
  expect(db.agentSession.findFirst.mock.calls[0][0].where).toEqual({ id: 'session', userId: 'owner' })
  const query = db.agentMessage.findMany.mock.calls[0][0]
  expect(query.include.run.select).toMatchObject({ startRequest: true, userId: true })
  expect(JSON.stringify(history)).not.toContain('startRequest')
})
it.each([
  { saved: undefined, expected: undefined, events: [], terminalSeq: 0 },
  { saved: '接下来你建议怎么做？', expected: undefined, events: [{ seq: 17 }], terminalSeq: 17 },
  { saved: '帮我把渡桥安排在第一卷结尾。', expected: '帮我把渡桥安排在第一卷结尾。', events: [{ seq: 24 }], terminalSeq: 24 },
])('restores only a saved concrete prediction and the terminal event cursor ($saved)', async ({ saved, expected, events, terminalSeq }) => {
  db.agentRun.findFirst.mockImplementation(async q => q.select?.goalExecution && q.select.runtimeProtocolVersion
    ? { id: 'run', status: 'completed', runtimeProtocolVersion: 0, events } : null)
  db.agentRunEvent.findFirst.mockResolvedValue({ payload: { status: 'succeeded', outputSummary: '正式封面已保存。要不要先建立全书大纲？', nextPrompt: saved } })
  const history = await listLoopSessionMessages('owner', 'session', { runLimit: 1 })
  expect(history.nextPrompt).toEqual(expected ? { runId: 'run', text: expected } : undefined)
  expect(history.terminalRunLastSeq).toBe(terminalSeq)
})

it('exposes only a fresh pending suggestion on the current successful run', async () => {
  const read = async (claimedAt: number, status = 'succeeded', nextPrompt?: string) => {
    db.agentRun.findFirst.mockImplementation(async q => q.select?.goalExecution && q.select.runtimeProtocolVersion
      ? { id: 'run', status: 'completed', runtimeProtocolVersion: 0, events: [{ seq: 24 }], finishedAt: new Date(claimedAt), nextPromptSupplement: { state: 'claimed', claimedAt } } : null)
    db.agentRunEvent.findFirst.mockResolvedValue({ payload: { status, nextPrompt } })
    return listLoopSessionMessages('owner', 'session', { runLimit: 1 })
  }
  expect((await read(Date.now())).pendingNextPromptRunId).toBe('run')
  expect((await read(Date.now() - 120_000)).pendingNextPromptRunId).toBeUndefined()
  expect((await read(Date.now(), 'cancelled')).pendingNextPromptRunId).toBeUndefined()
  const original = await read(Date.now(), 'succeeded', '帮我列出全书大纲。')
  expect(original.nextPrompt?.text).toBe('帮我列出全书大纲。')
  expect(original.pendingNextPromptRunId).toBeUndefined()
})

it.each([undefined, 10])('serves saved history if the projection and todo transactions expire (runLimit=%s)', async runLimit => {
  const expired = new Prisma.PrismaClientKnownRequestError('fixture expired', { code: 'P2028', clientVersion: 'test' })
  db.agentRun.findMany.mockResolvedValue([{ id: 'run', engine: 'loop', createdAt: new Date(0), runtimeProtocolVersion: 1, taskRootId: 'root' }])
  vi.mocked(publishCommittedHistory).mockRejectedValueOnce(expired)
  db.$transaction.mockRejectedValueOnce(expired)

  const history = await listLoopSessionMessages('owner', 'session', { runLimit })

  expect(history.messages.map(message => message.id)).toEqual(['author', 'assistant'])
  expect(history.todoSnapshot).toBeUndefined()
  expect(history.historySyncPending).toBe(true)
  expect(publishCommittedHistory).toHaveBeenCalledOnce()
  expect(publishCommittedHistory).toHaveBeenCalledWith('owner', 'run', expect.any(Number))
})

it('does not hide a failure to read the saved messages themselves', async () => {
  const failure = new Error('fixture history read failed')
  db.agentMessage.findMany.mockRejectedValueOnce(failure)
  await expect(listLoopSessionMessages('owner', 'session', { runLimit: 10 })).rejects.toBe(failure)
})

it('rejects a different owner before loading any run correlation or messages', async () => {
  db.agentSession.findFirst.mockResolvedValueOnce(null)
  await expect(listLoopSessionMessages('another-owner', 'session')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(db.agentMessage.findMany).not.toHaveBeenCalled()
  expect(db.agentRun.findMany).not.toHaveBeenCalled()
})


it.each([undefined, 20])('restores returned reasoning and receipts without changing user/input escapes (runLimit=%s)', async runLimit => {
  const literal = '第一行\\n第二行'
  const run = { userId: 'owner', startRequest: request, runtimeProtocolVersion: 0, taskRoot: null, status: 'completed', finishedAt: null, goalExecution: null, messages: [{ id: 'author' }] }
  const records = [
    { id: 'author', role: 'user', runId: 'run', parts: [{ type: 'text', text: literal }], createdAt: new Date('2026-11-05T00:00:00Z'), run },
    { id: 'assistant', role: 'assistant', runId: 'run', parts: [
      { type: 'reasoning', text: '好。开始。private analysis。' },
      { type: 'tool-call', callId: 'saved', toolName: 'chapter_write', title: '写入正文', status: 'success', summary: '已保存正文。\\n检查尚未完成。', args: { content: literal } },
    ], createdAt: new Date('2026-11-05T00:00:01Z'), run },
  ]
  const original = structuredClone(records)
  db.agentMessage.findMany.mockImplementation(async (query: { orderBy: Array<{ createdAt?: string }> }) => query.orderBy[0].createdAt === 'desc' ? [...records].reverse() : records)
  const history = await listLoopSessionMessages('owner', 'session', { runLimit })
  expect(history.messages[0].parts).toEqual([{ type: 'text', text: literal }])
  expect(history.messages[1].parts).toEqual([
    { type: 'reasoning', text: '好。开始。private analysis。', activity: true },
    { ...records[1].parts[1], summary: '已保存正文。\n检查尚未完成。' },
  ])
  expect(JSON.stringify(history)).toContain('private analysis')
  expect(records).toEqual(original)
})

it.each([undefined, 20])('projects a verified context label in both owned history queries without leaking source data (runLimit=%s)', async runLimit => {
  const refs = [{ kind: 'create_skill' as const, id: 'create_skill', offset: 0 }]
  const startRequest = withHumanAdmission({ ...request, contextRefs: refs })
  const run = { id: 'run', sessionId: 'session', novelId: 'novel', userId: 'owner', startRequest,
    runtimeProtocolVersion: 0, taskRoot: null, status: 'completed', finishedAt: null, goalExecution: null, messages: [{ id: 'author' }] }
  const row = { id: 'author', role: 'user', sessionId: 'session', runId: 'run', parts: [{ type: 'text', text: request.prompt }], createdAt: new Date(0), run }
  db.agentMessage.findMany.mockResolvedValueOnce([row])
  const names = vi.spyOn(await import('../../api/lib/agent/context-refs'), 'contextRefLabels')
    .mockImplementationOnce(async (_owner, items) => new Map(items.map(item => [item, '创建技能'])))
  try {
    const history = await listLoopSessionMessages('owner', 'session', { runLimit })
    expect(history.messages[0].contextLabels).toEqual([{ kind: 'create_skill', offset: 0, name: '创建技能' }])
    expect(names).toHaveBeenCalledTimes(1)
    expect(history.messages[0].parts).toEqual(row.parts)
    expect(JSON.stringify(history)).not.toContain('contextRefs')
    expect(JSON.stringify(history)).not.toContain('humanAdmission')
  } finally { names.mockRestore() }
})
