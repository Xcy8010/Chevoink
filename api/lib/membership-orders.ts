import { randomBytes } from 'node:crypto'
import { Prisma, type MembershipOrder, type MembershipPaymentAttempt } from '@prisma/client'
import { isPlan, packs, plans } from '../../shared/membership.js'
import { isWechatTestProduct, wechatJsapiTestProduct, wechatTestProducts, type OrderState, type ProductId, type PurchaseOrder } from '../../shared/contracts/order.js'
import { selectAppReleaseForUser } from './app-releases.js'
import { creditTransaction, getFormalMembershipAt } from './credit-policy.js'
import { ensureCreditAccount } from './credits.js'
import { notifyMembershipCommitted } from './live-configuration.js'
import { applyVerifiedMembershipPurchase, membershipPackDeltaMilli, membershipPurchaseTerm } from './membership-purchases.js'
import { isFormalMembership } from './membership-wallet.js'
import { DataAccessError, prisma } from './prisma.js'
import { closeTrade, prepay, queryTrade, resolveOpenid, wechatAuthorization, wechatReady, type WechatTrade } from './wechat-pay.js'
import { assertNoOngoingMembershipRefund, lockAccountOrders, orderTransaction } from './membership-order-lock.js'

const ORDER_TTL_MS = 15 * 60_000
const QUERY_INTERVAL_MS = 7_000
// WeChat requires at least one minute remaining at the merchant API.
const MIN_PREPAY_MS = 70_000

type Db = Prisma.TransactionClient
type VerifiedTrade = Extract<WechatTrade, { status: 'paid' }>
type Payment = Exclude<NonNullable<OrderState['payment']>, { kind: 'preview' }>
type Mode = Payment['kind']
type Transition = { id: string; action: NonNullable<OrderState['action']>; receipt?: VerifiedTrade }
type ChangeOrder = { productId: ProductId; replaceId?: string; resumeId?: string; expectedExpiresAt?: string }
type PayOrder = { mode: Mode; expectedExpiresAt: string; oauthCode?: string; oauthState?: string }

function unavailable() {
  return new DataAccessError(409, 'MEMBERSHIP_UNAVAILABLE', '会员购买暂未开放。')
}

function waitingForPayment() {
  return new DataAccessError(409, 'MEMBERSHIP_PAYMENT_PENDING', '正在核对微信订单，请稍后再试。')
}

function inconsistentReceipt() {
  return new DataAccessError(409, 'MEMBERSHIP_RECEIPT_CONFLICT', '微信回执与订单记录不一致，请联系支持核对。')
}

async function capabilities(userId: string) {
  const ready = wechatReady()
  const enabled = ready.enabled && isFormalMembership(await getFormalMembershipAt())
  if (process.env.WECHAT_PAY_TEST_ENABLED === 'true' && process.env.WECHAT_PAY_ENABLED !== 'true' &&
      process.env.WECHAT_PAY_TEST_USER_ID === userId && process.env.WECHAT_PAY_TEST_RELEASE_ID) {
    const assignment = await selectAppReleaseForUser(userId)
    if (assignment.channel === 'test' && assignment.release?.id === process.env.WECHAT_PAY_TEST_RELEASE_ID) {
      const test = wechatReady(true)
      if (test.enabled) return { enabled: false, jsapi: test.jsapi, testPayment: true }
    }
  }
  return { enabled, jsapi: enabled && ready.jsapi, testPayment: false }
}

function assertProductEnabled(ready: Awaited<ReturnType<typeof capabilities>>, productId: ProductId) {
  if (!(isWechatTestProduct(productId) ? ready.testPayment : ready.enabled) ||
      (productId === wechatJsapiTestProduct.id && !ready.jsapi)) throw unavailable()
}

function pendingOrder(db: Db, userId: string) {
  return db.membershipOrder.findFirst({ where: { userId, status: 'pending' } })
}

function reviewOrder(db: Db, userId: string) {
  return db.membershipOrder.findFirst({ where: { userId, status: 'review' }, orderBy: { createdAt: 'desc' } })
}

