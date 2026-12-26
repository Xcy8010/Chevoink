import { beforeEach, expect, it, vi } from 'vitest'
import { runtimeJsonHash } from '../../api/lib/agent/runtime-common.js'
import { readAgentWait, retryDelay, serverUnderPressure, wakeAgentWait, waitForAgent } from '../../api/lib/agent/runtime-wait.js'
import { hasRecoveredResponsesProtocol, scheduleModelRecovery, assertModelRecoveryDispatch, planModelRecovery, recoverTransientModel } from '../../api/lib/agent/runtime-model-recovery.js'
import { hasBlockingGoalUsage, isSeparateGoalRateLimit } from '../../api/lib/agent/goal-usage-pending.js'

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

function scenario(httpStatus: number, code?: string, responsesRequired = false) {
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
  const result = { outcome: 'failed', result: { httpStatus, ...(code ? { code } : {}), ...(responsesRequired ? { responsesRequired: true } : {}) } }
  const resultHash = runtimeJsonHash(result)
  const attempt = { id: 'a', runId: 'run', ownerEpoch: 3n, status: 'failed', dispatchedAt: new Date(), completedAt: new Date(),
    provider: 'test', model: 'same', result, resultHash, requestSnapshot: {}, requestHash: runtimeJsonHash({}),
    usageReceipt: { ...zero } as typeof zero | null }
  const receipt = { type: 'provider.result.recorded', taskRootId: 'root', operationId: 'op', runId: 'run',
    payload: { attemptId: 'a', status: 'failed', resultHash } }
  const outbox = { findFirst: vi.fn().mockResolvedValue(receipt), findUnique: vi.fn().mockResolvedValue(receipt),
    findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(37), upsert: vi.fn(), create: vi.fn() }
  const queued = vi.fn().mockResolvedValue(null)
  const waits: (string | null)[] = []
  const dbOutbox = { ...outbox, create: ({ data }: { data: { type: string; payload: { reason: string | null } } }) =>
    data.type === 'agent.wait' ? waits.push(data.payload.reason) : outbox.create({ data }),
    findFirst: (arg: { where: { type: string } }) => arg.where.type === 'agent.wait'
      ? { payload: { reason: waits.at(-1), epoch: String(lease.epoch) } } : outbox.findFirst(arg) }
  const tx = { agentQueuedRequest: { findFirst: queued }, $queryRaw: async () => [{ now: new Date(now) }], agentExecutionOutbox: dbOutbox,
    agentRunLease: { findUnique: async () => ({ epoch: lease.epoch, enabled: true, expiresAt: new Date(Date.now() + 30000) }) },
    agentTaskBudget: { findUniqueOrThrow: async () => ({ policy: { version: 3 } }) },
    agentProviderAttempt: { findFirst: async () => attempt, findUnique: async () => attempt },
    agentOperation: { findUniqueOrThrow: async () => operation }, agentGoalUsage: { findUnique: async () => null },
  } as unknown as Args[0]
  mocks.state.mockResolvedValue(state)
  mocks.lease.mockImplementation((_lease, work) => work(tx))
  mocks.append.mockResolvedValue({ revision: 3 })
  const plan = (retryAfter = 0) => planModelRecovery(tx, lease, state, operation, retryAfter)
  return { state, operation, attempt, outbox, plan, tx, waits, queued }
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

it.each([408, 429, 500, 502, 503, 504])('excludes HTTP %i with quota, unknown status, positive usage or corrected evidence', async status => {
  expect(await scenario(status, 'AI_PROVIDER_QUOTA_EXCEEDED').plan(3000)).toBeNull()
  const { operation, attempt, plan, outbox } = scenario(status)
  operation.status = 'unknown'
  expect(await plan(3000)).toBeNull()
  operation.status = 'failed'
  attempt.usageReceipt = { ...zero, source: 'estimated' }
  expect(await plan(3000)).toBeNull()
  attempt.usageReceipt = { ...zero }
  const decision = await plan(3000)
  attempt.usageReceipt.promptTokens = 10
  expect(await plan(3000)).toBeNull()
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toBeNull()
  expect(outbox.create).not.toHaveBeenCalled()
})

it('retains provider cooldowns after the fifth failure and beyond the former time limit', async () => {
  const { plan, outbox, tx, operation, state } = scenario(429)
  for (const wait of [-1, Number.NaN]) expect(await plan(wait)).toBeNull()
  expect((await plan(0))?.recovery?.waitMs).toBe(6000)
  const row = { payload: { started: now - 99000, epoch: '3', historyHash: 'a'.repeat(64), attemptId: 'earlier', httpStatus: 502 } }
  outbox.findMany.mockResolvedValue(Array(6).fill(row))
  const decision = (await plan(120000))!
  expect(decision.recovery?.waitMs).toBe(120000)
  expect(decision.recovery?.count).toBe(37)
  await scheduleModelRecovery(tx, lease, decision)
  outbox.findUnique.mockResolvedValueOnce(outbox.upsert.mock.calls[0][0].create)
  expect((await planModelRecovery(tx, lease, state, operation, null))?.recovery?.waitMs).toBe(120000)
  expect(retryDelay(55, 0, 0.5)).toBe(45000)
  expect(mocks.delay).not.toHaveBeenCalled()
})

it('interrupts later waits for new input without spinning on an already observed request', async () => {
  const { queued } = scenario(500)
  const seen = new Set<string>()
  const wait = () => waitForAgent(lease, new AbortController().signal, 3000, null, true, seen)
  queued.mockResolvedValue({ id: 'first' })
  expect(await wait()).toBe(true)
  expect(await wait()).toBe(false)
  queued.mockResolvedValue({ id: 'next' })
  expect(await wait()).toBe(true)
  expect(mocks.delay).toHaveBeenCalledTimes(2)
})

it('wakes only the targeted run, even across workers or before timer registration', async () => {
  const { queued, waits } = scenario(500)
  mocks.delay.mockImplementationOnce(async () => { wakeAgentWait('other') }).mockImplementationOnce(async () => { wakeAgentWait('run') })
  expect(await waitForAgent(lease, new AbortController().signal, 30000, 'model')).toBe(true)
  expect(mocks.delay).toHaveBeenCalledTimes(2)
  queued.mockResolvedValue({ id: 'pending' })
  expect(await waitForAgent(lease, new AbortController().signal, 30000, 'server')).toBe(true)
  expect(mocks.delay).toHaveBeenCalledTimes(2)
  expect(waits).toEqual(['model', null, 'server', null])
  expect(serverUnderPressure(16 * 1024 ** 2)).toBe(true)
  expect(serverUnderPressure(0)).toBe(true)
})

it.each([520, 522, 524, 529, 599, 425, 408, 429, 500, 502, 503, 504])('separates a completed HTTP %i refusal from pending accounting', async status => {
  const { plan, attempt, outbox } = scenario(status)
  attempt.usageReceipt = null
  const decision = await plan()
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toEqual({ revision: 3 })
  expect(outbox.upsert).not.toHaveBeenCalled()
  expect(attempt.usageReceipt).toBeNull()
  expect(outbox.create.mock.calls.map(([event]) => event.data.type)).toEqual(['model.transient.separated', 'model.transient.retried'])
  expect(outbox.create.mock.invocationCallOrder[0]).toBeLessThan(mocks.append.mock.invocationCallOrder[0])
})

it('keeps the authenticated missing-usage retry at dispatch after a late accounting correction', async () => {
  const { plan, attempt, outbox, tx } = scenario(500)
  attempt.usageReceipt = null
  const decision = await plan()
  await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)
  const [separate, retry] = outbox.create.mock.calls.map(([{ data }], i) => ({ ...data, sequence: BigInt(i + 2) }))
  outbox.findUnique.mockImplementation(({ where }) => [separate, retry].find(row => row.eventKey === where.eventKey))
  outbox.findMany.mockResolvedValue([retry])
  const dispatch = (owner = lease) => {
    outbox.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    return assertModelRecoveryDispatch(tx, owner, 'exec:3')
  }
  await expect(dispatch()).resolves.toBeUndefined()
  await expect(dispatch({ ...lease, epoch: 4n })).resolves.toBeUndefined()
  expect(outbox.upsert).toHaveBeenCalledWith(expect.objectContaining({
    create: expect.objectContaining({ type: 'model.recovery.adopted', runId: lease.runId }),
  }))
  await expect(dispatch({ ...lease, epoch: 2n })).rejects.toMatchObject({ code: 'MODEL_AUTO_RETRY_EXPIRED' })
  attempt.usageReceipt = { ...zero, promptTokens: 1 }
  await expect(dispatch()).resolves.toBeUndefined()
})

