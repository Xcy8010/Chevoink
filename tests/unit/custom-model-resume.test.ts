import { beforeEach, expect, it, vi } from 'vitest'
import { resumeDurableTaskInTransaction } from '../../api/lib/agent/runtime-resume.js'
import { freezeExecutionModel } from '../../api/lib/agent/runtime-admission-model.js'
import { runtimeJsonHash, type RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { continueAgentLoopRunSchema } from '../../shared/contracts/schemas.js'

const f = vi.hoisted(() => ({
  root: { id: 'task', novelId: 'novel', sessionId: 'session', userId: 'owner', executionLocation: 'cloud', placementProtocolVersion: 1, authorizationMode: 'legacy', status: 'paused', inputHash: 'hash' },
  run: { id: 'old', userId: 'owner', status: 'paused', sessionId: 'session', novelId: 'novel', startRequest: null },
  read: vi.fn(), frame: vi.fn(), policy: vi.fn(), runtime: vi.fn(), carry: vi.fn(), reject: vi.fn(), unsent: vi.fn(), advance: vi.fn(),
}))
vi.mock('../../api/lib/agent/runtime-common.js', async original => ({
  ...await original<typeof import('../../api/lib/agent/runtime-common.js')>(),
  databaseNow: () => new Date(), lockRunRoot: () => f,
}))
vi.mock('../../api/lib/agent/manuscript-scope.js', () => ({ assertAgentManuscriptCurrent: vi.fn() }))
vi.mock('../../api/lib/agent/runtime-state.js', () => ({ readExecutionFrame: f.frame, readExecutionStateInTransaction: f.read, appendModelRetryFrameInTransaction: f.advance }))
vi.mock('../../api/lib/agent/runtime-budget.js', () => ({ readTaskBudgetInTransaction: () => ({ policy: f.policy(), budget: { checkpointCount: 0 } }), taskTurnLimit: () => 20 }))
vi.mock('../../api/lib/agent/runtime-model-failover.js', async original => ({
  ...await original<typeof import('../../api/lib/agent/runtime-model-failover.js')>(),
  readRejectedRoute: f.reject, readRetryableUnsentModel: f.unsent, confirmRejectedModelRoute: vi.fn(),
  hasProviderServiceUnavailableReceipt: () => false,
}))
vi.mock('../../api/lib/agent/runtime-model-recovery.js', () => ({ carryModelRecoveryReceipts: f.carry }))
vi.mock('../../api/lib/agent/task-lineage.js', () => ({ isRetryTurnDeleted: () => false }))
vi.mock('../../shared/contracts/task-spec-contracts.js', async original => ({
  ...await original<typeof import('../../shared/contracts/task-spec-contracts.js')>(),
  taskSpecSchema: { safeParse: () => ({ success: true, data: { id: 'task', scope: { novelId: 'novel' } } }) },
}))
vi.mock('../../api/lib/credits.js', () => ({ getModelTierRuntime: f.runtime }))

const route = { tier: 'custom' as const, provider: 'test', modelName: 'first', baseUrl: 'https://one.invalid/v1', apiKey: 'never-persist',
  customModelRevision: 2, reasoningEffort: 'high' as const, reasoningEfforts: [], visionEnabled: false, contextWindowTokens: 64000, multiplierBps: 0 }
const price = { modelTier: 'custom' as const, version: 'credits-v1-exact' as const, multiplierBps: 0 }
const original = freezeExecutionModel(route, 'one', 2, price, 8192)
const pause = { id: 'pause', taskRootId: 'task', type: 'run.paused', eventKey: 'pause:pause', payload: { runIds: ['old'], reason: 'user_stop' } }
const selection = { modelTier: 'custom', customModelId: 'one', customModelRevision: 5 }
function setup(changes: Partial<typeof route> = {}, status?: string) {
  const current = { ...route, customModelRevision: 5, ...changes }
  f.runtime.mockResolvedValue(current)
  const state = { root: f.root, configuration: { model: original, mode: 'build' }, head: { configurationHash: 'before' },
    frame: { revision: 33, snapshotHash: 'snapshot', state: { phase: status ? 'awaiting_operation' : 'idle',
      pendingOperationId: status ? 'op' : null, turn: 5, checkpointIndex: 0, nextOperationSequence: 12 } } }
  f.read.mockResolvedValue(state)
  const create = vi.fn(({ data }) => data), update = vi.fn(), lock = vi.fn().mockResolvedValue([{ revision: current.customModelRevision }])
  const tx = {
    $queryRaw: lock, agentRun: { create, count: () => 0, findFirst: () => f.run }, agentChildExecutionGrant: { findFirst: () => null },
    agentQueuedRequest: { findMany: async () => [] },
    agentRunLease: { count: () => 0 }, agentExecutionState: { update }, agentTaskRoot: { update: vi.fn() },
    agentOperation: { findUniqueOrThrow: () => ({ status, kind: 'provider', action: 'workspaceAgent', parentOperationId: null }) },
    agentExecutionOutbox: { findFirst: ({ where }: { where: { type: string } }) => where.type === 'run.paused' ? pause : null,
      findUnique: ({ where }: { where: { id?: string } }) => where.id === pause.id ? pause : null, create: vi.fn() },
  }
  const resume = (pick = {}) => resumeDurableTaskInTransaction(tx as unknown as RuntimeTx, {
    userId: 'owner', runId: 'old', pauseEventId: 'pause', refreshRejectedModel: true, retryModel: continueAgentLoopRunSchema.parse(pick),
  })
  return { create, update, lock, resume, tx }
}
beforeEach(() => {
  f.root.executionLocation = 'cloud'
  vi.clearAllMocks()
  f.policy.mockReturnValue({})
  f.reject.mockReset()
  f.unsent.mockReset()
  f.advance.mockImplementation((_tx, _scope, frame) => frame)
})

it('resumes the same route after a save or switch back without rebuilding turn five', async () => {
  const { resume, update } = setup()
  expect((await resume()).run).toMatchObject({ taskRootId: 'task', currentTurn: 5, customModelId: 'one' })
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
    configuration: expect.objectContaining({ model: expect.objectContaining({ customModelRevision: 5, tokenPrice: price }) }),
  }) }))
  expect(JSON.stringify(update.mock.calls)).not.toContain('never-persist')
  expect(f.carry).toHaveBeenCalledOnce()
})

