import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingPaymentRefund, CreditAccount } from '@prisma/client'
import { mockAdminEmailDelivery } from '../../api/lib/admin-email-provider.js'
import { createEmailPreview } from '../../api/lib/admin-email-batches.js'
import { processAdminEmailQueue } from '../../api/lib/admin-email-queue.js'
import { adminEmailTemplateHash } from '../../api/lib/admin-email-template.js'
import { queueMembershipEmails } from '../../api/lib/membership-email.js'
import { membershipEmailActor, refundSubmittedCopy } from '../../api/lib/membership-email-events.js'
import { snapshotMembershipEntitlement } from '../../api/lib/membership-entitlement-snapshot.js'
import { prisma } from '../../api/lib/prisma.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'

const min = 60_000
const day = 24 * 60 * min
const now = new Date('2027-02-04T12:00:00.000Z')
const start = new Date(+now - 7 * day)
const at = (delta: number) => new Date(+now + delta)
const current = () => now
const templateRows = [
  { id: 240969, name: 'chevoink-membership-activated', subject: '【启创墨域】您已成功开通会员！', body: '<p>您的 {{plan}} 会员已开通！</p>' },
  { id: 240968, name: 'chevoink-membership-expiring', subject: '【启创墨域】您的创作会员即将到期！', body: '<p>{{plan}} 会员还有 3 天到期。{{expires_at}}（北京时间）</p>' },
  { id: 240967, name: 'chevoink-membership-expired', subject: '【启创墨域】您的创作会员已到期！', body: '<p>{{plan}} 会员已到期。{{expires_at}}（北京时间）</p>' },
  { id: 240970, name: 'chevoink-refund-approved', subject: '【启创墨域】退款申请已通过', body: `<p>${refundSubmittedCopy}。</p><p>{{order_no}} {{product_name}} {{refund_amount}} {{payment_method}}</p>` },
  { id: 240971, name: 'chevoink-refund-rejected', subject: '【启创墨域】退款申请结果通知', body: '<p>{{order_no}} {{product_name}} {{payment_method}} {{reason}}</p>' },
]
const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
afterAll(() => prisma.$disconnect())

