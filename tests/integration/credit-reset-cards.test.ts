import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { startLoopRun } from '../../api/lib/agent/run-service.js'
import { tryRunCreditResetCardCommand } from '../../api/lib/agent/credit-reset-card-command.js'
import { creditTransaction } from '../../api/lib/credit-policy.js'
import { changeCreditResetCardPreference, getCreditResetCardInventory, grantCreditResetCards, listCreditResetCardHistory, redeemCreditResetCard } from '../../api/lib/credit-reset-cards.js'
import * as credits from '../../api/lib/credits.js'
import { membershipAllowanceMilli, membershipWindowEndsAt, readMembershipWindow, restartMembershipWindow } from '../../api/lib/membership-wallet.js'
import { prisma } from '../../api/lib/prisma.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'

vi.mock('../../api/lib/credit-policy.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../api/lib/credit-policy.js')>()
  return { ...actual, lockCreditPolicy: async (tx: Parameters<typeof actual.lockCreditPolicy>[0]) => ({
    ...await actual.lockCreditPolicy(tx), formalMembershipAt: new Date(0), publicBetaEnabled: false,
  }) }
})

const available = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
const owners: string[] = []
const day = 86_400_000
afterEach(async () => {
  vi.restoreAllMocks()
  const ids = owners.splice(0)
  if (!ids.length) return
  await prisma.agentSchedule.deleteMany({ where: { userId: { in: ids } } })
  await prisma.agentRun.deleteMany({ where: { userId: { in: ids } } })
  await prisma.agentSession.deleteMany({ where: { userId: { in: ids } } })
  await prisma.novel.deleteMany({ where: { authorId: { in: ids } } })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
})
afterAll(() => prisma.$disconnect())

async function fixture(usedMilli = 540_000) {
  const user = await prisma.user.create({ data: { nickname: 'reset-card-fixture', passwordHash: 'fixture-only' } })
  owners.push(user.id)
  const novel = await prisma.novel.create({ data: { authorId: user.id, title: '重置卡测试', summary: '', slug: randomUUID() } })
  const session = await prisma.agentSession.create({ data: { userId: user.id, novelId: novel.id, title: '重置卡测试' } })
  const userId = user.id
  const startedAt = new Date(Date.now() - day)
  const subscriptionEndsAt = new Date(Date.now() + 2 * day)
  await credits.ensureCreditAccount(userId)
  await prisma.creditAccount.update({ where: { userId }, data: { membershipPlan: 'plus', subscriptionStartedAt: startedAt, subscriptionEndsAt,
    pendingMembershipPlan: 'pro69', pendingSubscriptionEndsAt: new Date(Date.now() + 32 * day), bonusBalanceMilli: 15_000, packBalanceMilli: 6_000 } })
  const window = await prisma.membershipWindow.create({ data: { userId, plan: 'plus', startedAt, cycleStartedAt: startedAt,
    endsAt: membershipWindowEndsAt(startedAt, 'plus'), allowanceMilli: membershipAllowanceMilli.plus, usedMilli } })
  const grant = (days: number, quantity = 1, key = randomUUID()) => {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + days * day)
    return creditTransaction(tx => grantCreditResetCards(tx, userId, { quantity, grantKey: key, expiresAt, grantedByAdminId: 'test-admin' },
      days > 0 ? now : new Date(now.getTime() + (days - 1) * day)))
  }
  const input = (prompt: string) => ({ novelId: novel.id, sessionId: session.id, prompt, clientRequestId: randomUUID(), mode: 'build' as const })
  return { userId, novel, session, window, grant, input, subscriptionEndsAt }
}

