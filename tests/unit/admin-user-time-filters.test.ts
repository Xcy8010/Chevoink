import { expect, it } from 'vitest'
import { adminUserTimeFilterQuery } from '../../shared/contracts/admin-user-time-filters.js'
import { adminCreditBatchPreviewSchema } from '../../shared/contracts/admin-credit-batch.js'
import { adminEmailSelectionSchema } from '../../shared/contracts/admin-email.js'
import { adminUserTimeBounds } from '../../api/lib/admin-user-time-filters.js'

it('uses complete Beijing days and an exact rolling activity threshold', () => {
  const filters = adminUserTimeFilterQuery.parse({ registeredSince: '2024-02-29', registeredBefore: '2024-02-29', activeWithinDays: '19' })
  expect(adminUserTimeBounds(filters, new Date('2026-12-07T12:56:01.042Z'))).toEqual({
    registeredStart: new Date('2024-02-28T16:00:00.000Z'),
    registeredEnd: new Date('2024-02-29T16:00:00.000Z'),
    activeSince: new Date('2026-11-18T12:56:01.042Z'),
  })
  expect(adminUserTimeBounds({}, new Date())).toEqual({ registeredStart: undefined, registeredEnd: undefined, activeSince: undefined })
})

it.each([
  { activeWithinDays: '0' }, { activeWithinDays: '1.2' }, { activeWithinDays: '1e2' }, { activeWithinDays: '366' },
  { activeWithinDays: ['1', '3'] }, { activeWithinDays: 3 }, { activeWithinDays: '' },
  { registeredSince: '0001-01-01' }, { registeredBefore: '0000-01-01' },
  { registeredSince: '2025-02-29' }, { registeredBefore: '2026-01-32' }, { registeredSince: '2026-03-02', registeredBefore: '2026-03-01' },
])('rejects malformed or ambiguous GET filters %o', value => {
  expect(adminUserTimeFilterQuery.safeParse(value).success).toBe(false)
})

it('validates bulk Credits and both email audience modes without widening a malformed scope', () => {
  const valid = { activeWithinDays: 12, registeredSince: '2026-02-27', registeredBefore: '2026-02-28' }
  const selection = { kind: 'filtered', excludedUserIds: [], ...valid }
  const action = { kind: 'grant', quantity: 1, validity: 'month', reason: '合成验收' }
  expect(adminCreditBatchPreviewSchema.safeParse({ selection, action }).success).toBe(true)
  expect(adminCreditBatchPreviewSchema.safeParse({ selection: { ...selection, activeWithinDays: '12' }, action }).success).toBe(false)
  expect(adminCreditBatchPreviewSchema.safeParse({ selection: { ...selection, registeredBefore: '2026-02-26' }, action }).success).toBe(false)
  expect(adminCreditBatchPreviewSchema.safeParse({ selection: { kind: 'users', userIds: ['author'], ...valid }, action }).success).toBe(false)
  for (const sample of [{ mode: 'filter' }, { mode: 'sample', size: 1, weighting: 'equal' }]) {
    expect(adminEmailSelectionSchema.safeParse({ ...sample, filters: valid }).success).toBe(true)
    expect(adminEmailSelectionSchema.safeParse({ ...sample, filters: { ...valid, registeredSince: '2026-02-29' } }).success).toBe(false)
  }
})
