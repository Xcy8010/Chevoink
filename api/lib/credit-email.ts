import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { parseHTML } from 'linkedom'
import { z } from 'zod'
import { env } from '../config/env.js'
import { ADMIN_CUSTOM_EMAIL_PURPOSE, type AdminEmailMode } from '../../shared/contracts/admin-email.js'
import { adminCreditEmailReasons, creditMailTemplates } from '../../shared/contracts/credit-email.js'
import type { PlanId } from '../../shared/membership.js'
import { candidateSuppressions, emailCandidateSelect, excludeCandidate, normalizedEmail } from './admin-email-audience.js'
import type { AdminEmailDelivery } from './admin-email-provider.js'
import { adminEmailTemplateHash, customEmailTemplate, type AdminEmailTemplateSnapshot } from './admin-email-template.js'
import { membershipLabel } from './membership-wallet.js'
import { DataAccessError, prisma } from './prisma.js'

export const creditEmailActor = 'system:credit-email'
type CreditNotice = {
  [Kind in keyof typeof creditMailTemplates]: {
    kind: Kind
    values: Record<(typeof creditMailTemplates)[Kind]['fields'][number], string>
  }
}[keyof typeof creditMailTemplates]

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const resetTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'long', timeStyle: 'short',
})
const creditAmount = (milli: number) => (milli / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 3 })

export function creditEmailStart() {
  const value = process.env.CREDIT_EMAIL_START_AT
  return value && z.iso.datetime({ offset: true }).safeParse(value).success ? new Date(value) : null
}

function creditEmailMode(): AdminEmailMode | null {
  return env.adminEmailMockEnabled ? 'mock' : env.adminEmailTencentEnabled ? 'tencent' : null
}

