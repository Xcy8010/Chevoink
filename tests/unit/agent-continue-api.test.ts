import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ find: vi.fn(), count: vi.fn(), message: vi.fn(), execute: vi.fn(), active: vi.fn(() => false), prepare: vi.fn(),
  resolveContinuation: vi.fn(), session: vi.fn(),
  activeRun: vi.fn(), catalog: vi.fn(), usage: vi.fn(),
  terminal: vi.fn(), runUpdate: vi.fn(), creditAccess: vi.fn(), tierRuntime: vi.fn(), goal: vi.fn(), binding: vi.fn(), receiptWait: vi.fn(),
  lockGoal: vi.fn(), activationSource: vi.fn(), reconcile: vi.fn(), resumeDurable: vi.fn(), pause: vi.fn(),
  transaction: vi.fn(), tx: { $queryRaw: vi.fn(), agentRun: { findFirst: vi.fn() }, agentGoalExecution: { findUnique: vi.fn(async () => null) } },
}))
vi.mock('../../api/lib/agent/events.js', () => ({ prepareRunEventResume: mocks.prepare }))
vi.mock('../../api/lib/prisma.js', () => ({
  DataAccessError: class extends Error { constructor(public status: number, public code: string, message: string) { super(message) } },
  prisma: { user: { findUnique: async () => ({ bannedAt: null, accountRestrictions: [] }) }, agentSession: { findFirst: mocks.session }, agentTaskRoot: { findFirst: async () => ({ executionLocation: null, placementProtocolVersion: null }) }, aiModelConfig: { findFirst: mocks.catalog }, agentRunEvent: { findFirst: mocks.terminal }, $transaction: mocks.transaction, agentRun: { findFirst: mocks.find, count: mocks.count, update: mocks.runUpdate }, agentGoal: { findFirst: mocks.goal }, agentGoalExecution: { findUnique: mocks.binding }, agentMessage: { findFirst: mocks.message }, aiUsageLog: { findFirst: mocks.usage }, agentQueuedRequest: { findFirst: vi.fn(async () => null) }, agentExecutionOutbox: { findFirst: mocks.pause } },
}))
vi.mock('../../api/lib/agent/legacy-continuation-target.js', () => ({
  isLegacyContinuationRun: (run: { startRequest?: { prompt?: string } }) => run.startRequest?.prompt === '继续',
  readLegacyContinuationResolution: mocks.resolveContinuation,
}))
vi.mock('../../api/lib/agent/goal-author-admission.js', () => ({ resolveGoalAuthorAdmission: async (_user: string, input: unknown) => ({ input }) }))
vi.mock('../../api/lib/credits.js', () => ({ assertCreditAccess: mocks.creditAccess, getModelTierRuntime: mocks.tierRuntime }))
vi.mock('../../api/lib/agent/loop.js', () => ({ executeAgentRun: mocks.execute }))
vi.mock('../../api/lib/agent/active-runs.js', () => ({ getActiveRun: mocks.activeRun, hasActiveRunInSession: mocks.active, countActiveRunsByUser: () => 0 }))
vi.mock('../../api/lib/agent/goal-store.js', async importOriginal => ({ ...await importOriginal<typeof import('../../api/lib/agent/goal-store.js')>(), lockOwnedGoal: mocks.lockGoal }))
vi.mock('../../api/lib/agent/goal-activation.js', async importOriginal => ({ ...await importOriginal<typeof import('../../api/lib/agent/goal-activation.js')>(), readGoalActivationReceipt: mocks.activationSource }))
vi.mock('../../api/lib/agent/goal-activation-supervisor.js', () => ({ reconcileGoalActivation: mocks.reconcile }))
vi.mock('../../api/lib/agent/runtime-resume.js', () => ({ resumeDurableTask: mocks.resumeDurable }))
vi.mock('../../api/lib/agent/review-resume-readiness.js', () => ({ readReviewReceiptWait: mocks.receiptWait }))
import { continueActivatedGoalRun, continueLoopRun } from '../../api/lib/agent/run-service.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import * as writingScope from '../../api/lib/agent/writing-scope.js'
const run = { id: 'run19', sessionId: 's', userId: 'u', novelId: 'n', chapterId: 'c19', status: 'paused', engine: 'loop', mode: 'build', inputSummary: 'truncated', modelTier: 'speed', reasoningEffort: 'high', customModelId: null }
beforeEach(() => {
  vi.resetAllMocks()
  // Keep the transactional ownership/epoch query separate from the exact-target
  // and latest-run reads, so their ordered fixtures retain their original meaning.
  mocks.transaction.mockImplementation(callback => callback(mocks.tx))
  mocks.tx.$queryRaw.mockResolvedValue([{ id: 'n' }])
  mocks.tx.agentRun.findFirst.mockResolvedValue({ manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 0 } })
  mocks.tx.agentGoalExecution.findUnique.mockResolvedValue(null)
  mocks.catalog.mockResolvedValue({ id: 'original-model', archivedAt: null })
  mocks.goal.mockResolvedValue(null)
  mocks.binding.mockResolvedValue(null)
  mocks.receiptWait.mockResolvedValue(null)
  mocks.resolveContinuation.mockResolvedValue(null)
  mocks.session.mockResolvedValue({ id: 's', userId: 'u', novelId: 'n', spawnedFromRunId: null })
  mocks.active.mockReturnValue(false)
  mocks.activeRun.mockReturnValue(undefined)
  mocks.count.mockResolvedValue(0)
  mocks.tierRuntime.mockImplementation(async tier=>({tier,modelConfigId:'selected-model',modelConfigRevision:2}))
  mocks.prepare.mockResolvedValue(72)
  mocks.terminal.mockResolvedValue({ id: 'pause-72' })
  mocks.find.mockResolvedValueOnce(run).mockResolvedValue({ id: 'run19' })
  mocks.message.mockResolvedValue({ parts: [{ type: 'text', text: '写第19章。' + '完整原始要求'.repeat(100) }] })
})

