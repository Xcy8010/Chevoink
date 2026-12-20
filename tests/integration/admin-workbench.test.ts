import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { workbench, reviewFailure, updatePreferences, preferences } from '../../api/lib/admin-workbench.js'
import { recordCreationFailure } from '../../api/lib/creation-failure.js'
import { verifyTestDatabase } from '../support/database-preflight.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'
const available = await verifyTestDatabase(isTestDatabaseRequired())
afterAll(async () => {
  await prisma.$disconnect()
})
describe.runIf(available)('admin workbench on isolated PostgreSQL', () => {
  it('survives duplicate delivery and simultaneous reviews without changing personal preferences', async () => {
    const ids = [randomUUID(), randomUUID()],
      q = randomUUID()
    const admins = ids.map((id) => ({ id, isSuperAdmin: false }))
    await prisma.user.createMany({
      data: ids.map((id, i) => ({
        id,
        role: 'admin',
        nickname: '测试' + i + id.slice(0, 5),
        passwordHash: 'synthetic-no-login',
      })),
    })
    try {
      await updatePreferences(admins[0], { pages: ['/admin/feedback'], version: 0 })
      expect((await preferences(admins[1])).pages).toEqual([])
      const submit = (i: number) =>
        recordCreationFailure({
          source: 'cover',
          operationId: q + i,
          userId: ids[0],
          stage: q,
          code: i === 0 ? 'CREDITS_EXHAUSTED' : 'IMAGE_GENERATION_FAILED',
        })
      await Promise.all([0, 1, 2, 3, 1].map(submit))
      const initial = await workbench({ q })
      expect(initial.counts).toEqual({ failure: 3, feedback: 0, refund: 0, report: 0 })
      const id = initial.items[0].id
      const results = await Promise.all(ids.map((actor) => reviewFailure(id, actor)))
      expect(results[0].reviewerId).toBe(results[1].reviewerId)
      expect(await prisma.adminAuditLog.count({ where: { action: 'creation_failure_review', targetId: id } })).toBe(1)
      await Promise.all([1, 2, 3].map(submit))
      const history = await workbench({ category: 'failure', history: 'yes', q })
      expect(history.items.map((i) => i.id)).toEqual([id])
      expect(history.counts.failure).toBe(2)
    } finally {
      await prisma.adminAuditLog.deleteMany({ where: { adminId: { in: ids } } })
      await prisma.creationFailure.deleteMany({ where: { stage: q } })
      await prisma.adminShortcuts.deleteMany({ where: { adminId: { in: ids } } })
      await prisma.user.deleteMany({ where: { id: { in: ids } } })
    }
  })
})
