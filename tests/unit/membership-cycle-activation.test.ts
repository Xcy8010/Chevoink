import type { CreditAccount, CreditLedgerEntry, MembershipWindow, Prisma } from '@prisma/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { consumeCreditsInTransaction, getCreditDisplaySummary } from '../../api/lib/credits'
import { confirmPrechargedMembershipCycle, readMembershipWindow, resetMembershipWindow } from '../../api/lib/membership-wallet'

const fixture = vi.hoisted(() => ({
  setting: { formalMembershipAt: new Date('2026-12-05T00:00:00+08:00'), resetHourUtc8: 0 },
  tx: {} as Prisma.TransactionClient,
}))

vi.mock('../../api/lib/credit-policy.js', () => ({
  creditTransaction: (work: (tx: Prisma.TransactionClient) => unknown) => work(fixture.tx),
  lockCreditPolicy: async () => fixture.setting,
}))
vi.mock('../../api/lib/prisma.js', async (importOriginal) => ({
  DataAccessError: (await importOriginal<typeof import('../../api/lib/prisma.js')>()).DataAccessError,
  prisma: { aiModelConfig: { findMany: async () => [] }, creditRateCard: { findMany: async () => [] } },
}))

const userId = 'weekly-fixture'
const date = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T20:00:00+08:00`)
let account: CreditAccount
let windows: MembershipWindow[]
let ledger: CreditLedgerEntry[]
let refunds: Set<string>

beforeEach(() => {
  account = {
    userId, membershipPlan: 'plus', subscriptionStartedAt: date(5), subscriptionEndsAt: new Date('2027-01-05T20:00:00+08:00'),
    dailyAllowanceMilli: 0, dailyUsedMilli: 0, bonusBalanceMilli: 120_000, packBalanceMilli: 3_000, agentCreditResetCardsEnabled: false,
  } as CreditAccount
  windows = []
  ledger = []
  refunds = new Set()
  fixture.tx = {
    $queryRaw: async () => [],
    user: { findFirst: async () => null },
    creditAccount: { upsert: async () => account, update: async () => account },
    creditResetCard: { findFirst: async () => null, groupBy: async () => [] },
    membershipWindow: {
      findFirst: async ({ where }: { where: { startedAt?: { gte?: Date }; AND?: [{ OR: [{ startedAt: { lte: Date } }] }]; OR: [{ cycleStartedAt: null }, { endsAt: { gt: Date } }] } }) => {
        const at = where.OR[1].endsAt.gt
        const visibleAt = where.AND?.[0].OR[0].startedAt.lte
        return [...windows].reverse().find(row => !row.closedAt && (!row.cycleStartedAt || row.endsAt > at)
          && (!where.startedAt?.gte || row.startedAt >= where.startedAt.gte)
          && (!visibleAt || row.startedAt <= visibleAt || Boolean(row.cycleStartedAt && row.cycleStartedAt <= visibleAt))) ?? null
      },
      findFirstOrThrow: async ({ where }: { where: { id: string } }) => windows.find(row => row.id === where.id)!,
      create: async ({ data }: { data: MembershipWindow }) => {
        const row = { id: 'window-' + windows.length, usedMilli: 0, closedAt: null, ...data }
        windows.push(row)
        return row
      },
      update: async ({ where, data }: { where: { id: string }; data: { usedMilli?: { increment: number }; cycleStartedAt?: Date; endsAt?: Date; closedAt?: Date } }) => {
        const row = windows.find(row => row.id === where.id)!
        const { usedMilli, ...dates } = data
        return Object.assign(row, dates, { usedMilli: row.usedMilli + (usedMilli?.increment ?? 0) })
      },
      updateMany: async ({ where, data }: { where: { id: string }; data: { cycleStartedAt: Date; endsAt: Date } }) => {
        const row = windows.find(row => row.id === where.id && !row.cycleStartedAt && row.usedMilli > 0)
        if (row) Object.assign(row, data)
        return { count: row ? 1 : 0 }
      },
    },
    creditLedgerEntry: {
      findUnique: async ({ where }: { where: { idempotencyKey: string } }) => ledger.find(entry => entry.idempotencyKey === where.idempotencyKey) ?? null,
      create: async ({ data }: { data: CreditLedgerEntry }) => { ledger.push(data); return data },
    },
    creditRefundIntent: { findUnique: async ({ where }: { where: { originalEntryId: string } }) => refunds.has(where.originalEntryId) ? {} : null },
  } as unknown as Prisma.TransactionClient
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => vi.useRealTimers())

const summary = async () => (await getCreditDisplaySummary(userId)).formalMembership

function charge(key: string, amountMilli: number, booking?: { windowId: string; admittedAt: Date; attemptId?: string }) {
  return consumeCreditsInTransaction(fixture.tx, { userId, idempotencyKey: key, amountMilli, kind: 'usage', sourceType: 'model_tokens' }, booking)
}

it('waits through a zero debit, then uses the first actual request timestamp for the visible reset', async () => {
  vi.setSystemTime(date(6))
  const failed = (await readMembershipWindow(fixture.tx, account, date(6), true))!
  expect(await summary()).toMatchObject({ awaitingFirstUse: true, resetsAt: null, periodStartedAt: null })
  await charge('failed', 0, { windowId: failed.id, admittedAt: date(6) })
  expect(await summary()).toMatchObject({ awaitingFirstUse: true, resetsAt: null, remainingPercent: 100 })
  const used = (await readMembershipWindow(fixture.tx, account, date(8), true))!
  expect(used.id).toBe(failed.id)
  vi.setSystemTime(date(9))
  await charge('first-used', 4_000, { windowId: used.id, admittedAt: date(8), attemptId: 'agent-attempt' })
  expect(await summary()).toMatchObject({ awaitingFirstUse: false, resetsAt: date(15).toISOString(), periodStartedAt: date(8).toISOString() })
  await charge('second-used', 1_000, { windowId: used.id, admittedAt: date(9) })
  expect((await summary())?.resetsAt).toBe(date(15).toISOString())
  account.subscriptionEndsAt = date(12)
  expect(await summary()).toMatchObject({ resetsAt: date(15).toISOString(), subscriptionEndsAt: date(12).toISOString() })
})

it('keeps a failed precharge tentative and confirms only a billable fixed result', async () => {
  vi.setSystemTime(date(6))
  const prepaid = { userId, amountMilli: 2_000, kind: 'usage', sourceType: 'web_search', deferMembershipActivation: true } as const
  await consumeCreditsInTransaction(fixture.tx, { ...prepaid, idempotencyKey: 'failed-tool' })
  expect((await summary())?.resetsAt).toBeNull()
  refunds.add(ledger[0].id)
  windows[0].usedMilli = 0 // The existing refund path restores the original window.
  await confirmPrechargedMembershipCycle(fixture.tx, ledger[0])
  expect((await summary())?.resetsAt).toBeNull()

  vi.setSystemTime(date(8))
  await consumeCreditsInTransaction(fixture.tx, { ...prepaid, idempotencyKey: 'completed-tool' })
  expect((await summary())?.resetsAt).toBeNull()
  vi.setSystemTime(date(9))
  await confirmPrechargedMembershipCycle(fixture.tx, ledger[1])
  expect((await summary())?.resetsAt).toBe(date(15).toISOString())
})

it('restores a regular reset at the old deadline and keeps old work out of the new Limited reset cycle', async () => {
  vi.setSystemTime(date(6))
  await charge('before-reset', 20_000)
  const old = windows[0]
  vi.setSystemTime(date(7))
  await resetMembershipWindow(fixture.tx, account, date(7), 'regular')
  expect(await summary()).toMatchObject({ resetsAt: date(13).toISOString(), remainingPercent: 100 })
  expect(windows[1].id).not.toBe(old.id)
  await charge('late-regular', 1_000, { windowId: old.id, admittedAt: date(6) })
  expect(windows[1].usedMilli).toBe(0)

  vi.setSystemTime(date(8))
  await resetMembershipWindow(fixture.tx, account, date(8), 'limited')
  expect(await summary()).toMatchObject({ awaitingFirstUse: true, resetsAt: null, remainingPercent: 100, extraRemaining: 123 })
  await charge('late-limited', 1_000, { windowId: windows[1].id, admittedAt: date(7) })
  expect((await summary())?.resetsAt).toBeNull()
  const next = (await readMembershipWindow(fixture.tx, account, date(10), true))!
  vi.setSystemTime(date(11))
  await charge('new-after-limited', 1_000, { windowId: next.id, admittedAt: date(10) })
  expect(await summary()).toMatchObject({ awaitingFirstUse: false, resetsAt: date(17).toISOString(), extraRemaining: 123 })
})
