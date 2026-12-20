import { beforeEach, it, expect, vi } from 'vitest'
import { recordCreationFailure, actionableFailure, studioStage } from '../../api/lib/creation-failure.js'
import { preferences, updatePreferences, reviewFailure, workbench } from '../../api/lib/admin-workbench.js'
import { saveShortcuts } from '../../shared/contracts/admin-workbench.js'
const db = vi.hoisted(() => ({
  adminShortcuts: { findUnique: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
  creationFailure: { createMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  user: { findUnique: vi.fn() },
  adminAuditLog: { create: vi.fn() },
  $queryRaw: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', () => ({
  prisma: { ...db, $transaction: (cb: (tx: typeof db) => unknown) => cb(db) },
  DataAccessError: class extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message)
    }
  },
}))
beforeEach(() => vi.resetAllMocks())
const staff = { id: 'admin-b', isSuperAdmin: false }
it('reads shortcuts only for the signed-in admin and strips permissions lost since saving', async () => {
  db.adminShortcuts.findUnique.mockResolvedValue({
    version: 3,
    pages: ['/admin/email', '/admin/tokens', '/admin/app-releases'],
  })
  expect(await preferences(staff)).toEqual({ version: 3, pages: ['/admin/tokens'] })
  expect(db.adminShortcuts.findUnique).toHaveBeenCalledWith({ where: { adminId: 'admin-b' } })
  expect(saveShortcuts.safeParse({ pages: ['/admin/users', '/admin/users'], version: 1 }).success).toBe(false)
  for (const path of ['/admin/app-releases', '/admin/email', '/admin/users?email=secret', 'https://example.invalid'])
    await expect(updatePreferences(staff, { pages: [path], version: 1 })).rejects.toMatchObject({ status: 403 })
  expect(db.adminShortcuts.updateMany).not.toHaveBeenCalled()
})
it('rejects conflicting first writes and outdated sorts without overwriting', async () => {
  const pages = ['/admin/tokens']
  db.adminShortcuts.createMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 })
  expect(await updatePreferences(staff, { pages, version: 0 })).toEqual({ pages, version: 1 })
  db.adminShortcuts.updateMany.mockResolvedValue({ count: 0 })
  for (const version of [0, 1])
    await expect(updatePreferences(staff, { pages, version })).rejects.toMatchObject({ status: 409 })
  expect(db.adminShortcuts.updateMany).toHaveBeenCalledWith({
    where: { adminId: staff.id, version: 1 },
    data: { pages, version: { increment: 1 } },
  })
})
it('excludes author limits, cancellations and uncertain receipts but retains platform failures', async () => {
  for (const code of [
    'CREDITS_EXHAUSTED',
    'GOAL_BUDGET_EXHAUSTED',
    'IMAGE_CANCELLED',
    'IMAGE_RESULT_UNKNOWN',
    'AI_PROVIDER_BILLING_UNCONFIRMED',
    'COVER_CONTENT_REFUSED',
    'CREDITS_SETTLEMENT_PENDING',
  ])
    expect(actionableFailure({ code })).toBe(false)
  expect(actionableFailure({ code: 'AI_PROVIDER_QUOTA_EXCEEDED', personalProvider: true })).toBe(false)
  expect(studioStage('/api/novels/n/search')).toBeNull()
  expect(studioStage('/api/novels/n/chapters/c')).toBe('编辑章节')
  expect(studioStage('/api/ai/cover-image')).toBeNull()
  await recordCreationFailure({
    source: 'cover',
    operationId: 'cover-1',
    stage: '封面',
    userId: 'u',
    code: 'AI_PROVIDER_QUOTA_EXCEEDED',
  })
  expect(db.creationFailure.createMany).toHaveBeenCalledWith({
    data: [{ source: 'cover', operationId: 'cover-1', stage: '封面', userId: 'u', reason: '平台服务额度不足' }],
    skipDuplicates: true,
  })
})
it('writes one audit entry for the winning reviewer and returns their result on a repeated request', async () => {
  db.creationFailure.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
  db.creationFailure.findUnique.mockResolvedValue({ id: 'a', reviewerId: 'first' })
  db.user.findUnique.mockResolvedValue({ nickname: '甲' })
  await reviewFailure('a', 'first')
  expect(await reviewFailure('a', 'second')).toMatchObject({ reviewer: '甲' })
  expect(db.creationFailure.updateMany.mock.calls[0][0].where).toEqual({ id: 'a', reviewedAt: null })
  expect(db.adminAuditLog.create).toHaveBeenCalledTimes(1)
})
it('keeps the pending count separate from filtered review history and avoids identifying reporters', async () => {
  db.$queryRaw.mockResolvedValue([{ id: null, total: 0 }])
  await workbench({ category: 'failure', history: 'yes', q: '测试' })
  const queries = db.$queryRaw.mock.calls.map(([sql]) => sql)
  expect(queries[1].text).not.toContain('reporterId')
  expect(queries[3].values.filter((v: unknown) => v === '测试')).toHaveLength(2)
  await expect(workbench({ cursor: 'bad', q: '' })).rejects.toMatchObject({ status: 400 })
})
it('uses the same tie order as a keyset cursor even for ids that share a prefix', async () => {
  const row = { total: 1, t: new Date(), name: '甲', title: '任务' }
  db.$queryRaw
    .mockResolvedValueOnce([{ ...row, id: 'a' }])
    .mockResolvedValueOnce([{ ...row, id: 'aa' }])
    .mockResolvedValue([{ id: null, total: 0 }])
  const { items } = await workbench({ q: '' })
  expect(items.map((r) => r.id)).toEqual(['aa', 'a'])
})