describe.runIf(available)('reset cards against PostgreSQL', () => {
  it('replays identical grants, excludes expired cards, groups expiry, and isolates history cursors', async () => {
    const f = await fixture()
    const grantKey = randomUUID(), expiresAt = new Date(Date.now() + day)
    const input = { quantity: 2, grantKey, expiresAt, grantedByAdminId: 'test-admin' }
    await creditTransaction(tx => grantCreditResetCards(tx, f.userId, input))
    await creditTransaction(tx => grantCreditResetCards(tx, f.userId, input))
    await expect(creditTransaction(tx => grantCreditResetCards(tx, f.userId, { ...input, quantity: 3 }))).rejects.toMatchObject({ code: 'RESET_CARD_GRANT_CONFLICT' })
    await f.grant(8)
    await f.grant(-1)
    expect(await getCreditResetCardInventory(f.userId)).toMatchObject({ availableCount: 3, agentEnabled: false,
      nextExpiresAt: expiresAt.toISOString(), expiryGroups: [{ expiresAt: expiresAt.toISOString(), count: 2 }, { count: 1 }] })
    const first = await listCreditResetCardHistory(f.userId, 2)
    const second = await listCreditResetCardHistory(f.userId, 2, first.nextCursor!)
    expect(second.nextCursor).toBeNull()
    expect([...first.items, ...second.items].map(item => item.status).sort()).toEqual(['available', 'available', 'available', 'expired'])
    await expect(listCreditResetCardHistory((await fixture()).userId, 2, first.nextCursor!)).rejects.toMatchObject({ code: 'RESET_CARD_CURSOR_INVALID' })
  })

  it('redeems the explicitly selected card and keeps the earlier card available', async () => {
    const f = await fixture()
    await f.grant(14)
    await f.grant(1)
    const before = await getCreditResetCardInventory(f.userId)
    const selected = before.availableCards[1].id
    const receipt = await redeemCreditResetCard(f.userId, randomUUID(), selected)
    expect(receipt.cardId).toBe(selected)
    expect((await getCreditResetCardInventory(f.userId)).availableCards).toEqual(before.availableCards.slice(0, 1))
  })

  it('takes the earliest card once for simultaneous retries and preserves purchases and old refund linkage', async () => {
    const f = await fixture()
    await f.grant(14)
    await f.grant(1)
    const before = await getCreditResetCardInventory(f.userId)
    const request = randomUUID(), originalCharge = randomUUID()
    await prisma.creditLedgerEntry.create({ data: { userId: f.userId, idempotencyKey: originalCharge, kind: 'usage', sourceType: 'fixture',
      deltaMilli: -3000, dailyDeltaMilli: -3000, metadata: { membershipWindowId: f.window.id } } })
    const [one, two] = await Promise.all([
      redeemCreditResetCard(f.userId, request, before.nextCardId!), redeemCreditResetCard(f.userId, request, before.nextCardId!),
    ])
    expect(one).toEqual(two)
    expect(one).toMatchObject({ cardId: before.nextCardId, plan: 'plus', periodStartedAt: one.usedAt })
    expect(new Date(one.resetsAt).getTime() - new Date(one.usedAt).getTime()).toBe(day * 7)
    await expect(redeemCreditResetCard(f.userId, randomUUID(), before.nextCardId!)).rejects.toMatchObject({ code: 'RESET_CARD_CHANGED' })
    await credits.refundCreditCharge(f.userId, originalCharge, 'fixture')
    expect(await prisma.membershipWindow.findUniqueOrThrow({ where: { id: f.window.id } })).toMatchObject({
      usedMilli: 537_000, closedAt: new Date(one.usedAt),
    })
    expect(await prisma.membershipWindow.findFirstOrThrow({ where: { userId: f.userId, closedAt: null } })).toMatchObject({
      usedMilli: 0, cycleStartedAt: new Date(one.usedAt), allowanceMilli: membershipAllowanceMilli.plus,
    })
    expect(await prisma.creditAccount.findUniqueOrThrow({ where: { userId: f.userId } })).toMatchObject({
      membershipPlan: 'plus', subscriptionEndsAt: f.subscriptionEndsAt, pendingMembershipPlan: 'pro69', bonusBalanceMilli: 15_000, packBalanceMilli: 6_000,
    })
    expect(await credits.getCreditDisplaySummary(f.userId)).toMatchObject({ resetCards: { availableCount: 1 }, formalMembership: { remainingPercent: 100 } })
  })

  it('retains a single open cycle across two immediate resets in the same millisecond', async () => {
    const f = await fixture()
    await creditTransaction(async tx => {
      const now = new Date()
      const account = await tx.creditAccount.findUniqueOrThrow({ where: { userId: f.userId } })
      const first = await restartMembershipWindow(tx, account, now)
      const second = await restartMembershipWindow(tx, account, now)
      expect(second?.previous?.id).toBe(first?.window.id)
      expect((await readMembershipWindow(tx, account, now))?.id).toBe(second?.window.id)
      expect(await tx.membershipWindow.count({ where: { userId: f.userId, closedAt: null } })).toBe(1)
    })
  })

  it('uses the actually effective pending plan and starts the clock before first use', async () => {
    const f = await fixture()
    await prisma.creditAccount.update({ where: { userId: f.userId }, data: { subscriptionEndsAt: new Date(Date.now() - 1) } })
    await f.grant(1)
    const card = await getCreditResetCardInventory(f.userId)
    const result = await redeemCreditResetCard(f.userId, randomUUID(), card.nextCardId!)
    expect(result.plan).toBe('pro69')
    expect(await credits.getCreditDisplaySummary(f.userId)).toMatchObject({ plan: 'pro69', formalMembership: {
      periodStartedAt: result.usedAt, resetsAt: result.resetsAt, awaitingFirstUse: false, remainingPercent: 100,
    } })
  })

  it('admits exhausted author commands through normal start with no paid model, opt-in and strict less than 10%', async () => {
    const f = await fixture(495_000)
    await f.grant(1, 2)
    const modelAdmission = vi.spyOn(credits, 'assertCreditAccess').mockRejectedValue(new Error('must never admit a paid model'))
    const summaryOf = async (runId: string) => (await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).outputSummary
    await expect(startLoopRun(f.userId, { ...f.input('小墨，使用一张重置卡'), clientRequestId: undefined }, { humanOrigin: 'http' }))
      .rejects.toMatchObject({ code: 'RESET_CARD_REQUEST_ID_REQUIRED' })
    const disabled = await startLoopRun(f.userId, f.input('小墨，使用一张重置卡'), { humanOrigin: 'http' })
    expect(await summaryOf(disabled.runId)).toContain('先在用量界面允许')
    await changeCreditResetCardPreference(f.userId, true)
    const threshold = await startLoopRun(f.userId, f.input('小墨，使用一张重置卡'), { humanOrigin: 'http' })
    expect(await summaryOf(threshold.runId)).toContain('不足 10%')
    expect((await getCreditResetCardInventory(f.userId)).availableCount).toBe(2)
    await prisma.membershipWindow.update({ where: { id: f.window.id }, data: { usedMilli: 550_000 } })
    await prisma.creditAccount.update({ where: { userId: f.userId }, data: { bonusBalanceMilli: 0, packBalanceMilli: 0 } })
    const input = f.input('小墨，使用一张重置卡吧')
    const result = await startLoopRun(f.userId, input, { humanOrigin: 'http' })
    const replay = await startLoopRun(f.userId, input, { humanOrigin: 'http' })
    expect(result).toEqual(replay)
    expect(await summaryOf(result.runId)).toContain('已使用一张重置卡')
    expect(await prisma.agentRunEvent.findMany({ where: { runId: result.runId }, orderBy: { seq: 'asc' }, select: { type: true } }))
      .toEqual([{ type: 'message.start' }, { type: 'tool.call' }, { type: 'tool.result' }, { type: 'text.final' }, { type: 'run.finished' }])
    expect(await prisma.agentRunEvent.findFirstOrThrow({ where: { runId: disabled.runId, type: 'tool.result' } })).toMatchObject({
      payload: { ok: false, failureCode: 'RESET_CARD_AGENT_DISABLED' },
    })
    expect(await prisma.agentMessage.findFirstOrThrow({ where: { runId: result.runId, role: 'assistant' } })).toMatchObject({
      parts: [{ type: 'tool-call', toolName: 'credit_reset_card_use', status: 'success', title: '使用重置卡' },
        { type: 'text', afterTools: true }],
    })
    expect(await prisma.agentMessage.count({ where: { runId: result.runId } })).toBe(2)
    const history = await startLoopRun(f.userId, f.input('小墨，查询重置卡使用记录'), { humanOrigin: 'http' })
    expect(await summaryOf(history.runId)).toContain('最近的重置卡使用记录')
    const query = await startLoopRun(f.userId, f.input('我的重置卡还有几张'), { humanOrigin: 'http' })
    expect(await summaryOf(query.runId)).toContain('当前有 1 张')
    for (const [runId, toolName] of [[query.runId, 'credit_reset_card_query'], [history.runId, 'credit_reset_card_history']]) {
      expect(await prisma.agentRunEvent.findFirstOrThrow({ where: { runId, type: 'tool.result' } })).toMatchObject({ payload: { toolName, ok: true } })
    }
    expect(modelAdmission).not.toHaveBeenCalled()
    expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(0)
  })

  it('checks the original schedule occurrence and advances only that claim with one recorded use', async () => {
    const f = await fixture()
    await f.grant(1, 2)
    await changeCreditResetCardPreference(f.userId, true)
    const lockedAt = new Date(), nextRunAt = new Date(lockedAt.getTime() - day), input = f.input('额度低于10%时使用一张重置卡')
    const schedule = await prisma.agentSchedule.create({ data: { userId: f.userId, novelId: f.novel.id, sessionId: f.session.id,
      name: '作者任务', prompt: input.prompt, cadenceMinutes: 1440, nextRunAt, lockedAt } })
    const source = { id: schedule.id, scheduledAt: nextRunAt, lockedAt }
    await expect(tryRunCreditResetCardCommand(f.userId, { ...input, prompt: '使用一张重置卡' }, source)).rejects.toMatchObject({ code: 'RUNTIME_SCHEDULE_CHANGED' })
    expect(await tryRunCreditResetCardCommand(f.userId, input, 'author')).toBeNull()
    const result = await tryRunCreditResetCardCommand(f.userId, input, source)
    expect(await tryRunCreditResetCardCommand(f.userId, input, source)).toEqual(result)
    const reclaimedAt = new Date(lockedAt.getTime() + day)
    await prisma.agentSchedule.update({ where: { id: schedule.id }, data: { nextRunAt, lockedAt: reclaimedAt } })
    expect(await tryRunCreditResetCardCommand(f.userId, input, { ...source, lockedAt: reclaimedAt })).toEqual(result)
    expect(await prisma.agentSchedule.findUniqueOrThrow({ where: { id: schedule.id } })).toMatchObject({
      lastRunId: result?.runId, lockedAt: null, nextRunAt: new Date(nextRunAt.getTime() + day),
    })
    expect((await getCreditResetCardInventory(f.userId)).availableCount).toBe(1)
  })
})