it.each([500, 502, 503, 504])('checks corrected HTTP %i usage before continuing', async status => {
  const { plan, attempt, outbox } = scenario(status)
  attempt.usageReceipt = null
  const decision = await plan()
  expect(decision?.recovery?.awaitingUsage).toBe(true)
  attempt.usageReceipt = { ...zero, promptTokens: 1 }
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toBeNull()
  expect(outbox.create).not.toHaveBeenCalled()
  mocks.delay.mockImplementationOnce(async () => { attempt.usageReceipt = { ...zero } })
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toEqual({ revision: 3 })
  expect(outbox.create).toHaveBeenCalledOnce()
})

it('repairs the goal reservation left after a zero usage refusal before retrying', async () => {
  const { plan, tx } = scenario(503)
  const row = { runId: 'run', status: 'reserved', inputTokens: 0n, outputTokens: 0n, creditsMicros: 0n }
  Object.assign(tx.agentGoalUsage, { findUnique: vi.fn().mockResolvedValueOnce(row).mockResolvedValue({ ...row, status: 'rejected' }) })
  const decision = await plan()
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toEqual({ revision: 3 })
  expect(mocks.sync).toHaveBeenCalledExactlyOnceWith('a')
})

it('keeps an unmeasured child failure pending but accepts a later verified zero', async () => {
  const { state, operation, attempt, tx } = scenario(422, undefined, true)
  const child = { ...lease, parent: {} } as Args[1]
  attempt.usageReceipt = null
  const pending = await planModelRecovery(tx, child, state, operation, 0)
  expect(pending?.failure).toEqual({ httpStatus: 422 })
  expect(pending?.recovery).toBeUndefined()
  expect(mocks.append).not.toHaveBeenCalled()
  attempt.usageReceipt = { ...zero }
  expect((await planModelRecovery(tx, child, state, operation, 0))?.recovery).toBeDefined()
})

