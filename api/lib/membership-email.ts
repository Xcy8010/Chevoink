import { Prisma } from '@prisma/client'
import { parseHTML } from 'linkedom'
import { ADMIN_CUSTOM_EMAIL_PURPOSE, adminCustomEmailTemplateSchema } from '../../shared/contracts/admin-email.js'
import { emailVariables } from '../../shared/contracts/email-library.js'
import { membershipMailTemplates } from '../../shared/contracts/membership-email.js'
import { candidateSuppressions, emailCandidateSelect, excludeCandidate, normalizedEmail } from './admin-email-audience.js'
import type { AdminEmailDelivery } from './admin-email-provider.js'
import { adminEmailTemplateHash } from './admin-email-template.js'
import { currentMembershipEmailValues, membershipEmailActor, membershipEmailBatchId, membershipEmailEvent,
  refundSubmittedCopy, type MembershipEmailEvent } from './membership-email-events.js'
import { DataAccessError, prisma } from './prisma.js'

type LibraryTemplate = { id: number; name: string; subject: string; body: string }
const templateIds = Object.values(membershipMailTemplates).map(template => template.id)

function hasSubmittedCopy(body: string, alternativeText?: string) {
  const document = parseHTML(body).document
  const plain = document.querySelector('body')?.textContent ?? body
  return plain.replace(/\s+/g, '').includes(refundSubmittedCopy)
    && !/24小时内.{0,22}发起/.test((plain + (alternativeText ?? '')).replace(/\s+/g, ''))
}

async function discoverEvents(mode: string, enabledKinds: string[], now: Date, start: Date) {
  // Use the same event key as the delivery receipt so already handled rows cannot crowd out the next batch.
  return prisma.$queryRaw<MembershipEmailEvent[]>`
    WITH terms AS (
      SELECT a.user_id, a.subscription_ends_at <= ${now} AND a.pending_subscription_ends_at IS NOT NULL AS pending_active,
        CASE WHEN a.subscription_ends_at <= ${now} AND a.pending_subscription_ends_at IS NOT NULL
          THEN a.pending_membership_plan ELSE a.membership_plan END AS active_plan,
        CASE WHEN a.subscription_ends_at <= ${now} AND a.pending_subscription_ends_at IS NOT NULL
          THEN a.subscription_ends_at ELSE a.subscription_started_at END AS starts_at,
        CASE WHEN a.pending_membership_plan IS NOT NULL AND a.pending_subscription_ends_at IS NOT NULL
          THEN a.pending_membership_plan ELSE a.membership_plan END AS final_plan,
        CASE WHEN a.pending_membership_plan IS NOT NULL
          THEN COALESCE(a.pending_subscription_ends_at, a.subscription_ends_at) ELSE a.subscription_ends_at END AS ends_at
      FROM credit_accounts a
      WHERE a.subscription_ends_at IS NOT NULL
    ), events AS (
      SELECT 'activated' AS kind, user_id, active_plan::text || '|' || (extract(epoch FROM starts_at) * 1000)::bigint AS reference,
        starts_at AS at FROM terms t WHERE active_plan <> 'free' AND ends_at > ${now}
        AND EXISTS (
          SELECT 1 FROM billing_payments p JOIN membership_orders o ON o.id = p.order_id
          WHERE p.user_id = t.user_id AND p.status = 'paid' AND o.status = 'paid'
            AND o.product_id::text = t.active_plan::text
            AND (p.term_started_at = t.starts_at OR (t.pending_active AND p.term_started_at < t.starts_at))
        )
      UNION ALL
      SELECT 'expiring', user_id, final_plan::text || '|' || (extract(epoch FROM ends_at) * 1000)::bigint,
        ends_at - interval '72 hours' FROM terms WHERE final_plan <> 'free'
      UNION ALL
      SELECT 'expired', user_id, final_plan::text || '|' || (extract(epoch FROM ends_at) * 1000)::bigint,
        ends_at FROM terms t WHERE final_plan <> 'free'
        AND NOT EXISTS (
          SELECT 1 FROM billing_payment_refunds r JOIN billing_payments p ON p.id = r.payment_id
          WHERE r.status = 'succeeded' AND r.completed_at > t.ends_at AND p.user_id = t.user_id
            AND p.term_started_at IS NOT NULL AND p.term_ends_at > t.ends_at
        )
      UNION ALL
      SELECT 'refund_submitted', p.user_id, r.id, r.observed_at
      FROM billing_payment_refunds r JOIN billing_payments p ON p.id = r.payment_id
      JOIN membership_orders o ON o.id = p.order_id AND o.user_id = p.user_id AND o.status = 'paid'
      WHERE p.channel = 'wechat' AND o.product_id NOT IN ('wechat_test', 'wechat_jsapi_test')
        AND r.decision_at >= ${start} AND r.provider_refund_id IS NOT NULL AND r.refund_no IS NOT NULL
        AND r.refund_fen BETWEEN 1 AND p.amount_fen AND
        ((r.status = 'processing' AND r.provider_status = 'PROCESSING') OR
         (r.status = 'succeeded' AND r.provider_status = 'SUCCESS'))
      UNION ALL
      SELECT 'refund_rejected', p.user_id, r.id, r.decision_at
      FROM billing_payment_refunds r JOIN billing_payments p ON p.id = r.payment_id
      JOIN membership_orders o ON o.id = p.order_id AND o.user_id = p.user_id AND o.status = 'paid'
      WHERE p.channel = 'wechat' AND p.status = 'paid' AND o.product_id NOT IN ('wechat_test', 'wechat_jsapi_test')
        AND r.status = 'rejected' AND length(trim(r.decision_reason)) > 0
    ), ready AS (
      SELECT e.kind, e.user_id, e.reference, e.at,
        row_number() OVER (PARTITION BY e.kind ORDER BY e.at, e.user_id, e.reference) AS position
      FROM events e
      JOIN users u ON u.id = e.user_id
      WHERE e.kind IN (${Prisma.join(enabledKinds)}) AND e.at >= ${start} AND e.at <= ${now}
        AND (e.kind <> 'expiring' OR e.at > ${now}::timestamp - interval '1 hour')
        AND u.email_verified_at IS NOT NULL AND u.email IS NOT NULL AND u.banned_at IS NULL
        AND EXISTS (SELECT 1 FROM credit_system_settings WHERE id = 'global' AND formal_membership_at <= ${now})
        AND NOT EXISTS (
          SELECT 1 FROM admin_email_batches b WHERE b.id =
            left(encode(sha256(convert_to(concat_ws(chr(31), ${mode}, e.kind, e.user_id, e.reference), 'UTF8')), 'hex'), 32)::uuid
        )
    )
    SELECT kind, user_id AS "userId", reference FROM ready WHERE position <= 10 ORDER BY at, user_id, reference
  `
}

