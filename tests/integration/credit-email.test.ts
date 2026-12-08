import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { adjustAdminBonusCredits } from '../../api/lib/admin-credit-adjustment.js'
import { confirmAdminCreditBatch, previewAdminCreditBatch, stepAdminCreditBatch } from '../../api/lib/admin-credit-batch.js'
import { resetAdminUserCredits } from '../../api/lib/admin-credit-model.js'
import { mockAdminEmailDelivery } from '../../api/lib/admin-email-provider.js'
import { processAdminEmailQueue } from '../../api/lib/admin-email-queue.js'
import { creditEmailActor, queueCompletedCreditCycles, queueCreditEmail } from '../../api/lib/credit-email.js'
import { prisma } from '../../api/lib/prisma.js'
import { ADMIN_CUSTOM_EMAIL_PURPOSE } from '../../shared/contracts/admin-email.js'
import { verifyTestDatabase } from '../support/database-preflight.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'

vi.mock('../../api/config/env.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../api/config/env.js')>()
  return { ...actual, env: { ...actual.env, adminEmailMockEnabled: true, adminEmailTencentEnabled: false } }
})

const available = await verifyTestDatabase(isTestDatabaseRequired())
afterAll(async () => { await prisma.$disconnect() })

const day = 86_400_000
async function fixture(work: (input: { adminId: string; users: string[]; now: Date; start: Date; email: (id: string) => string }) => Promise<void>) {
  const now = new Date()
  const start = new Date(+now - day)
  const adminId = randomUUID()
  const users = Array.from({ length: 5 }, () => randomUUID())
  const email = (id: string) => id + '@chevoink.invalid'
  const setting = await prisma.creditSystemSetting.findUnique({ where: { id: 'global' } })
  vi.stubEnv('CREDIT_EMAIL_START_AT', start.toISOString())
  try {
    await prisma.user.createMany({ data: [
      { id: adminId, nickname: adminId, role: 'admin', isSuperAdmin: true, passwordHash: 'fixture-only' },
      ...users.map(id => ({ id, nickname: id, email: email(id), emailVerifiedAt: now, passwordHash: 'fixture-only' })),
    ] })
    await prisma.creditSystemSetting.upsert({
      where: { id: 'global' }, update: { formalMembershipAt: start }, create: { id: 'global', formalMembershipAt: start },
    })
    await prisma.creditAccount.createMany({ data: users.map(userId => ({
      userId, membershipPlan: 'plus', subscriptionStartedAt: new Date(+now - 14 * day), subscriptionEndsAt: new Date(+now + 14 * day),
      periodStartedAt: start, periodEndsAt: new Date(+now + day), bonusBalanceMilli: 5000,
    })) })
    await work({ adminId, users, now, start, email })
  } finally {
    vi.unstubAllEnvs()
    await prisma.adminEmailBatch.deleteMany({ where: { adminId: creditEmailActor, recipients: { some: { userId: { in: users } } } } })
    await prisma.adminEmailPermission.deleteMany({ where: { email: { in: users.map(email) } } })
    await prisma.adminAuditLog.deleteMany({ where: { adminId } })
    await prisma.user.deleteMany({ where: { id: { in: [adminId, ...users] } } })
    if (setting) await prisma.creditSystemSetting.update({ where: { id: 'global' }, data: setting })
    else await prisma.creditSystemSetting.deleteMany({ where: { id: 'global' } })
  }
}

async function runBatch(adminId: string, userIds: string[], action: Parameters<typeof previewAdminCreditBatch>[2]) {
  const { id } = await previewAdminCreditBatch(adminId, { kind: 'users', userIds }, action, null)
  await confirmAdminCreditBatch(adminId, id)
  const complete = await stepAdminCreditBatch(adminId, id)
  expect(await stepAdminCreditBatch(adminId, id)).toEqual(complete)
}

const recipients = (users: string[]) => prisma.adminEmailRecipient.findMany({
  where: { userId: { in: users }, batch: { adminId: creditEmailActor } }, include: { batch: true },
})

