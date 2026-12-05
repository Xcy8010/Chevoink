import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { AdminMembershipPlanChange } from '../../shared/contracts/admin-membership-plan.js'
import { getPagedAdminCreditAccounts } from '../../api/lib/admin-credit-accounts.js'
import { changeAdminMembershipPlan } from '../../api/lib/admin-membership-plan.js'
import { consumeCredits, ensureCreditAccount, getCreditSummary, refundCreditCharge } from '../../api/lib/credits.js'
import { orderTransaction } from '../../api/lib/membership-order-lock.js'
import { membershipAllowanceMilli, membershipWindowEndsAt, resetMembershipWindow } from '../../api/lib/membership-wallet.js'
import { prisma } from '../../api/lib/prisma.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'

vi.mock('../../api/lib/credit-policy.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../api/lib/credit-policy.js')>()
  return { ...actual, lockCreditPolicy: async (tx: Parameters<typeof actual.lockCreditPolicy>[0]) => ({
    ...await actual.lockCreditPolicy(tx), formalMembershipAt: new Date(0), publicBetaEnabled: false,
  }) }
})

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
const fixtureIds: string[] = []
const day = 86_400_000

afterEach(async () => {
  const ids = fixtureIds.splice(0)
  if (!ids.length) return
  await prisma.adminAuditLog.deleteMany({ where: { targetId: { in: ids } } })
  await prisma.aiUsageLog.deleteMany({ where: { userId: { in: ids } } })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
})
afterAll(async () => { await prisma.$disconnect() })

async function fixture(usedMilli = 700_000) {
  const admin = await prisma.user.create({ data: { nickname: 'plan-change-admin', passwordHash: 'fixture', role: 'admin', isSuperAdmin: true } })
  const user = await prisma.user.create({ data: { nickname: 'plan-change-author', passwordHash: 'fixture' } })
  fixtureIds.push(user.id, admin.id)
  const now = Date.now()
  const startedAt = new Date(now - day)
  const subscriptionEndsAt = new Date(now + 10 * day)
  await ensureCreditAccount(user.id)
  await prisma.creditAccount.update({ where: { userId: user.id }, data: {
    membershipPlan: 'pro149', subscriptionStartedAt: startedAt, subscriptionEndsAt,
    bonusBalanceMilli: 120_000, packBalanceMilli: 800_000,
  } })
  const window = await prisma.membershipWindow.create({ data: {
    userId: user.id, plan: 'pro149', startedAt, cycleStartedAt: startedAt,
    endsAt: membershipWindowEndsAt(startedAt, 'pro149'), allowanceMilli: membershipAllowanceMilli.pro149, usedMilli,
  } })
  const input: AdminMembershipPlanChange = {
    plan: 'plus', cycle: 'keep', current: { plan: 'pro149', subscriptionEndsAt: subscriptionEndsAt.toISOString(), revision: 0 },
    requestKey: randomUUID(), reason: '本地套餐调整测试',
  }
  return { admin, user, input, window, subscriptionEndsAt }
}