async function ownedOrder(db: Db, userId: string, id: string) {
  const order = await db.membershipOrder.findFirst({ where: { id, userId } })
  if (!order) throw new DataAccessError(404, 'MEMBERSHIP_ORDER_NOT_FOUND', '订单不存在。')
  return order
}

function openAttempt(db: Db, orderId: string) {
  return db.membershipPaymentAttempt.findFirst({ where: { orderId, closedAt: null } })
}

function present(order: MembershipOrder, now: Date): PurchaseOrder {
  const { id, productId, product, amountFen, status } = order
  return { id, productId, product, amountFen, status: status === 'pending' && order.expiresAt <= now ? 'checking' : status,
    createdAt: order.createdAt.toISOString(), expiresAt: order.expiresAt.toISOString() }
}

async function state(userId: string, ready: Awaited<ReturnType<typeof capabilities>>, orderId?: string): Promise<OrderState> {
  const now = new Date()
  if (!ready.enabled && !ready.testPayment) return { ...ready, serverNow: now.toISOString(), pending: null, order: null }
  const pending = await pendingOrder(prisma, userId)
  const selected = orderId ? await ownedOrder(prisma, userId, orderId) : await reviewOrder(prisma, userId)
    ?? (pending && pending.expiresAt <= now ? pending : null)
  const order = selected ? present(selected, now) : null
  if (order?.status === 'paid') {
    const receipt = await prisma.billingPayment.findUnique({ where: { orderId: order.id }, select: { status: true } })
    if (receipt?.status === 'refunded') order.status = 'refunded'
  }
  return { ...ready, serverNow: now.toISOString(), pending: pending && pending.expiresAt > now ? present(pending, now) : null,
    order }
}

function storedReceipt(attempt: MembershipPaymentAttempt): VerifiedTrade | null {
  if (!attempt.verifiedTransactionId || attempt.verifiedAmountFen === null || !attempt.verifiedPaidAt) return null
  return { tradeNo: attempt.tradeNo, status: 'paid', transactionId: attempt.verifiedTransactionId,
    amountFen: attempt.verifiedAmountFen, paidAt: attempt.verifiedPaidAt }
}

async function recordReceipt(tx: Db, attempt: MembershipPaymentAttempt, receipt: VerifiedTrade) {
  if (attempt.tradeNo !== receipt.tradeNo) throw inconsistentReceipt()
  const stored = storedReceipt(attempt)
  if (stored) {
    if (stored.transactionId !== receipt.transactionId || stored.amountFen !== receipt.amountFen || +stored.paidAt !== +receipt.paidAt) {
      throw inconsistentReceipt()
    }
    return
  }
  await tx.membershipPaymentAttempt.update({ where: { tradeNo: attempt.tradeNo }, data: { verifiedTransactionId: receipt.transactionId,
    verifiedAmountFen: receipt.amountFen, verifiedPaidAt: receipt.paidAt, payment: Prisma.DbNull } })
}

