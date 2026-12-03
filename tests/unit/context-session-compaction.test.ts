import { beforeEach, expect, it, vi } from 'vitest'
import type { chatWithTools } from '../../api/lib/ai-service.js'
import { DataAccessError } from '../../api/lib/prisma.js'
import { compactSessionContext, renderCheckpointDigest } from '../../api/lib/agent/context-engine.js'

const db = vi.hoisted(() => ({
  agentSession: { findFirst: vi.fn(async () => ({ id: 'session', novelId: 'book', updatedAt: new Date(1) })) },
  agentRun: { findFirst: vi.fn() },
  contextCheckpoint: { findFirst: vi.fn(async () => null), create: vi.fn() },
  userDirective: { findMany: vi.fn(async () => []) },
  agentMessage: { findMany: vi.fn() },
  agentRunEvent: { findFirst: vi.fn() },
  aiUsageLog: { findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}))
const models = vi.hoisted(() => ({ window: vi.fn(), assignments: vi.fn(), admit: vi.fn(), chat: vi.fn(), sent: vi.fn() }))
vi.mock('../../api/lib/prisma.js', async importOriginal => ({ ...await importOriginal<typeof import('../../api/lib/prisma.js')>(), prisma: db }))
vi.mock('../../api/lib/agent/window-configuration.js', () => ({ getWindowConfiguration: models.window }))
vi.mock('../../api/lib/agent/model-assignments.js', () => ({ admitAssignedModel: models.admit, getModelAssignments: models.assignments }))
vi.mock('../../api/lib/ai-service.js', () => ({ chatWithTools: models.chat }))

beforeEach(() => {
  vi.clearAllMocks()
  db.$transaction.mockImplementation(work => work(db))
  db.$queryRaw.mockImplementation(query => {
    const sql = String(query)
    if (sql.includes('FROM agent_messages m JOIN agent_runs')) return db.agentMessage.findMany()
    if (sql.includes('SELECT updated_at')) return [{ updatedAt: new Date(1) }]
    return []
  })
  db.agentRun.findFirst.mockResolvedValue(null)
  db.aiUsageLog.findFirst.mockResolvedValue(null)
  db.aiUsageLog.findUniqueOrThrow.mockResolvedValue({ billingEvidence: { policy: 'preserve-original' } })
  db.aiUsageLog.findUnique.mockResolvedValue({ billingStatus: 'settled', usageSource: 'reported', reservedCreditMilli: 0, requestTokens: 20, responseTokens: 3 })
  db.agentMessage.findMany.mockResolvedValue(Array.from({ length: 42 }, (_, i) => ({
    id: `m-${i}`, runId: `r-${i}`, role: 'assistant', createdAt: new Date(i * 1000),
    parts: [{ type: 'text', text: '段'.repeat(6500) }],
    run: { status: i === 2 ? 'paused' : i === 36 ? 'running' : 'completed', outputSummary: `回执 ${i}` },
  })))
  db.contextCheckpoint.create.mockImplementation(async ({ data }) => ({ ...data, id: 'cp', createdAt: new Date() }))
  const selection = { modelTier: 'speed' }
  models.window.mockResolvedValue({ configuration: { model: selection } })
  models.admit.mockResolvedValue({ selection, runtime: { tier: 'speed', provider: 'fixture', modelName: 'window-model',
    baseUrl: 'https://provider.invalid', multiplierBps: 10000, reasoningEfforts: ['low'], contextWindowTokens: 258000 } })
  models.chat.mockImplementation(async (options: Parameters<typeof chatWithTools>[0]) => {
    await options.beforeProviderDispatch?.('summary-usage')
    return models.sent(options)
  })
  models.sent.mockResolvedValue({ finishReason: 'stop', content: '{"notes":[{"source":1,"quote":"保留旧版。"}]}', toolCalls: [] })
})

function seedShortManualHistory() {
  db.agentMessage.findMany.mockResolvedValue(Array.from({ length: 30 }, (_, i) => ({
    id: `manual-${i}`, runId: `past-${i}`, role: 'assistant', createdAt: new Date(i),
    parts: [{ type: 'text', text: '保留旧版。' + '已验证。'.repeat(100) }],
    run: { status: 'completed', outputSummary: `回执 ${i}` },
  })))
}

it('manually compacts below the automatic threshold using the saved model and verified history only', async () => {
  seedShortManualHistory()
  const result = await compactSessionContext('user', 'session', 'manual')
  expect(models.admit).toHaveBeenCalledWith('user', { modelTier: 'speed' })
  expect(models.sent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    model: 'window-model', semanticCompaction: true, singlePhysicalRequest: true, tools: [],
    usageLog: expect.objectContaining({ userId: 'user', novelId: 'book', targetType: 'agentSessionCompaction' }),
  }))
  expect(db.aiUsageLog.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { billingEvidence: expect.objectContaining({
    sessionContextDispatch: true, policy: 'preserve-original',
  }) } }))
  expect(result).toMatchObject({ model: 'window-model', version: 1, summary: {
    completed: expect.arrayContaining(['回执 0']), assistantExcerpts: ['[manual-0] 保留旧版。'],
  } })
  expect(renderCheckpointDigest(result!)).toContain('摘要摘录，仅供参考')
})