it('binds a durable Responses hint to the original task and configuration across worker changes', async () => {
  const { plan, outbox, tx } = scenario(400, undefined, true)
  const decision = await plan()
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toEqual({ revision: 3 })
  const saved = outbox.upsert.mock.calls.find(([arg]) => arg.create.type === 'model.responses.required')?.[0].create
  expect(saved).toMatchObject({ eventKey: 'model-responses:root:config', operationId: 'op', runId: 'run' })
  outbox.findUnique.mockResolvedValue(saved)
  expect(await hasRecoveredResponsesProtocol(tx, 'root', 'config')).toBe(true)
  expect(await hasRecoveredResponsesProtocol(tx, 'other', 'config')).toBe(false)
  expect(await hasRecoveredResponsesProtocol(tx, 'root', 'other')).toBe(false)
})

it('does not inherit cooldown evidence from another result', async () => {
  const { tx, state, operation, outbox } = scenario(429)
  outbox.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
    type: 'model.cooldown.recorded', taskRootId: 'root', operationId: 'op', runId: 'run',
    payload: { attemptId: 'a', resultHash: 'different', epoch: '3', notBefore: now + 8000 },
  })
  expect(await planModelRecovery(tx, lease, state, operation, null)).toBeNull()
})

it.each([400, 422])('never treats an ordinary HTTP %i or a quota refusal as a protocol switch', async status => {
  expect(await scenario(status).plan()).toBeNull()
  expect(await scenario(status, 'AI_PROVIDER_QUOTA_EXCEEDED', true).plan()).toBeNull()
  const { attempt, plan } = scenario(status, undefined, true)
  attempt.usageReceipt = { ...zero, promptTokens: 1 }
  expect(await plan()).toBeNull()
})

