import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { previewAdminCreditBatch } from '../../api/lib/admin-credit-batch.js'
import { getAdminCreditsManagement } from '../../api/lib/admin-credit-model.js'
import { matchingEmailCandidates } from '../../api/lib/admin-email-audience.js'
import { listEmailCandidates } from '../../api/lib/admin-email-batches.js'
import { getAdminCreationRecordsIndexData, listAdminUsersData } from '../../api/lib/data/admin.js'
import { prisma } from '../../api/lib/prisma.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'
import { verifyTestDatabase } from '../support/database-preflight.js'

const available = await verifyTestDatabase(isTestDatabaseRequired())
afterAll(async () => { await prisma.$disconnect() })

describe.runIf(available)('admin account time filters on isolated PostgreSQL', () => {
  it('matches the same inclusive Beijing range in account lists, mail candidates and the immutable Credits audience', async () => {
    const prefix = `temporal-${randomUUID()}`
    const adminId = randomUUID()
    const now = new Date()
    const recent = new Date(now.getTime() - 3_600_000)
    const stale = new Date(now.getTime() - 4 * 86_400_000)
    const time = { registeredSince: '2026-05-01', registeredBefore: '2026-05-02', activeWithinDays: 3 }
    const rows = [
      { key: 'first', createdAt: '2026-04-30T16:00:00.000Z', lastActiveAt: recent },
      { key: 'last', createdAt: '2026-05-02T15:59:59.999Z', lastActiveAt: recent },
      { key: 'before', createdAt: '2026-04-30T15:59:59.999Z', lastActiveAt: recent },
      { key: 'after', createdAt: '2026-05-02T16:00:00.000Z', lastActiveAt: recent },
      { key: 'inactive', createdAt: '2026-05-01T06:00:00.000Z', lastActiveAt: stale },
      { key: 'never', createdAt: '2026-05-01T07:00:00.000Z', lastActiveAt: null },
      { key: 'banned', createdAt: '2026-05-01T08:00:00.000Z', lastActiveAt: recent, bannedAt: recent },
    ].map(({ key, createdAt, ...row }) => ({
      ...row, id: `${prefix}-${key}`, nickname: `${prefix}-${key}`, passwordHash: 'fixture-only', createdAt: new Date(createdAt),
      email: `${prefix}-${key}@example.invalid`, emailVerifiedAt: recent,
    }))
    const ids = rows.map(row => row.id)
    const expected = [ids[0], ids[1], ids[6]].sort()
    try {
      await prisma.user.create({ data: { id: adminId, nickname: adminId, passwordHash: 'fixture-only', role: 'admin', isSuperAdmin: true } })
      await prisma.user.createMany({ data: rows })
      for (const id of ids) {
        const novel = await prisma.novel.create({ data: { authorId: id, title: '合成章稿', slug: randomUUID(), summary: '' } })
        await prisma.agentSession.create({ data: { userId: id, novelId: novel.id, title: '合成会话' } })
      }
      const allUsers = await listAdminUsersData({ ...time, search: prefix, role: 'user', page: 1, pageSize: 20 })
      expect(allUsers.items.map(row => row.id).sort()).toEqual(expected)
      const unbanned = await listAdminUsersData({ ...time, search: prefix, role: 'user', banned: false, page: 1, pageSize: 20 })
      expect(unbanned.items.map(row => row.id).sort()).toEqual([ids[0], ids[1]].sort())
      const creditList = await getAdminCreditsManagement(prefix, { time, plan: 'free', pageSize: 2 })
      expect(creditList.pagination.total).toBe(expected.length)
      const lastPage = await getAdminCreditsManagement(prefix, { time, plan: 'free', page: 2, pageSize: 2 })
      expect([...creditList.users, ...lastPage.users].map(row => row.user.id).sort()).toEqual(expected)

      const creators = await getAdminCreationRecordsIndexData({ ...time, search: prefix })
      expect(creators.items.map(row => row.id).sort()).toEqual(expected)
      const emailList = await listEmailCandidates(prefix, 1, undefined, undefined, time)
      expect(emailList.items.map(row => row.id).sort()).toEqual(expected)
      expect(emailList.items.find(row => row.id === ids[6])?.exclusion).toBe('banned')
      const emailCohort = await matchingEmailCandidates(prisma, { mode: 'filter', filters: { ...time, role: 'user', plan: 'free' } }, now)
      expect(emailCohort.filter(row => ids.includes(row.id)).map(row => row.id).sort()).toEqual(expected)

      const batch = await previewAdminCreditBatch(adminId, {
        kind: 'filtered', search: prefix, plan: 'free', ...time, excludedUserIds: [ids[1]],
      }, { kind: 'reset', mode: 'regular', reason: '合成筛选验收' }, null)
      expect(batch.targetCount).toBe(2)
      await prisma.user.update({ where: { id: ids[0] }, data: { lastActiveAt: stale } })
      const [page] = await prisma.adminAuditLog.findMany({ where: { action: 'credits.batch_targets', targetId: batch.id } })
      expect(page?.detail).toEqual({ targets: [ids[0], ids[6]].sort().map(id => ({ id, balance: 0 })) })
      expect((await getAdminCreditsManagement(prefix, { time })).pagination.total).toBe(2)
    } finally {
      await prisma.adminAuditLog.deleteMany({ where: { adminId } })
      await prisma.agentSession.deleteMany({ where: { userId: { in: ids } } })
      await prisma.novel.deleteMany({ where: { authorId: { in: ids } } })
      await prisma.user.deleteMany({ where: { id: { in: [...ids, adminId] } } })
    }
  })
})