async function settleReceipt(userId: string, receipt: VerifiedTrade) {
  try {
    const applied = await creditTransaction(async tx => {
      await lockAccountOrders(tx, userId)
      const attempt = await tx.membershipPaymentAttempt.findUniqueOrThrow({ where: { tradeNo: receipt.tradeNo }, include: { order: true } })
      const { order } = attempt
      if (order.userId !== userId) throw inconsistentReceipt()
      // Exact replays after settlement are already bound to the recorded attempt.
      if (order.status === 'paid') {
        const payment = await tx.billingPayment.findUnique({ where: { orderId: order.id } })
        if (payment?.id !== receipt.transactionId) throw inconsistentReceipt()
        return
      }
      // WeChat timestamps have whole-second precision.
      const earliest = Math.floor(+attempt.createdAt / 1000) * 1000
      if (attempt.closedAt || receipt.amountFen !== order.amountFen || +receipt.paidAt < earliest || receipt.paidAt > attempt.expiresAt) {
        throw inconsistentReceipt()
      }
      const input = { id: receipt.transactionId, orderId: order.id, userId, amountFen: receipt.amountFen,
        paidAt: receipt.paidAt, channel: 'wechat' as const }
      if (isWechatTestProduct(order.productId)) {
        const test = wechatTestProducts[order.productId]
        if (receipt.amountFen !== test.amountFen || (order.productId === wechatJsapiTestProduct.id && attempt.mode !== 'jsapi')) throw inconsistentReceipt()
        // ON CONFLICT lets PostgreSQL signal a stale serializable snapshot so
        // the whole transaction can retry and observe the already-paid order.
        const payment = await tx.billingPayment.createMany({
          data: { ...input, product: test.name, status: 'paid' }, skipDuplicates: true,
        })
        if (payment.count !== 1) throw inconsistentReceipt()
      } else if (isPlan(order.productId)) {
        const upgradeQuote = order.upgradeFrom && order.upgradeEndsAt
          ? { from: order.upgradeFrom, endsAt: order.upgradeEndsAt, amountFen: order.amountFen } : undefined
        await applyVerifiedMembershipPurchase({ ...input, kind: 'subscription', plan: order.productId, upgradeQuote }, new Date(), tx)
      } else {
        await applyVerifiedMembershipPurchase({ ...input, kind: 'pack', pack: order.productId }, new Date(), tx)
      }
      await tx.membershipOrder.update({ where: { id: order.id }, data: { status: 'paid' } })
      return isPlan(order.productId)
    })
    if (applied) notifyMembershipCommitted(userId)
  } catch (error) {
    if (error instanceof DataAccessError && error.status < 500) {
      await orderTransaction(userId, async tx => {
        const attempt = await tx.membershipPaymentAttempt.findUniqueOrThrow({ where: { tradeNo: receipt.tradeNo } })
        await tx.membershipOrder.updateMany({ where: { id: attempt.orderId, userId, status: { not: 'paid' } }, data: { status: 'review' } })
      })
    }
    throw error
  }
}

/** Only verified WeChat responses/notifications enter here. Record before granting any entitlement. */
export async function receiveWechatTrade(receipt: VerifiedTrade) {
  const attempt = await prisma.membershipPaymentAttempt.findUnique({ where: { tradeNo: receipt.tradeNo }, select: { order: { select: { userId: true } } } })
  if (!attempt) throw inconsistentReceipt()
  const { userId } = attempt.order
  await orderTransaction(userId, async tx => {
    const current = await tx.membershipPaymentAttempt.findUniqueOrThrow({ where: { tradeNo: receipt.tradeNo } })
    await recordReceipt(tx, current, receipt)
  })
  await settleReceipt(userId, receipt)
}

async function settleForAccount(userId: string, receipt: VerifiedTrade) {
  try { await settleReceipt(userId, receipt) }
  catch (error) {
    if (!(error instanceof DataAccessError) || error.status >= 500) throw error
  }
}

async function recordObservation(tx: Db, attempt: MembershipPaymentAttempt, trade: WechatTrade, queriedAt: Date): Promise<'closed' | 'waiting' | VerifiedTrade> {
  if (trade.status === 'paid') {
    await recordReceipt(tx, attempt, trade)
    return trade
  }
  if (trade.status === 'closed' || (trade.status === 'missing' && attempt.expiresAt <= queriedAt)) {
    await tx.membershipPaymentAttempt.update({ where: { tradeNo: attempt.tradeNo }, data: { closedAt: new Date(), payment: Prisma.DbNull } })
    return 'closed'
  }
  return 'waiting'
}

async function readTrade(tradeNo: string): Promise<WechatTrade> {
  try { return await queryTrade(tradeNo) }
  catch (error) {
    if (!(error instanceof DataAccessError) || error.code !== 'WECHAT_UNAVAILABLE') throw error
    return { tradeNo, status: 'unknown' }
  }
}

async function closeUnpaidAttempt(tx: Db, attempt: MembershipPaymentAttempt) {
  try { await closeTrade(attempt.tradeNo) }
  catch {
    // Payment may have won the race against close. Obtain the real outcome.
    const queriedAt = new Date()
    return recordObservation(tx, attempt, await readTrade(attempt.tradeNo), queriedAt)
  }
  return recordObservation(tx, attempt, { tradeNo: attempt.tradeNo, status: 'closed' }, new Date())
}

