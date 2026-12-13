import { beforeEach, expect, it, vi } from 'vitest'
import { runtimeJsonHash } from '../../api/lib/agent/runtime-common.js'
import { planModelRecovery, recoverTransientModel } from '../../api/lib/agent/runtime-model-recovery.js'

const mocks = vi.hoisted(() => ({
  delay: vi.fn(), state: vi.fn(), lease: vi.fn(), append: vi.fn(), sync: vi.fn(),
}))
vi.mock('node:timers/promises', () => ({ setTimeout: mocks.delay }))
vi.mock('../../api/lib/agent/runtime-lease.js', () => ({ withRunLease: mocks.lease }))
vi.mock('../../api/lib/agent/runtime-state.js', () => ({
  readExecutionStateInTransaction: mocks.state, appendModelRetryFrameInTransaction: mocks.append,
}))
vi.mock('../../api/lib/agent/goal-budget.js', () => ({ syncGoalDurableUsage: mocks.sync }))

type Args = Parameters<typeof planModelRecovery>
const zero = { source: 'reported', promptTokens: 0, completionTokens: 0, cacheHitTokens: null, cacheMissTokens: null }
const lease = { runId: 'run', taskRootId: 'root', epoch: 3n } as Args[1]
const now = 100_000

beforeEach(() => {
  vi.resetAllMocks()
  mocks.delay.mockResolvedValue(undefined)
})

function scenario(httpStatus: number, code?: string) {
  const state = {
    root: { id: 'root' }, head: { configurationHash: 'config' },
    configuration: { model: { tier: 'custom', provider: 'test', modelName: 'same', tokenPrice: {} } },
    frame: { revision: 2, snapshotHash: 'current', state: {
      messages: [{ role: 'user', content: '继续原任务' }], nextOperationSequence: 3,
      pendingOperationId: 'op', phase: 'awaiting_operation',
    } },
  } as unknown as Args[2]
  const operation = { id: 'op', taskRootId: 'root', action: 'workspaceAgent', kind: 'provider', status: 'failed',
    inputSnapshot: {}, inputHash: runtimeJsonHash({}) } as Args[3]
  const result = { outcome: 'failed', result: { httpStatus, ...(code ? { code } : {}) } }
  const resultHash = runtimeJsonHash(result)
  const attempt = { id: 'a', runId: 'run', ownerEpoch: 3n, status: 'failed', dispatchedAt: new Date(),
    provider: 'test', model: 'same', result, resultHash, requestSnapshot: {}, requestHash: runtimeJsonHash({}),
    usageReceipt: { ...zero } as typeof zero | null }
  const receipt = { type: 'provider.result.recorded', taskRootId: 'root', operationId: 'op', runId: 'run',
    payload: { attemptId: 'a', status: 'failed', resultHash } }
  const outbox = { findFirst: vi.fn().mockResolvedValue(receipt), findUnique: vi.fn().mockResolvedValue(receipt),
    findMany: vi.fn().mockResolvedValue([]), upsert: vi.fn(), create: vi.fn() }
  const tx = { $queryRaw: async () => [{ now: new Date(now) }], agentExecutionOutbox: outbox,
    agentProviderAttempt: { findFirst: async () => attempt, findUnique: async () => attempt },
    agentOperation: { findUniqueOrThrow: async () => operation }, agentGoalUsage: { findUnique: async () => null },
  } as unknown as Args[0]
  mocks.state.mockResolvedValue(state)
  mocks.lease.mockImplementation((_lease, work) => work(tx))
  mocks.append.mockResolvedValue({ revision: 3 })
  const plan = (retryAfter = 0) => planModelRecovery(tx, lease, state, operation, retryAfter)
  return { state, operation, attempt, outbox, plan }
}

it.each([[408, 0, 2000], [429, 3500, 3500], [503, 0, 2000]])('silently schedules a confirmed zero-use HTTP %i only once on the same task', async (status, retryAfter, expected) => {
  const { plan, outbox } = scenario(status)
  const decision = await plan(retryAfter)
  expect(decision?.recovery?.waitMs).toBe(expected)
  await expect(recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).resolves.toEqual({ revision: 3 })
  expect(mocks.append).toHaveBeenCalledOnce()
  expect(outbox.create).toHaveBeenCalledOnce()
  expect(outbox.create).toHaveBeenCalledWith({ data: expect.objectContaining({
    type: 'model.transient.retried', operationId: 'op', taskRootId: 'root', runId: 'run',
    payload: expect.objectContaining({ httpStatus: status, attemptId: 'a' }),
  }) })
})

it.each([408, 429])('excludes HTTP %i with quota, unknown status, missing usage, positive usage or corrected evidence', async status => {
  expect(await scenario(status, 'AI_PROVIDER_QUOTA_EXCEEDED').plan(3000)).toBeNull()
  const { operation, attempt, plan, outbox } = scenario(status)
  operation.status = 'unknown'
  expect(await plan(3000)).toBeNull()
  operation.status = 'failed'
  attempt.usageReceipt = null
  expect(await plan(3000)).toBeNull()
  attempt.usageReceipt = { ...zero, source: 'estimated' }
  expect(await plan(3000)).toBeNull()
  attempt.usageReceipt = { ...zero }
  const decision = await plan(3000)
  attempt.usageReceipt.promptTokens = 10
  expect(await plan(3000)).toBeNull()
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toBeNull()
  expect(outbox.create).not.toHaveBeenCalled()
})

it('respects provider cooldowns and the original shared time and count limits', async () => {
  const { plan, outbox } = scenario(429)
  for (const wait of [0, -1, Number.NaN, 46_000]) expect(await plan(wait)).toBeNull()
  const row = { payload: { started: now - 44_000, epoch: '3', historyHash: 'a'.repeat(64), attemptId: 'earlier', httpStatus: 502 } }
  outbox.findMany.mockResolvedValueOnce([row]).mockResolvedValueOnce(Array(5).fill(row))
  expect((await plan(2000))?.recovery).toBeUndefined()
  expect((await plan(2000))?.recovery).toBeUndefined()
  expect(mocks.delay).not.toHaveBeenCalled()
})

it.each([500, 502, 503, 504])('checks a delayed HTTP %i usage receipt without replaying an unresolved rejection', async status => {
  const { plan, attempt, outbox } = scenario(status)
  attempt.usageReceipt = null
  const decision = await plan()
  expect(decision?.recovery?.awaitingUsage).toBe(true)
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toBeNull()
  expect(outbox.create).not.toHaveBeenCalled()
  mocks.delay.mockImplementationOnce(async () => { attempt.usageReceipt = { ...zero } })
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toEqual({ revision: 3 })
  expect(outbox.create).toHaveBeenCalledOnce()
})

it('honors cancellation during the wait without issuing a retry or a visible event', async () => {
  const { plan, outbox } = scenario(429)
  const decision = await plan(2000)
  const controller = new AbortController()
  mocks.delay.mockImplementationOnce(async () => { controller.abort(new Error('cancelled')) })
  await expect(recoverTransientModel(lease, controller.signal, decision!.recovery!)).rejects.toThrow('cancelled')
  expect(mocks.append).not.toHaveBeenCalled()
  expect(outbox.create).not.toHaveBeenCalled()
})