export function creditMailReason(kind: keyof typeof adminCreditEmailReasons, reason?: string) {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  return (reason || adminCreditEmailReasons[kind]).replace(/[&<>"']/g, char => entities[char])
}

export function creditResetNotice(plan: PlanId, mode: 'regular' | 'limited' | 'restart', endsAt?: Date, reason?: string): CreditNotice {
  return { kind: 'reset', values: {
    plan: membershipLabel(plan),
    reset_mode: { regular: '普通重置', limited: '限量重置', restart: '重启周期' }[mode],
    cycle_description: mode === 'limited' ? '下次实际使用套餐额度时开始新的七天周期。'
      : endsAt ? (mode === 'restart' ? '新周期重置时间：' : '原重置时间：') + resetTime.format(endsAt) + '（北京时间）。'
        : '原重置规则保持不变。',
    reason: creditMailReason('reset', reason),
  } }
}

export async function queueBonusCreditEmail(tx: Prisma.TransactionClient, userId: string, reference: string, delta: number, balance: number, reason?: string) {
  await queueCreditEmail(tx, userId, reference, { kind: 'bonus', values: {
    adjustment_amount: (delta > 0 ? '+' : '') + creditAmount(delta),
    bonus_balance: creditAmount(balance),
    reason: creditMailReason('bonus', reason),
  } })
}

export async function queueCreditEmail(tx: Prisma.TransactionClient, userId: string, reference: string, notice: CreditNotice, now = new Date()) {
  const start = creditEmailStart()
  const mode = creditEmailMode()
  if (!mode || !start || now < start) return
  const user = await tx.user.findUnique({ where: { id: userId }, select: emailCandidateSelect })
  if (!user || excludeCandidate(user, new Map())) return
  const email = normalizedEmail(user.email)!
  const blocked = excludeCandidate(user, await candidateSuppressions(tx, [user]))
  const key = sha256([creditEmailActor, notice.kind, userId, reference].join('\x1f')).slice(0, 32)
  const batchId = [key.slice(0, 8), key.slice(8, 12), key.slice(12, 16), key.slice(16, 20), key.slice(20)].join('-')
  const definition = creditMailTemplates[notice.kind]
  const custom = { id: definition.id, name: definition.subject, subject: definition.subject, values: notice.values,
    body: definition.fields.map(field => '{{' + field + '}}').join(' ') }
  const mockSnapshot = customEmailTemplate(custom)
  const snapshot = mode === 'mock' ? mockSnapshot : { ...mockSnapshot, from: env.adminEmailTencentFrom, replyTo: env.adminEmailTencentReplyTo }
  const templateHash = adminEmailTemplateHash(snapshot)
  const inserted = await tx.adminEmailBatch.createMany({ skipDuplicates: true, data: [{
    id: batchId, adminId: creditEmailActor, mode, purpose: ADMIN_CUSTOM_EMAIL_PURPOSE,
    template: snapshot, templateHash, previewHash: templateHash,
    selection: { mode: 'manual', userIds: [userId] }, exclusions: blocked ? { [blocked]: 1 } : {},
    candidateCount: 1, eligibleCount: blocked ? 0 : 1, recipientCount: blocked ? 0 : 1,
    state: 'confirmed', confirmedAt: now, expiresAt: now,
  }] })
  if (inserted.count) await tx.adminEmailRecipient.create({ data: {
    batchId, userId, email, nickname: user.nickname, state: blocked ? 'skipped' : 'queued', reason: blocked,
  } })
}

export async function loadCreditEmailTemplate(delivery: AdminEmailDelivery, snapshot: AdminEmailTemplateSnapshot) {
  const custom = snapshot.customTemplate
  const definition = Object.values(creditMailTemplates).find(template => template.id === snapshot.providerTemplateId)
  const changed = () => new DataAccessError(409, 'ADMIN_EMAIL_TEMPLATE_UNAVAILABLE', '额度通知的 SES 模板与已确认内容不一致。')
  if (!custom || !definition || definition.id !== custom.id || definition.subject !== custom.subject
    || Object.keys(custom.values).length !== definition.fields.length
    || !definition.fields.every(field => custom.values[field])) throw changed()
  if (delivery.mode === 'mock' && !delivery.inspectCustomTemplate) return delivery.loadTemplate(undefined, custom)
  if (!delivery.inspectCustomTemplate) throw new DataAccessError(503, 'ADMIN_EMAIL_TEMPLATE_UNAVAILABLE', '无法读取额度通知模板。')
  const remote = await delivery.inspectCustomTemplate(definition.id)
  const document = parseHTML(remote.body).document
  const body = document.querySelector('body')
  const links = Array.from(document.querySelectorAll('a[href]'), link => ({
    label: (link.textContent ?? '').trim(), href: link.getAttribute('href'),
  }))
  const visible = (body?.textContent ?? remote.body).replace(/\s+/g, '')
  const copyHash = sha256(JSON.stringify([visible, links]))
  const alternative = remote.alternativeText?.replace(/\s+/g, '')
  if (copyHash !== definition.copyHash || remote.from !== snapshot.from
    || (alternative && alternative !== visible && alternative !== definition.preview.replace(/\s+/g, ''))
    || remote.variables.length !== definition.fields.length || !definition.fields.every(field => remote.variables.includes(field))) throw changed()
  return { ...snapshot, body: remote.body, customTemplate: { ...custom, body: remote.body } }
}

export async function queueCompletedCreditCycles(start: Date, now = new Date()) {
  if (!creditEmailMode() || now < start) return
  // Natural expiry makes the allowance available at the deadline. Reservations
  // without a confirmed start and windows closed by manual resets do not expire.
  await prisma.$transaction(async tx => {
    const cycles = await tx.$queryRaw<Array<{ userId: string; plan: PlanId; endsAt: Date }>>`
      WITH expired AS (
        SELECT DISTINCT w.user_id, w.plan, w.ends_at
        FROM membership_windows w
        JOIN credit_accounts a ON a.user_id = w.user_id
        JOIN users u ON u.id = w.user_id
        JOIN credit_system_settings s ON s.id = 'global'
        LEFT JOIN LATERAL (
          -- Use the entitlement before the first change after this deadline.
          -- A later purchase, refund or admin adjustment cannot rewrite it.
          SELECT changes.entitlement
          FROM (
            SELECT p.paid_at AS at, p.entitlement_before AS entitlement
            FROM billing_payments p WHERE p.user_id = w.user_id AND p.paid_at > w.ends_at AND p.entitlement_before IS NOT NULL
            UNION ALL
            SELECT r.completed_at, p.entitlement_after
            FROM billing_payment_refunds r JOIN billing_payments p ON p.id = r.payment_id
            WHERE p.user_id = w.user_id AND r.status = 'succeeded' AND r.completed_at > w.ends_at AND p.entitlement_after IS NOT NULL
            UNION ALL
            SELECT l.created_at, l.detail->'before'
            FROM admin_audit_logs l
            WHERE l.target_type = 'user' AND l.target_id = w.user_id AND l.action = 'credits.change_membership_plan'
              AND l.created_at > w.ends_at AND jsonb_typeof(l.detail->'before') = 'object'
          ) changes ORDER BY changes.at LIMIT 1
        ) later ON TRUE
        CROSS JOIN LATERAL (
          SELECT COALESCE(later.entitlement, jsonb_build_object(
            'membershipPlan', a.membership_plan, 'subscriptionStartedAt', a.subscription_started_at,
            'subscriptionEndsAt', a.subscription_ends_at, 'pendingMembershipPlan', a.pending_membership_plan,
            'pendingSubscriptionEndsAt', a.pending_subscription_ends_at
          )) AS value
        ) term
        WHERE w.ends_at BETWEEN ${start} AND ${now} AND w.ends_at >= s.formal_membership_at
          AND w.cycle_started_at < w.ends_at AND (w.closed_at IS NULL OR w.closed_at >= w.ends_at)
          AND u.email_verified_at IS NOT NULL AND u.banned_at IS NULL
          AND trim(u.email) ~ '^[^[:space:]<>@,]+@[^[:space:]<>@,]+[.][^[:space:]<>@,]+$'
          AND (w.plan <> 'free' OR NOT a.free_daily_withheld)
          AND w.plan::text = CASE
            WHEN (term.value->>'subscriptionEndsAt')::timestamp > w.ends_at
              AND COALESCE((term.value->>'subscriptionStartedAt')::timestamp <= w.ends_at, true)
              THEN term.value->>'membershipPlan'
            WHEN (term.value->>'subscriptionEndsAt')::timestamp <= w.ends_at
              AND (term.value->>'pendingSubscriptionEndsAt')::timestamp > w.ends_at
              AND term.value->>'pendingMembershipPlan' IS NOT NULL
              THEN term.value->>'pendingMembershipPlan'
            ELSE 'free' END
      )
      SELECT e.user_id AS "userId", e.plan, e.ends_at AS "endsAt" FROM expired e
      WHERE NOT EXISTS (
        SELECT 1 FROM admin_email_batches b WHERE b.id =
          left(encode(sha256(convert_to(concat_ws(chr(31), ${creditEmailActor}, 'reset', e.user_id,
            'cycle:' || e.plan::text || ':' || (extract(epoch FROM e.ends_at) * 1000)::bigint), 'UTF8')), 'hex'), 32)::uuid
      )
      ORDER BY e.ends_at, e.user_id, e.plan LIMIT 20`
    for (const cycle of cycles) {
      await queueCreditEmail(tx, cycle.userId, 'cycle:' + cycle.plan + ':' + cycle.endsAt.getTime(), {
        kind: 'reset', values: {
          plan: membershipLabel(cycle.plan), reset_mode: '周期自动重置',
          cycle_description: '上一额度周期已于 ' + resetTime.format(cycle.endsAt) + '（北京时间）结束。',
          reason: '原额度周期已到期。',
        },
      }, now)
    }
  })
}