async function closeAttempt(tx: Db, attempt: MembershipPaymentAttempt): Promise<'closed' | 'waiting' | VerifiedTrade> {
  const existing = storedReceipt(attempt)
  if (existing) return existing
  const queriedAt = new Date()
  const trade = await readTrade(attempt.tradeNo)
  if (trade.status === 'unpaid') return closeUnpaidAttempt(tx, attempt)
  return recordObservation(tx, attempt, trade, queriedAt)
}

async function stopOrder(tx: Db, order: MembershipOrder, status: 'expired' | 'cancelled'): Promise<'closed' | 'waiting' | VerifiedTrade> {
  const attempt = await openAttempt(tx, order.id)
  if (attempt) {
    const outcome = await closeAttempt(tx, attempt)
    if (outcome !== 'closed') return outcome
  }
  await tx.membershipOrder.update({ where: { id: order.id }, data: { status, closedAt: new Date() } })
  return 'closed'
}

const extendsUntil = (now: Date) => new Date(+now + ORDER_TTL_MS)

async function offer(tx: Db, userId: string, productId: ProductId, now: Date, expiresAt: Date) {
  if (isWechatTestProduct(productId)) {
    const confirmed = await tx.membershipOrder.findFirst({ where: { userId, productId, status: 'paid' }, select: { id: true } })
    if (confirmed) throw new DataAccessError(409, 'WECHAT_TEST_ALREADY_PAID', '实测付款已完成，请在「我的账单」查看。')
    const test = wechatTestProducts[productId]
    return { product: test.name, amountFen: test.amountFen, upgradeFrom: null, upgradeEndsAt: null }
  }
  const account = await tx.creditAccount.findUnique({ where: { userId } })
  if (!isPlan(productId)) {
    membershipPackDeltaMilli(productId, account?.packBalanceMilli ?? 0)
    return { product: packs[productId].name, amountFen: packs[productId].price * 100, upgradeFrom: null, upgradeEndsAt: null }
  }
  const { atPayment, upgrade, renewing, alreadyScheduled } = membershipPurchaseTerm(account, productId, now, now)
  if (atPayment.endsAt && expiresAt >= atPayment.endsAt) {
    if (alreadyScheduled) {
      throw new DataAccessError(409, 'MEMBERSHIP_SCHEDULED_TERM_BOUNDARY', '付款时限将跨过已付费的下期会员生效时间，请在下期生效后重新确认购买。')
    }
    if (!renewing) throw new DataAccessError(409, 'MEMBERSHIP_TERM_BOUNDARY', '当前订阅将在付款时限内结束，请在订阅结束后重新下单。')
  }
  return { product: plans[productId].name, amountFen: plans[productId].price * 100,
    upgradeFrom: upgrade ? atPayment.plan : null, upgradeEndsAt: upgrade ? atPayment.endsAt : null }
}

async function verifyOffer(tx: Db, order: MembershipOrder, now: Date, expiresAt = order.expiresAt) {
  const fresh = await offer(tx, order.userId, order.productId, now, expiresAt)
  if (fresh.amountFen !== order.amountFen || fresh.upgradeFrom !== order.upgradeFrom
    || fresh.upgradeEndsAt?.getTime() !== order.upgradeEndsAt?.getTime()) {
    throw new DataAccessError(409, 'MEMBERSHIP_PRICE_CONFLICT', '商品或原订阅已变化，请取消并重新下单。')
  }
}

