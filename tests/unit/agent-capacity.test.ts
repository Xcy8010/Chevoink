import { afterEach, expect, it, vi } from 'vitest'
import type { PlanId } from '../../shared/membership.js'
import { firstEligible, modelPool, waitForCapacity } from '../../api/lib/agent/runtime-capacity.js'
import { retryDurableStep, stepFailure } from '../../api/lib/agent/runtime-retry-step.js'
import type { RunLeaseToken } from '../../api/lib/agent/runtime-lease.js'
import { serverUnderPressure } from '../../api/lib/agent/runtime-wait.js'

const mock = vi.hoisted(() => ({ lease: vi.fn(), pressure: vi.fn() }))
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
}))
vi.mock('../../api/lib/agent/runtime-lease.js', () => ({ withRunLease: mock.lease }))
vi.mock('../../api/lib/agent/runtime-wait.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/lib/agent/runtime-wait.js')>(), serverUnderPressure: mock.pressure,
}))
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

it('rechecks the cursor after a wrapped database outage during recovery without retrying unrelated errors', async () => {
  vi.useFakeTimers()
  mock.lease.mockRejectedValueOnce(new Error('connection closed', { cause: { code: 'ECONNRESET' } }))
  const step = vi.fn().mockRejectedValueOnce({ code: 'P2024' }).mockResolvedValueOnce('saved')
  const signal = new AbortController().signal
  const retry = retryDurableStep({} as RunLeaseToken, signal, step, 'decision')
  await vi.runAllTimersAsync()
  await expect(retry).resolves.toBe('saved')
  expect(step).toHaveBeenCalledTimes(2)
  const unknown = vi.fn().mockRejectedValue({ code: 'MODEL_RECEIPT_PENDING' })
  await expect(retryDurableStep({} as RunLeaseToken, signal, unknown, 'decision')).rejects.toMatchObject({ code: 'MODEL_RECEIPT_PENDING' })
  expect(unknown).toHaveBeenCalledTimes(1)
})

const model = { provider: 'local', modelName: 'sample' }
const ticket = (runId: string, plan: PlanId, sequence: number, at = 0) => ({
  runId, sequence: BigInt(sequence), membershipPlan: plan, subscriptionEndsAt: new Date(600000),
  now: new Date(300000), queuedAt: new Date(at), resource: modelPool(model),
})
const free = ticket('free', 'free', 1)

it.each(['plus', 'pro69', 'pro149', 'pro299', 'ultra'] as const)('admits active %s over a recent free ticket', plan => {
  const paid = ticket('paid', plan, 2, 1000)
  expect(firstEligible([free, paid])).toBe('paid')
  expect(firstEligible([paid, { ...free, membershipPlan: 'plus' }])).toBe('free')
  expect(firstEligible([free, { ...paid, subscriptionEndsAt: free.now }])).toBe('free')
  expect(firstEligible([free, { ...paid, subscriptionStartedAt: new Date(400000) }])).toBe('free')
})
it('evaluates a scheduled renewal at the boundary and limits overtaking without timing out', () => {
  const next = { ...ticket('next', 'free', 2), subscriptionEndsAt: free.now,
    pendingMembershipPlan: 'plus' as const, pendingSubscriptionEndsAt: new Date(400000) }
  expect(firstEligible([free, next])).toBe('next')
  expect(firstEligible([ticket('new', 'ultra', 2, 120001), free])).toBe('free')
  expect(firstEligible([ticket('b', 'plus', 3), ticket('a', 'pro69', 2)])).toBe('a')
})
it('isolates different models and custom endpoints without sharing user identifiers', () => {
  expect(modelPool(model)).not.toBe(modelPool({ ...model, modelName: 'b' }))
  expect(modelPool(model)).not.toBe(modelPool({ ...model, physicalRouteId: 'backup' }))
  expect(modelPool(model)).not.toBe(modelPool({ ...model, customModelId: 'local' }))
})

it.each(['server', 'model', 'both'] as const)('releases paid first under %s contention then drains the free queue', async reason => {
  vi.useFakeTimers()
  const rows = new Map<string, ReturnType<typeof ticket>>()
  const admitted: string[] = []
  let seq = 0
  mock.pressure.mockReturnValue(reason !== 'model')
  mock.lease.mockImplementation((lease: RunLeaseToken, work) => work({
    $queryRaw: async () => [...rows.values()],
    agentQueuedRequest: { findFirst: async () => null },
    agentRunLease: { findUnique: async () => ({ epoch: lease.epoch, enabled: true, expiresAt: new Date(Date.now() + 30000) }) },
    agentExecutionOutbox: {
      findUnique: async () => reason === 'server' ? null : { runId: lease.runId, payload: { httpStatus: 429 } },
      findFirst: async () => rows.has(lease.runId) ? { payload: { reason: 'model', epoch: String(lease.epoch) } } : null,
      create: async ({ data }: { data: { payload: { resource?: string } } }) => {
        if (!data.payload.resource) return rows.delete(lease.runId)
        rows.set(lease.runId, { ...ticket(lease.runId, lease.runId === 'free' ? 'free' : 'plus', ++seq, Date.now()),
          resource: data.payload.resource })
      },
    },
  }))
  const request = async (runId: string) => {
    const lease = { runId, taskRootId: runId, epoch: 1n } as RunLeaseToken
    await waitForCapacity(lease, new AbortController().signal, model, 2, true)
    admitted.push(runId)
  }
  const ordinary = request('free')
  await vi.advanceTimersByTimeAsync(50)
  const paid = request('paid')
  await vi.advanceTimersByTimeAsync(50)
  expect(rows.size).toBe(2)
  expect(admitted).toEqual([])
  vi.mocked(serverUnderPressure).mockReturnValue(false)
  await vi.advanceTimersByTimeAsync(9000)
  expect(admitted).toEqual(['paid', 'free'])
  await Promise.all([ordinary, paid])
  expect(rows.size).toBe(0)
})
it('does not turn deterministic programming faults into endless waits', () => {
  expect(stepFailure(new TypeError('invalid shape'))).toBeNull()
  expect(stepFailure({ code: 'P2002' })).toBeNull()
  expect(stepFailure({ code: 'ECONNRESET' })).toBe('silent')
  expect(stepFailure({ code: 'P1001' })).toBe('silent')
  expect(stepFailure({ code: 'RUNTIME_STORAGE_UNAVAILABLE' })).toBe('silent')
  expect(stepFailure({ code: 'COVER_STORAGE_PENDING' })).toBe('silent')
  expect(stepFailure({ code: 'P2024' })).toBe('server')
  expect(stepFailure(new Error('temporary upstream issue'))).toBe('silent')
})
