import { addBeijingCalendarMonth } from './membership-wallet.js'
import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import {
  adminCreditBatchActionSchema, type AdminCreditBatchAction, type AdminCreditBatchPreview,
  type AdminCreditBatchProgress, type AdminCreditBatchSelection, type PendingAdminCreditBatch,
} from '../../shared/contracts/admin-credit-batch.js'
import { adjustAdminBonusCredits, assertAdminCreditMutationActor, type AssertAdminCreditTarget } from './admin-credit-adjustment.js'
import { adminCreditAccountFilters, adminCreditEffectiveTerm } from './admin-credit-accounts.js'
import { resetAdminUsersCredits, setAdminUsersSuspended } from './admin-credit-model.js'
import { creditMailReason, queueCreditEmail } from './credit-email.js'
import { grantCreditResetCards } from './credit-reset-cards.js'
import { isFormalMembership } from './membership-wallet.js'
import { DataAccessError, prisma } from './prisma.js'

const SNAPSHOT_PAGE = 200
const WORK_PAGE = 20
const PREVIEW_LIFETIME = 15 * 60 * 1000
const WORK_LEASE_MS = 30_000
const snapshotSchema = z.array(z.object({ id: z.string(), balance: z.number().int() }))
const progressSchema = z.object({
  action: adminCreditBatchActionSchema, targetCount: z.number().int().positive(),
  formal: z.boolean(), confirmed: z.boolean(), done: z.boolean(), processed: z.number().int().nonnegative(),
  applied: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(),
  lease: z.object({ token: z.string().uuid(), expiresAt: z.number() }).nullable().optional(),
})
type BatchProgress = z.infer<typeof progressSchema>
type BatchTarget = z.infer<typeof snapshotSchema>[number]

function batchRecordKey(id: string, kind: 'page' | 'operation' | 'result', target: string | number): string {
  return createHash('sha256').update(JSON.stringify(['credits.batch', id, kind, target])).digest('hex')
}