export async function reconcilePendingMembershipOrder(userId: string, id?: string) {
  const poll = await orderTransaction(userId, async tx => {
    const pending = await pendingOrder(tx, userId)
    if (id && id !== pending?.id) await ownedOrder(tx, userId, id)
    if (!pending) return
    const attempt = await openAttempt(tx, pending.id)
    const now = new Date()
    if (!attempt) {
      if (pending.expiresAt <= now) {
        await tx.membershipOrder.update({ where: { id: pending.id }, data: { status: 'expired', closedAt: now } })
      }
      return
    }
    const receipt = storedReceipt(attempt)
    if (receipt) return { receipt }
    if (attempt.lastQueriedAt && +now - +attempt.lastQueriedAt < QUERY_INTERVAL_MS) return
    await tx.membershipPaymentAttempt.update({ where: { tradeNo: attempt.tradeNo }, data: { lastQueriedAt: now } })
    return { tradeNo: attempt.tradeNo }
  })
  if (poll?.receipt) await settleForAccount(userId, poll.receipt)
  if (poll?.tradeNo) {
    const queriedAt = new Date()
    const trade = await readTrade(poll.tradeNo)
    if (trade.status === 'paid') {
      try { await receiveWechatTrade(trade) }
      catch (error) {
        if (!(error instanceof DataAccessError) || error.status >= 500) throw error
      }
    } else if (trade.status !== 'unknown') {
      const receipt = await orderTransaction(userId, async tx => {
        const attempt = await tx.membershipPaymentAttempt.findUniqueOrThrow({ where: { tradeNo: trade.tradeNo } })
        if (attempt.closedAt || storedReceipt(attempt)) return
        const overdue = attempt.expiresAt <= queriedAt
        const observation = trade.status === 'unpaid' && overdue
          ? await closeUnpaidAttempt(tx, attempt) : await recordObservation(tx, attempt, trade, queriedAt)
        if (typeof observation !== 'string') return observation
        if (observation === 'closed' && attempt.expiresAt <= new Date()) {
          await tx.membershipOrder.updateMany({ where: { id: attempt.orderId, userId, status: 'pending', expiresAt: attempt.expiresAt },
            data: { status: 'expired', closedAt: new Date() } })
        }
      })
      if (receipt) await settleForAccount(userId, receipt)
    }
  }
}

export async function getMembershipOrders(userId: string, id?: string) {
  const ready = await capabilities(userId)
  if (ready.enabled || ready.testPayment) await reconcilePendingMembershipOrder(userId, id)
  return state(userId, ready, id)
}

export async function changeMembershipOrder(userId: string, input: ChangeOrder) {
  const ready = await capabilities(userId)
  assertProductEnabled(ready, input.productId)

  const change = await orderTransaction<Transition>(userId, async tx => {
    await assertNoOngoingMembershipRefund(tx, userId)
    const targetId = input.resumeId ?? input.replaceId
    const existing = await pendingOrder(tx, userId)
    if (existing && isWechatTestProduct(existing.productId) !== isWechatTestProduct(input.productId)) {
      throw new DataAccessError(409, 'MEMBERSHIP_EXISTING_ORDER', '请先在「我的账单」处理现有待付款订单。')
    }
    if (targetId && targetId !== existing?.id) {
      await ownedOrder(tx, userId, targetId)
      return { id: targetId, action: 'conflict' }
    }
    const now = new Date()
    const expired = existing && existing.expiresAt <= now
    if (existing && !expired && (targetId !== existing.id || input.expectedExpiresAt !== existing.expiresAt.toISOString()
      || Boolean(input.resumeId) !== (input.productId === existing.productId))) {
      return { id: existing.id, action: 'conflict' }
    }
    if (existing && expired && targetId && input.expectedExpiresAt !== existing.expiresAt.toISOString()) {
      return { id: existing.id, action: 'conflict' }
    }
    const review = await reviewOrder(tx, userId)
    if (review) return { id: review.id, action: 'conflict' }

    if (existing && !expired && input.resumeId) {
      const expiresAt = new Date(Math.max(+extendsUntil(now), +existing.expiresAt + 1))
      await verifyOffer(tx, existing, now, expiresAt)
      const attempt = await openAttempt(tx, existing.id)
      const result = attempt ? await closeAttempt(tx, attempt) : 'closed'
      if (result === 'waiting') throw waitingForPayment()
      if (result !== 'closed') return { id: existing.id, action: 'conflict', receipt: result }
      await tx.membershipOrder.update({ where: { id: existing.id }, data: { expiresAt } })
      return { id: existing.id, action: 'updated' }
    }

    const expiresAt = extendsUntil(now)
    const quoted = expired && targetId ? null : await offer(tx, userId, input.productId, now, expiresAt)
    if (existing) {
      const result = await stopOrder(tx, existing, expired ? 'expired' : 'cancelled')
      if (result === 'waiting') throw waitingForPayment()
      if (result !== 'closed') return { id: existing.id, action: 'conflict', receipt: result }
      if (!quoted) return { id: existing.id, action: 'conflict' }
    }
    if (!quoted) throw new Error('Membership offer unavailable')
    const { setting } = await ensureCreditAccount(userId, now, tx)
    if (!isWechatTestProduct(input.productId) && !isFormalMembership(setting.formalMembershipAt, now)) throw unavailable()
    // Retain all 96 random bits in an easy-to-copy 20-character bill number.
    const id = 'Q' + BigInt('0x' + randomBytes(12).toString('hex')).toString(36).toUpperCase().padStart(19, '0')
    const order = await tx.membershipOrder.create({ data: { ...quoted, id, userId, productId: input.productId,
      createdAt: now, expiresAt } })
    return { id: order.id, action: 'updated' }
  })
  if (change.receipt) await settleForAccount(userId, change.receipt)
  return { ...await state(userId, ready, change.id), action: change.action }
}