it.each(['AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_QUOTA_EXCEEDED', 'CREDITS_EXHAUSTED', 'pending usage'])('finishes the original manual action with rules after %s', async outcome => {
  seedShortManualHistory()
  if (outcome === 'CREDITS_EXHAUSTED') models.admit.mockRejectedValueOnce(new DataAccessError(402, outcome, 'fixture'))
  else if (outcome === 'pending usage') db.aiUsageLog.findUnique.mockResolvedValueOnce({ billingStatus: 'pending_usage', requestTokens: 20 })
  else models.sent.mockRejectedValueOnce(new DataAccessError(502, outcome, 'fixture'))
  const result = await compactSessionContext('user', 'session', 'manual')
  expect(result).toMatchObject({ model: 'deterministic-v2', version: 1, validation: { valid: true } })
  expect(result?.summary.assistantExcerpts).toBeUndefined()
  expect(models.sent).toHaveBeenCalledTimes(outcome === 'CREDITS_EXHAUSTED' ? 0 : 1)
  expect(db.contextCheckpoint.create).toHaveBeenCalledOnce()
})

it('does not replace an already claimed summary with a concurrent credit fallback', async () => {
  seedShortManualHistory()
  models.admit.mockRejectedValueOnce(new DataAccessError(402, 'CREDITS_RESERVED', 'fixture'))
  db.aiUsageLog.findFirst.mockResolvedValueOnce({ billingEvidence: { sessionContextDispatchAt: Date.now() } })
  expect(await compactSessionContext('user', 'session', 'manual')).toBeNull()
  expect(models.sent).not.toHaveBeenCalled()
  expect(db.contextCheckpoint.create).not.toHaveBeenCalled()
})

it('checks the BYOK revision before dispatch and falls back when the saved configuration has changed', async () => {
  seedShortManualHistory()
  const selection = { modelTier: 'custom', customModelId: 'own-model' }
  models.window.mockResolvedValueOnce({ configuration: { model: selection } })
  models.admit.mockResolvedValueOnce({ selection, runtime: { tier: 'custom', customModelRevision: 2, modelName: 'old-model',
    reasoningEfforts: ['low'], multiplierBps: 0, contextWindowTokens: 258000 } })
  expect(await compactSessionContext('user', 'session', 'manual')).toMatchObject({ model: 'deterministic-v2' })
  expect(db.$queryRaw.mock.calls.some(([sql]) => String(sql).includes('FROM ai_model_configs') && String(sql).includes('FOR SHARE'))).toBe(true)
  expect(models.sent).not.toHaveBeenCalled()
})