function activatedFixture(durable = false) {
  const goal = { id: 'goal', status: 'active', currentRevision: 1, pendingRevision: null, epoch: 2n,
    currentRunId: run.id, reasonCode: 'GOAL_ACTIVATION_RESUME_READY' }
  mocks.binding.mockResolvedValue({ goalId: goal.id })
  mocks.lockGoal.mockResolvedValue(goal)
  mocks.activationSource.mockResolvedValue({ receipt: { baselineBound: true, toolAuthority: [] } })
  mocks.reconcile.mockResolvedValue({ kind: 'activation_continue', goal, runId: run.id })
  if (durable) {
    mocks.find.mockReset().mockResolvedValue({ ...run, runtimeProtocolVersion: 1, taskRootId: 'root' })
    mocks.pause.mockResolvedValue({ id: 'pause' })
    // A recorded paused attempt is returned without dispatching a fake executor.
    // The native transaction and live fence are exercised in the PostgreSQL gate.
    mocks.resumeDurable.mockResolvedValue({ run: { ...run, id: 'resumed', runtimeProtocolVersion: 1, taskRootId: 'root' } })
  }
  return goal
}
describe('continue API exact target', () => {
  it('an explicit retry resumes the saved task using its original input', async () => {
    mocks.find.mockReset().mockResolvedValue(run)
    expect(await continueLoopRun('u', run.id)).toMatchObject({ runId: run.id, status: 'running' })
    expect(mocks.execute).toHaveBeenCalledOnce()
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ runId: run.id, resume: true, authorContinue: { eventId: 'pause-72', afterSeq: 72 } })
    expect(mocks.execute.mock.calls[0][0].prompt).toContain('写第19章')
    expect(mocks.runUpdate).not.toHaveBeenCalled()
  })
  it('keeps an explicit legacy retry paused while the original 503 usage is unsettled', async () => {
    const message = '模型供应商服务出现故障或临时维护，请稍后重试'
    mocks.find.mockReset().mockResolvedValue({ ...run, errorMessage: message, status: 'failed' })
    mocks.usage.mockResolvedValue({ id: 'original-usage' })
    await expect(continueLoopRun('u', run.id)).rejects.toMatchObject({ code: 'AI_PROVIDER_SERVICE_UNAVAILABLE', message })
    expect(mocks.usage).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      userId: 'u', agentRunId: run.id, action: 'agentLoopTurn',
    }) }))
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it('an authenticated read-only legacy Continue wrapper returns to the original run and keeps its saved state', async () => {
    const source = { ...run, runtimeProtocolVersion: 0, taskRootId: null, currentTurn: 18, usage: { totalTokens: 5000 } }
    const wrapper = { ...source, id: 'later-continue', currentTurn: 1, startRequest: { prompt: '继续' } }
    const before = JSON.stringify([source, wrapper])
    mocks.find.mockReset().mockImplementation(async args => args.where.id ? wrapper : { id: wrapper.id })
    const retirements = [{ status: 'legacy_continuation_retired', wrapperRunId: wrapper.id, usageIds: ['old-unknown-usage'] }]
    mocks.resolveContinuation.mockResolvedValue({ source, retirements })
    expect(await continueLoopRun('u', wrapper.id)).toMatchObject({ runId: source.id, eventStartSeq: 72 })
    expect(mocks.execute).toHaveBeenCalledOnce()
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ runId: source.id, resume: true,
      authorContinue: { legacyContinuationRetirements: retirements } })
    expect(JSON.stringify([source, wrapper])).toBe(before)
    expect(mocks.runUpdate).not.toHaveBeenCalled()
  })
  it('does not launch another paid checker when a legacy Continue cannot prove its original task', async () => {
    mocks.find.mockReset().mockResolvedValue({ ...run, runtimeProtocolVersion: 0, taskRootId: null, startRequest: { prompt: '继续' } })
    await expect(continueLoopRun('u', run.id)).rejects.toMatchObject({ code: 'CONTINUATION_SOURCE_UNCONFIRMED' })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.creditAccess).not.toHaveBeenCalled()
    expect(mocks.tierRuntime).not.toHaveBeenCalled()
  })
  it.each(['answered', 'different-call', 'unresolved-local'] as const)('does not turn an old unanswered creative question into a Continue permission: %s', async kind => {
    const prompt = '只修改第5章这句话。'
    const taskSpec = buildTaskSpec({ runId: run.id, novelId: 'n', prompt, authorWritingProtocol: 2, localEditProtocol: 1 })
    taskSpec.scope.writingClarificationProtocol = 2
    taskSpec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 5, chapterId: 'c19' }], titleAndBodyOnly: false, repairAuthorized: true }
    taskSpec.scope.localEditBoundary = { version: 1, kind: 'needs_input', regions: [] }
    const original = { ...run, taskSpec, usage: { promptTokens: 20, completionTokens: 5, totalTokens: 25, checkpoint: {
      version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: 1000, activeExecutionMs: 10,
      stagnantBatches: 0, resumeCount: 0, compactionCount: 0, maxTurns: 50, tokenBudget: 1000,
      writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0, progressSignatures: [],
      authorInputRequired: { version: 1, callId: 'original-question', kind: 'local_edit_scope' } } } }
    const before = structuredClone(original)
    const effective = { ...taskSpec, scope: { ...taskSpec.scope, localEditBoundary: undefined } }
    const read = vi.spyOn(writingScope, 'readWritingScope').mockResolvedValue({ spec: kind === 'unresolved-local' ? taskSpec : effective,
      taskId: taskSpec.id, writing: taskSpec.scope.writing, clarification: { taskId: taskSpec.id,
        callId: kind === 'different-call' ? 'another-question' : 'original-question' } } as Awaited<ReturnType<typeof writingScope.readWritingScope>>)
    mocks.find.mockReset().mockImplementation(async args => args.where.id ? original : { id: run.id })
    mocks.message.mockResolvedValue({ parts: [{ type: 'text', text: prompt }] })
    try {
      expect(await continueLoopRun('u', run.id)).toMatchObject({ runId: run.id, status: 'running' })
      expect(mocks.execute).toHaveBeenCalledOnce()
      expect(original).toEqual(before)
    } finally { read.mockRestore() }
  })
  it.each(['scope', 'message', 'malformed'] as const)('rejects %s input corruption before treating an unresolved frozen target as clarification', async kind => {
    const input = { sessionId: 's', novelId: 'n', chapterId: 'c19', mode: 'build', prompt: '本次第19章要求' }
    const taskSpec = buildTaskSpec({ runId: run.id, novelId: 'n', chapterId: null, prompt: input.prompt })
    taskSpec.scope.writing = { version: 1, kind: 'needs_input', targets: [], repairAuthorized: false, titleAndBodyOnly: false }
    const original = { ...run, taskSpec, startRequest: kind === 'scope' ? { ...input, novelId: 'other-novel' }
      : kind === 'malformed' ? { prompt: input.prompt } : input }, before = structuredClone(original)
    mocks.find.mockReset().mockImplementation(async args => args.where.id ? original : { id: run.id })
    mocks.message.mockResolvedValue({ parts: [{ type: 'text', text: kind === 'message' ? '旧任务要求' : input.prompt }] })
    await expect(continueLoopRun('u', run.id)).rejects.toMatchObject({ code: 'RUN_INPUT_MISMATCH', status: 409 })
    expect(mocks.creditAccess).not.toHaveBeenCalled(); expect(mocks.tierRuntime).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.runUpdate).not.toHaveBeenCalled()
    expect(original).toEqual(before)
  })
  it.each(['frozen-scope', 'checkpoint'] as const)('restores original work and normal credit admission despite an old parser input marker: %s', async source => {
    const taskSpec = buildTaskSpec({ runId: run.id, novelId: 'n', chapterId: null, prompt: '写一个短场景' })
    taskSpec.scope.writing = { version: 1, kind: source === 'frozen-scope' ? 'needs_input' : 'bounded',
      targets: source === 'frozen-scope' ? [] : [{ orderIndex: 1, chapterId: 'c19' }], repairAuthorized: false, titleAndBodyOnly: false }
    const usage = { promptTokens: 20, completionTokens: 5, totalTokens: 25, checkpoint: { version: 2, controlPolicy: 'until_completion',
      origin: 'system_default', runStartedAt: 1000, activeExecutionMs: 10, stagnantBatches: 0, resumeCount: 0, compactionCount: 0,
      maxTurns: 50, tokenBudget: 1000, writeProgress: 0, writeBaseline: 0, readProgress: 0, readBaseline: 0,
      progressSignatures: [], authorInputRequired: { version: 1, callId: 'original-question', kind: 'writing_scope' } } }
    const original = { ...run, taskSpec, ...(source === 'checkpoint' ? { usage } : {}) }, before = structuredClone(original)
    mocks.find.mockReset().mockImplementation(async args => args.where.id ? original : { id: run.id })
    expect(await continueLoopRun('u', run.id)).toMatchObject({ runId: run.id, status: 'running' })
    expect(mocks.creditAccess).toHaveBeenCalledOnce(); expect(mocks.tierRuntime).toHaveBeenCalledOnce()
    expect(mocks.execute).toHaveBeenCalledOnce(); expect(mocks.prepare).toHaveBeenCalledOnce(); expect(mocks.runUpdate).not.toHaveBeenCalled()
    expect(original).toEqual(before)
  })
  it('keeps an activated goal continuation behind its original goal, manuscript and normal credit admission', async () => {
    const goal = activatedFixture()
    const original = { ...run, usage: { checkpoint: { pendingReviews: [{ callId: 'pending' }] } } }
    mocks.find.mockReset().mockImplementation(async args => args.where.id ? original : { id: run.id })
    mocks.receiptWait.mockResolvedValue({ kind: 'waiting_for_original_receipt', checks: ['quality'], message: 'waiting' })
    expect(await continueActivatedGoalRun('u', run.id, goal.id, goal.epoch))
      .toMatchObject({ runId: run.id, runGoalId: goal.id, status: 'running' })
    expect(mocks.lockGoal).toHaveBeenCalledWith(mocks.tx, 'u', run.sessionId, goal.id)
    expect(mocks.reconcile).toHaveBeenCalled()
    expect(mocks.execute).toHaveBeenCalledOnce(); expect(mocks.resumeDurable).not.toHaveBeenCalled()
    expect(mocks.prepare).toHaveBeenCalledWith(run.id); expect(mocks.creditAccess).toHaveBeenCalledWith('u', 'speed'); expect(mocks.runUpdate).not.toHaveBeenCalled()
    expect(mocks.receiptWait).not.toHaveBeenCalled()
  })
  it('ordinary Continue uses current-model credit admission and preserves old unknown usage instead of returning a receipt-only denial', async () => {
    const original = { ...run, status: 'failed', runtimeProtocolVersion: 0, taskRootId: null,
      usage: { totalTokens: 123, checkpoint: { pendingReviews: [{ callId: 'old-quality' }] } } }
    const before = JSON.stringify(original)
    mocks.find.mockReset().mockImplementation(async args => args.where.id ? original : { id: run.id })
    const reviewReceiptWait = { kind: 'waiting_for_original_receipt', checks: ['quality'], message: '等待原请求确认' }
    mocks.receiptWait.mockResolvedValue(reviewReceiptWait)
    mocks.creditAccess.mockRejectedValueOnce(new Error('current credits unavailable'))
    await expect(continueLoopRun('u', run.id, { modelTier: 'lite', reasoningEffort: 'low' })).rejects.toThrow('current credits unavailable')
    expect(mocks.receiptWait).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.prepare).not.toHaveBeenCalled()
    expect(mocks.runUpdate).not.toHaveBeenCalled()
    expect(mocks.creditAccess).toHaveBeenCalledWith('u', 'lite')
    expect(mocks.tierRuntime).not.toHaveBeenCalled()
    expect(JSON.stringify(original)).toBe(before)
    mocks.creditAccess.mockResolvedValue(undefined)
    expect(await continueLoopRun('u', run.id, { modelTier: 'lite', reasoningEffort: 'low' })).toMatchObject({ runId: run.id, status: 'running', eventStartSeq: 72 })
    expect(mocks.execute).toHaveBeenCalledOnce()
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ authorContinue: { eventId: 'pause-72', afterSeq: 72 }, modelTier: 'lite', reasoningEffort: 'low' })
    expect(JSON.stringify(original)).toBe(before)
  })
  it('concurrent duplicate Continue reattaches to the same owned latest executor without another start, model mutation or cursor reset', async () => {
    mocks.find.mockReset().mockImplementation(async args => args.where.id ? run : { id: run.id })
    mocks.execute.mockImplementationOnce(async () => {
      mocks.activeRun.mockReturnValue({ userId: 'u', sessionId: 's', controller: new AbortController(), eventStartSeq: 72 })
      mocks.active.mockReturnValue(true)
    })
    const result = await Promise.all([continueLoopRun('u', run.id), continueLoopRun('u', run.id, { modelTier: 'ultimate', reasoningEffort: 'high' })])
    expect(result).toEqual([expect.objectContaining({ runId: run.id, streamUrl: `/api/agent/runs/${run.id}/stream`, eventStartSeq: 72 }),
      expect.objectContaining({ runId: run.id, streamUrl: `/api/agent/runs/${run.id}/stream`, eventStartSeq: 72 })])
    expect(mocks.execute).toHaveBeenCalledOnce(); expect(mocks.prepare).toHaveBeenCalledOnce(); expect(mocks.creditAccess).toHaveBeenCalledOnce()
    expect(mocks.runUpdate).not.toHaveBeenCalled()
  })
  it('does not use an active executor to bypass a newer main task or an explicitly ended task', async () => {
    mocks.activeRun.mockReturnValue({ userId: 'u', sessionId: 's', controller: new AbortController(), eventStartSeq: 72 })
    mocks.find.mockReset().mockResolvedValueOnce(run).mockResolvedValueOnce({ id: 'newer' })
    await expect(continueLoopRun('u', run.id)).rejects.toMatchObject({ code: 'STALE_RESUME_TARGET' })
    mocks.find.mockReset().mockResolvedValue({ ...run, usage: { authorEnded: { fulfilled: false } } })
    await expect(continueLoopRun('u', run.id)).rejects.toMatchObject({ code: 'RUN_AUTHOR_ENDED' })
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.prepare).not.toHaveBeenCalled()
  })
  it('validates the human activation before legacy manuscript admission and preserves the original ceiling', async () => {
    const goal = activatedFixture()
    expect(await continueActivatedGoalRun('u', run.id, goal.id, goal.epoch)).toMatchObject({ runId: run.id, runGoalId: goal.id })
    expect(mocks.execute.mock.calls[0]?.[0].authorContinue).toBeUndefined()
    expect(mocks.lockGoal).toHaveBeenCalledWith(mocks.tx, 'u', run.sessionId, goal.id)
    expect(mocks.reconcile).toHaveBeenCalledWith(mocks.tx, goal, expect.any(Date))
    expect(mocks.tx.agentRun.findFirst).toHaveBeenCalledWith({ where: { id: run.id, userId: 'u', novelId: 'n' },
      select: { manuscriptRevision: true, novel: { select: { authorId: true, manuscriptRevision: true } } } })
    expect(mocks.execute).toHaveBeenCalledWith(expect.objectContaining({ activationResume: { goalId: goal.id, epoch: goal.epoch },
      toolAuthorityCeiling: new Map(), prompt: expect.any(String) }))
    expect(mocks.runUpdate).not.toHaveBeenCalled()
  })
  it('delegates verified durable activation to the formal resume transaction without fencing its paused source as a writer', async () => {
    const goal = activatedFixture(true)
    expect(await continueActivatedGoalRun('u', run.id, goal.id, goal.epoch)).toMatchObject({ runId: 'resumed', runGoalId: goal.id })
    expect(mocks.reconcile).toHaveBeenCalledWith(mocks.tx, goal, expect.any(Date))
    expect(mocks.tx.agentRun.findFirst).not.toHaveBeenCalled()
    expect(mocks.catalog).toHaveBeenCalledWith({ where: { ownerUserId: null, tier: 'speed' } })
    expect(mocks.resumeDurable).toHaveBeenCalledWith({ userId: 'u', runId: run.id, pauseEventId: 'pause', activation: { goalId: goal.id, epoch: goal.epoch } })
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it('blocks a verified durable activation when its original model is archived without resuming or dispatching', async () => {
    const goal = activatedFixture(true)
    mocks.catalog.mockResolvedValue({ id: 'original-model', archivedAt: new Date() })
    await expect(continueActivatedGoalRun('u', run.id, goal.id, goal.epoch)).rejects.toMatchObject({ code: 'MODEL_SELECTION_REQUIRED' })
    expect(mocks.resumeDurable).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.creditAccess).not.toHaveBeenCalled()
    expect(mocks.runUpdate).not.toHaveBeenCalled()
  })
  it.each(['stale-epoch', 'cancelled', 'pending-revision', 'unsettled', 'missing-baseline', 'imported-manuscript'])('rejects activation %s before dispatch or spending', async kind => {
    const goal = activatedFixture()
    if (kind === 'stale-epoch') mocks.lockGoal.mockResolvedValue({ ...goal, epoch: 3n })
    if (kind === 'cancelled') mocks.lockGoal.mockResolvedValue({ ...goal, status: 'cancelled' })
    if (kind === 'pending-revision') mocks.lockGoal.mockResolvedValue({ ...goal, pendingRevision: 2 })
    if (kind === 'unsettled') mocks.reconcile.mockResolvedValue(true)
    if (kind === 'missing-baseline') mocks.activationSource.mockResolvedValue({ receipt: { baselineBound: false } })
    if (kind === 'imported-manuscript') mocks.tx.agentRun.findFirst.mockResolvedValue({ manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 1 } })
    const code = kind === 'imported-manuscript' ? 'IMPORT_SCOPE_CHANGED' : ['unsettled', 'missing-baseline'].includes(kind) ? 'GOAL_RECONCILIATION_REQUIRED' : 'GOAL_VERSION_CONFLICT'
    await expect(continueActivatedGoalRun('u', run.id, goal.id, goal.epoch)).rejects.toMatchObject({ code })
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.resumeDurable).not.toHaveBeenCalled()
    expect(mocks.runUpdate).not.toHaveBeenCalled(); expect(mocks.creditAccess).not.toHaveBeenCalled(); expect(mocks.prepare).not.toHaveBeenCalled()
  })
  it.each(['pending-activation', 'goal-bound'])('requires human goal controls for %s without changing model or starting paid work', async kind => {
    if (kind === 'pending-activation') mocks.goal.mockResolvedValue({ id: 'pending-goal' })
    else mocks.binding.mockResolvedValue({ goalId: 'bound-goal' })
    await expect(continueLoopRun('u', 'run19', { modelTier: 'lite', customModelId: null, reasoningEffort: 'high' }))
      .rejects.toMatchObject({ code: 'GOAL_RESUME_REQUIRED', status: 409 })
    expect(mocks.goal).toHaveBeenCalledWith({ where: { userId: 'u', sessionId: 's', currentRunId: 'run19',
      status: { notIn: ['completed', 'cancelled'] }, evidence: { some: { criterionId: 'activation-source' } } } })
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.runUpdate).not.toHaveBeenCalled()
    expect(mocks.creditAccess).not.toHaveBeenCalled()
    expect(mocks.prepare).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it.each([null, { parts: [] }, { parts: [{ type: 'text', text: '   ' }] }])('does not reconstruct a missing original request from inputSummary: %j', async message => {
    mocks.message.mockResolvedValue(message)
    await expect(continueLoopRun('u', 'run19')).rejects.toMatchObject({ code: 'RUN_INPUT_REQUIRED' })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.prepare).not.toHaveBeenCalled()
  })
  it.each([null, {}, { version: 99 }])('does not downgrade malformed stored authorization to a legacy writing run: %j', async authorization => {
    mocks.find.mockReset().mockResolvedValueOnce({ ...run, taskSpec: { id: 'root', authorization } }).mockResolvedValue({ id: run.id })
    await expect(continueLoopRun('u', 'run19')).rejects.toMatchObject({ code: 'TASK_AUTHORIZATION_INVALID', status: 409 })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.prepare).not.toHaveBeenCalled()
  })
  it('resumes the requested run with full original input, not the 300-char summary', async () => {
    expect(await continueLoopRun('u', 'run19')).toMatchObject({ runId: 'run19', eventStartSeq: 72 })
    expect(mocks.transaction).toHaveBeenCalledOnce()
    expect(mocks.tx.$queryRaw.mock.calls[0][0].join('?')).toBe('SELECT id FROM novels WHERE id = ? FOR UPDATE')
    expect(mocks.tx.$queryRaw.mock.calls[0][1]).toBe('n')
    expect(mocks.tx.agentRun.findFirst).toHaveBeenCalledWith({
      where: { id: 'run19', userId: 'u', novelId: 'n' },
      select: { manuscriptRevision: true, novel: { select: { authorId: true, manuscriptRevision: true } } },
    })
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ runId: 'run19', chapterId: 'c19', resume: true, eventStartSeq: 72, authorContinue: { eventId: 'pause-72', afterSeq: 72 } })
    expect(mocks.execute.mock.calls[0][0].prompt.length).toBeGreaterThan(300)
  })
  it('does not dispatch or overwrite a journal while its pending events cannot be saved', async () => {
    mocks.prepare.mockRejectedValue(new Error('db unavailable'))
    await expect(continueLoopRun('u', 'run19')).rejects.toMatchObject({ code: 'RUN_EVENTS_PENDING', status: 503 })
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it('recovers a temporary journal failure in one Continue without running twice', async () => {
    mocks.prepare.mockRejectedValueOnce(new Error('temporary database failure'))
    await expect(continueLoopRun('u', 'run19')).resolves.toMatchObject({ runId: 'run19', eventStartSeq: 72 })
    expect(mocks.prepare).toHaveBeenCalledTimes(2)
    expect(mocks.execute).toHaveBeenCalledOnce()
  })
  it('rechecks concurrent work after asynchronous journal recovery', async () => {
    mocks.prepare.mockImplementation(async () => { mocks.active.mockReturnValue(true); return 72 })
    await expect(continueLoopRun('u', 'run19')).rejects.toMatchObject({ code: 'RUN_IN_PROGRESS' })
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it('does not ignore queued persistent work when this process has no active controller', async () => {
    mocks.count.mockResolvedValue(Number.MAX_SAFE_INTEGER)
    await expect(continueLoopRun('u', 'run19')).rejects.toMatchObject({ code: 'RUN_LIMIT' })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.count).toHaveBeenCalledWith({ where: {
      incomingChildGrant: { isNot: { kind: 'inline' } },
      userId: 'u',
      OR: [
        { status: { in: ['queued', 'running', 'awaiting_approval'] }, taskRootId: null },
        { status: { in: ['queued', 'running', 'awaiting_approval'] },
          taskRoot: { is: { status: { notIn: ['waiting_question', 'closing_question'] } } } },
      ],
    } })
  })
  it('rejects stale resume after a newer task exists and never starts it', async () => {
    mocks.find.mockReset().mockResolvedValueOnce(run).mockResolvedValueOnce({ id: 'run20' })
    await expect(continueLoopRun('u', 'run19')).rejects.toMatchObject({ code: 'STALE_RESUME_TARGET', status: 409 })
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it('does not mutate an old task model when a stale tab requests a model switch', async () => {
    mocks.find.mockReset().mockResolvedValueOnce(run).mockResolvedValueOnce({ id: 'new-run' })
    await expect(continueLoopRun('u', 'run19', { modelTier: 'lite', customModelId: null, reasoningEffort: 'high' }))
      .rejects.toMatchObject({ code: 'STALE_RESUME_TARGET' })
    expect(mocks.runUpdate).not.toHaveBeenCalled()
  })
  it('cannot use the resume API to start a completed run or overlap live work', async () => {
    mocks.find.mockReset().mockResolvedValue({ ...run, status: 'completed' })
    await expect(continueLoopRun('u', 'run19')).rejects.toMatchObject({ code: 'RUN_NOT_PAUSED' })
    mocks.find.mockResolvedValue(run)
    mocks.active.mockReturnValue(true)
    await expect(continueLoopRun('u', 'run19')).rejects.toMatchObject({ code: 'RUN_IN_PROGRESS' })
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it('follows the current model selection when resuming an old paid run', async () => {
    expect(await continueLoopRun('u', 'run19', { modelTier: 'lite', customModelId: null, reasoningEffort: 'high' })).toMatchObject({ runId: 'run19' })
    expect(mocks.creditAccess).toHaveBeenCalledWith('u', 'lite')
    expect(mocks.tierRuntime).toHaveBeenCalledWith('lite', 'u', null, 'high')
    expect(mocks.runUpdate).toHaveBeenCalledWith({ where: { id: 'run19' }, data: { modelTier: 'lite', customModelId: null, reasoningEffort: 'high', modelConfigId:'selected-model',modelConfigRevision:2 } })
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ runId: 'run19', modelTier: 'lite', customModelId: null, reasoningEffort: 'high', resume: true })
  })
  it('keeps the saved tier and skips the write-back when no model selection travels with the resume', async () => {
    expect(await continueLoopRun('u', 'run19')).toMatchObject({ runId: 'run19', eventStartSeq: 72 })
    expect(mocks.creditAccess).toHaveBeenCalledWith('u', 'speed')
    expect(mocks.tierRuntime).toHaveBeenCalledWith('speed', 'u', null, 'high')
    expect(mocks.runUpdate).not.toHaveBeenCalled()
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ modelTier: 'speed', reasoningEffort: 'high' })
  })
})

it('binds B only for an actual model change and preserves the original price/checkpoint contract', async () => {
  const original={...run,modelConfigId:'model-a',modelConfigRevision:1,modelPriceSnapshot:{frozen:'original-price'},usage:{known:123}}
  mocks.find.mockReset().mockImplementation(async args=>args.where.id?original:{id:run.id})
  mocks.tierRuntime.mockResolvedValue({tier:'standard',modelConfigId:'model-b',modelConfigRevision:7})
  const before=JSON.stringify(original)
  await continueLoopRun('u',run.id,{modelTier:'standard',reasoningEffort:'high'})
  expect(mocks.runUpdate).toHaveBeenCalledWith({where:{id:run.id},data:{modelTier:'standard',customModelId:null,reasoningEffort:'high',modelConfigId:'model-b',modelConfigRevision:7}})
  expect(JSON.stringify(original)).toBe(before)
})
it('keeps same-model reasoning changes on the admitted revision instead of replacing its identity or price', async () => {
  const original={...run,modelConfigId:'model-a',modelConfigRevision:1,modelPriceSnapshot:{frozen:'original-price'}}
  mocks.find.mockReset().mockImplementation(async args=>args.where.id?original:{id:run.id})
  mocks.tierRuntime.mockResolvedValue({tier:'speed',modelConfigId:'current-a',modelConfigRevision:8})
  await continueLoopRun('u',run.id,{modelTier:'speed',reasoningEffort:'low'})
  expect(mocks.runUpdate).toHaveBeenCalledWith({where:{id:run.id},data:{modelTier:'speed',customModelId:null,reasoningEffort:'low'}})
})

it.each(['original', 'changed', 'picked', 'stale', 'restored'] as const)('pins the exact custom revision for legacy resume: %s', async scenario => {
  const source = { ...run, modelTier: 'custom', customModelId: 'mine', startRequest: {
    sessionId: run.sessionId, novelId: run.novelId, chapterId: run.chapterId, mode: 'build', prompt: '写第19章。' + '完整原始要求'.repeat(100),
    customModelAdmission: { id: 'mine', revision: 2 } } }
  mocks.find.mockReset().mockImplementation(async args => args.where.id ? source : { id: run.id })
  const customModelRevision = scenario === 'original' ? 2 : 5
  mocks.tierRuntime.mockResolvedValue({ tier: 'custom', customModelRevision })
  const result = continueLoopRun('u', run.id, scenario === 'original' || scenario === 'changed' ? undefined : {
    modelTier: 'custom', customModelId: 'mine', customModelRevision: scenario === 'stale' ? 4 : 5,
    ...(scenario === 'restored' ? { creditRecoveryOnly: true } : {}),
  })
  if (scenario === 'original' || scenario === 'picked') {
    await expect(result).resolves.toMatchObject({ runId: run.id })
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ continueCustomRevision: customModelRevision })
  } else {
    await expect(result).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_CHANGED' })
    expect(mocks.execute).not.toHaveBeenCalled()
  }
})

it.each(['paused', 'different-error', 'older-credit-error', 'verified-credit-error'])('checks the exact legacy failure before using restored preferences: %s', async cause => {
  const source = { ...run, status: cause === 'paused' ? 'paused' : 'failed' }
  mocks.find.mockReset().mockImplementation(async args => args.where.id ? source : { id: run.id })
  mocks.terminal.mockResolvedValue({ id: 'event', type: cause === 'older-credit-error' ? 'run.started' : 'error',
    payload: { code: cause === 'different-error' ? 'provider_auth_error' : 'credits_exhausted' } })
  mocks.tierRuntime.mockImplementation(async tier => ({ tier, customModelRevision: tier === 'custom' ? 5 : undefined }))
  await continueLoopRun('u', run.id, { modelTier: 'custom', customModelId: 'another', customModelRevision: 5, creditRecoveryOnly: true })
  expect(mocks.execute.mock.calls[0][0].modelTier).toEqual(cause === 'verified-credit-error' ? 'custom' : 'speed')
})
