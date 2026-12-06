import type { CreditResetCard, Prisma } from '@prisma/client'
import type { CreditResetCardHistory, CreditResetCardInventory, CreditResetCardUse } from '../../shared/contracts/credits.js'
import { creditTransaction } from './credit-policy.js'
import { ensureCreditAccount } from './credits.js'
import { lockAccountOrders } from './membership-order-lock.js'
import { activePlan, isFormalMembership, membershipAllowanceMilli, readMembershipWindow, restartMembershipWindow } from './membership-wallet.js'
import { DataAccessError, prisma } from './prisma.js'

const nextCardOrder = [{ expiresAt: 'asc' }, { grantedAt: 'asc' }, { id: 'asc' }] satisfies Prisma.CreditResetCardOrderByWithRelationInput[]
const historyOrder = [{ grantedAt: 'desc' }, { id: 'desc' }] satisfies Prisma.CreditResetCardOrderByWithRelationInput[]

export async function grantCreditResetCards(tx: Prisma.TransactionClient, userId: string, input: {
  quantity: number; expiresAt: Date; grantKey: string; grantedByAdminId: string
}, now = new Date()) {
  const { quantity, expiresAt, grantKey, grantedByAdminId } = input
  const where = { userId, grantKey }
  let rows = await tx.creditResetCard.findMany({ where, select: { expiresAt: true, grantedByAdminId: true } })
  if (!rows.length) {
    if (expiresAt <= now) throw new DataAccessError(400, 'RESET_CARD_EXPIRY_INVALID', '重置卡有效期须晚于当前时间。')
    await tx.creditResetCard.createMany({ data: Array.from({ length: quantity }, (_, grantIndex) => ({
      userId, grantKey, grantIndex, grantedByAdminId, grantedAt: now, expiresAt,
    })), skipDuplicates: true })
    rows = await tx.creditResetCard.findMany({ where, select: { expiresAt: true, grantedByAdminId: true } })
  }
  if (rows.length !== quantity || rows.some(row => row.grantedByAdminId !== grantedByAdminId || row.expiresAt.getTime() !== expiresAt.getTime())) {
    throw new DataAccessError(409, 'RESET_CARD_GRANT_CONFLICT', '原发放请求的数量或有效期不一致。')
  }
  return { grantedCount: quantity, expiresAt: expiresAt.toISOString() }
}

export async function getCreditResetCardInventory(userId: string, db: Prisma.TransactionClient = prisma,
  now = new Date(), agentEnabled?: boolean): Promise<CreditResetCardInventory> {
  if (db === prisma) return creditTransaction(tx => getCreditResetCardInventory(userId, tx, now, agentEnabled))
  const where = { userId, usedAt: null, expiresAt: { gt: now } }
  const [rows, enabled] = await Promise.all([
    db.creditResetCard.findMany({ where, orderBy: nextCardOrder, select: { id: true, expiresAt: true } }),
    agentEnabled ?? db.creditAccount.findUnique({ where: { userId }, select: { agentCreditResetCardsEnabled: true } })
      .then(account => account?.agentCreditResetCardsEnabled ?? false),
  ])
  const availableCards = rows.map(row => ({ id: row.id, expiresAt: row.expiresAt.toISOString() }))
  const grouped = new Map<string, number>()
  for (const { expiresAt } of availableCards) grouped.set(expiresAt, (grouped.get(expiresAt) ?? 0) + 1)
  return { availableCards, availableCount: availableCards.length, nextCardId: availableCards[0]?.id ?? null,
    nextExpiresAt: availableCards[0]?.expiresAt ?? null, agentEnabled: enabled,
    expiryGroups: Array.from(grouped, ([expiresAt, count]) => ({ expiresAt, count })) }
}

export async function listCreditResetCardHistory(userId: string, take: number, cursor?: string, now = new Date()): Promise<CreditResetCardHistory> {
  const anchor = cursor ? await prisma.creditResetCard.findFirst({ where: { id: cursor, userId }, select: { id: true, grantedAt: true } }) : null
  if (cursor && !anchor) throw new DataAccessError(400, 'RESET_CARD_CURSOR_INVALID', '重置卡记录游标已失效。')
  const rows = await prisma.creditResetCard.findMany({
    where: { userId, ...(anchor ? { OR: [{ grantedAt: { lt: anchor.grantedAt } }, { grantedAt: anchor.grantedAt, id: { lt: anchor.id } }] } : {}) },
    orderBy: historyOrder, take: take + 1, select: { id: true, grantedAt: true, expiresAt: true, usedAt: true },
  })
  const items = rows.slice(0, take).map(row => ({ cardId: row.id, grantedAt: row.grantedAt.toISOString(), expiresAt: row.expiresAt.toISOString(),
    usedAt: row.usedAt?.toISOString() ?? null, status: row.usedAt ? 'used' as const : row.expiresAt <= now ? 'expired' as const : 'available' as const }))
  return { items, nextCursor: rows.length > take ? items.at(-1)!.cardId : null }
}

