import type { CreditAccount, CreditLedgerEntry, MembershipWindow, Prisma } from '@prisma/client'
import { plans, type PlanId } from '../../shared/membership.js'

const DAY_MS = 24 * 60 * 60 * 1000
const BEIJING_MS = 8 * 60 * 60 * 1000
export const membershipAllowanceMilli: Record<PlanId, number> = {
  free: 450_000, plus: 550_000, pro69: 1_600_000, pro149: 3_200_000, pro299: 6_600_000, ultra: 11_000_000,
}

export function isFormalMembership(at: Date | null | undefined, now = new Date()) {
  return Boolean(at && at <= now)
}

type MembershipEntitlement = Pick<CreditAccount, 'membershipPlan' | 'subscriptionEndsAt'> &
  Partial<Pick<CreditAccount, 'subscriptionStartedAt' | 'pendingMembershipPlan' | 'pendingSubscriptionEndsAt'>>

export function activeMembershipTerm(account: MembershipEntitlement | null, now: Date) {
  if (account?.subscriptionEndsAt && account.subscriptionEndsAt > now && (!account.subscriptionStartedAt || account.subscriptionStartedAt <= now)) {
    return { plan: account.membershipPlan, startedAt: account.subscriptionStartedAt ?? null, endsAt: account.subscriptionEndsAt, pending: false }
  }
  if (account?.subscriptionEndsAt && account.subscriptionEndsAt <= now && account.pendingMembershipPlan && account.pendingSubscriptionEndsAt && account.pendingSubscriptionEndsAt > now) {
    return { plan: account.pendingMembershipPlan, startedAt: account.subscriptionEndsAt, endsAt: account.pendingSubscriptionEndsAt, pending: true }
  }
  return { plan: 'free' as const, startedAt: null, endsAt: null, pending: false }
}

export const activePlan = (account: MembershipEntitlement | null, now: Date): PlanId => activeMembershipTerm(account, now).plan

export const beijingMonthDay = (at: Date) => new Date(at.getTime() + BEIJING_MS).getUTCDate()

export function addBeijingCalendarMonth(start: Date, day = beijingMonthDay(start)) {
  const local = new Date(start.getTime() + BEIJING_MS)
  local.setUTCDate(1)
  local.setUTCMonth(local.getUTCMonth() + 1)
  const last = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate()
  local.setUTCDate(Math.min(day, last))
  return new Date(local.getTime() - BEIJING_MS)
}

/** Paid terms last one calendar month in Beijing time, with a 30-day minimum. */
export function paidMembershipTermEndsAt(start: Date) {
  const calendarEnd = addBeijingCalendarMonth(start)
  return new Date(Math.max(calendarEnd.getTime(), start.getTime() + 30 * DAY_MS))
}

export function membershipWindowEndsAt(start: Date, plan: PlanId) {
  return plan === 'free' ? addBeijingCalendarMonth(start) : new Date(start.getTime() + 7 * DAY_MS)
}

export function presentMembershipTag(account: MembershipEntitlement | null, createdAt: Date,
  formalAt: Date | null | undefined, now: Date) {
  const { plan, endsAt } = activeMembershipTerm(account, now)
  const remainingDays = plan === 'free' || !endsAt ? null : Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS)
  const betaDays = formalAt && createdAt < formalAt
    ? Math.floor((formalAt.getTime() - 1 + BEIJING_MS) / DAY_MS) - Math.floor((createdAt.getTime() + BEIJING_MS) / DAY_MS) + 1 : null
  return { plan, remainingDays, betaDays }
}

export function membershipUserWhere(plan: PlanId, now: Date): Prisma.UserWhereInput {
  if (plan === 'free') {
    return { OR: [{ creditAccount: null }, { creditAccount: { AND: [
      { OR: [{ membershipPlan: 'free' }, { subscriptionEndsAt: null }, { subscriptionEndsAt: { lte: now } }, { subscriptionStartedAt: { gt: now } }] },
      { OR: [{ pendingMembershipPlan: null }, { pendingSubscriptionEndsAt: null }, { pendingSubscriptionEndsAt: { lte: now } },
        { subscriptionEndsAt: null }, { subscriptionEndsAt: { gt: now } }] },
    ] } }] }
  }
  const current: Prisma.CreditAccountWhereInput = { subscriptionEndsAt: { gt: now }, membershipPlan: plan,
    OR: [{ subscriptionStartedAt: null }, { subscriptionStartedAt: { lte: now } }] }
  const pending: Prisma.CreditAccountWhereInput = { subscriptionEndsAt: { lte: now }, pendingSubscriptionEndsAt: { gt: now }, pendingMembershipPlan: plan }
  return { OR: [{ creditAccount: current }, { creditAccount: pending }] }
}

export function membershipLabel(plan: PlanId) {
  return plans[plan].name
}

export function membershipRemainingPercent(allowance: number, used: number) {
  if (allowance <= 0 || used >= allowance) return 0
  if (used <= 0) return 100
  return Math.max(1, Math.min(99, Math.round((allowance - used) / allowance * 100)))
}

