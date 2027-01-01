import { createHash } from 'node:crypto'
import { z } from 'zod'
import { adminInkAdjustmentInput, type AdminInkAdjustment, type AdminInkAdjustmentInput, type InkAllowance } from '../../../shared/contracts/admin-ink.js'
import { assertAdminCreditMutationActor } from '../admin-credit-adjustment.js'
import { allowance, availableBonus, day, inkPolicy, reservations, type Funding, type Plan } from '../ink-assistant/allowance.js'
import { activePlan } from '../membership-wallet.js'
import { DataAccessError, prisma } from '../prisma.js'

const amount = z.int().nonnegative()
const debit = z.object({ value: amount, until: amount.max(8_640_000_000_000_000) })
const claim = z.object({
  pool: z.enum(['free', 'paid', 'proactive']), started: amount, dispatchedAt: amount.optional(),
  ceiling: amount.positive(), bonusReserved: amount.optional(),
}).refine(h => (h.bonusReserved ?? 0) <= h.ceiling)
const funding = z.object({ budget: z.object({
  paid: z.array(debit), trialUsed: amount, proactive: z.array(debit),
  bonus: debit.extend({ percent: z.int().min(1).max(100) }).optional(), adjustmentRevision: amount.optional(),
  hold: claim.optional(), parallel: z.array(claim).optional(), unresolved: z.array(claim).optional(),
}) })

// Validate only the projection. Never persist Zod's stripped copy of the
// budget, which would discard tariff, dispute and recovery evidence.
export function isInkFunding(value: unknown): value is Funding {
  return funding.safeParse(value).success
}

function hash(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function inkAllowanceSnapshot(account: Funding, plan: Plan, now: number): InkAllowance {
  const { budget } = account
  const { cap, free } = allowance(budget, plan, inkPolicy, now)
  const gift = budget.bonus && budget.bonus.until > now ? budget.bonus : undefined
  const pending = !!account.proof || !!reservations(account).length
  const bonus = availableBonus(budget, now)
  const version = hash([plan, cap, free, pending, budget.adjustmentRevision ?? 0,
    budget.trialUsed, budget.paid.filter(item => item.until > now).map(item => [item.value, item.until]),
    bonus, gift?.value, gift?.until, gift?.percent])
  return { version, cap, remaining: free, bonus, bonusPercent: gift?.percent ?? 0,
    bonusExpiresAt: gift ? new Date(gift.until).toISOString() : null, pending }
}

function conflict(message: string): never {
  throw new DataAccessError(409, 'INK_ALLOWANCE_CONFLICT', message)
}

export function applyInkAdjustment(account: Funding, plan: Plan, now: number, input: AdminInkAdjustmentInput) {
  const before = inkAllowanceSnapshot(account, plan, now)
  if (before.pending) conflict('有尚未结算的小墨请求，核对后再调整。')
  if (before.version !== input.expectedVersion) conflict('小墨额度或套餐已变化，请刷新后重新确认。')
  const { budget } = account
  if (input.mode === 'add') {
    const percent = input.percent
    if (!percent || !Number.isSafeInteger(percent) || percent < 1 || before.bonusPercent + percent > 100) {
      conflict('同一赠送周期累计最多赠送基础额度的100%。')
    }
    const value = before.bonus + Math.floor(before.cap * percent / 100)
    const until = budget.bonus && budget.bonus.until > now ? budget.bonus.until : now + day
    budget.bonus = { value, until, percent: before.bonusPercent + percent }
  } else if (plan === 'free') budget.trialUsed = 0
  else budget.paid = []
  budget.adjustmentRevision = (budget.adjustmentRevision ?? 0) + 1
  return { before, after: inkAllowanceSnapshot(account, plan, now) }
}

const action = 'ink.adjust_allowance'
const receiptId = (actor: string, key: string) => hash([action, actor, key])
type Detail = { result: AdminInkAdjustment; reason: string; requestHash: string }

export async function adjustInkAllowance(adminId: string, userId: string, raw: AdminInkAdjustmentInput, ip: string | null = null) {
  const input = adminInkAdjustmentInput.parse(raw)
  const { requestKey, mode, percent, reason, expectedVersion } = input
  const id = receiptId(adminId, requestKey)
  const requestHash = hash([userId, mode, percent, reason, expectedVersion])
  return prisma.$transaction(async tx => {
    // Serialize copies even when the same request key names different users.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))::text`
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${adminId} FOR SHARE`
    await assertAdminCreditMutationActor(tx, adminId)
    const prior = await tx.adminAuditLog.findUnique({ where: { id } })
    if (prior) {
      const detail = prior.detail as unknown as Detail
      if (prior.adminId !== adminId || prior.action !== action || prior.targetId !== userId || detail.requestHash !== requestHash) {
        conflict('相同请求编号已用于其他调整。')
      }
      return detail.result
    }

    // Match Ink's owner lock. Project no notebook, transcript or other pool.
    const [row] = await tx.$queryRaw<(Funding & { name: string | null })[]>`
      SELECT data->'budget' AS budget, data->'proof' AS proof, data#>>'{profile,name}' AS name
      FROM ink_assistant_accounts WHERE owner = ${userId} FOR UPDATE`
    if (!row?.name?.trim()) throw new DataAccessError(404, 'INK_NOT_ADOPTED', '该用户尚未领养小墨。')
    if (!isInkFunding(row)) conflict('小墨额度记录不完整，暂时无法调整。')
    const [target] = await tx.$queryRaw<{ banned: boolean }[]>`
      SELECT banned_at IS NOT NULL AS banned FROM users WHERE id = ${userId} FOR SHARE`
    await tx.$queryRaw`SELECT user_id FROM credit_accounts WHERE user_id = ${userId} FOR SHARE`
    const wallet = await tx.creditAccount.findUnique({ where: { userId } })
    if (!target || target.banned || wallet?.suspendedAt) conflict('账户已停用，暂时无法调整。')
    const now = new Date()
    const plan = activePlan(wallet, now)
    const result: AdminInkAdjustment = { userId, requestKey, mode, percent: percent ?? null,
      ...applyInkAdjustment(row, plan, +now, input) }
    await tx.$executeRaw`UPDATE ink_assistant_accounts
      SET data = jsonb_set(data, '{budget}', ${JSON.stringify(row.budget)}::jsonb)
      WHERE owner = ${userId}`
    await tx.adminAuditLog.create({ data: { id, adminId, action, targetType: 'user', targetId: userId, ip,
      detail: { result, reason, requestHash, plan }, createdAt: now } })
    return result
  })
}

export async function readInkAdjustments(adminId: string, userId: string, requestKey?: string) {
  return prisma.$transaction(async tx => {
    await assertAdminCreditMutationActor(tx, adminId)
    const rows = await tx.adminAuditLog.findMany({
      where: { action, targetType: 'user', targetId: userId, ...(requestKey && { adminId, id: receiptId(adminId, requestKey) }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20, select: { createdAt: true, detail: true },
    })
    return { items: rows.map(row => {
      const { result, reason } = row.detail as unknown as Detail
      return { ...result, reason, at: row.createdAt.toISOString() }
    }) }
  })
}