export function changeCreditResetCardPreference(userId: string, agentEnabled: boolean) {
  return creditTransaction(async tx => {
    const now = new Date()
    await ensureCreditAccount(userId, now, tx)
    await tx.creditAccount.update({ where: { userId }, data: { agentCreditResetCardsEnabled: agentEnabled } })
    return getCreditResetCardInventory(userId, tx, now, agentEnabled)
  })
}

type Redemption = { source: 'manual'; key: string; expectedCardId: string } | { source: 'agent'; key: string }

function presentUse(card: CreditResetCard): CreditResetCardUse {
  if (!card.usedAt || !card.usedPlan || !card.usedResetsAt) throw new Error('Incomplete credit reset card receipt')
  const usedAt = card.usedAt.toISOString()
  return { cardId: card.id, usedAt, expiresAt: card.expiresAt.toISOString(), plan: card.usedPlan,
    periodStartedAt: usedAt, resetsAt: card.usedResetsAt.toISOString() }
}

export function redeemCreditResetCard(userId: string, requestKey: string, expectedCardId: string) {
  return creditTransaction(async tx => {
    await lockAccountOrders(tx, userId)
    return redeemCreditResetCardInTransaction(tx, userId, { source: 'manual', key: requestKey, expectedCardId }, new Date())
  })
}

/** The caller holds the per-owner membership lock inside its serializable transaction. */
export async function redeemCreditResetCardInTransaction(tx: Prisma.TransactionClient, userId: string, input: Redemption, now: Date): Promise<CreditResetCardUse> {
  const useKey = input.source + ':' + input.key
  const previousUse = await tx.creditResetCard.findUnique({ where: { userId_useKey: { userId, useKey } } })
  if (previousUse) {
    if (input.source === 'manual' && input.expectedCardId !== previousUse.id) {
      throw new DataAccessError(409, 'RESET_CARD_REQUEST_CONFLICT', '原请求对应的重置卡已变化。')
    }
    return presentUse(previousUse)
  }

  const { account, setting } = await ensureCreditAccount(userId, now, tx)
  if (!isFormalMembership(setting.formalMembershipAt, now)) {
    throw new DataAccessError(409, 'RESET_CARD_MEMBERSHIP_REQUIRED', '正式会员权益启用后才能使用重置卡。')
  }
  if (input.source === 'agent' && !account.agentCreditResetCardsEnabled) {
    throw new DataAccessError(403, 'RESET_CARD_AGENT_DISABLED', '请先在用量界面允许 Agent 使用重置卡。')
  }
  const plan = activePlan(account, now)
  if (plan === 'free' && account.freeDailyWithheld) {
    throw new DataAccessError(409, 'RESET_CARD_ALLOWANCE_UNAVAILABLE', '当前账户尚未取得本期套餐额度。')
  }
  const previous = await readMembershipWindow(tx, account, now)
  const allowance = previous?.allowanceMilli ?? membershipAllowanceMilli[plan]
  if (input.source === 'agent' && (allowance - (previous?.usedMilli ?? 0)) * 10 >= allowance) {
    throw new DataAccessError(409, 'RESET_CARD_AGENT_THRESHOLD', '本期套餐额度剩余不足 10% 时，Agent 才能使用重置卡。')
  }
  const card = await tx.creditResetCard.findFirst({ where: { userId, usedAt: null, expiresAt: { gt: now },
    ...(input.source === 'manual' ? { id: input.expectedCardId } : {}) }, orderBy: nextCardOrder })
  if (!card && input.source === 'manual') {
    throw new DataAccessError(409, 'RESET_CARD_CHANGED', '这张重置卡已不可用，请重新选择。')
  }
  if (!card) throw new DataAccessError(409, 'RESET_CARD_UNAVAILABLE', '当前没有可用的重置卡。')
  const restarted = await restartMembershipWindow(tx, account, now, previous)
  if (!restarted) throw new DataAccessError(409, 'RESET_CARD_ALLOWANCE_UNAVAILABLE', '当前账户尚未取得本期套餐额度。')
  const { window } = restarted
  return presentUse(await tx.creditResetCard.update({
    where: { id: card.id }, data: { usedAt: now, useKey, usedPlan: plan, usedResetsAt: window.endsAt,
      usedWindowId: window.id, previousWindowId: previous?.id },
  }))
}