describe.runIf(dbAvailable)('membership event mail delivered only to the mock provider', () => {
  const send = vi.fn(mockAdminEmailDelivery.provider.send)
  const delivery = { ...mockAdminEmailDelivery, provider: { ...mockAdminEmailDelivery.provider, send } }
  let users: string[]
  let previousPolicy: Awaited<ReturnType<typeof prisma.creditSystemSetting.findUnique>> = null

  beforeEach(async () => {
    send.mockClear()
    users = []
    previousPolicy = await prisma.creditSystemSetting.findUnique({ where: { id: 'global' } })
    const formal = { formalMembershipAt: at(-90 * day), publicBetaEnabled: false }
    await prisma.creditSystemSetting.upsert({ where: { id: 'global' }, create: { id: 'global', ...formal }, update: formal })
    await prisma.adminEmailTemplate.createMany({ data: templateRows })
  })

  afterEach(async () => {
    await prisma.adminEmailBatch.deleteMany({ where: { adminId: { in: [membershipEmailActor, 'manual-fixture-admin'] }, mode: 'mock',
      recipients: { some: { userId: { in: users } } } } })
    await prisma.adminEmailPermission.deleteMany({ where: { userId: { in: users } } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await prisma.adminEmailTemplate.deleteMany({ where: { id: { in: templateRows.map(template => template.id) } } })
    if (previousPolicy) {
      await prisma.creditSystemSetting.update({ where: { id: 'global' }, data: {
        formalMembershipAt: previousPolicy.formalMembershipAt, publicBetaEnabled: previousPolicy.publicBetaEnabled,
      } })
    } else {
      await prisma.creditSystemSetting.delete({ where: { id: 'global' } })
    }
  })

  async function createAccount(nickname: string, term: Partial<Pick<CreditAccount,
    'membershipPlan' | 'subscriptionStartedAt' | 'subscriptionEndsAt' | 'pendingMembershipPlan' | 'pendingSubscriptionEndsAt'>> = {}) {
    const email = `${nickname}@chevoink.invalid`
    const user = await prisma.user.create({ data: { nickname, email, emailVerifiedAt: at(-day), passwordHash: 'fixture' } })
    users.push(user.id)
    await prisma.creditAccount.create({ data: {
      userId: user.id, periodStartedAt: at(-day), periodEndsAt: now, ...term,
    } })
    return { id: user.id, email }
  }

  async function paidOrder(userId: string, termStartedAt: Date, termEndsAt: Date) {
    const account = await prisma.creditAccount.findUniqueOrThrow({ where: { userId } })
    const order = await prisma.membershipOrder.create({ data: {
      id: randomUUID(), userId, productId: 'plus', product: 'Plus', amountFen: 2900, expiresAt: now, status: 'paid',
    } })
    const payment = await prisma.billingPayment.create({ data: {
      id: randomUUID(), orderId: order.id, userId, product: order.product, amountFen: order.amountFen,
      paidAt: termStartedAt, channel: 'wechat', status: 'paid', termStartedAt, termEndsAt,
      entitlementBefore: snapshotMembershipEntitlement({ ...account, membershipPlan: 'free',
        subscriptionStartedAt: null, subscriptionEndsAt: null, pendingMembershipPlan: null, pendingSubscriptionEndsAt: null }),
      entitlementAfter: snapshotMembershipEntitlement({ ...account, membershipPlan: 'plus',
        subscriptionStartedAt: termStartedAt, subscriptionEndsAt: termEndsAt }),
    } })
    return { order, payment }
  }

  async function createRefund(paymentId: string, data: Partial<Omit<BillingPaymentRefund, 'paymentId' | 'createdAt'>>) {
    return prisma.billingPaymentRefund.create({ data: {
      id: randomUUID(), paymentId, createdAt: at(-3 * min), reason: 'Fixture application',
      decisionAt: at(-2 * min), ...data,
    } })
  }

  it('delivers the five templates to the correct verified account with stable deduplication', async () => {
    const activationTerm = { membershipPlan: 'plus' as const, subscriptionStartedAt: at(-min), subscriptionEndsAt: at(30 * day) }
    const activated = await createAccount('mail-activated', activationTerm)
    await paidOrder(activated.id, activationTerm.subscriptionStartedAt, activationTerm.subscriptionEndsAt)
    const expiring = await createAccount('mail-expiring', { membershipPlan: 'pro69', subscriptionStartedAt: at(-28 * day), subscriptionEndsAt: at(3 * day) })
    const expired = await createAccount('mail-expired', { membershipPlan: 'ultra', subscriptionStartedAt: at(-31 * day), subscriptionEndsAt: at(-min) })
    const submitted = await createAccount('mail-submitted')
    const rejected = await createAccount('mail-rejected')
    const approvedBill = await paidOrder(submitted.id, at(-14 * day), at(16 * day))
    const rejectedBill = await paidOrder(rejected.id, at(-14 * day), at(16 * day))
    await createRefund(approvedBill.payment.id, { status: 'processing', providerStatus: 'PROCESSING',
      refundFen: 1450, refundNo: randomUUID(), providerRefundId: randomUUID(), observedAt: at(-min) })
    await createRefund(rejectedBill.payment.id, { status: 'rejected', decisionReason: '按订单核实结果拒绝 <复核说明>' })

    await Promise.all([queueMembershipEmails(delivery, start, now), queueMembershipEmails(delivery, start, now)])
    await processAdminEmailQueue(delivery, current)
    expect(send).not.toHaveBeenCalled()
    await Promise.all([processAdminEmailQueue(delivery, current, start), processAdminEmailQueue(delivery, current, start)])
    await queueMembershipEmails(delivery, start, now)
    await processAdminEmailQueue(delivery, current, start)

    expect(send).toHaveBeenCalledTimes(5)
    const messages = Object.fromEntries(send.mock.calls.map(([message]) => [message.providerTemplateId!, message]))
    expect(messages[240969]).toMatchObject({ to: activated.email, variables: { plan: 'Plus' } })
    expect(messages[240968]).toMatchObject({ to: expiring.email, variables: { plan: 'Pro 69', expires_at: '2027年2月7日 20:00' } })
    expect(messages[240967]).toMatchObject({ to: expired.email, variables: { plan: 'Ultra', expires_at: '2027年2月4日 19:59' } })
    expect(messages[240970]).toMatchObject({ to: submitted.email, variables: {
      order_no: approvedBill.order.id, product_name: 'Plus', refund_amount: '¥14.50', payment_method: '微信支付',
    }, customTemplate: { body: expect.stringContaining(refundSubmittedCopy) } })
    expect(messages[240971]).toMatchObject({ to: rejected.email, variables: {
      order_no: rejectedBill.order.id, product_name: 'Plus', payment_method: '微信支付', reason: '按订单核实结果拒绝 &lt;复核说明&gt;',
    } })
  })

  it('rechecks renewal, a changed address and a late refund reversal before delivering', async () => {
    const renewed = await createAccount('mail-stale-renewal', { membershipPlan: 'plus',
      subscriptionStartedAt: at(-28 * day), subscriptionEndsAt: at(3 * day) })
    const changed = await createAccount('mail-stale-address', { membershipPlan: 'plus',
      subscriptionStartedAt: at(-32 * day), subscriptionEndsAt: at(-min) })
    const refundOwner = await createAccount('mail-stale-refund')
    const bill = await paidOrder(refundOwner.id, at(-14 * day), at(16 * day))
    const refund = await createRefund(bill.payment.id, { status: 'processing', providerStatus: 'PROCESSING',
      refundNo: randomUUID(), providerRefundId: randomUUID(), refundFen: 2900, observedAt: at(-min) })

    await queueMembershipEmails(delivery, start, now)
    expect(await prisma.adminEmailRecipient.count({ where: { userId: { in: users }, state: 'queued' } })).toBe(3)
    await prisma.creditAccount.update({ where: { userId: renewed.id }, data: { subscriptionEndsAt: at(33 * day) } })
    await prisma.user.update({ where: { id: changed.id }, data: { email: 'new-fixture@chevoink.invalid' } })
    await prisma.billingPaymentRefund.update({ where: { id: refund.id }, data: { status: 'review', providerStatus: 'ABNORMAL' } })
    await processAdminEmailQueue(delivery, current, start)

    expect(send).not.toHaveBeenCalled()
    expect(await prisma.adminEmailRecipient.count({ where: { userId: { in: users }, state: 'skipped' } })).toBe(3)
  })

  it('holds an unknown refund and the obsolete 24 hour copy until the channel and revised template are ready', async () => {
    const user = await createAccount('mail-copy-gate')
    const bill = await paidOrder(user.id, at(-14 * day), at(16 * day))
    const refund = await createRefund(bill.payment.id, { status: 'processing', refundNo: randomUUID(), refundFen: 2900 })
    await queueMembershipEmails(delivery, start, now)
    await processAdminEmailQueue(delivery, current, start)
    expect(send).not.toHaveBeenCalled()

    const staleCopy = templateRows[3].body.replace(refundSubmittedCopy, '将在 24 小时内按原支付方式发起退款')
    await prisma.adminEmailTemplate.update({ where: { id: 240970 }, data: { body: staleCopy } })
    await prisma.billingPaymentRefund.update({ where: { id: refund.id }, data: {
      providerRefundId: randomUUID(), providerStatus: 'PROCESSING', observedAt: now,
    } })
    await queueMembershipEmails(delivery, start, now)
    await processAdminEmailQueue(delivery, current, start)
    expect(send).not.toHaveBeenCalled()

    await prisma.adminEmailTemplate.update({ where: { id: 240970 }, data: { body: templateRows[3].body } })
    await queueMembershipEmails(delivery, start, now)
    await processAdminEmailQueue(delivery, current, start)
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: user.email, providerTemplateId: 240970 }))
  })

  it('covers a scheduled tier when it starts and honors the existing opt-out', async () => {
    // Older wallet rows without a purchase receipt must not fill the activation scan.
    for (let index = 0; index < 11; index++) {
      await createAccount(`mail-missing-receipt-${index}`, {
        membershipPlan: 'plus', subscriptionStartedAt: at(-10 * min), subscriptionEndsAt: at(30 * day),
      })
    }
    const scheduled = await createAccount('mail-scheduled-tier', { membershipPlan: 'pro69',
      subscriptionStartedAt: at(-31 * day), subscriptionEndsAt: at(-min),
      pendingMembershipPlan: 'plus', pendingSubscriptionEndsAt: at(30 * day) })
    await paidOrder(scheduled.id, at(-day), at(29 * day))
    const optedOut = await createAccount('mail-opted-out', {
      membershipPlan: 'plus', subscriptionStartedAt: at(-32 * day), subscriptionEndsAt: at(-min),
    })
    await prisma.adminEmailPermission.create({ data: {
      userId: optedOut.id, purpose: 'creator_return', email: optedOut.email, suppression: 'unsubscribed',
    } })
    await queueMembershipEmails(delivery, start, now)
    await processAdminEmailQueue(delivery, current, start)
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: scheduled.email, providerTemplateId: 240969, variables: { plan: 'Plus' },
    }))
    expect(await prisma.adminEmailRecipient.findFirst({ where: { userId: optedOut.id } }))
      .toMatchObject({ state: 'skipped', reason: 'unsubscribed' })
  })

  it('reserves the templates for their events and skips already queued manual copies', async () => {
    const user = await createAccount('mail-manual-copy')
    const customTemplate = { ...templateRows[3], values: {
      order_no: 'fixture-order', product_name: 'Plus', refund_amount: '¥29.00', payment_method: '微信支付',
    } }
    const selection = { mode: 'manual' as const, userIds: [user.id] }
    await expect(createEmailPreview('manual-fixture-admin', selection, { customTemplate, delivery }))
      .rejects.toMatchObject({ code: 'ADMIN_EMAIL_TEMPLATE_UNAVAILABLE' })

    const template = await delivery.loadTemplate(undefined, customTemplate)
    const templateHash = adminEmailTemplateHash(template)
    const batch = await prisma.adminEmailBatch.create({ data: {
      adminId: 'manual-fixture-admin', purpose: 'custom_notification', mode: 'mock',
      template, templateHash, previewHash: templateHash, selection, exclusions: {},
      candidateCount: 1, eligibleCount: 1, recipientCount: 1, state: 'confirmed', confirmedAt: now, expiresAt: now,
      recipients: { create: { userId: user.id, email: user.email, nickname: 'fixture', state: 'queued' } },
    } })
    await processAdminEmailQueue(delivery, current, start)
    expect(send).not.toHaveBeenCalled()
    expect(await prisma.adminEmailRecipient.findUnique({ where: { batchId_userId: { batchId: batch.id, userId: user.id } } }))
      .toMatchObject({ state: 'skipped', reason: 'template_changed' })
  })

  it('retains the original rejection reason while keeping the email within the variable limit', async () => {
    const user = await createAccount('mail-long-rejection')
    const bill = await paidOrder(user.id, at(-14 * day), at(16 * day))
    const decisionReason = '"'.repeat(400)
    const refund = await createRefund(bill.payment.id, { status: 'rejected', decisionReason })

    await queueMembershipEmails(delivery, start, now)
    await processAdminEmailQueue(delivery, current, start)

    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: user.email, providerTemplateId: 240971,
      variables: expect.objectContaining({ reason: '&quot;'.repeat(333) + '…' }),
    }))
    expect(await prisma.billingPaymentRefund.findUnique({ where: { id: refund.id } }))
      .toMatchObject({ decisionReason })
  })
})