it.each([{ provider: 'other' }, { baseUrl: 'https://two.invalid' }, { modelName: 'second' }])('requires a fresh selection after %o', async change => {
  const { resume, create } = setup(change)
  await expect(resume()).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_CHANGED' })
  expect(create).not.toHaveBeenCalled()
  await expect(resume(selection)).resolves.toMatchObject({ taskRootId: 'task' })
})

it.each(['dispatched', 'dispatching', 'unknown'])('never replaces a %s request', async status => {
  const { resume, create } = setup({}, status)
  await expect(resume(selection)).rejects.toMatchObject({ code: 'MODEL_RECEIPT_PENDING' })
  expect(create).not.toHaveBeenCalled()
  expect(f.runtime).not.toHaveBeenCalled()
})

it.each(['disabled', 'deleted', 'foreign owner'])('keeps the original pause when the model is %s', async () => {
  const { lock, resume, create } = setup()
  lock.mockResolvedValueOnce([])
  await expect(resume()).rejects.toMatchObject({ code: 'CUSTOM_MODEL_NOT_FOUND' })
  expect(create).not.toHaveBeenCalled()
  expect(f.runtime).not.toHaveBeenCalled()
  expect(lock.mock.calls[0].slice(1)).toEqual(['one', 'owner'])
})