it.each([429, 400, 422])('counts a rejected goal %i only with this attempt’s separate retry receipt', async status => {
  const { attempt, outbox, plan, tx } = scenario(status, undefined, status !== 429)
  attempt.usageReceipt = null
  Object.assign(tx.agentGoalUsage, { findUnique: async () => ({
    runId: 'run', status: 'rejected', inputTokens: 0n, outputTokens: 0n, creditsMicros: 0n,
  }) })
  const decision = await plan()
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toEqual({ revision: 3 })
  const ref = { id: 'a', runId: 'run', operationId: 'op' }
  outbox.findUnique.mockResolvedValue({ ...outbox.create.mock.calls[0][0].data, sequence: 2n })
  expect(await isSeparateGoalRateLimit(tx, 'root', ref)).toBe(true)
  expect(await isSeparateGoalRateLimit(tx, 'root', { ...ref, runId: 'other' })).toBe(false)
  attempt.usageReceipt = { ...zero, promptTokens: 2 }
  expect(await isSeparateGoalRateLimit(tx, 'root', ref)).toBe(false)
})

it('keeps unknown goal usage reserved and only separates it for a verified retry of this failure', async () => {
  const { attempt, outbox, plan, tx } = scenario(500)
  attempt.usageReceipt = null
  const goalRow = { sourceKey: 'durable:a', runId: 'run', status: 'unknown', inputTokens: 0n, outputTokens: 0n, creditsMicros: 0n }
  Object.assign(tx.agentGoalUsage, { count: async () => 1, findMany: async () => [goalRow], findUnique: async () => goalRow })
  const decision = await plan()
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toEqual({ revision: 3 })
  const separated = outbox.create.mock.calls[0][0].data
  Object.assign(tx.agentProviderAttempt, { findUnique: async () => ({ operationId: 'op', operation: { taskRootId: 'root' } }) })
  outbox.findUnique.mockResolvedValue({ ...separated, sequence: 2n })
  expect(await hasBlockingGoalUsage(tx, 'goal')).toBe(false)
  expect(goalRow.status).toBe('unknown')
  outbox.findUnique.mockResolvedValue({ ...separated, sequence: 2n, runId: 'another' })
  expect(await hasBlockingGoalUsage(tx, 'goal')).toBe(true)
  outbox.findUnique.mockResolvedValue({ ...separated, sequence: 2n })
  attempt.usageReceipt = { ...zero, promptTokens: 3 }
  expect(await hasBlockingGoalUsage(tx, 'goal')).toBe(true)
})

it('does not separate usage for a legacy budget, missing cooldown on re-entry, or unknown attempt', async () => {
  const { attempt, plan, tx, state, operation } = scenario(500)
  attempt.usageReceipt = null
  expect(await planModelRecovery(tx, lease, state, operation, null)).toBeNull()
  Object.assign(tx.agentTaskBudget, { findUniqueOrThrow: async () => ({ policy: { version: 2 } }) })
  const decision = await plan()
  expect(await recoverTransientModel(lease, new AbortController().signal, decision!.recovery!)).toBeNull()
  expect(mocks.append).not.toHaveBeenCalled()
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

it('ignores waits from a replaced, disabled or expired worker', async () => {
  const { tx, waits } = scenario(500)
  waits.push('server')
  expect(await readAgentWait(tx, 'run')).toBe('server')
  for (const patch of [{ epoch: 4n }, { enabled: false }, { expiresAt: new Date(0) }]) {
    const db = { ...tx, agentRunLease: { findUnique: async () =>
      ({ epoch: lease.epoch, enabled: true, expiresAt: new Date(Date.now() + 30000), ...patch }) } } as unknown as typeof tx
    expect(await readAgentWait(db, 'run')).toBeNull()
  }
})
