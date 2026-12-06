import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { confirmAdminCreditBatch, listPendingAdminCreditBatches, previewAdminCreditBatch, stepAdminCreditBatch } from '../../api/lib/admin-credit-batch.js'
import { getAdminCreditsManagement } from '../../api/lib/admin-credit-model.js'
import { prisma } from '../../api/lib/prisma.js'
import { verifyTestDatabase } from '../support/database-preflight.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'

const available = await verifyTestDatabase(isTestDatabaseRequired())
afterAll(async () => { await prisma.$disconnect() })

const day = 86_400_000
async function fixture(work: (data: { prefix: string; adminId: string; otherAdminId: string; addUsers: (suffixes: string[]) => Promise<string[]> }) => Promise<void>) {
  const prefix = `reset-batch-${randomUUID()}`
  const adminId = randomUUID(), otherAdminId = randomUUID()
  const setting = await prisma.creditSystemSetting.findUnique({ where: { id: 'global' } })
  await prisma.user.createMany({ data: [adminId, otherAdminId].map(id => ({ id, nickname: id, role: 'admin', isSuperAdmin: true, passwordHash: 'fixture-only' })) })
  await prisma.creditSystemSetting.upsert({
    where: { id: 'global' }, update: { formalMembershipAt: new Date(Date.now() - day) },
    create: { id: 'global', formalMembershipAt: new Date(Date.now() - day) },
  })
  const addUsers = async (suffixes: string[]) => {
    const ids = suffixes.map(suffix => `${prefix}-${suffix}`)
    await prisma.user.createMany({ data: ids.map(id => ({ id, nickname: id, passwordHash: 'fixture-only' })) })
    return ids
  }
  try {
    await work({ prefix, adminId, otherAdminId, addUsers })
  } finally {
    await prisma.adminAuditLog.deleteMany({ where: { adminId: { in: [adminId, otherAdminId] } } })
    await prisma.user.deleteMany({ where: { OR: [{ id: { startsWith: prefix } }, { id: { in: [adminId, otherAdminId] } }] } })
    if (setting) await prisma.creditSystemSetting.update({ where: { id: 'global' }, data: setting })
    else await prisma.creditSystemSetting.deleteMany({ where: { id: 'global' } })
  }
}

