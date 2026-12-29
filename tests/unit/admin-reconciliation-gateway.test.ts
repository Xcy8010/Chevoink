import { expect, it, vi } from 'vitest'
import { readGovernanceReconciliation } from '../../api/lib/governance-reconciliation'

const upstream = vi.hoisted(() => vi.fn())
vi.mock('../../api/lib/prisma.js', () => ({ prisma:{} }))
vi.mock('../../api/lib/admin-yunshu-usage.js', () => ({ getAdminYunshuOperations: upstream }))
vi.mock('../../api/lib/governance-fixed-receipts.js', () => ({
  readFixedFeeReceipts: async () => ({items:[], hasMore:false}),
}))

it.each([401,403])('preserves gateway refusal %i through the reconciliation envelope', async status => {
  upstream.mockResolvedValue({state:'error',accessFailure:status,observedAt:null,paginationComplete:false,
    message:'gateway',records:{items:[],hasMore:false}})
  expect(await readGovernanceReconciliation(3, new AbortController().signal)).toMatchObject({
    state:'error', accessFailure:status, observedAt:null, page:3, message:'gateway',
  })
})
