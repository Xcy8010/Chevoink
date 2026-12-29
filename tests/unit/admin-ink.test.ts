import { expect, it } from 'vitest'
import { costRow } from '../../api/lib/admin-ink/costs.js'
import { runWindow } from '../../api/lib/admin-ink/facts.js'
import { quotaRow } from '../../api/lib/admin-ink/quotas.js'
import { pagination } from '../../api/lib/admin-ink/sql.js'
import { adminInkRunsQuery } from '../../shared/contracts/admin-ink.js'

it('clips deep links to the metadata retention window and keeps owner lookups wider than the default list', () => {
  const now = new Date('2026-12-31T00:00:00Z')
  const window = (input: object) => runWindow(adminInkRunsQuery.parse(input), now)
  expect(window({}).from).toBe('2026-12-24T00:00:00.000Z')
  expect(window({ userId: 'owner' }).from).toBe('2026-12-01T00:00:00.000Z')
  expect(window({ from: '2026-11-01T00:00:00Z', to: '2026-11-10T00:00:00Z' })).toEqual({
    from: '2026-12-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z',
  })
  expect(window({ from: '2026-12-24T08:00:00+08:00', to: '2027-01-01T00:00:00Z' }).to).toBe(now.toISOString())
  expect(pagination(9, 10, 22)).toEqual({ page: 3, pageSize: 10, total: 22, totalPages: 3, hasMore: false })
  expect(pagination(2, 10, 0)).toMatchObject({ page: 1, total: 0, hasMore: false })
})

it('keeps raw input, reads and writes disjoint, preserves unknown cash amounts and never extrapolates prices', () => {
  expect(costRow()).toMatchObject({ coverage: 'missing', inputTokens: null, platformCny: null, costCny: null })
  const receipt = { id: 'id', owner: 'owner', receipts: 1, legacy: false, input: 123n, read: 20n, writes: 7n,
    output: 80n, price: 30_000n, platform: 0n }
  expect(costRow(receipt)).toEqual({ receipts: 1, coverage: 'linked', inputTokens: 150, cacheReadTokens: 20,
    cacheWriteTokens: 7, outputTokens: 80, costCny: 0.0003, platformCny: 0 })
  expect(costRow({ ...receipt, read: null, price: 9007199254740992n, legacy: true, platform: null }))
    .toMatchObject({ coverage: 'legacy', inputTokens: null, costCny: null, platformCny: null })
  for (const status of ['pending', 'disputed', null] as const) {
    expect(costRow(receipt, status)).toMatchObject({ coverage: 'partial', costCny: null, platformCny: null,
      subtotal: { costCny: 0.0003, platformCny: 0 } })
    expect(costRow(undefined, status)).toMatchObject({ coverage: 'missing', receipts: 0, costCny: null })
  }
  expect(costRow({ ...receipt, receipts: 2, legacy: true })).toMatchObject({ coverage: 'partial', costCny: null })
})

it('keeps held and used separate, omits recovery for Free and never divides by zero', () => {
  const row = { total: 1, id: 'owner', nickname: 'test', suspended: false, plan: 'free' as const,
    state: 'pending' as const, studio: 0, spent: 0, cap: 1000, used: 150, held: 100, next: 10, pending: 1, disputed: 0 }
  expect(quotaRow(row, true)).toMatchObject({ inkRemainingPercent: 75, inkUsedPercent: 15, inkHeldPercent: 10,
    studioRemainingPercent: 0, recoversAt: null, planLabel: '公测版' })
  expect(quotaRow({ ...row, state: 'unadopted' }, false)).toMatchObject({ inkRemainingPercent: null, recoversAt: null })
  expect(quotaRow({ ...row, plan: 'plus', cap: 0, studio: null }, false)).toMatchObject({
    inkRemainingPercent: null, studioRemainingPercent: null, recoversAt: null,
  })
})