it('shares concurrent compaction and keeps a contiguous, token-sized tail before the first open run', async () => {
  const [automatic, manual] = await Promise.all([
    compactSessionContext('user', 'session', 102600),
    compactSessionContext('user', 'session', true),
  ])
  expect(manual).toEqual(automatic)
  expect(db.contextCheckpoint.create).toHaveBeenCalledTimes(1)
  expect(automatic?.summary.completed).toContain('回执 3')
  expect(automatic?.summary.completed).not.toContain('回执 2')
  expect(automatic?.summary.completed).not.toContain('回执 37')
  const actual = (36 - automatic!.sourceMessageCount) * 6500 + automatic!.summaryTokens
  expect(actual).toBeGreaterThan(228000 * 0.4)
  expect(actual).toBeLessThan(228000 * 0.5)
})

it('reuses the published version if a concurrent worker already compacted a different slice', async () => {
  const winner = { id: 'winner', sessionId: 'session', version: 1, sourceHash: 'different-slice', createdAt: new Date() }
  db.contextCheckpoint.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(winner as never)
  expect(await compactSessionContext('user', 'session', true)).toMatchObject({ id: winner.id, version: 1 })
  expect(db.contextCheckpoint.create).not.toHaveBeenCalled()
})

it('checkpoints only a sealed prefix of the continuing owner, keeping open calls and newer messages available', async () => {
  const rows = Array.from({ length: 45 }, (_, index) => ({
    id: 'msg-' + index, runId: 'active', role: 'assistant', createdAt: new Date(index), run: { status: 'running', outputSummary: null },
    parts: index === 33 ? [{ type: 'tool-call', toolName: 'chapter_read', status: 'running' }] : [{ type: 'text', text: '已核对。'.repeat(100) }],
  }))
  db.agentMessage.findMany.mockResolvedValue(rows)
  db.agentRunEvent.findFirst.mockResolvedValueOnce({ seq: 1003 }).mockResolvedValueOnce({ payload: { messageId: 'msg-39' } })
  const checkpoint = await compactSessionContext('user', 'session', 0, 'active')
  expect(checkpoint).toMatchObject({ version: 1, runId: 'active' })
  expect(db.agentRunEvent.findFirst.mock.calls[1][0].where).toEqual({ runId: 'active', type: 'message.start', seq: { lt: 1003 } })
  const source = db.contextCheckpoint.create.mock.calls[0][0].data.sourceMessageIds
  expect(source).toEqual(rows.slice(0, 31).map(item => item.id))
  expect(source).not.toContain('msg-33')
  expect(source).not.toContain('msg-39')
})

it('keeps a live transcript raw without its own durable finished-step anchor and never crosses a second owner', async () => {
  const rows = Array.from({ length: 40 }, (_, index) => ({
    id: 'm-' + index, runId: index === 12 ? 'other' : 'active', role: 'assistant', createdAt: new Date(index),
    run: { status: 'running', outputSummary: null }, parts: [{ type: 'text', text: '已核对。'.repeat(100) }],
  }))
  db.agentMessage.findMany.mockResolvedValue(rows)
  db.agentRunEvent.findFirst.mockResolvedValueOnce(null)
  expect(await compactSessionContext('user', 'session', 0, 'active')).toBeNull()
  expect(db.contextCheckpoint.create).not.toHaveBeenCalled()
  db.agentRunEvent.findFirst.mockResolvedValueOnce({ seq: 50 }).mockResolvedValueOnce({ payload: { messageId: 'm-38' } })
  const checkpoint = await compactSessionContext('user', 'session', 0, 'active')
  expect(checkpoint?.sourceMessageCount).toBe(10)
  expect(db.contextCheckpoint.create.mock.calls[0][0].data.sourceMessageIds).toEqual(rows.slice(0, 10).map(item => item.id))
})