// Existing audit storage supplies an immutable exact-recipient manifest. Each
// page is addressable by key and both the DB snapshot and working set are bounded.
export async function previewAdminCreditBatch(adminId: string, selection: AdminCreditBatchSelection, action: AdminCreditBatchAction, ip: string | null): Promise<AdminCreditBatchPreview> {
  const id = randomUUID()
  return prisma.$transaction(async tx => {
    const now = new Date()
    const setting = await tx.creditSystemSetting.findUnique({ where: { id: 'global' }, select: { formalMembershipAt: true } })
    const formal = isFormalMembership(setting?.formalMembershipAt, now)
    if (!formal && action.kind === 'reset' && action.mode === 'restart') throw new DataAccessError(409, 'CREDIT_RESTART_UNAVAILABLE', '当前额度按每日规则重置。')
    if (action.kind === 'grant' && action.expiresAt && Date.parse(action.expiresAt) <= now.getTime()) throw new DataAccessError(400, 'CREDIT_CARD_EXPIRY_INVALID', '到期时间须晚于现在。')
    const { activePlan } = adminCreditEffectiveTerm(now)
    const filters = selection.kind === 'filtered' ? adminCreditAccountFilters(selection.search, selection.plan, selection, now) : []
    if (selection.kind === 'filtered' && selection.excludedUserIds.length) {
      filters.push(Prisma.sql`id NOT IN (${Prisma.join([...new Set(selection.excludedUserIds)])})`)
    }
    if (selection.kind === 'users') filters.push(Prisma.sql`id IN (${Prisma.join([...new Set(selection.userIds)])})`)
    let after = ''
    let targetCount = 0
    for (let page = 0; ; page++) {
      const targets = await tx.$queryRaw<BatchTarget[]>(Prisma.sql`
        SELECT id, balance FROM (
          SELECT u.id, COALESCE(a.bonus_balance_milli, 0) AS balance, (${activePlan}) AS membership_plan,
            u.nickname, u.email, u.phone, u.created_at, u.last_active_at
          FROM users u LEFT JOIN credit_accounts a ON a.user_id = u.id
          WHERE u.id > ${after}
        ) matching
        ${filters.length ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}` : Prisma.empty}
        ORDER BY id LIMIT ${SNAPSHOT_PAGE}`)
      if (targets.length === 0) break
      await tx.adminAuditLog.create({ data: {
        id: batchRecordKey(id, 'page', page), adminId, action: 'credits.batch_targets', targetType: 'creditBatch',
        targetId: id, detail: { targets },
      } })
      targetCount += targets.length
      after = targets[targets.length - 1].id
      if (targets.length < SNAPSHOT_PAGE) break
    }
    if (!targetCount) throw new DataAccessError(409, 'CREDIT_BATCH_EMPTY', '没有符合条件的用户，请重新选择。')
    const detail: BatchProgress = { action, targetCount, formal, confirmed: false, done: false, processed: 0, applied: 0, skipped: 0 }
    await tx.adminAuditLog.create({ data: { id, adminId, action: 'credits.batch', targetType: 'creditBatch', detail, ip } })
    return { id, targetCount }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 })
}

function present(id: string, progress: BatchProgress): AdminCreditBatchProgress {
  const { targetCount, processed, applied, skipped } = progress
  return { id, targetCount, processed, applied, skipped, done: processed === targetCount }
}

function validateActorBatch(row: { adminId: string; action: string } | null, adminId: string) {
  if (!row || row.adminId !== adminId || row.action !== 'credits.batch') {
    throw new DataAccessError(404, 'CREDIT_BATCH_NOT_FOUND', '找不到该批量操作。')
  }
}

export async function listPendingAdminCreditBatches(adminId: string): Promise<PendingAdminCreditBatch[]> {
  const pending = await prisma.adminAuditLog.findMany({
    where: { adminId, action: 'credits.batch', AND: [
      { detail: { path: ['confirmed'], equals: true } },
      { detail: { path: ['done'], equals: false } },
    ] },
    orderBy: { createdAt: 'desc' }, take: 20,
  })
  return pending.map(row => {
    const progress = progressSchema.parse(row.detail)
    return { ...present(row.id, progress), action: progress.action }
  })
}

export async function confirmAdminCreditBatch(adminId: string, id: string) {
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM admin_audit_logs WHERE id = ${id} FOR UPDATE`
    const row = await tx.adminAuditLog.findUnique({ where: { id } })
    validateActorBatch(row, adminId)
    const progress = progressSchema.parse(row?.detail)
    if (progress.confirmed) return
    const now = Date.now()
    if (!row || now - row.createdAt.getTime() > PREVIEW_LIFETIME) throw new DataAccessError(409, 'CREDIT_BATCH_EXPIRED', '确认已过期，请重新预览。')
    // Resolve once under the confirmation lock. Every page and retry uses this deadline.
    if (progress.action.kind === 'grant' && progress.action.validity !== undefined) {
      const { validity, ...grant } = progress.action
      const end = validity === 'month' ? addBeijingCalendarMonth(new Date(now)) : new Date(now + validity * 86_400_000)
      progress.action = { ...grant, expiresAt: end.toISOString() }
    }
    if (progress.action.kind === 'grant' && Date.parse(progress.action.expiresAt!) <= now) {
      throw new DataAccessError(400, 'CREDIT_CARD_EXPIRY_INVALID', '到期时间须晚于现在。')
    }
    await tx.adminAuditLog.update({ where: { id }, data: { detail: { ...progress, confirmed: true } } })
  })
}

async function grantCards(adminId: string, userId: string, grantKey: string, action: Extract<AdminCreditBatchAction, { kind: 'grant' }>, ip: string | null,
  assertTarget: AssertAdminCreditTarget) {
  try {
    await prisma.$transaction(async tx => {
      await assertAdminCreditMutationActor(tx, adminId)
      await assertTarget(tx)
      if (await tx.adminAuditLog.findUnique({ where: { id: grantKey } })) return
      const result = await grantCreditResetCards(tx, userId, {
        quantity: action.quantity, expiresAt: new Date(action.expiresAt!), grantKey, grantedByAdminId: adminId,
      })
      const until = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'long', timeStyle: 'short' })
        .format(new Date(result.expiresAt))
      await tx.userNotification.create({ data: { userId, title: `你收到了 ${result.grantedCount} 张额度重置卡`,
        body: `想继续创作时，可以在「用量明细」里恢复套餐额度。请在 ${until}前使用。` } })
      await tx.adminAuditLog.create({ data: { id: grantKey, adminId, action: 'credits.grant_reset_cards',
        targetType: 'user', targetId: userId, detail: { ...result, reason: action.reason ?? null }, ip } })
      await queueCreditEmail(tx, userId, grantKey, { kind: 'grant', values: {
        count: String(result.grantedCount), reason: creditMailReason('grant', action.notifyReason ? action.reason : undefined),
      } })
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
      && await prisma.adminAuditLog.findUnique({ where: { id: grantKey } })) return
    throw error
  }
}

const skippedCodes = new Set([
  'NOT_FOUND', 'CREDIT_BALANCE_CONFLICT', 'CREDIT_BALANCE_OUT_OF_RANGE', 'CREDIT_BALANCE_RESERVED',
  'RESET_CARD_EXPIRY_INVALID', 'CREDIT_RESTART_UNAVAILABLE',
])

