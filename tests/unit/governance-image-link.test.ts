import { beforeEach, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  yunshuRequestLink: { findMany: vi.fn() },
  aiUsageLog: { findUnique: vi.fn(), findMany: vi.fn() },
  creditLedgerEntry: { findMany: vi.fn() },
  agentGoalUsage: { findUnique: vi.fn() },
}))
vi.mock('../../api/lib/prisma.js', () => ({ prisma: db }))
vi.mock('../../api/lib/admin-yunshu-usage.js', () => ({
  getAdminYunshuOperations: async () => ({
    state: 'partial', paginationComplete: true, observedAt: '2026-12-15T12:00:00Z',
    records: { page: 1, hasMore: false, items: [{
      requestId: 'gateway', kind: 'consume', createdAt: '2026-12-15T11:00:00Z',
      requestTokens: 400, responseTokens: 200, quota: '9999999',
    }] },
  }),
}))
import { readGovernanceReconciliation } from '../../api/lib/governance-reconciliation'

const link = { kind: 'usage', localId: 'image-log', requestId: 'gateway' }
const key = 'image:http:original'
const usage = { userId: 'owner', providerType: 'image', action: 'generateCoverImage', targetType: 'imageCharge',
  targetId: key, billingStatus: 'observed', usageSource: 'fixed_unit', billingSnapshot: {amountMilli: 7200}, creditChargeMilli: 7200 }
const charge = { userId: 'owner', idempotencyKey: key, kind: 'usage', sourceType: 'image_generation', deltaMilli: -7200 }
const read = async () => (await readGovernanceReconciliation(1, new AbortController().signal)).rows[0]

beforeEach(() => {
  vi.clearAllMocks()
  db.yunshuRequestLink.findMany.mockResolvedValue([link])
  db.aiUsageLog.findUnique.mockResolvedValue(usage)
  db.aiUsageLog.findMany.mockResolvedValue([usage])
  db.creditLedgerEntry.findMany.mockResolvedValue([charge])
  db.agentGoalUsage.findUnique.mockResolvedValue(null)
})

it.each(['imageCharge', 'coverAsset'])('joins the exact %s image debit, ignoring upstream token counts', async targetType => {
  if (targetType === 'coverAsset') db.aiUsageLog.findUnique.mockResolvedValueOnce({
    ...usage, targetType, targetId: 'asset-id', usageSource:null, billingSnapshot: {amountMilli: 7200, chargeKey: key},
  })
  expect(await read()).toMatchObject({state:'matched', userId:'owner', actionId:'image-log', expectedMilli:7200, chargedMilli:7200})
  expect(db.creditLedgerEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: {idempotencyKey: {in: [key, 'refund:' + key]}},
  }))
})

it('keeps ambiguous and missing identity separate from missing local evidence', async () => {
  db.yunshuRequestLink.findMany.mockResolvedValueOnce([])
  expect(await read()).toMatchObject({state:'unknown',userId:null,reason:'未记录本地请求关联'})
  db.yunshuRequestLink.findMany.mockResolvedValueOnce([link,link])
  expect(await read()).toMatchObject({state:'unknown',userId:null,reason:'请求与本地调用无法一一对应'})
  db.aiUsageLog.findUnique.mockResolvedValueOnce(null)
  expect(await read()).toMatchObject({state:'unknown',userId:null,reason:'已记录关联，缺少可核验的本地调用凭证'})
  expect(db.creditLedgerEntry.findMany).not.toHaveBeenCalled()
})

it('refuses wrong owners, conflicting retries, duplicate successes and missing snapshots', async () => {
  db.creditLedgerEntry.findMany.mockResolvedValueOnce([{...charge,userId:'other'}])
  expect(await read()).toMatchObject({state:'unknown',chargedMilli:null})
  const failed = {...usage, billingStatus:'provider_rejected'}
  for (const additional of [usage, {...failed,billingSnapshot:null}, {...failed,billingSnapshot:{amountMilli:6000}}]) {
    db.aiUsageLog.findMany.mockResolvedValueOnce([usage,additional])
    expect(await read()).toMatchObject({state:'unknown',expectedMilli:null})
  }
  db.aiUsageLog.findMany.mockResolvedValueOnce([usage,failed])
  expect(await read()).toMatchObject({state:'matched',expectedMilli:7200})
})
