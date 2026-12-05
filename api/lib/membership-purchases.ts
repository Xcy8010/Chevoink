import { randomUUID } from 'node:crypto'
import { packs, plans, type PackId, type PlanId } from '../../shared/membership.js'
import type { BillingPaymentChannel, CreditAccount, Prisma } from '@prisma/client'
import { creditTransaction } from './credit-policy.js'
import { ensureCreditAccount } from './credits.js'
import { activeMembershipTerm, beijingMonthDay, isFormalMembership, membershipAllowanceMilli, paidMembershipTermEndsAt } from './membership-wallet.js'
import { assertCreditInteger, BillingInputError, MAX_CREDIT_STORAGE_INT } from './billing/pricing.js'
import { DataAccessError } from './prisma.js'
import { snapshotMembershipEntitlement } from './membership-entitlement-snapshot.js'

type Purchase = { id: string; userId: string; amountFen: number; paidAt: Date; channel: BillingPaymentChannel; orderId?: string } & (
  { kind: 'subscription'; plan: Exclude<PlanId, 'free'>; upgradeQuote?: { from: PlanId; endsAt: Date; amountFen: number } }
  | { kind: 'pack'; pack: PackId }
)

const invalidPrice = () => new DataAccessError(409, 'MEMBERSHIP_PRICE_CONFLICT', '回执与商品价格或订阅状态不一致。')

export function membershipPackDeltaMilli(pack: PackId, currentBalanceMilli: number) {
  const delta = packs[pack].amount * 1000
  try { assertCreditInteger(currentBalanceMilli + delta) }
  catch (error) {
    if (!(error instanceof BillingInputError)) throw error
    throw new DataAccessError(409, 'MEMBERSHIP_PACK_CAPACITY', '额度包余额已接近上限，请使用已有额度后再购买。')
  }
  return delta
}

export function membershipPurchaseTerm(account: CreditAccount | null, plan: Exclude<PlanId, 'free'>, paidAt: Date, now: Date) {
  const active = activeMembershipTerm(account, now)
  const atPayment = activeMembershipTerm(account, paidAt)
  const renewing = atPayment.plan === plan
  // A renewal paid during its term keeps that term through a delayed notice.
  // A newer entitlement, including a now-active scheduled tier, keeps priority.
  const sameTerm = atPayment.plan === active.plan && atPayment.endsAt?.getTime() === active.endsAt?.getTime()
  if ((!sameTerm && !(renewing && active.plan === 'free')) || (account?.subscriptionStartedAt && account.subscriptionStartedAt > paidAt)) {
    throw invalidPrice()
  }
  const upgrade = atPayment.plan !== 'free' && plans[plan].price > plans[atPayment.plan].price
  const downgrade = atPayment.plan !== 'free' && membershipAllowanceMilli[plan] < membershipAllowanceMilli[atPayment.plan]
  const alreadyScheduled = Boolean(!atPayment.pending && account?.pendingSubscriptionEndsAt && account.pendingSubscriptionEndsAt > paidAt)
  const deadline = atPayment.endsAt ?? paidAt
  const endsAt = paidMembershipTermEndsAt(renewing || downgrade ? deadline : paidAt)
  if (downgrade && alreadyScheduled) throw new DataAccessError(409, 'MEMBERSHIP_CHANGE_SCHEDULED', '下期已安排会员变更，请先核对原订单。')
  if (!downgrade && (endsAt <= now || (upgrade && endsAt < deadline))) {
    throw new DataAccessError(409, 'MEMBERSHIP_TERM_REVIEW', '请先核对付款时间和已预付的订阅期限。')
  }
  return { atPayment, upgrade, downgrade, renewing, alreadyScheduled, deadline, endsAt }
}