it('keeps the current revision and price without a rewrite when nothing changed', async () => {
  const { resume, update } = setup({ customModelRevision: 2 })
  await expect(resume()).resolves.toMatchObject({ taskRootId: 'task' })
  expect(update).not.toHaveBeenCalled()
  expect(f.runtime).not.toHaveBeenCalled()
})

it('uses the explicitly selected owned model for the next turn even after deleting the original', async () => {
  const { lock, resume, update } = setup({ modelName: 'second' })
  const result = await resume({ ...selection, customModelId: 'other' })
  expect(lock.mock.calls[0].slice(1)).toEqual(['other', 'owner'])
  expect(result.run).toMatchObject({ customModelId: 'other', currentTurn: 5, modelPriceSnapshot: price })
  expect(update.mock.calls[0][0].data.configuration.model.modelName).toBe('second')
})

it.each([{ ...selection, customModelRevision: 4 }, { ...selection, customModelRevision: undefined }])('rejects stale or unversioned selection %o before queueing', async pick => {
  const { resume, create } = setup()
  await expect(resume(pick)).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_CHANGED' })
  expect(create).not.toHaveBeenCalled()
})

it('keeps a prepared request bound to its original route', async () => {
  const { resume, create } = setup({ modelName: 'second' }, 'prepared')
  await expect(resume(selection)).rejects.toMatchObject({ code: 'MODEL_PREPARED_ROUTE_CHANGED' })
  expect(create).not.toHaveBeenCalled()
})

it('preserves the exact prepared request settings on an equivalent revision', async () => {
  const { resume, update } = setup({}, 'prepared')
  await resume()
  expect(update.mock.calls[0][0].data.configuration.model).toEqual({ ...original, customModelRevision: 5 })
})

it('rejects an edited model between picking and resolution', async () => {
  const { resume, create } = setup()
  f.runtime.mockResolvedValue({ ...route, customModelRevision: 6 })
  await expect(resume(selection)).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_CHANGED' })
  expect(create).not.toHaveBeenCalled()
})

it('does not send paused custom work to another window’s preference on an empty balance', async () => {
  const { resume, lock } = setup()
  const result = await resume({ ...selection, customModelId: 'other', creditRecoveryOnly: true })
  expect(lock.mock.calls[0].slice(1)).toEqual(['one', 'owner'])
  expect(result.run.customModelId).toBe('one')
})

it('cannot approve a changed route with a restored preference', async () => {
  const { resume, create } = setup({ baseUrl: 'https://different.invalid' })
  await expect(resume({ ...selection, creditRecoveryOnly: true })).rejects.toMatchObject({ code: 'MODEL_CONFIGURATION_CHANGED' })
  expect(create).not.toHaveBeenCalled()
})

it.each(['failed', 'cancelled'] as const)('requires a verified receipt before reopening a %s request', async status => {
  const { resume, create } = setup({ modelName: 'new' }, status)
  await expect(resume(selection)).rejects.toMatchObject({ code: 'MODEL_RETRY_BLOCKED' })
  expect(create).not.toHaveBeenCalled()
  const receipt = { attempt: { operationId: 'op', id: 'attempt' } }
  if (status === 'failed') f.reject.mockResolvedValueOnce(null).mockResolvedValueOnce(receipt)
  else f.unsent.mockResolvedValue(receipt)
  await expect(resume(selection)).resolves.toMatchObject({ run: { currentTurn: 5, modelPriceSnapshot: price } })
  expect(f.advance).toHaveBeenCalledOnce()
})

it('does not reopen or rewrite a successful request when its receipt still needs delivery', async () => {
  const { resume, update } = setup({ modelName: 'new' }, 'succeeded')
  await resume()
  expect(update).not.toHaveBeenCalled()
  expect(f.advance).not.toHaveBeenCalled()
  expect(f.runtime).not.toHaveBeenCalled()
})

it('does not let a second tab resume an older task', async () => {
  const { resume, tx, create } = setup()
  tx.agentRun.findFirst = () => ({ ...f.run, id: 'newer' })
  await expect(resume(selection)).rejects.toMatchObject({ code: 'STALE_RESUME_TARGET' })
  expect(create).not.toHaveBeenCalled()
})