describe.runIf(dbAvailable)('admin membership adjustment with PostgreSQL', () => {
  it('keeps the active cycle and actual used amount above the lower tier, and restores only the real allowance on refund', async () => {
    const { admin, user, input, window, subscriptionEndsAt } = await fixture()
    const idempotencyKey = randomUUID()
    await prisma.creditLedgerEntry.create({ data: {
      id: randomUUID(), userId: user.id, idempotencyKey, kind: 'usage', sourceType: 'fixture',
      deltaMilli: -200_000, dailyDeltaMilli: -200_000, metadata: { membershipWindowId: window.id },
    } })
    const [changed, replay] = await Promise.all([
      changeAdminMembershipPlan(admin.id, user.id, input), changeAdminMembershipPlan(admin.id, user.id, input),
    ])
    expect(changed).toEqual({ plan: 'plus', revision: 1, subscriptionEndsAt: subscriptionEndsAt.toISOString(), resetsAt: window.endsAt.toISOString() })
    expect(replay).toEqual(changed)
    expect(await prisma.adminAuditLog.count({ where: { targetId: user.id, action: 'credits.change_membership_plan' } })).toBe(1)
    expect(await prisma.membershipWindow.findUniqueOrThrow({ where: { id: window.id } })).toMatchObject({
      plan: 'plus', usedMilli: 700_000, cycleStartedAt: window.cycleStartedAt, endsAt: window.endsAt, closedAt: null,
    })
    expect(await getCreditSummary(user.id)).toMatchObject({ plan: 'plus', formalMembership: { remainingPercent: 0, extraRemaining: 920 } })
    expect((await getPagedAdminCreditAccounts(user.id, 1, 20)).users[0]).toMatchObject({
      dailyAllowance: 550, dailyUsed: 700, dailyRemaining: 0, planAdjustment: { plan: 'plus', revision: 1 },
    })
    await refundCreditCharge(user.id, idempotencyKey, 'fixture')
    expect(await prisma.membershipWindow.findUniqueOrThrow({ where: { id: window.id } })).toMatchObject({ usedMilli: 500_000, allowanceMilli: 550_000 })
    expect(await getCreditSummary(user.id)).toMatchObject({ formalMembership: { remainingPercent: 9, extraRemaining: 920 } })
    await expect(changeAdminMembershipPlan(admin.id, user.id, { ...input, plan: 'ultra' }))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_PLAN_REQUEST_CONFLICT' })
  })

  it('keeps the normal tier allowance if a later quota reset follows an over-limit downgrade', async () => {
    const { admin, user, input, window } = await fixture()
    await changeAdminMembershipPlan(admin.id, user.id, input)
    await prisma.$transaction(async tx => {
      const account = await tx.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })
      await resetMembershipWindow(tx, account, new Date(), 'regular')
    })
    expect(await prisma.membershipWindow.findFirstOrThrow({ where: { userId: user.id, closedAt: null } })).toMatchObject({
      plan: 'plus', usedMilli: 0, allowanceMilli: 550_000, endsAt: window.endsAt,
    })
  })

  it('restarts through the normal first-use flow, preserves prior purchases, and does not revive an older Free wallet', async () => {
    const { admin, user, input, window } = await fixture(100_000)
    const earlier = new Date(Date.now() - 3 * day)
    const dormant = await prisma.membershipWindow.create({ data: { userId: user.id, plan: 'free', startedAt: earlier,
      cycleStartedAt: earlier, endsAt: membershipWindowEndsAt(earlier, 'free'), allowanceMilli: 450_000, usedMilli: 10_000 } })
    const payment = await prisma.billingPayment.create({ data: { id: randomUUID(), userId: user.id,
      product: '已购额度包', amountFen: 2000, paidAt: earlier, channel: 'wechat', status: 'paid' } })
    const restarted = await changeAdminMembershipPlan(admin.id, user.id, { ...input, plan: 'free', cycle: 'restart' })
    expect(restarted).toMatchObject({ plan: 'free', subscriptionEndsAt: null, resetsAt: null })
    for (const id of [window.id, dormant.id]) {
      expect((await prisma.membershipWindow.findUniqueOrThrow({ where: { id } })).closedAt).toBeInstanceOf(Date)
    }
    expect(await getCreditSummary(user.id)).toMatchObject({ formalMembership: { awaitingFirstUse: true, extraRemaining: 920, resetsAt: null } })
    await consumeCredits({ userId: user.id, idempotencyKey: randomUUID(), sourceType: 'fixture', amountMilli: 1_000, kind: 'usage' })
    const opened = await prisma.membershipWindow.findFirstOrThrow({ where: { userId: user.id, closedAt: null } })
    expect(opened).toMatchObject({ plan: 'free', usedMilli: 1_000, endsAt: membershipWindowEndsAt(opened.startedAt, 'free') })
    expect(await prisma.billingPayment.findMany({ where: { userId: user.id } })).toEqual([payment])
    expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({ bonusBalanceMilli: 120_000, packBalanceMilli: 800_000 })
  })

  it('rejects stale versions, ordinary operators and already scheduled paid entitlements', async () => {
    const { admin, user, input } = await fixture()
    await expect(changeAdminMembershipPlan(user.id, user.id, input)).rejects.toMatchObject({ code: 'SUPER_ADMIN_REQUIRED' })
    await prisma.creditAccount.update({ where: { userId: user.id }, data: { membershipRevision: 2 } })
    await expect(changeAdminMembershipPlan(admin.id, user.id, input)).rejects.toMatchObject({ code: 'MEMBERSHIP_PLAN_CHANGED' })
    await prisma.creditAccount.update({ where: { userId: user.id }, data: {
      pendingMembershipPlan: 'pro69', pendingSubscriptionEndsAt: new Date(Date.now() + 40 * day),
    } })
    await expect(changeAdminMembershipPlan(admin.id, user.id, { ...input, current: { ...input.current, revision: 2 } }))
      .rejects.toMatchObject({ code: 'MEMBERSHIP_CHANGE_SCHEDULED' })
  })

  it('leaves unsettled bookings on the old window and permits a new paid cycle only in restart mode', async () => {
    const { admin, user, input, window, subscriptionEndsAt } = await fixture()
    const booking = await prisma.aiUsageLog.create({ data: {
      userId: user.id, targetType: 'fixture', providerType: 'text', providerMode: 'fixture', action: 'fixture', modelName: 'fixture',
      durationMs: 0, membershipWindowId: window.id, membershipBookedAt: window.startedAt, reservedCreditMilli: 10_000,
      reservationExpiresAt: new Date(Date.now() - 1000), billingStatus: 'pending_usage',
    } })
    await expect(changeAdminMembershipPlan(admin.id, user.id, input)).rejects.toMatchObject({ code: 'MEMBERSHIP_CYCLE_BUSY' })
    const restarted = await changeAdminMembershipPlan(admin.id, user.id, { ...input, cycle: 'restart' })
    expect(restarted).toMatchObject({ plan: 'plus', resetsAt: null })
    expect(Date.parse(restarted.subscriptionEndsAt!)).toBeGreaterThan(+subscriptionEndsAt)
    expect(await prisma.aiUsageLog.findUniqueOrThrow({ where: { id: booking.id } })).toEqual(booking)
    expect(await getCreditSummary(user.id)).toMatchObject({ plan: 'plus', formalMembership: { awaitingFirstUse: true, remainingPercent: 100 } })
  })

  it('sees a pending order committed by the connection that held the account order lock', async () => {
    const { admin, user, input } = await fixture()
    const inserted = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const checkout = orderTransaction(user.id, async tx => {
      await tx.membershipOrder.create({ data: {
        id: randomUUID(), userId: user.id, productId: 'pro69', product: 'Pro 69', amountFen: 6900,
        expiresAt: new Date(Date.now() + 15 * 60_000),
      } })
      inserted.resolve()
      await release.promise
    })
    await inserted.promise
    const adjusting = changeAdminMembershipPlan(admin.id, user.id, input).catch((error: unknown) => error)
    try {
      await vi.waitFor(async () => {
        const [row] = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted AND objsubid=1
            AND (classid::bigint << 32 | objid::bigint) = hashtextextended(${`membership-orders:${user.id}`}, 0)) AS waiting
        `
        expect(row.waiting).toBe(true)
      })
    } finally {
      release.resolve()
      await checkout
    }
    await expect(adjusting).resolves.toMatchObject({ code: 'MEMBERSHIP_ORDER_PENDING' })
    expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'pro149', membershipRevision: 0 })
  })
})