async function cancelOrder(userId: string, id: string, expectedExpiresAt: string, admin?: { id: string; ip: string | null }) {
  const change = await orderTransaction<Transition>(userId, async tx => {
    const order = await ownedOrder(tx, userId, id)
    if (order.status !== 'pending' || order.expiresAt.toISOString() !== expectedExpiresAt) return { id, action: 'conflict' }
    const status = order.expiresAt <= new Date() ? 'expired' : 'cancelled'
    const result = await stopOrder(tx, order, status)
    if (result === 'waiting') throw waitingForPayment()
    if (result === 'closed' && admin) await tx.adminAuditLog.create({ data: { adminId: admin.id, ip: admin.ip,
      action: 'membership.order.cancel', targetType: 'membership_order', targetId: id, detail: { userId, status } } })
    return result === 'closed' ? { id, action: 'updated' } : { id, action: 'conflict', receipt: result }
  })
  if (change.receipt) await settleForAccount(userId, change.receipt)
  return change
}

export async function cancelMembershipOrder(userId: string, id: string, expectedExpiresAt: string) {
  const ready = await capabilities(userId)
  if (!ready.enabled && !ready.testPayment) throw unavailable()
  assertProductEnabled(ready, (await ownedOrder(prisma, userId, id)).productId)
  const change = await cancelOrder(userId, id, expectedExpiresAt)
  return { ...await state(userId, ready, id), action: change.action }
}

export async function cancelAdminMembershipOrder(id: string, expectedExpiresAt: string, admin: { id: string; ip: string | null }) {
  const order = await prisma.membershipOrder.findUnique({ where: { id }, select: { userId: true } })
  if (!order) throw new DataAccessError(404, 'MEMBERSHIP_ORDER_NOT_FOUND', '订单不存在。')
  await cancelOrder(order.userId, id, expectedExpiresAt, admin)
}

function assertPayable(order: MembershipOrder, expectedExpiresAt: string, now: Date) {
  if (order.status !== 'pending' || order.expiresAt.toISOString() !== expectedExpiresAt || order.expiresAt <= now) {
    throw new DataAccessError(409, 'MEMBERSHIP_ORDER_CHANGED', '订单状态已变化，请刷新后再试。')
  }
}

export async function authorizeMembershipOrder(userId: string, id: string, expectedExpiresAt: string) {
  const ready = await capabilities(userId)
  if (!ready.jsapi) throw unavailable()
  const order = await ownedOrder(prisma, userId, id)
  assertProductEnabled(ready, order.productId)
  assertPayable(order, expectedExpiresAt, new Date())
  return { url: wechatAuthorization(userId, id, isWechatTestProduct(order.productId)) }
}

type PaymentAdmission = { payment: Payment } | { receipt: VerifiedTrade } | {
  attempt: MembershipPaymentAttempt; description: string; amountFen: number; openid?: string; testPayment: boolean
}

function persistedPayment(attempt: MembershipPaymentAttempt): Payment | null {
  // This JSON is written only from the verified, single merchant prepay call.
  return attempt.payment as Payment | null
}