/** Verified receipt settlement, optionally part of the caller's order transaction. */
export function applyVerifiedMembershipPurchase(input: Purchase, now = new Date(), transaction?: Prisma.TransactionClient) {
  const { id, userId, kind, amountFen, channel, orderId } = input
  const paidAt = new Date(input.paidAt)
  if (!id || id.length > 64 || id.trim() !== id || !Number.isFinite(paidAt.getTime()) || paidAt > now || !Number.isSafeInteger(amountFen) || amountFen < 1 || amountFen > MAX_CREDIT_STORAGE_INT) {
    throw new DataAccessError(400, 'MEMBERSHIP_RECEIPT_INVALID', '购买回执编号、实付金额或时间无效。')
  }
  const product = kind === 'pack' ? input.pack : input.plan
  const baseProductName = kind === 'pack' ? packs[input.pack].name : plans[input.plan].name
  const key = `membership-purchase:${id}`
  const settle = async (tx: Prisma.TransactionClient) => {
    const { account, setting } = await ensureCreditAccount(userId, now, tx)
    const [previous, payment] = await Promise.all([
      tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } }),
      tx.billingPayment.findUnique({ where: { id } }),
    ])
    if (previous || payment) {
      const stored = previous?.metadata
      if (!previous || !payment || previous.userId !== userId || previous.kind !== 'membership_purchase' || previous.sourceType !== kind
        || payment.userId !== userId || payment.amountFen !== amountFen || payment.channel !== channel || payment.paidAt.getTime() !== paidAt.getTime()
        || (payment.orderId ?? undefined) !== orderId
        || !stored || typeof stored !== 'object' || Array.isArray(stored) || stored.product !== product) {
        throw new DataAccessError(409, 'MEMBERSHIP_PURCHASE_CONFLICT', '购买回执已绑定其他账户或产品。')
      }
      return
    }
    if (!isFormalMembership(setting.formalMembershipAt, paidAt)) throw new DataAccessError(409, 'MEMBERSHIP_UNAVAILABLE', '付款时正式会员尚未开放。')
    let productName: string = baseProductName
    let packDeltaMilli = 0
    let term: Pick<Prisma.BillingPaymentUncheckedCreateInput, 'termStartedAt' | 'termEndsAt' | 'entitlementBefore' | 'entitlementAfter'> = {}
    if (kind === 'pack') {
      if (amountFen !== packs[input.pack].price * 100) throw invalidPrice()
      packDeltaMilli = membershipPackDeltaMilli(input.pack, account.packBalanceMilli)
      await tx.creditAccount.update({ where: { userId }, data: { packBalanceMilli: { increment: packDeltaMilli } } })
    } else {
      const plan = input.plan
      // Every paid term costs the full price of the selected plan. An upgrade
      // quote still binds the receipt to the previous plan and expiration.
      if (amountFen !== plans[plan].price * 100) throw invalidPrice()
      const { atPayment, upgrade, downgrade, renewing, alreadyScheduled, deadline, endsAt } = membershipPurchaseTerm(account, plan, paidAt, now)
      if (upgrade) {
        const quote = input.upgradeQuote
        if (!quote || quote.from !== atPayment.plan || quote.endsAt.getTime() !== atPayment.endsAt?.getTime()
          || quote.amountFen !== amountFen) throw invalidPrice()
      } else if (input.upgradeQuote) throw invalidPrice()
      const entitlementBefore = orderId ? snapshotMembershipEntitlement(account) : null
      if (downgrade) {
        const change = {
          membershipPlan: atPayment.plan, subscriptionStartedAt: atPayment.startedAt, subscriptionEndsAt: atPayment.endsAt, subscriptionAnchorDay: beijingMonthDay(deadline),
          pendingMembershipPlan: plan, pendingSubscriptionEndsAt: endsAt,
        }
        if (entitlementBefore) term = { termStartedAt: deadline, termEndsAt: endsAt, entitlementBefore,
          entitlementAfter: snapshotMembershipEntitlement({ ...account, ...change }) }
        await tx.creditAccount.update({ where: { userId }, data: change })
      } else {
        if (renewing) productName += ' · 续费'
        // Keep old windows intact for in-flight charges and refunds. New terms
        // exclude prior windows by plan/start; first use opens a full week.
        const change = {
          membershipPlan: plan, subscriptionEndsAt: endsAt, subscriptionAnchorDay: beijingMonthDay(endsAt),
          subscriptionStartedAt: renewing ? atPayment.startedAt : paidAt,
          ...(alreadyScheduled
            ? { pendingSubscriptionEndsAt: paidMembershipTermEndsAt(endsAt) }
            : { pendingMembershipPlan: null, pendingSubscriptionEndsAt: null }),
        }
        if (entitlementBefore) term = { termStartedAt: renewing ? deadline : paidAt, termEndsAt: endsAt, entitlementBefore,
          entitlementAfter: snapshotMembershipEntitlement({ ...account, ...change }) }
        await tx.creditAccount.update({ where: { userId }, data: change })
      }
    }
    await tx.billingPayment.create({ data: { id, userId, product: productName, amountFen, channel, paidAt, status: 'paid', ...term, ...(orderId ? { orderId } : {}) } })
    await tx.creditLedgerEntry.create({ data: { id: randomUUID(), userId, deltaMilli: packDeltaMilli, packDeltaMilli,
      kind: 'membership_purchase', sourceType: kind, idempotencyKey: key, metadata: { product } } })
  }
  return transaction ? settle(transaction) : creditTransaction(settle)
}