async function applyTarget(adminId: string, batchId: string, target: BatchTarget, progress: BatchProgress, ip: string | null,
  assertTarget: AssertAdminCreditTarget): Promise<boolean> {
  const { action } = progress
  if (!await prisma.user.findUnique({ where: { id: target.id }, select: { id: true } })) return false
  const key = batchRecordKey(batchId, 'operation', target.id)
  try {
    if (action.kind === 'adjust') {
      // UUID is the existing bonus-adjustment idempotency contract.
      const requestKey = `${key.slice(0, 8)}-${key.slice(8, 12)}-4${key.slice(13, 16)}-8${key.slice(17, 20)}-${key.slice(20, 32)}`
      await adjustAdminBonusCredits(adminId, target.id, {
        mode: action.mode, amountMilli: action.amountMilli, reason: action.reason, notifyReason: action.notifyReason,
        expectedBonusBalanceMilli: target.balance, requestKey,
      }, ip, assertTarget)
    } else if (action.kind === 'grant') {
      await grantCards(adminId, target.id, key, action, ip, assertTarget)
    } else if (action.kind === 'pause') {
      await setAdminUsersSuspended([target.id], action.paused, { id: key, adminId, assertTarget })
    } else {
      const result = await resetAdminUsersCredits([target.id], adminId, key, action.mode, { formal: progress.formal, assertTarget }, action.notifyReason ? action.reason : undefined)
      return result.users === 1
    }
    return true
  } catch (error) {
    if (error instanceof DataAccessError && skippedCodes.has(error.code)) return false
    throw error
  }
}

async function claimAdminCreditBatchPage(adminId: string, id: string) {
  return prisma.$transaction(async tx => {
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
      SELECT clock_timestamp() AS now FROM admin_audit_logs WHERE id = ${id} FOR UPDATE`
    const row = await tx.adminAuditLog.findUnique({ where: { id } })
    validateActorBatch(row, adminId)
    const progress = progressSchema.parse(row?.detail)
    if (!progress.confirmed) throw new DataAccessError(409, 'CREDIT_BATCH_UNCONFIRMED', '请先完成确认。')
    if (progress.done || (progress.lease && progress.lease.expiresAt > clock.now.getTime())) return { progress }
    const token = randomUUID()
    const lease = { token, expiresAt: clock.now.getTime() + WORK_LEASE_MS }
    await tx.adminAuditLog.update({ where: { id }, data: { detail: { ...progress, lease } } })
    return { progress, token, ip: row?.ip ?? null }
  })
}

async function assertBatchLease(tx: Prisma.TransactionClient, id: string, token: string, write = false) {
  const lock = write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`
  const [row] = await tx.$queryRaw<Array<{ detail: Prisma.JsonValue; now: Date }>>(Prisma.sql`
    SELECT detail, clock_timestamp() AS now FROM admin_audit_logs WHERE id = ${id} ${lock}`)
  const progress = progressSchema.parse(row?.detail)
  if (progress.lease?.token !== token || progress.lease.expiresAt <= row.now.getTime()) {
    throw new DataAccessError(409, 'CREDIT_BATCH_LEASE_CHANGED', '批量操作已由另一个处理请求接手，请继续原操作。')
  }
  return progress
}

// The active claim is checked inside each recipient's effect transaction. The
// immutable result separately captures skips, so a resumed page cannot revisit
// a recipient whose operation already had a known outcome.
export async function stepAdminCreditBatch(adminId: string, id: string): Promise<AdminCreditBatchProgress> {
  const { progress, token, ip } = await claimAdminCreditBatchPage(adminId, id)
  if (!token) return present(id, progress)
  const assertTarget: AssertAdminCreditTarget = async tx => { await assertBatchLease(tx, id, token) }
  try {
    const page = Math.floor(progress.processed / SNAPSHOT_PAGE)
    const from = progress.processed % SNAPSHOT_PAGE
    const snapshot = await prisma.adminAuditLog.findUnique({ where: { id: batchRecordKey(id, 'page', page) } })
    const targets = snapshotSchema.parse((snapshot?.detail as Prisma.JsonObject | undefined)?.targets).slice(from, from + WORK_PAGE)
    if (!targets.length) throw new Error('Confirmed Credits batch target snapshot is missing')
    let applied = 0
    for (const target of targets) {
      const receiptId = batchRecordKey(id, 'result', target.id)
      const receipt = await prisma.adminAuditLog.findUnique({ where: { id: receiptId } })
      if (receipt) {
        applied += Number(z.object({ applied: z.boolean() }).parse(receipt.detail).applied)
        continue
      }
      const changed = await applyTarget(adminId, id, target, progress, ip, assertTarget)
      await prisma.$transaction(async tx => {
        await assertTarget(tx)
        await tx.adminAuditLog.create({ data: {
          id: receiptId, adminId, action: 'credits.batch_result', targetType: 'creditBatch', targetId: id,
          detail: { userId: target.id, applied: changed },
        } })
      })
      applied += Number(changed)
    }
    const next = { ...progress, lease: null, processed: progress.processed + targets.length,
      done: progress.processed + targets.length === progress.targetCount,
      applied: progress.applied + applied, skipped: progress.skipped + targets.length - applied,
    }
    await prisma.$transaction(async tx => {
      await assertBatchLease(tx, id, token, true)
      await tx.adminAuditLog.update({ where: { id }, data: { detail: next } })
    })
    return present(id, next)
  } catch (error) {
    // Do not overwrite a takeover. If cleanup also fails, the lease expires.
    await prisma.adminAuditLog.updateMany({
      where: { id, detail: { path: ['lease', 'token'], equals: token } },
      data: { detail: { ...progress, lease: null } },
    }).catch(() => undefined)
    throw error
  }
}