export async function payMembershipOrder(userId: string, id: string, input: PayOrder): Promise<OrderState> {
  const ready = await capabilities(userId)
  if ((!ready.enabled && !ready.testPayment) || (input.mode === 'jsapi' && !ready.jsapi)) throw unavailable()

  const admitted = await orderTransaction<PaymentAdmission>(userId, async tx => {
    const order = await ownedOrder(tx, userId, id)
    assertProductEnabled(ready, order.productId)
    const testPayment = isWechatTestProduct(order.productId)
    if (order.productId === wechatJsapiTestProduct.id && input.mode !== 'jsapi') {
      throw new DataAccessError(409, 'WECHAT_JSAPI_REQUIRED', '请在手机微信内打开订单并付款。')
    }
    await assertNoOngoingMembershipRefund(tx, userId)
    const now = new Date()
    assertPayable(order, input.expectedExpiresAt, now)
    const previous = await openAttempt(tx, id)
    if (previous) {
      const receipt = storedReceipt(previous)
      if (receipt) return { receipt }
    }
    await verifyOffer(tx, order, now)
    const cached = previous ? persistedPayment(previous) : null
    if (cached?.kind === 'native' && input.mode === 'native') return { payment: cached }
    if (+order.expiresAt - +now < MIN_PREPAY_MS) {
      throw new DataAccessError(409, 'MEMBERSHIP_PAYMENT_WINDOW_SHORT', '剩余时间不足，请确认继续购买以重新计时。')
    }
    let openid: string | undefined
    if (input.mode === 'jsapi') {
      if (!input.oauthCode || !input.oauthState) throw new DataAccessError(400, 'WECHAT_AUTH_REQUIRED', '请先在微信内完成授权。')
      openid = await resolveOpenid(userId, id, input.oauthCode, input.oauthState, testPayment)
    }
    if (previous) {
      const result = await closeAttempt(tx, previous)
      if (result === 'waiting') throw waitingForPayment()
      if (result !== 'closed') return { receipt: result }
    }
    const createdAt = new Date()
    if (+order.expiresAt - +createdAt < MIN_PREPAY_MS) {
      throw new DataAccessError(409, 'MEMBERSHIP_PAYMENT_WINDOW_SHORT', '剩余时间不足，请确认继续购买以重新计时。')
    }
    // A closed WeChat trade cannot be reused. Preserve the bill prefix and
    // reserve a unique 28-character out_trade_no before sending any request.
    const tradeNo = order.id + randomBytes(4).toString('hex').toUpperCase()
    const attempt = await tx.membershipPaymentAttempt.create({ data: { tradeNo, orderId: id,
      mode: input.mode, createdAt, expiresAt: order.expiresAt } })
    return { attempt, amountFen: order.amountFen, description: order.product, openid, testPayment }
  })
  if ('receipt' in admitted) {
    await settleForAccount(userId, admitted.receipt)
    return { ...await state(userId, ready, id), action: 'conflict' }
  }

  let payment: NonNullable<OrderState['payment']>
  if ('payment' in admitted) payment = admitted.payment
  else {
    const { attempt, description, amountFen, openid, testPayment } = admitted
    payment = await prepay({ tradeNo: attempt.tradeNo, amountFen, description, expiresAt: attempt.expiresAt, mode: attempt.mode, openid, testPayment })
    if (payment.kind !== attempt.mode) throw new Error('Invalid WeChat payment mode')
    const active = await orderTransaction(userId, async tx => {
      const active = await openAttempt(tx, id)
      if (payment.kind === 'native' && active?.tradeNo === attempt.tradeNo && !active.verifiedTransactionId) {
        await tx.membershipPaymentAttempt.update({ where: { tradeNo: attempt.tradeNo }, data: { payment } })
      }
      return active
    })
    if (active?.tradeNo !== attempt.tradeNo || active.verifiedTransactionId) return { ...await state(userId, ready, id), action: 'conflict' }
  }
  const result = await state(userId, ready, id)
  return result.order?.status === 'pending' && result.order.expiresAt === input.expectedExpiresAt
    ? { ...result, action: 'updated', payment }
    : { ...result, action: 'conflict' }
}