it.each(['standard', 'lite'])('does not implicitly reprice a custom task as %s', async modelTier => {
  const { resume, create } = setup()
  await expect(resume({ modelTier })).rejects.toMatchObject({ code: 'CUSTOM_MODEL_SELECTION_REQUIRED' })
  expect(create).not.toHaveBeenCalled()
})

it.each([['dispatched', 'cloud', 'needs_input'], ['unknown', 'cloud', 'needs_input'], ['dispatched', 'device', 'needs_input'], ['unknown', 'device', 'needs_input'],
  ['unknown', 'cloud', 'user_stop'], ['unknown', 'device', 'user_stop'], ['dispatched', 'cloud', 'user_stop']])(
  'checks an interrupted %s %s turn from its bound %s pause', async (status, location, pauseReason) => {
  f.root.executionLocation = location
  const { resume, tx, create } = setup({ customModelRevision: 2 }, status)
  f.policy.mockReturnValue({ version: 3 })
  const sourceHash = 'e'.repeat(64)
  const source = { ...pause, payload: { runIds: ['old'], reason: pauseReason, ...(pauseReason === 'user_stop' ? {} : { sourceRevision: 33, sourceHash }) } }
  const inputSnapshot = { input: { billing: price } }
  const requestSnapshot = { request: { prompt: '合并短章' } }
  const result = status === 'unknown' ? { outcome: 'unknown', result: { reason: pauseReason === 'user_stop' ? 'aborted' : 'transport' } } : null
  const op = { id: 'op', taskRootId: 'task', originRunId: 'old', operationKey: 'exec:11', kind: 'provider',
    action: 'workspaceAgent', parentOperationId: null, status, inputSnapshot, inputHash: runtimeJsonHash(inputSnapshot) }
  Object.assign(tx.agentOperation, { findUniqueOrThrow: () => op })
  Object.assign(tx.agentExecutionOutbox, {
    findFirst: ({ where }: { where: { type: string } }) => where.type === 'run.paused' ? source : null,
    findUnique: ({ where }: { where: { id?: string } }) => where.id === pause.id ? source : null,
  })
  Object.assign(tx.agentRun, { findUnique: () => ({ ...f.run, taskRootId: 'task', modelTier: 'custom', customModelId: 'one', startRequest: { prompt: '合并短章' } }) })
  Object.assign(tx, { agentGoalExecution: { findFirst: () => null }, agentProviderAttempt: { findMany: () => [{
    id: 'sent', runId: 'old', status, dispatchedAt: new Date(), completedAt: null, requestSnapshot, requestHash: runtimeJsonHash(requestSnapshot),
    result, resultHash: result ? runtimeJsonHash(result) : null,
  }] } })
  const state = await f.read()
  state.frame.snapshotHash = sourceHash
  f.frame.mockResolvedValue({ snapshotHash: sourceHash })
  if (pauseReason === 'user_stop' && status === 'dispatched') {
    await expect(resume()).rejects.toMatchObject({ code: 'MODEL_RECEIPT_PENDING' })
    expect(create).not.toHaveBeenCalled()
    expect(f.advance).not.toHaveBeenCalled()
    return
  }
  const resumed = await resume()
  expect(create).toHaveBeenCalledOnce()
  expect(resumed.run).toMatchObject({ taskRootId: 'task', currentTurn: 5, customModelId: 'one' })
  expect(f.advance).toHaveBeenCalledWith(tx, { taskRootId: 'task', runId: resumed.run.id }, state.frame, 'sent')
  expect(tx.agentExecutionOutbox.create).toHaveBeenCalledWith({ data: expect.objectContaining({
    type: 'model.author_continued', operationId: 'op', payload: expect.objectContaining({ pauseId: 'pause', attemptId: 'sent' }),
  }) })
})