describe.runIf(available)('confirmed Credits batches on isolated PostgreSQL', () => {
  it('uses the list filter across pages, captures exact users, and grants expiring cards and private notices once', async () => {
    await fixture(async ({ prefix, adminId, otherAdminId, addUsers }) => {
      const ids = await addUsers(Array.from({ length: 24 }, (_, i) => i.toString().padStart(2, '0')))
      const then = new Date(Date.now() - day), future = new Date(Date.now() + day)
      await prisma.creditAccount.createMany({ data: ids.map((userId, index) => ({
        userId, membershipPlan: index === 23 ? 'ultra' : 'plus', subscriptionStartedAt: then,
        subscriptionEndsAt: future, periodStartedAt: then, periodEndsAt: future,
      })) })
      const page = await getAdminCreditsManagement(prefix, { page: 2, pageSize: 20, plan: 'plus' })
      expect(page.pagination.total).toBe(23)
      const preview = await previewAdminCreditBatch(adminId,
        { kind: 'filtered', search: prefix, plan: 'plus', excludedUserIds: [ids[0]] },
        { kind: 'grant', quantity: 2, validity: 7, reason: '内部客服合成原因' }, null)
      expect(preview.targetCount).toBe(22)
      await expect(confirmAdminCreditBatch(otherAdminId, preview.id)).rejects.toMatchObject({ code: 'CREDIT_BATCH_NOT_FOUND' })
      await expect(stepAdminCreditBatch(adminId, preview.id)).rejects.toMatchObject({ code: 'CREDIT_BATCH_UNCONFIRMED' })
      expect(await prisma.creditResetCard.count({ where: { userId: { in: ids } } })).toBe(0)
      const [late] = await addUsers(['late'])
      await prisma.creditAccount.create({ data: { userId: late, membershipPlan: 'plus', subscriptionStartedAt: then,
        subscriptionEndsAt: future, periodStartedAt: then, periodEndsAt: future } })
      const earliest = Date.now() + 7 * day
      await confirmAdminCreditBatch(adminId, preview.id)
      const latest = Date.now() + 7 * day
      await confirmAdminCreditBatch(adminId, preview.id)
      expect(await listPendingAdminCreditBatches(adminId)).toMatchObject([{ id: preview.id, processed: 0 }])
      const concurrent = await Promise.all([stepAdminCreditBatch(adminId, preview.id), stepAdminCreditBatch(adminId, preview.id)])
      expect(concurrent.some(row => row.processed === 20)).toBe(true)
      const complete = await stepAdminCreditBatch(adminId, preview.id)
      expect(complete).toMatchObject({ applied: 22, skipped: 0, done: true })
      expect(await stepAdminCreditBatch(adminId, preview.id)).toEqual(complete)
      expect(await listPendingAdminCreditBatches(adminId)).toEqual([])
      const cards = await prisma.creditResetCard.findMany({ where: { userId: { startsWith: prefix } } })
      expect(cards).toHaveLength(44)
      expect(new Set(cards.map(card => card.userId))).toEqual(new Set(ids.slice(1, 23)))
      expect(new Set(cards.map(card => card.expiresAt.getTime())).size).toBe(1)
      expect(cards[0].expiresAt.getTime()).toBeGreaterThanOrEqual(earliest)
      expect(cards[0].expiresAt.getTime()).toBeLessThanOrEqual(latest)
      const notices = await prisma.userNotification.findMany({ where: { userId: { startsWith: prefix } } })
      expect(notices).toHaveLength(22)
      expect(notices.every(notice => notice.title === '你收到了 2 张额度重置卡'
        && notice.body.includes('「用量明细」') && !notice.body.includes('内部客服'))).toBe(true)
    })
  })

  it('respects each reviewed balance, reports skips and keeps user notice separate from audit', async () => {
    await fixture(async ({ adminId, addUsers }) => {
      const [stale, current] = await addUsers(['stale', 'current'])
      const now = new Date()
      const future = new Date(now.getTime() + day)
      await prisma.creditAccount.createMany({ data: [stale, current].map(userId => ({ userId, bonusBalanceMilli: 5000,
        periodStartedAt: now, periodEndsAt: future, dailyUsedMilli: 500 })) })
      const preview = await previewAdminCreditBatch(adminId, { kind: 'users', userIds: [stale, current, stale] },
        { kind: 'adjust', mode: 'subtract', amountMilli: 2000, reason: '合成客服核对' }, null)
      expect(preview.targetCount).toBe(2)
      await prisma.creditAccount.update({ where: { userId: stale }, data: { bonusBalanceMilli: 4500 } })
      await confirmAdminCreditBatch(adminId, preview.id)
      const complete = await stepAdminCreditBatch(adminId, preview.id)
      expect(complete).toMatchObject({ applied: 1, skipped: 1, done: true })
      expect(await stepAdminCreditBatch(adminId, preview.id)).toEqual(complete)
      expect(await prisma.creditAccount.findUnique({ where: { userId: stale } })).toMatchObject({ bonusBalanceMilli: 4500 })
      expect(await prisma.creditAccount.findUnique({ where: { userId: current } })).toMatchObject({ bonusBalanceMilli: 3000, dailyUsedMilli: 500 })
      expect(await prisma.userNotification.findMany({ where: { userId: current } })).toMatchObject([{ body: '你的奖励 Credits 减少了 2。调整后，你的奖励 Credits 余额为 3。' }])
      expect(await prisma.creditLedgerEntry.count({ where: { userId: current, kind: 'admin_adjustment' } })).toBe(1)
    })
  })

  it('keeps queued work when restart is unavailable and leaves an immutable skipped receipt', async () => {
    await fixture(async ({ adminId, addUsers }) => {
      const [userId] = await addUsers(['withheld'])
      const now = new Date()
      await prisma.creditAccount.create({ data: { userId, freeDailyWithheld: true, periodStartedAt: now, periodEndsAt: new Date(now.getTime() + day) } })
      const novel = await prisma.novel.create({ data: { authorId: userId, title: '合成章节', slug: randomUUID(), summary: '' } })
      const session = await prisma.agentSession.create({ data: { userId, novelId: novel.id, title: '合成任务' } })
      const run = await prisma.agentRun.create({ data: { userId, novelId: novel.id, sessionId: session.id,
        mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', status: 'queued' } })
      try {
        const preview = await previewAdminCreditBatch(adminId, { kind: 'users', userIds: [userId] },
          { kind: 'reset', mode: 'restart', reason: '合成周期核对' }, null)
        await confirmAdminCreditBatch(adminId, preview.id)
        expect(await stepAdminCreditBatch(adminId, preview.id)).toMatchObject({ skipped: 1, applied: 0, done: true })
        expect(await prisma.adminAuditLog.findFirst({ where: { action: 'credits.batch_result', targetId: preview.id } }))
          .toMatchObject({ detail: { userId, applied: false } })
        const manifest = await prisma.adminAuditLog.findUniqueOrThrow({ where: { id: preview.id } })
        // Model a process that wrote the target result but lost its connection
        // before advancing the page. The next processor can take the lease,
        // but may not reconsider the previously skipped target.
        await prisma.adminAuditLog.update({ where: { id: preview.id }, data: {
          detail: { ...(manifest.detail as object), done: false, processed: 0, applied: 0, skipped: 0,
            lease: { token: randomUUID(), expiresAt: 0 } },
        } })
        await prisma.creditAccount.update({ where: { userId }, data: { freeDailyWithheld: false } })
        expect(await stepAdminCreditBatch(adminId, preview.id)).toMatchObject({ skipped: 1, applied: 0, done: true })
        expect(await prisma.agentRun.findUnique({ where: { id: run.id } })).toMatchObject({ status: 'queued' })
        expect(await prisma.userNotification.count({ where: { userId } })).toBe(0)
        expect(await prisma.membershipWindow.count({ where: { userId } })).toBe(0)
      } finally {
        await prisma.agentRun.delete({ where: { id: run.id } })
        await prisma.agentSession.delete({ where: { id: session.id } })
        await prisma.novel.delete({ where: { id: novel.id } })
      }
    })
  })

  it('rechecks the actor before a confirmed grant and resumes the same action after reauthorization', async () => {
    await fixture(async ({ adminId, addUsers }) => {
      const [userId] = await addUsers(['revoked'])
      const expiresAt = new Date(Date.now() + day).toISOString()
      const preview = await previewAdminCreditBatch(adminId, { kind: 'users', userIds: [userId] },
        { kind: 'grant', quantity: 1, expiresAt, reason: '合成补发' }, null)
      await confirmAdminCreditBatch(adminId, preview.id)
      await prisma.user.update({ where: { id: adminId }, data: { isSuperAdmin: false } })
      await expect(stepAdminCreditBatch(adminId, preview.id)).rejects.toMatchObject({ code: 'SUPER_ADMIN_REQUIRED' })
      expect(await prisma.creditResetCard.count({ where: { userId } })).toBe(0)
      expect(await prisma.userNotification.count({ where: { userId } })).toBe(0)
      await prisma.user.update({ where: { id: adminId }, data: { isSuperAdmin: true } })
      expect(await stepAdminCreditBatch(adminId, preview.id)).toMatchObject({ applied: 1, done: true })
    })
  })

  it('preserves the original reset date or starts a full new cycle immediately, without spending a reset card', async () => {
    await fixture(async ({ adminId, addUsers }) => {
      const [kept, restarted] = await addUsers(['kept', 'restarted'])
      const before = new Date(Date.now() - day)
      const oldReset = new Date(Date.now() + 6 * day)
      await prisma.creditAccount.createMany({ data: [kept, restarted].map(userId => ({
        userId, membershipPlan: 'plus', subscriptionStartedAt: before, subscriptionEndsAt: new Date(Date.now() + 20 * day),
        bonusBalanceMilli: 1000, packBalanceMilli: 2000, periodStartedAt: before, periodEndsAt: oldReset,
      })) })
      await prisma.membershipWindow.createMany({ data: [kept, restarted].map(userId => ({
        userId, plan: 'plus', startedAt: before, cycleStartedAt: before, endsAt: oldReset, usedMilli: 2500, allowanceMilli: 550000,
      })) })
      for (const [userId, mode] of [[kept, 'regular'], [restarted, 'restart']] as const) {
        const preview = await previewAdminCreditBatch(adminId, { kind: 'users', userIds: [userId] }, { kind: 'reset', mode, reason: '合成额度周期核对' }, null)
        await confirmAdminCreditBatch(adminId, preview.id)
        const result = await stepAdminCreditBatch(adminId, preview.id)
        expect(result).toMatchObject({ applied: 1, skipped: 0, done: true })
        expect(await stepAdminCreditBatch(adminId, preview.id)).toEqual(result)
        expect(await prisma.creditAccount.findUnique({ where: { userId } })).toMatchObject({ bonusBalanceMilli: 1000, packBalanceMilli: 2000 })
        const windows = await prisma.membershipWindow.findMany({ where: { userId, closedAt: null } })
        expect(windows).toHaveLength(1)
        expect(windows[0].usedMilli).toBe(0)
        expect(await prisma.creditLedgerEntry.count({ where: { userId, kind: 'admin_reset' } })).toBe(1)
        expect(await prisma.creditResetCard.count({ where: { userId } })).toBe(0)
        if (mode === 'regular') expect(windows[0]).toMatchObject({ endsAt: oldReset, cycleStartedAt: before })
        else {
          expect(windows[0].cycleStartedAt!.getTime()).toBeGreaterThan(before.getTime())
          expect(windows[0].endsAt.getTime() - windows[0].cycleStartedAt!.getTime()).toBe(7 * day)
        }
      }
    })
  })
})