export async function queueMembershipEmails(delivery: AdminEmailDelivery, start: Date, now = new Date()) {
  if (now < start || (delivery.mode === 'tencent' && !delivery.tencentPurposes?.includes(ADMIN_CUSTOM_EMAIL_PURPOSE))) return
  const library = await prisma.adminEmailTemplate.findMany({ where: { id: { in: templateIds }, eventKey: null },
    select: { id: true, name: true, subject: true, body: true } })
  const byId = new Map<number, LibraryTemplate>(library.map(item => [item.id, item]))
  const ready = Object.entries(membershipMailTemplates).filter(([kind, definition]) => {
    const template = byId.get(definition.id)
    if (!template || (kind === 'refund_submitted' && !hasSubmittedCopy(template.body))) return false
    const keys = emailVariables(template.subject + '\n' + template.body)
    return keys.length === definition.fields.length && definition.fields.every(field => keys.includes(field))
  }).map(([kind]) => kind)
  if (!ready.length) return

  const raw = await discoverEvents(delivery.mode, ready, now, start)
  for (const value of raw) {
    const event = membershipEmailEvent.parse(value)
    const template = byId.get(membershipMailTemplates[event.kind].id)!
    const values = await prisma.$transaction(tx => currentMembershipEmailValues(tx, event, now, start))
    if (!values) continue
    const custom = adminCustomEmailTemplateSchema.parse({ ...template, values })
    let snapshot
    try {
      snapshot = await delivery.loadTemplate(undefined, custom)
    } catch (error) {
      if (error instanceof DataAccessError && error.status === 409 && error.code === 'ADMIN_EMAIL_TEMPLATE_UNAVAILABLE') continue
      throw error
    }
    if (event.kind === 'refund_submitted' && !hasSubmittedCopy(snapshot.body, snapshot.alternativeText)) continue
    const batchId = membershipEmailBatchId(delivery.mode, event)
    const templateHash = adminEmailTemplateHash(snapshot)
    await prisma.$transaction(async tx => {
      const user = await tx.user.findUnique({ where: { id: event.userId }, select: emailCandidateSelect })
      if (!user) return
      const email = normalizedEmail(user.email)
      if (!email) return
      const permissions = await candidateSuppressions(tx, [user])
      const blocked = excludeCandidate(user, permissions) ??
        (delivery.allowedRecipients && !delivery.allowedRecipients.has(email) ? 'outside_send_scope' : null)
      const inserted = await tx.adminEmailBatch.createMany({ skipDuplicates: true, data: [{
        id: batchId, adminId: membershipEmailActor, mode: delivery.mode, purpose: ADMIN_CUSTOM_EMAIL_PURPOSE,
        template: { ...snapshot, membershipEvent: event }, templateHash, previewHash: templateHash,
        selection: { mode: 'manual', userIds: [event.userId] }, exclusions: blocked ? { [blocked]: 1 } : {},
        candidateCount: 1, eligibleCount: blocked ? 0 : 1, recipientCount: blocked ? 0 : 1,
        state: 'confirmed', confirmedAt: now, expiresAt: now,
      }] })
      if (inserted.count) await tx.adminEmailRecipient.create({ data: {
        batchId, userId: event.userId, email, nickname: user.nickname,
        state: blocked ? 'skipped' : 'queued', reason: blocked,
      } })
    })
  }
}
