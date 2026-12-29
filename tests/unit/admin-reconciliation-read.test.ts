import { beforeEach, expect, it, vi } from 'vitest'
import { readGovernanceReconciliation } from '../../api/lib/governance-reconciliation'

const mocks = vi.hoisted(() => ({
  usage: vi.fn(), attempts: vi.fn(), links: vi.fn(), upstream: vi.fn(), fixedFees: vi.fn(), goal: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', async original => ({
  ...await original<object>(),
  prisma: {
    aiUsageLog: { findMany: mocks.usage },
    agentProviderAttempt: { findMany: mocks.attempts },
    yunshuRequestLink: { findMany: mocks.links },
  },
}))
vi.mock('../../api/lib/admin-yunshu-usage.js', () => ({ getAdminYunshuOperations: mocks.upstream }))
vi.mock('../../api/lib/governance-fixed-receipts.js', () => ({
  readFixedFeeReceipts: mocks.fixedFees, readGoalReceipt: mocks.goal,
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.fixedFees.mockResolvedValue({ items: [], hasMore: false })
  mocks.usage.mockResolvedValue([{ id: 'usage', userId: 'owner', createdAt: new Date('2026-11-03T00:00:00Z') }])
  mocks.attempts.mockResolvedValue([])
  mocks.links.mockResolvedValue([{ requestId: 'gateway', localId: 'usage', kind: 'usage' }])
  mocks.goal.mockResolvedValue(null)
})
it('keeps incomplete focused result pages provisional and pages the local records independently', async () => {
  mocks.upstream.mockResolvedValue({
    state: 'partial', paginationComplete: true, observedAt: '2026-11-04T00:00:00Z', message: '部分覆盖。',
    records: { page: 1, hasMore: true, items: [] },
  })
  const signal = new AbortController().signal
  const result = await readGovernanceReconciliation(3, signal, 'owner')
  expect(mocks.upstream).toHaveBeenCalledWith(
    { period: 'month', page: 1, pageSize: 100, kind: 'all', view: 'records' }, signal, new Set(['gateway']),
  )
  expect(mocks.usage).toHaveBeenCalledWith(expect.objectContaining({ skip: 40, take: 21 }))
  expect(result).toMatchObject({ page: 3, paginationComplete: false, hasMore: false, rows: [{ state: 'unknown', chargedMilli: null }] })
  expect(result.message).toContain('单页上限')
})
it('retains selected page on upstream failure and never substitutes an empty successful account', async () => {
  mocks.upstream.mockResolvedValue({
    state: 'error', paginationComplete: false, observedAt: null, message: '读取超时。',
    records: { page: 1, hasMore: false, items: [] },
  })
  const result = await readGovernanceReconciliation(7, new AbortController().signal)
  expect(result).toMatchObject({ state: 'error', page: 7, observedAt: null, paginationComplete: false, message: '读取超时。' })
  expect(mocks.usage).not.toHaveBeenCalled()
})
it('rejects mixed targets and honors cancellation before reading the next receipt', async () => {
  const controller = new AbortController()
  await expect(readGovernanceReconciliation(1, controller.signal, 'owner', undefined, 'gateway')).rejects.toMatchObject({ status: 400 })
  expect(mocks.upstream).not.toHaveBeenCalled()
  mocks.upstream.mockImplementationOnce(async () => {
    controller.abort()
    return { records: { items: [{requestId: 'gateway'}] } }
  })
  await expect(readGovernanceReconciliation(1, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(mocks.links).not.toHaveBeenCalled()
  expect(mocks.fixedFees).not.toHaveBeenCalled()
})