describe.runIf(available)('credit notifications with PostgreSQL and mocked SES', () => {
  it('delivers single and batch operations once to their recipients, and never replays an unknown send', async () => {
    await fixture(async ({ adminId, users, now, email }) => {
      const [single, batchA, batchB, unknown, untouched] = users
      const request = { requestKey: randomUUID(), mode: 'subtract' as const, amountMilli: 1250, expectedBonusBalanceMilli: 5000, reason: '奖励调整 <A & B>', notifyReason: true as const }
      await expect(adjustAdminBonusCredits(adminId, single, { ...request, expectedBonusBalanceMilli: 10 })).rejects.toMatchObject({ code: 'CREDIT_BALANCE_CONFLICT' })
      expect(await recipients(users)).toHaveLength(0)
      await Promise.all([adjustAdminBonusCredits(adminId, single, request), adjustAdminBonusCredits(adminId, single, request)])
      await prisma.membershipWindow.create({ data: { userId: single, plan: 'plus', startedAt: now, cycleStartedAt: now,
        endsAt: new Date(+now + day), usedMilli: 1000, allowanceMilli: 550000 } })
      const resetKey = randomUUID()
      await resetAdminUserCredits(single, adminId, resetKey)
      await resetAdminUserCredits(single, adminId, resetKey)
      await resetAdminUserCredits(untouched, adminId, randomUUID())
      await runBatch(adminId, [batchA, batchB], { kind: 'reset', mode: 'restart', reason: '新周期补偿', notifyReason: true })
      await runBatch(adminId, [batchA, batchB], { kind: 'grant', quantity: 2, validity: 7, reason: '活动赠送', notifyReason: true })
      // A batch submitted by an older admin page can contain a private audit note.
      await runBatch(adminId, [untouched], { kind: 'grant', quantity: 1, validity: 7, reason: 'legacy private note' })
      await runBatch(adminId, [batchA, unknown], { kind: 'adjust', mode: 'add', amountMilli: 500 })
      expect(await recipients(users)).toHaveLength(10)

      const send = vi.fn<typeof mockAdminEmailDelivery.provider.send>(async message => message.to === email(unknown)
        ? { state: 'unknown', reason: 'provider_unknown' } : mockAdminEmailDelivery.provider.send(message))
      const delivery = { ...mockAdminEmailDelivery, provider: { ...mockAdminEmailDelivery.provider, send } }
      await Promise.all([processAdminEmailQueue(delivery), processAdminEmailQueue(delivery)])
      await processAdminEmailQueue(delivery, () => new Date(Date.now() + 3000))
      expect(send).toHaveBeenCalledTimes(10)
      expect(send.mock.calls.map(([message]) => [message.to, message.providerTemplateId])).toEqual(expect.arrayContaining([
        [email(single), 241323], [email(single), 241324], [email(batchA), 241325], [email(batchB), 241325],
        [email(batchA), 241324], [email(batchB), 241324], [email(batchA), 241323], [email(unknown), 241323], [email(untouched), 241324], [email(untouched), 241325],
      ]))
      expect(send.mock.calls.find(([message]) => message.to === email(single) && message.providerTemplateId === 241323)?.[0].variables)
        .toEqual({ adjustment_amount: '-1.25', bonus_balance: '3.75', reason: '奖励调整 &lt;A &amp; B&gt;' })
      const rendered = (to: string, id: number) => send.mock.calls.find(([message]) =>
        message.to === email(to) && message.providerTemplateId === id)?.[0].variables
      expect(rendered(batchA, 241325)).toEqual({ count: '2', reason: '活动赠送' })
      expect(rendered(batchB, 241325)).toEqual({ count: '2', reason: '活动赠送' })
      expect(rendered(batchA, 241324)?.reason).toBe('新周期补偿')
      expect(rendered(batchA, 241323)?.reason).toBe('管理员调整了您的奖励额度。')
      expect(rendered(untouched, 241324)?.reason).toBe('管理员恢复了您的套餐额度。')
      expect(rendered(untouched, 241325)?.reason).toBe('管理员向您的账户发放了套餐额度重置卡。')
      expect(JSON.stringify(send.mock.calls)).not.toContain('legacy private note')
      expect(await recipients([unknown])).toMatchObject([{ state: 'unknown' }])
    })
  })

  it('keeps transaction rollbacks invisible and retires changed recipient addresses without sending', async () => {
    await fixture(async ({ adminId, users, email }) => {
      const [target, changed, unverified] = users
      const failure = new Error('synthetic rollback')
      await expect(prisma.$transaction(async tx => {
        await tx.creditAccount.update({ where: { userId: target }, data: { bonusBalanceMilli: 6000 } })
        await queueCreditEmail(tx, target, randomUUID(), { kind: 'grant', values: { count: '1', reason: '合成测试' } })
        expect(await tx.adminEmailRecipient.count({ where: { userId: target } })).toBe(1)
        throw failure
      })).rejects.toBe(failure)
      expect(await recipients(users)).toHaveLength(0)
      expect(await prisma.creditAccount.findUnique({ where: { userId: target } })).toMatchObject({ bonusBalanceMilli: 5000 })
      await prisma.adminEmailPermission.create({ data: { purpose: ADMIN_CUSTOM_EMAIL_PURPOSE, email: email(target), suppression: 'unsubscribed' } })
      await prisma.user.update({ where: { id: unverified }, data: { emailVerifiedAt: null } })
      await runBatch(adminId, [target, changed, unverified], { kind: 'grant', quantity: 1, validity: 7, reason: 'internal audit' })
      await prisma.adminEmailPermission.deleteMany({ where: { email: email(target) } })
      await prisma.user.update({ where: { id: changed }, data: { email: 'changed-' + changed + '@chevoink.invalid' } })
      const send = vi.fn(mockAdminEmailDelivery.provider.send)
      await processAdminEmailQueue({ ...mockAdminEmailDelivery, provider: { ...mockAdminEmailDelivery.provider, send } })
      expect(send).not.toHaveBeenCalled()
      expect(await recipients(users)).toEqual(expect.arrayContaining([
        expect.objectContaining({ userId: changed, state: 'skipped', reason: 'email_changed' }),
        expect.objectContaining({ userId: target, state: 'skipped', reason: 'unsubscribed' }),
      ]))
    })
  })

  it('sends for each naturally completed confirmed cycle across scanner races and later periods', async () => {
    await fixture(async ({ adminId, users, now, start }) => {
      const [complete, interrupted, tentative, future, upgraded] = users
      const past = new Date(+now - 1000)
      const began = new Date(+past - 7 * day)
      const endsNext = new Date(+now + 7 * day)
      const base = { plan: 'plus' as const, startedAt: began, cycleStartedAt: began, endsAt: past, allowanceMilli: 550000, usedMilli: 100 }
      await prisma.membershipWindow.createMany({ data: [
        { ...base, userId: complete, closedAt: new Date(+past - 1000) },
        { ...base, userId: complete, startedAt: new Date(+began + 1000) },
        { ...base, userId: interrupted, closedAt: new Date(+past - 1000) },
        { ...base, userId: tentative, cycleStartedAt: null },
        { ...base, userId: future, endsAt: endsNext },
        { ...base, userId: upgraded },
      ] })
      await prisma.creditAccount.update({ where: { userId: upgraded }, data: { membershipPlan: 'pro69', subscriptionStartedAt: now } })
      await prisma.adminAuditLog.create({ data: { adminId, action: 'credits.change_membership_plan',
        targetType: 'user', targetId: upgraded, detail: { before: { membershipPlan: 'plus',
          subscriptionStartedAt: new Date(+now - 14 * day).toISOString(), subscriptionEndsAt: new Date(+now + 14 * day).toISOString(),
        } },
      } })
      await Promise.all([queueCompletedCreditCycles(start, now), queueCompletedCreditCycles(start, now)])
      await queueCompletedCreditCycles(start, now)
      const queued = await recipients(users)
      expect(queued).toHaveLength(2)
      expect(new Set(queued.map(row => row.userId))).toEqual(new Set([complete, upgraded]))
      const send = vi.fn(mockAdminEmailDelivery.provider.send)
      const delivery = { ...mockAdminEmailDelivery, provider: { ...mockAdminEmailDelivery.provider, send } }
      await processAdminEmailQueue(delivery, () => now)
      expect(send).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ providerTemplateId: 241324,
        variables: expect.objectContaining({ reset_mode: '周期自动重置' }) }))
      await prisma.membershipWindow.create({ data: {
        ...base, userId: complete, startedAt: past, cycleStartedAt: past, endsAt: endsNext,
      } })
      const next = new Date(+endsNext + 1000)
      await queueCompletedCreditCycles(start, next)
      await queueCompletedCreditCycles(start, next)
      expect(await recipients([complete])).toHaveLength(2)
      await processAdminEmailQueue(delivery, () => next)
      expect(send).toHaveBeenCalledTimes(4)
    })
  })
})