/** Admission and wallet changes use the same caller-owned serializable transaction. */
export async function readMembershipWindow(tx: Prisma.TransactionClient, account: CreditAccount, now: Date, open = false): Promise<MembershipWindow | null> {
  const { plan, startedAt } = activeMembershipTerm(account, now)
  if (plan === 'free' && account.freeDailyWithheld) return null
  const where: Prisma.MembershipWindowWhereInput = {
    // Windows are created only at admission. A concurrent winner can have a
    // later timestamp than this request's frozen clock when its transaction retries.
    userId: account.userId, plan, closedAt: null,
    ...(plan === 'free' || !startedAt ? {} : { startedAt: { gte: startedAt } }),
    // A restarted window's ordering key can be one millisecond ahead when
    // the previous window already used the exact current timestamp.
    ...(!open ? { AND: [{ OR: [{ startedAt: { lte: now } }, { cycleStartedAt: { lte: now } }] }] } : {}),
    OR: [{ cycleStartedAt: null }, { endsAt: { gt: now } }],
  }
  const current = await tx.membershipWindow.findFirst({ where, orderBy: { startedAt: 'desc' } })
  if (current) return current
  if (!open) return null
  // A shared account write fences simultaneous first uses even when the two
  // transactions estimate different timestamps and neither sees the other's new row.
  await tx.creditAccount.update({ where: { userId: account.userId }, data: { membershipRevision: { increment: 1 } } })
  return tx.membershipWindow.create({ data: { userId: account.userId, plan, startedAt: now,
    cycleStartedAt: plan === 'free' ? now : null, endsAt: membershipWindowEndsAt(now, plan),
    allowanceMilli: membershipAllowanceMilli[plan] } })
}

export function activateMembershipCycle(startedAt: Date) {
  return { cycleStartedAt: startedAt, endsAt: new Date(startedAt.getTime() + 7 * DAY_MS) }
}

export type MembershipResetMode = 'regular' | 'limited'

/** Existing holds and refunds stay with the old wallet. A regular reset opens
 * a fresh balance with the same customer-facing dates. */
export async function resetMembershipWindow(
  tx: Prisma.TransactionClient, account: CreditAccount, now: Date, mode: MembershipResetMode,
) {
  const window = await readMembershipWindow(tx, account, now)
  if (!window) return null
  await tx.creditAccount.update({ where: { userId: account.userId }, data: { membershipRevision: { increment: 1 } } })
  await tx.membershipWindow.update({ where: { id: window.id }, data: { closedAt: now } })
  if (mode === 'regular') {
    const startedAt = new Date(Math.max(now.getTime(), window.startedAt.getTime() + 1))
    const endsAt = window.cycleStartedAt ? window.endsAt : membershipWindowEndsAt(startedAt, window.plan)
    if (endsAt > startedAt) await tx.membershipWindow.create({ data: {
      userId: account.userId, plan: window.plan, startedAt, cycleStartedAt: window.cycleStartedAt,
      endsAt, allowanceMilli: Math.min(window.allowanceMilli, membershipAllowanceMilli[window.plan]),
    } })
  }
  return window
}

/** Restart the live plan's allowance; any outstanding usage and refunds still address the old ID. */
export async function restartMembershipWindow(
  tx: Prisma.TransactionClient, account: CreditAccount, now: Date, previous?: MembershipWindow | null,
) {
  const plan = activePlan(account, now)
  if (plan === 'free' && account.freeDailyWithheld) return null
  if (previous === undefined) previous = await readMembershipWindow(tx, account, now)
  await tx.creditAccount.update({ where: { userId: account.userId }, data: { membershipRevision: { increment: 1 } } })
  if (previous) await tx.membershipWindow.update({ where: { id: previous.id }, data: { closedAt: now } })
  // The historical tuple is unique, including when two resets arrive in one millisecond.
  const latest = await tx.membershipWindow.findFirst({ where: { userId: account.userId, plan }, orderBy: { startedAt: 'desc' }, select: { startedAt: true } })
  const startedAt = new Date(Math.max(now.getTime(), (latest?.startedAt.getTime() ?? -1) + 1))
  const window = await tx.membershipWindow.create({ data: { userId: account.userId, plan, startedAt, cycleStartedAt: now,
    endsAt: membershipWindowEndsAt(now, plan), allowanceMilli: membershipAllowanceMilli[plan] } })
  return { previous, window }
}

/** The fixed-price debit keeps spending fenced, but a usable result is what starts the cycle. */
export async function confirmPrechargedMembershipCycle(
  tx: Prisma.TransactionClient, debit: Pick<CreditLedgerEntry, 'id' | 'userId' | 'dailyDeltaMilli' | 'metadata'>,
) {
  const metadata = debit.metadata
  if (debit.dailyDeltaMilli >= 0 || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)
    || typeof metadata.membershipWindowId !== 'string' || typeof metadata.membershipStartOnConfirmation !== 'string') return
  const startedAt = new Date(metadata.membershipStartOnConfirmation)
  if (!Number.isFinite(startedAt.getTime())) return
  if (await tx.creditRefundIntent.findUnique({ where: { originalEntryId: debit.id }, select: { originalEntryId: true } })) return
  await tx.membershipWindow.updateMany({
    where: { id: metadata.membershipWindowId, userId: debit.userId, plan: { not: 'free' }, cycleStartedAt: null, usedMilli: { gt: 0 } },
    data: activateMembershipCycle(startedAt),
  })
}

export async function confirmPrechargedMembershipCycleByKey(tx: Prisma.TransactionClient, userId: string, key: string) {
  const debit = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } })
  if (debit?.userId === userId) await confirmPrechargedMembershipCycle(tx, debit)
}

/** Split one admitted charge across balances without a second admission. */
export function splitWalletCharge(amount: number, available: number, period: number, bonus: number) {
  const actualCharge = Math.min(available, amount)
  const dailyCharge = Math.min(period, actualCharge)
  const bonusCharge = Math.min(bonus, actualCharge - dailyCharge)
  return { actualCharge, dailyCharge, bonusCharge, packCharge: actualCharge - dailyCharge - bonusCharge }
}
