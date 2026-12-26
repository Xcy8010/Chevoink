import type { AdminUserTimeFilters } from '../../shared/contracts/admin-user-time-filters.js'
import type { PlanId } from '../../shared/membership.js'
import { activePlan, isFormalMembership, resetMembershipWindow, restartMembershipWindow, type MembershipResetMode } from './membership-wallet.js'
import { notifyCreditResetCommitted } from './live-configuration.js'
import { AGENT_CONTEXT_WINDOW_TOKENS } from '../../shared/agent-context-window.js'
import { modelPublicCopy } from '../../shared/model-public-copy.js'
import { assertImageActivityConfiguration } from './billing/image-price.js'
import { assertAppReleaseModelCapabilities } from './app-release-model-capabilities.js'
import { isEffectiveTester, effectiveTesterIds } from './tester-entitlement.js'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { creditResetNotice, queueCreditEmail } from './credit-email.js'

import { Prisma, type AiModelConfig } from '@prisma/client'
import { z } from 'zod'
import { readModelPlanScope } from '../../shared/model-plan-scope.js'
import { readModelActivities, modelActivitiesSchema, type ModelActivities } from '../../shared/model-activity.js'
import { publicModelPrice, publicImagePrice } from './billing/public-model-price.js'
import { baseModelMultiplier, effectiveModelMultiplier, readModelPromotion, modelPromotionSchema } from '../../shared/model-promotion.js'

import type { AdminCreditsManagementPayload, AdminModelManagementPayload } from '../../shared/contracts/index.js'
import type { ImageQualityConfig } from '../../shared/contracts/image-model.js'
import type { ModelReasoningEffort } from '../../shared/contracts/index.js'
import { isBuiltInModelTier, isServerModelTier } from '../../shared/contracts/index.js'
import { creditTransaction, lockCreditPolicy } from './credit-policy.js'
import { buildNewCreditAccountData, ensureCreditAccount, getCreditWindow, parseModelCapabilities } from './credits.js'
import { getActiveRun, getActiveRunUserIds, stopAgentRun, stopActiveRunsByUser, stopAllActiveRuns } from './agent/active-runs.js'
import { env } from '../config/env.js'
import { DataAccessError, prisma } from './prisma.js'
import { getPagedAdminCreditAccounts } from './admin-credit-accounts.js'
import { assertAdminCreditMutationActor, type AssertAdminCreditTarget } from './admin-credit-adjustment.js'
import { adminModelKind, captureAdminModelVersion } from './model-lifecycle.js'
import { adminModelChangeDetail } from './admin-model-audit.js'
import type { AdminModelKind } from '../../shared/contracts/admin-model-lifecycle.js'
import { encryptSecret } from './secret-box.js'
import { getActiveTokenPrices, syncCatalogRate } from './billing/rate-cards.js'
import { presentLedgerPrice } from './billing/ledger-presentation.js'
import { presentModelRoutes, saveModelRoutes } from './model-route-pool.js'
import type { ModelRouteInput } from '../../shared/contracts/model-routes.js'
import type { WeightedRoutesInput } from '../../shared/contracts/model-weighted-routes.js'
import { presentWeightedRoutes, saveWeightedRoutes } from './model-weighted-config.js'
import { ToolModelConfigurationError, clearToolModelRuntimeCache } from './tool-model-config.js'
import { webToolEndpoint, resolveWebToolProtocol } from './web-tool-provider.js'
import { WEB_TOOL_BASE_MILLI, webToolChargeMilli } from '../../shared/web-tool-pricing.js'

const MILLI = 1000

async function stopCreditRuns(userIds?: string[], capturedIds?: string[], exemptTesters = false): Promise<number> {
  let runs = await prisma.agentRun.findMany({ where: { engine: 'loop', status: { in: ['queued', 'running', 'awaiting_approval'] },
    ...(capturedIds ? { id: { in: capturedIds } } : {}),
    ...(userIds ? { userId: { in: userIds } } : {}) }, select: { id: true, userId: true } })
  if (exemptTesters) { const exempt = await effectiveTesterIds(prisma); runs = runs.filter(run => !exempt.has(run.userId)) }
  const localIds = new Set(runs.filter(run => getActiveRun(run.id)).map(run => run.id))
  const stopLoopRun = runs.length ? (await import('./agent/run-service.js')).stopLoopRun : undefined
  let stoppedRemote = 0
  let stoppedLocal = 0
  try {
    for (const run of runs) {
      if (exemptTesters && await isEffectiveTester(prisma, run.userId)) continue
      try {
        const result = await stopLoopRun!(run.userId, run.id)
        if (result.stopped && !localIds.has(run.id)) stoppedRemote++
      } catch (error) {
        // A task can finish between the snapshot and its stop transaction.
        // Database/ownership failures must not be reported as a successful stop.
        if (!(error instanceof DataAccessError) || error.code !== 'RUN_NOT_ACTIVE') throw error
      }
    }
  } finally {
    // Preserve the existing local abort behavior, including non-loop engines.
    if (exemptTesters && capturedIds) {
      for (const run of runs) if (!await isEffectiveTester(prisma, run.userId)) stoppedLocal += Number(stopAgentRun(run.id))
    }
    else if (exemptTesters) {
      for (const userId of new Set(userIds ?? getActiveRunUserIds())) if (!await isEffectiveTester(prisma, userId)) stoppedLocal += stopActiveRunsByUser(userId)
    }
    else if (capturedIds) for (const runId of capturedIds) stoppedLocal += Number(stopAgentRun(runId))
    else if (userIds) for (const userId of userIds) stoppedLocal += stopActiveRunsByUser(userId)
    else stoppedLocal = stopAllActiveRuns()
  }
  return Math.max(localIds.size, stoppedLocal) + stoppedRemote
}

type AdminMembershipResetMode = MembershipResetMode | 'restart'

async function notifyCreditReset(tx: Prisma.TransactionClient, accounts: { userId: string }[], mode?: AdminMembershipResetMode) {
  const message = mode
    ? {
        title: '套餐额度已重置',
        body: mode === 'restart' ? '你的套餐额度已恢复，新周期已从重置时开始。'
          : mode === 'limited' ? '你的周额度已恢复。下次使用套餐额度时开始新的七天周期。'
            : '你的本期套餐额度已恢复，原重置时间保持不变。',
      }
    : { title: '每日额度已重置', body: '你的本期每日已用额度已清零。' }
  if (accounts.length) await tx.userNotification.createMany({ data: accounts.map(({ userId }) => ({
    userId, ...message,
  })) })
}

async function updateCreditSuspension(tx: Prisma.TransactionClient, paused: boolean, userIds?: string[]) {
  const changed = await tx.creditAccount.updateManyAndReturn({
    where: { ...(userIds && { userId: { in: userIds } }), suspendedAt: paused ? null : { not: null } },
    data: { suspendedAt: paused ? new Date() : null },
    select: { userId: true },
  })
  if (changed.length) await tx.userNotification.createMany({ data: changed.map(({ userId }) => ({
    userId,
    title: paused ? '账户额度已暂停' : '账户额度已恢复',
    body: paused ? '你的账户额度暂时无法使用。' : '你的账户额度已恢复使用。',
  })) })
}

async function executeCreditReset(adminId: string, requestKey: string, scope: string[] | 'all',
  work: (tx: Prisma.TransactionClient, receiptId: string) => Promise<number>, mode: AdminMembershipResetMode = 'regular',
  authority?: { assertTarget?: AssertAdminCreditTarget }, reason?: string): Promise<{ users: number; stoppedRuns: number }> {
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(requestKey)) throw new DataAccessError(400, 'CREDIT_RESET_KEY_INVALID', '重置请求编号无效。')
  const id = createHash('sha256').update(JSON.stringify(['credit-reset', adminId, requestKey])).digest('hex')
  const requestHash = createHash('sha256').update(JSON.stringify(mode === 'regular' ? scope : { scope, mode })).digest('hex')
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await prisma.$transaction(async tx => {
        if (authority) await assertAdminCreditMutationActor(tx, adminId)
        await authority?.assertTarget?.(tx)
        const receipt = await tx.adminAuditLog.findUnique({ where: { id } })
        if (receipt) {
          const detail = receipt.detail as Prisma.JsonObject
          if (receipt.adminId !== adminId || receipt.action !== 'credits.reset_receipt' || detail.requestHash !== requestHash
            || typeof detail.users !== 'number' || !Number.isSafeInteger(detail.users) || detail.users < 0) {
            throw new DataAccessError(409, 'CREDIT_RESET_IDENTITY_CONFLICT', '同一重置请求的目标已改变。')
          }
          if ('notificationReason' in detail && detail.notificationReason !== (reason ?? null)) {
            throw new DataAccessError(409, 'CREDIT_RESET_IDENTITY_CONFLICT', '同一重置请求的原因已改变。')
          }
          const runIds = z.array(z.string().min(1).max(64)).safeParse(detail.runIds)
          if (!runIds.success) throw new DataAccessError(409, 'CREDIT_RESET_RECEIPT_INVALID', '原重置的任务快照无效，未重新推测停止范围。')
          return { users: detail.users, runIds: runIds.data, committed: false }
        }
        const runs = await tx.agentRun.findMany({ where: { status: { in: ['queued', 'running', 'awaiting_approval'] },
          ...(scope === 'all' ? {} : { userId: { in: scope } }) }, select: { id: true } })
        const runIds = runs.map(run => run.id)
        const users = await work(tx, id)
        await tx.adminAuditLog.create({ data: { id, adminId, action: 'credits.reset_receipt', targetType: 'creditSystem',
          detail: { requestHash, users, runIds, notificationReason: reason ?? null } } })
        return { users, runIds, committed: true }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
      if (result.committed) notifyCreditResetCommitted(scope)
      const stopId = createHash('sha256').update(`${id}:stop`).digest('hex')
      if (await prisma.adminAuditLog.findUnique({ where: { id: stopId } })) return { users: result.users, stoppedRuns: 0 }
      const stoppedRuns = await stopCreditRuns(undefined, result.runIds)
      await prisma.adminAuditLog.upsert({ where: { id: stopId }, update: {}, create: { id: stopId, adminId,
        action: 'credits.reset_stop_receipt', targetType: 'creditSystem', detail: { resetReceiptId: id } } })
      return { users: result.users, stoppedRuns }
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2002'].includes(error.code) && attempt < 2) continue
      throw error
    }
  }
  throw new DataAccessError(409, 'CREDIT_CONCURRENCY_CONFLICT', '额度更新冲突，请重试。')
}

async function ensureAllPublicBetaAccounts(tx: Prisma.TransactionClient) {
  const setting = await lockCreditPolicy(tx)
  const now = new Date()
  const window = getCreditWindow(now, setting.resetHourUtc8)
  const users = await tx.user.findMany({ select: { id: true } })
  if (users.length > 0) {
    await tx.creditAccount.createMany({
      data: users.map((user) => buildNewCreditAccountData(user.id, setting, window, now)),
      skipDuplicates: true,
    })
  }
  if (!isFormalMembership(setting.formalMembershipAt, now) && setting.publicBetaEnabled) await resetCreditWindows(tx, { periodEndsAt: { lte: now } }, setting.dailyAllowanceMilli, window)
  return setting
}

async function resetCreditWindows(
  tx: Prisma.TransactionClient, scope: Prisma.CreditAccountWhereInput, dailyAllowanceMilli: number,
  window: ReturnType<typeof getCreditWindow>,
) {
  for (const freeDailyWithheld of [false, true]) {
    await tx.creditAccount.updateMany({
      where: { ...scope, freeDailyWithheld },
      data: {
        dailyUsedMilli: 0,
        dailyAllowanceMilli: freeDailyWithheld ? 0 : dailyAllowanceMilli,
        periodStartedAt: window.startedAt,
        periodEndsAt: window.endsAt,
      },
    })
  }
}

export async function getAdminCreditsManagement(search?: string, paging: { page?: number; pageSize?: number; plan?: PlanId | PlanId[]; time?: AdminUserTimeFilters } = {}): Promise<AdminCreditsManagementPayload> {
  if (paging.time) return getPagedAdminCreditAccounts(search, paging.page ?? 1, paging.pageSize ?? 20, paging.plan, paging.time)
  return paging.plan ? getPagedAdminCreditAccounts(search, paging.page ?? 1, paging.pageSize ?? 20, paging.plan)
    : getPagedAdminCreditAccounts(search, paging.page ?? 1, paging.pageSize ?? 20)
}

export async function resetAdminUserCredits(userId: string, adminId: string, requestKey: string = randomUUID(), mode: AdminMembershipResetMode = 'regular', reason?: string): Promise<{ stoppedRuns: number }> {
  const result = await resetAdminUsersCredits([userId], adminId, requestKey, mode, undefined, reason)
  return { stoppedRuns: result.stoppedRuns }
}

export async function resetAdminUsersCredits(userIds: string[], adminId: string, requestKey: string = randomUUID(), mode: AdminMembershipResetMode = 'regular',
  batch?: { formal: boolean; assertTarget: AssertAdminCreditTarget }, reason?: string): Promise<{ users: number; stoppedRuns: number }> {
  const normalized = [...new Set(userIds.map((id) => id.trim()).filter(Boolean))].sort()
  if (normalized.length > 200) throw new DataAccessError(400, 'VALIDATION_ERROR', '一次最多重置200位用户。')
  if (normalized.length === 0) throw new DataAccessError(400, 'VALIDATION_ERROR', '请选择至少一个用户。')
  const authority = batch || mode === 'restart' ? { assertTarget: batch?.assertTarget } : undefined
  if (!authority) await Promise.all(normalized.map(userId => ensureCreditAccount(userId)))
  const result = await executeCreditReset(adminId, requestKey, normalized, async (tx, receiptId) => {
    if (authority) for (const userId of normalized) await ensureCreditAccount(userId, new Date(), tx)
    const setting = await lockCreditPolicy(tx)
    const now = new Date()
    const formal = isFormalMembership(setting.formalMembershipAt, now)
    if (batch && formal !== batch.formal) throw new DataAccessError(409, 'CREDIT_RESTART_UNAVAILABLE', '额度规则已变化，请重新确认。')
    if (formal) {
      const accounts = await tx.creditAccount.findMany({ where: { userId: { in: normalized } } })
      if (mode === 'limited' && accounts.some(account => activePlan(account, now) === 'free')) {
        throw new DataAccessError(409, 'CREDIT_RESET_WEEKLY_REQUIRED', 'Limited reset 仅适用于有周额度的付费套餐。')
      }
      for (const account of accounts) {
        let previous
        let resetEndsAt: Date | undefined
        if (mode === 'restart') {
          const restarted = await restartMembershipWindow(tx, account, now)
          if (!restarted) throw new DataAccessError(409, 'CREDIT_RESTART_UNAVAILABLE', '该账户暂时无法开启新周期。')
          previous = restarted.previous
          resetEndsAt = restarted.window.endsAt
        } else {
          previous = await resetMembershipWindow(tx, account, now, mode)
          resetEndsAt = previous?.cycleStartedAt ? previous.endsAt : undefined
        }
        const plan = activePlan(account, now)
        if (plan !== 'free' || !account.freeDailyWithheld) {
          await queueCreditEmail(tx, account.userId, receiptId, creditResetNotice(plan, mode, resetEndsAt, reason), now)
        }
        if (previous && previous.usedMilli > 0) await tx.creditLedgerEntry.create({ data: {
          id: randomUUID(), userId: account.userId, deltaMilli: previous.usedMilli, dailyDeltaMilli: previous.usedMilli,
          kind: 'admin_reset', sourceType: mode === 'limited' ? 'admin_reset_limited' : 'admin_reset', referenceId: adminId,
          idempotencyKey: `admin-reset:${account.userId}:${randomUUID()}`,
          metadata: { resetMode: mode, previousMembershipWindowId: previous.id },
        } })
      }
      await notifyCreditReset(tx, accounts, mode)
      return accounts.length
    }
    if (mode === 'restart') throw new DataAccessError(409, 'CREDIT_RESTART_UNAVAILABLE', '当前额度按每日规则重置。')
    if (mode === 'limited') throw new DataAccessError(409, 'CREDIT_RESET_WEEKLY_REQUIRED', 'Limited reset 仅适用于有周额度的付费套餐。')
    const window = getCreditWindow(now, setting.resetHourUtc8)
    const accounts = await tx.creditAccount.findMany({ where: { userId: { in: normalized } }, select: { userId: true, dailyUsedMilli: true } })
    await resetCreditWindows(tx, { userId: { in: normalized } }, setting?.dailyAllowanceMilli ?? 450_000, window)
    const charged = accounts.filter((account) => account.dailyUsedMilli > 0)
    if (charged.length > 0) {
      await tx.creditLedgerEntry.createMany({ data: charged.map((account) => ({
        id: randomUUID(), userId: account.userId, deltaMilli: account.dailyUsedMilli, dailyDeltaMilli: account.dailyUsedMilli,
        kind: 'admin_reset', sourceType: normalized.length === 1 ? 'admin_reset' : 'admin_reset_batch', referenceId: adminId,
        idempotencyKey: `admin-reset:${account.userId}:${randomUUID()}`,
      })) })
    }
    await notifyCreditReset(tx, accounts)
    return accounts.length
  }, mode, authority, reason)
  return result
}

export async function setAdminUsersSuspended(userIds: string[], paused: boolean, receiptKey?: { adminId: string; id: string; assertTarget: AssertAdminCreditTarget }): Promise<{ users: number; paused: boolean; stoppedRuns: number }> {
  const normalized = [...new Set(userIds.map((id) => id.trim()).filter(Boolean))].slice(0, 200)
  if (normalized.length === 0) throw new DataAccessError(400, 'VALIDATION_ERROR', '请选择至少一个用户。')
  if (receiptKey) {
    // Capture the pre-mutation runs. Replaying the same operation must never stop
    // work started after its suspension change already committed.
    const { adminId, id } = receiptKey
    const receipt = await creditTransaction(async tx => {
      await assertAdminCreditMutationActor(tx, adminId)
      await receiptKey.assertTarget(tx)
      const existing = await tx.adminAuditLog.findUnique({ where: { id } })
      if (existing) return z.object({ users: z.number(), runIds: z.array(z.string()) }).parse(existing.detail)
      for (const userId of normalized) await ensureCreditAccount(userId, new Date(), tx)
      const runs = paused ? await tx.agentRun.findMany({ where: { userId: { in: normalized },
        status: { in: ['queued', 'running', 'awaiting_approval'] } }, select: { id: true } }) : []
      await updateCreditSuspension(tx, paused, normalized)
      const detail = { users: normalized.length, runIds: runs.map(run => run.id) }
      await tx.adminAuditLog.create({ data: { id, adminId, action: paused ? 'credits.pause_user' : 'credits.resume_user',
        targetType: 'user', targetId: normalized[0], detail } })
      return detail
    })
    return { users: receipt.users, paused, stoppedRuns: paused ? await stopCreditRuns(undefined, receipt.runIds, true) : 0 }
  }
  await Promise.all(normalized.map((userId) => ensureCreditAccount(userId)))
  const users = await creditTransaction(async tx => {
    await updateCreditSuspension(tx, paused, normalized)
    return tx.creditAccount.count({ where: { userId: { in: normalized } } })
  })
  return {
    users,
    paused,
    stoppedRuns: paused ? await stopCreditRuns(normalized, undefined, true) : 0,
  }
}

export async function resetAllAdminCredits(adminId: string, requestKey: string = randomUUID()): Promise<{ users: number; stoppedRuns: number }> {
  await prisma.creditSystemSetting.upsert({ where: { id: 'global' }, create: { id: 'global', dailyAllowanceMilli: 450_000, resetHourUtc8: 15 }, update: {} })
  await creditTransaction(async tx => {
    const setting = await lockCreditPolicy(tx)
    if (isFormalMembership(setting.formalMembershipAt)) throw new DataAccessError(409, 'PUBLIC_BETA_ENDED', '正式会员额度由个人周期管理。')
    await ensureAllPublicBetaAccounts(tx)
  })
  const result = await executeCreditReset(adminId, requestKey, 'all', async (tx) => {
    // Capture the amounts in the same serializable snapshot as the reset and
    // ledger. A pre-transaction read can miss a concurrent paid call and leave
    // the credited ledger amount different from the amount actually cleared.
    const currentSetting = await lockCreditPolicy(tx)
    if (isFormalMembership(currentSetting.formalMembershipAt)) throw new DataAccessError(409, 'PUBLIC_BETA_ENDED', '正式会员额度由个人周期管理。')
    const accounts = await tx.creditAccount.findMany({ select: { userId: true, dailyUsedMilli: true } })
    const window = getCreditWindow(new Date(), currentSetting.resetHourUtc8)
    await resetCreditWindows(tx, {}, currentSetting.dailyAllowanceMilli, window)
    const chargedAccounts = accounts.filter((account) => account.dailyUsedMilli > 0)
    if (chargedAccounts.length > 0) {
      await tx.creditLedgerEntry.createMany({
        data: chargedAccounts.map((account) => ({
          id: randomUUID(), userId: account.userId, deltaMilli: Math.max(0, account.dailyUsedMilli), dailyDeltaMilli: Math.max(0, account.dailyUsedMilli),
          kind: 'admin_reset', sourceType: 'admin_reset_all', referenceId: adminId,
          idempotencyKey: `admin-reset-all:${account.userId}:${randomUUID()}`,
        })),
      })
    }
    await notifyCreditReset(tx, accounts)
    return accounts.length
  })
  return result
}

export async function setCreditsGloballyPaused(paused: boolean): Promise<{ paused: boolean; stoppedRuns: number }> {
  // 把全局状态落到每个账户，而不只保存一个 UI 布尔值：这样新用户会继承暂停，
  // 管理员又可以在全局暂停期间单独恢复选中用户。再次切换全局状态时重新统一所有账户。
  await creditTransaction(async tx => {
    await tx.creditSystemSetting.upsert({
      where: { id: 'global' },
      create: { id: 'global', globallyPaused: paused, dailyAllowanceMilli: 450_000, resetHourUtc8: 15 },
      update: { globallyPaused: paused },
    })
    await updateCreditSuspension(tx, paused)
  })
  return { paused, stoppedRuns: paused ? await stopCreditRuns(undefined, undefined, true) : 0 }
}

type ToolEnvironment = Pick<typeof env,
  'aiImageApiKeyConfigured' | 'aiImageProvider' | 'aiImageModel' | 'aiImageBaseUrl' |
  'aiVisionApiKeyConfigured' | 'aiVisionModel' | 'aiVisionBaseUrl' |
  'webSearchProvider' | 'webSearchBochaApiKeyConfigured'
>

export function toolEnvironmentFallback(modelKind: 'text' | 'image_generation' | 'vision' | 'web_search' | 'web_fetch', config: ToolEnvironment = env) {
  // The direct reader remains available independently; it is not an enabled
  // or configured hosted Fetch adapter in the admin catalog.
  if (modelKind === 'web_fetch') return null
  if (modelKind === 'image_generation' && config.aiImageApiKeyConfigured) {
    return { provider: config.aiImageProvider, modelName: config.aiImageModel, baseUrl: config.aiImageBaseUrl, apiKeyConfigured: true }
  }
  if (modelKind === 'vision' && config.aiVisionApiKeyConfigured) {
    return { provider: 'openai-compatible', modelName: config.aiVisionModel, baseUrl: config.aiVisionBaseUrl, apiKeyConfigured: true }
  }
  if (modelKind === 'web_search' && config.webSearchProvider !== 'disabled') {
    const bocha = config.webSearchBochaApiKeyConfigured
    return {
      provider: bocha ? 'bocha' : 'auto',
      modelName: bocha ? 'bocha-web-search' : 'sogou-bing-fallback',
      baseUrl: bocha ? 'https://api.bochaai.com/v1/web-search' : null,
      // 无密钥搜索兜底本身也是完整配置，密钥状态仍如实显示。
      apiKeyConfigured: bocha,
    }
  }
  return null
}

export async function getAdminModelManagement(view: 'active' | 'archived' | 'all' = 'active'): Promise<AdminModelManagementPayload> {
  const usageWhere: Prisma.AiUsageLogWhereInput = {
    OR: [{ billingStatus: null }, { billingStatus: { notIn: ['prepared', 'not_dispatched'] } }],
  }
  const [models, usage, recent] = await Promise.all([
    prisma.aiModelConfig.findMany({ where: { ownerUserId: null, ...(view === 'active' ? { archivedAt: null } : view === 'archived' ? { archivedAt: { not: null } } : {}) } }),
    prisma.aiUsageLog.groupBy({ by: ['modelTier'], where: { ...usageWhere, modelTier: { not: null } }, _sum: { requestTokens: true, responseTokens: true }, _count: { _all: true } }),
    prisma.aiUsageLog.findMany({ where: { ...usageWhere, createdAt: { gte: new Date(Date.now() - 13 * 86_400_000) } }, select: { createdAt: true, requestTokens: true, responseTokens: true } }),
  ])
  const prices = await getActiveTokenPrices(models.flatMap(row => isBuiltInModelTier(row.tier) ? [row.tier] : []), models)
  const usageMap = new Map(usage.map((item) => [item.modelTier, item]))
  const trendMap = new Map<string, { requests: number; totalTokens: number }>()
  for (const item of recent) {
    const date = new Date(item.createdAt.getTime() + 8 * 3_600_000).toISOString().slice(0, 10)
    const row = trendMap.get(date) ?? { requests: 0, totalTokens: 0 }
    row.requests += 1
    row.totalTokens += (item.requestTokens ?? 0) + (item.responseTokens ?? 0)
    trendMap.set(date, row)
  }
  const modelPricesAt = Date.now()
  return {
    modelPricesAsOf: new Date(modelPricesAt).toISOString(),
    webToolBaseMilli: WEB_TOOL_BASE_MILLI,
    models: models.sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id)).map((model) => {
      const row = usageMap.get(model.tier)
      const capabilities = parseModelCapabilities(model.metadata, model.provider)
      const metadata = model.metadata && typeof model.metadata === 'object' && !Array.isArray(model.metadata) ? model.metadata as Record<string, unknown> : {}
      const modelKind = metadata.modelKind === 'image_generation' || metadata.modelKind === 'vision' || metadata.modelKind === 'web_search' || metadata.modelKind === 'web_fetch' ? metadata.modelKind : 'text'
      const databaseReady = model.modelName !== 'unconfigured' && Boolean(model.baseUrl && model.apiKeyCiphertext)
      const fallback = model.archivedAt || databaseReady ? null : toolEnvironmentFallback(modelKind)
      const configurationReady = databaseReady || Boolean(fallback) || (model.tier === 'speed' && model.modelName !== 'unconfigured')
      const multiplier = effectiveModelMultiplier(model, modelPricesAt) / 10_000
      const price = modelKind === 'text' && model.tier && model.multiplierBps !== 0 && !readModelPromotion(model.metadata) ? prices.get(model.tier) : null
      const imagePrice = modelKind === 'image_generation' ? publicImagePrice(model, modelPricesAt) : null
      return {
        ...((modelKind === 'web_search' || modelKind === 'web_fetch') && (metadata.webToolProtocol === 'deepseek' || metadata.webToolProtocol === 'bocha') ? { webToolProtocol: metadata.webToolProtocol } : {}),
        ...(modelKind === 'image_generation' && metadata.imageQuality ? { imageQuality: metadata.imageQuality as ImageQualityConfig } : {}),
        routes: presentModelRoutes(model.metadata).map(route => modelKind === 'text' ? { ...route, contextWindowTokens: AGENT_CONTEXT_WINDOW_TOKENS } : route),
        weightedRoutes: presentWeightedRoutes(model.metadata),
        pricing: price ? presentLedgerPrice({ pricingVersion: price.version, rateCardId: price.rateCardId, rates: price.rates, v1CeilingBps: price.v1CeilingBps }).pricing : null,
        id: model.id, revision: model.revision, archivedAt: model.archivedAt?.toISOString() ?? null, archiveReason: model.archiveReason, tier: model.tier, sortOrder: model.sortOrder, modelKind, provider: fallback?.provider ?? model.provider, displayName: model.displayName,
        modelName: fallback?.modelName ?? model.modelName, baseUrl: fallback?.baseUrl ?? model.baseUrl, multiplier,
        baseMultiplier: model.multiplierBps / 10000,
        ...modelPublicCopy(modelKind === 'text' ? model.tier : null, metadata),
        activities: readModelActivities(model.metadata),
        allowedPlans: readModelPlanScope(model.metadata),
        activityStatus: imagePrice ? imagePrice.activity : model.tier && isServerModelTier(model.tier) ? publicModelPrice(model, model.tier, prices.get(model.tier), modelPricesAt).activity : null,
        freePromotion: readModelPromotion(model.metadata),
        ...(imagePrice ? { perCallCredits: imagePrice.perCallCredits } : {}),
        ...(modelKind === 'web_search' || modelKind === 'web_fetch' ? { perCallCredits: webToolChargeMilli(model.multiplierBps) / MILLI } : {}),
        enabled: model.enabled || Boolean(fallback), selectable: model.selectable, testerSelectable: metadata.testerSelectable === true, isDefault: model.isDefault,
        apiKeyConfigured: Boolean(model.apiKeyCiphertext) || Boolean(fallback?.apiKeyConfigured), requestCount: row?._count._all ?? 0,
        requestTokens: row?._sum.requestTokens ?? 0, responseTokens: row?._sum.responseTokens ?? 0,
        ...(capabilities.reasoningParameterMode ? { reasoningParameterMode: capabilities.reasoningParameterMode } : {}),
        ...(capabilities.outputTokenParameter ? { outputTokenParameter: capabilities.outputTokenParameter } : {}),
        ...(capabilities.thinkingEnabled !== undefined ? { thinkingEnabled: capabilities.thinkingEnabled } : {}),
        reasoningEfforts: capabilities.reasoningEfforts, defaultReasoningEffort: capabilities.defaultReasoningEffort,
        visionEnabled: capabilities.visionEnabled,
        contextWindowTokens: modelKind === 'text' ? AGENT_CONTEXT_WINDOW_TOKENS : null,
        configurationReady,
        updatedAt: model.updatedAt.toISOString(),
      }
    }),
    trend: [...trendMap.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([date, value]) => ({ date, ...value })),
  }
}

export type UpdateAdminModelInput = {
  expectedRevision?: number
  modelKind?: AdminModelKind
  webToolProtocol?: import('../../shared/contracts/web-tool.js').WebToolProtocol
  imageQuality?: ImageQualityConfig
  activities?: ModelActivities | null
  allowedPlans?: import('../../shared/membership.js').PlanId[] | null
  publicDescription?: string
  publicFeatures?: string[]
  freePromotion?: import('../../shared/model-promotion.js').ModelPromotion | null
  routes?: ModelRouteInput[]
  weightedRoutes?: WeightedRoutesInput
  provider?: string
  displayName?: string
  modelName?: string
  baseUrl?: string | null
  apiKey?: string
  multiplier?: number
  enabled?: boolean
  selectable?: boolean
  testerSelectable?: boolean
  isDefault?: boolean
  reasoningParameterMode?: 'native' | 'omit' | null
  outputTokenParameter?: 'max_tokens' | 'max_completion_tokens' | null
  thinkingEnabled?: boolean | null
  reasoningEfforts?: ModelReasoningEffort[]
  defaultReasoningEffort?: ModelReasoningEffort
  visionEnabled?: boolean
}

const DEEPSEEK_REASONING_EFFORTS = new Set<ModelReasoningEffort>(['low', 'high', 'max'])

function assertProviderReasoningEfforts(provider: string, reasoningEfforts: ModelReasoningEffort[]): void {
  if (provider.trim().toLowerCase() !== 'deepseek') return
  if (reasoningEfforts.some((effort) => !DEEPSEEK_REASONING_EFFORTS.has(effort))) {
    throw new DataAccessError(400, 'REASONING_EFFORT_UNSUPPORTED', 'DeepSeek 仅支持 low、high 和 max 推理强度。')
  }
}

async function updateAdminModelWithTx(tx: Prisma.TransactionClient, modelId: string, input: UpdateAdminModelInput): Promise<{ before: AiModelConfig; after: AiModelConfig }> {
    const model = await tx.aiModelConfig.findFirstOrThrow({ where: { id: modelId, ownerUserId: null } })
    if (input.modelKind !== undefined && input.modelKind !== adminModelKind(model.metadata)) throw new DataAccessError(400, 'MODEL_KIND_IMMUTABLE', '已有配置的能力类型不能直接更改，请新建对应类型。')
    if (model.archivedAt) throw new DataAccessError(409, 'MODEL_ARCHIVED', '该模型已归档，请先恢复并重新确认配置。')
    if (input.expectedRevision !== undefined && input.expectedRevision !== model.revision) throw new DataAccessError(409, 'MODEL_CONFIG_CONFLICT', '配置已被修改，草稿已保留；请核对最新版本。')
    await captureAdminModelVersion(tx, model)
    const freePromotion = input.freePromotion === undefined ? (input.multiplier === undefined ? readModelPromotion(model.metadata) : null) : input.freePromotion
    if (freePromotion) {
      const parsed = modelPromotionSchema.safeParse(freePromotion)
      if (!parsed.success || (input.multiplier ?? model.multiplierBps / 10000) !== 0
        || (input.freePromotion !== undefined && Date.parse(freePromotion.endsAt) <= Date.now())
        || !isServerModelTier(model.tier)) {
        throw new DataAccessError(400, 'MODEL_PROMOTION_INVALID', '限时免费须使用 0 倍率、未来截止时间及有效的到期倍率。')
      }
    }
    if (input.activities !== undefined && input.activities !== null) {
      const parsed = modelActivitiesSchema.safeParse(input.activities)
      if (!parsed.success) throw new DataAccessError(400, 'MODEL_ACTIVITY_INVALID', parsed.error.issues.map(issue => issue.message).join('；'))
      if (adminModelKind(model.metadata) !== 'text' && adminModelKind(model.metadata) !== 'image_generation') throw new DataAccessError(400, 'MODEL_ACTIVITY_INVALID', '活动仅适用于内置文本和图片生成。')
    }
    const currentCapabilities = parseModelCapabilities(model.metadata, model.provider)
    const reasoningEfforts = input.reasoningEfforts ?? currentCapabilities.reasoningEfforts
    const defaultReasoningEffort = input.defaultReasoningEffort ?? currentCapabilities.defaultReasoningEffort
    const imageModel = adminModelKind(model.metadata) === 'image_generation'
    if (input.allowedPlans != null && !imageModel && adminModelKind(model.metadata) !== 'text')
      throw new DataAccessError(400, 'MODEL_PLAN_SCOPE_INVALID', '套餐开放范围仅适用于内置文本和图片生成。')
    if (imageModel) assertImageActivityConfiguration(Math.round((input.multiplier ?? model.multiplierBps / 10000) * 10000), input.activities === undefined ? readModelActivities(model.metadata) : input.activities)
    const routes = saveModelRoutes(input.routes ?? presentModelRoutes(model.metadata).map(({ apiKeyConfigured: _configured, ...route }) => route), model.metadata, imageModel ? [] : reasoningEfforts,
      imageModel ? undefined : { visionEnabled: input.visionEnabled ?? currentCapabilities.visionEnabled })
    if (routes.length && !imageModel && !isServerModelTier(model.tier)) throw new DataAccessError(400, 'MODEL_ROUTES_INVALID', '仅文本内置模型与图片生成支持供应商线路。')
    assertProviderReasoningEfforts(input.provider ?? model.provider, reasoningEfforts)
    if (!reasoningEfforts.includes(defaultReasoningEffort)) throw new DataAccessError(400, 'VALIDATION_ERROR', '默认推理强度必须包含在模型支持档位中。')
    const nextModelName = input.modelName?.trim() || model.modelName
    const nextBaseUrl = input.baseUrl === undefined ? model.baseUrl : input.baseUrl?.trim() || null
    const nextHasApiKey = Boolean(input.apiKey?.trim() || model.apiKeyCiphertext)
    const nextEnabled = input.enabled ?? model.enabled
    const nextSelectable = input.selectable ?? model.selectable
    const metadata = model.metadata && typeof model.metadata === 'object' && !Array.isArray(model.metadata) ? model.metadata : {}
    const isWebTool = metadata.modelKind === 'web_search' || metadata.modelKind === 'web_fetch' || model.key === 'tool:web-search' || model.key === 'tool:web-fetch'
    const webToolProtocol = (input.webToolProtocol !== undefined ? input.webToolProtocol : metadata.webToolProtocol) as UpdateAdminModelInput['webToolProtocol']
    if (!isWebTool && input.webToolProtocol !== undefined) throw new DataAccessError(400, 'WEB_TOOL_CONFIG_INVALID', '网页工具协议仅适用于 Search 与 Fetch。')
    if (isWebTool && (nextEnabled || input.webToolProtocol !== undefined)) {
      try {
        const config = { provider: input.provider ?? model.provider, modelName: nextModelName,
          baseUrl: nextBaseUrl ?? '', apiKey: nextHasApiKey ? 'configured' : '', webToolProtocol }
        const operation = model.key === 'tool:web-search' || metadata.modelKind === 'web_search' ? 'search' : 'fetch'
        if (nextEnabled) webToolEndpoint(config, operation)
        else resolveWebToolProtocol(config, operation)
      }
      catch (error) {
        if (!(error instanceof ToolModelConfigurationError)) throw error
        throw new DataAccessError(400, 'WEB_TOOL_CONFIG_INVALID', error.configurationMessage ?? '网页工具配置不完整。')
      }
    }
    if (model.tier !== 'speed' && (nextEnabled || nextSelectable) && (nextModelName === 'unconfigured' || !nextBaseUrl || !nextHasApiKey)) {
      throw new DataAccessError(409, 'MODEL_CONFIG_INCOMPLETE', '该服务必须先完整配置模型 ID、Base URL 与 API Key，才能启用。')
    }
    if (input.isDefault) {
      const defaults = await tx.aiModelConfig.findMany({ where: { ownerUserId: null, id: { not: model.id }, isDefault: true, archivedAt: null } })
      for (const previous of defaults) await captureAdminModelVersion(tx, previous)
      await tx.aiModelConfig.updateMany({ where: { ownerUserId: null, id: { not: model.id }, isDefault: true, archivedAt: null }, data: { isDefault: false, revision: { increment: 1 } } })
    }
    const after = await tx.aiModelConfig.update({
      where: { id: model.id },
      data: {
        revision: { increment: 1 },
        provider: input.provider?.trim() || undefined,
        displayName: input.displayName?.trim() || undefined,
        modelName: input.modelName?.trim() || undefined,
        baseUrl: input.baseUrl === undefined ? undefined : input.baseUrl?.trim() || null,
        apiKeyCiphertext: input.apiKey?.trim() ? encryptSecret(input.apiKey.trim()) : undefined,
        multiplierBps: input.multiplier === undefined
          ? (input.freePromotion === null ? baseModelMultiplier(model) : undefined)
          : Math.round(input.multiplier * 10_000),
        enabled: input.enabled,
        selectable: input.selectable,
        isDefault: input.isDefault,
        metadata: {
          ...(model.metadata && typeof model.metadata === 'object' && !Array.isArray(model.metadata) ? model.metadata : {}),
          ...(routes ? { routes } : {}),
          ...(input.weightedRoutes !== undefined ? { weightedRoutes: saveWeightedRoutes(input.weightedRoutes, model.metadata) } : {}),
          ...(input.allowedPlans !== undefined ? { allowedPlans: input.allowedPlans } : {}),
          ...(input.activities !== undefined ? { activities: input.activities ? { ...input.activities, revision: (readModelActivities(model.metadata)?.revision ?? 0) + 1 } : null } : {}),
          ...(input.publicDescription !== undefined ? { publicDescription: input.publicDescription } : {}),
          ...(input.publicFeatures !== undefined ? { publicFeatures: input.publicFeatures } : {}),
          testerSelectable: nextEnabled && !nextSelectable && adminModelKind(model.metadata) === 'text' && (input.testerSelectable ?? metadata.testerSelectable === true),
          freePromotion,
          ...(isWebTool && input.webToolProtocol !== undefined ? { webToolProtocol: input.webToolProtocol } : {}),
          ...(input.imageQuality !== undefined ? { imageQuality: input.imageQuality } : {}),
          ...(input.reasoningParameterMode !== undefined ? { reasoningParameterMode: input.reasoningParameterMode } : {}),
          ...(input.outputTokenParameter !== undefined ? { outputTokenParameter: input.outputTokenParameter } : {}),
          ...(input.thinkingEnabled !== undefined ? { thinkingEnabled: input.thinkingEnabled } : {}),
          reasoningEfforts,
          defaultReasoningEffort,
          visionEnabled: input.visionEnabled ?? currentCapabilities.visionEnabled,
          contextWindowTokens: adminModelKind(model.metadata) === 'text' ? AGENT_CONTEXT_WINDOW_TOKENS : metadata.contextWindowTokens ?? null,
        },
      },
    })
    return { before: model, after }
}

export async function updateAdminModel(adminId: string, modelId: string, input: UpdateAdminModelInput, ip?: string | null): Promise<void> {
  await creditTransaction(async tx => {
    await lockCatalog(tx, adminId)
    const changed = await updateAdminModelWithTx(tx, modelId, input)
    await assertAppReleaseModelCapabilities(tx, adminId, changed.after, input)
    await syncCatalogRate(tx, adminId, changed.after, changed.before)
    const routeKeysReplaced = [...(input.routes ?? []), ...(input.weightedRoutes?.candidates ?? [])].filter(route=>Boolean(route.apiKey)).map(route=>route.id ?? route.label)
    await tx.adminAuditLog.create({data:{adminId,action:'models.update',targetType:'aiModelConfig',targetId:modelId,ip,
      detail:adminModelChangeDetail(changed.before,changed.after,Boolean(input.apiKey?.trim()),routeKeysReplaced)}})
  })
  clearToolModelRuntimeCache()
}

async function lockCatalog(tx: Prisma.TransactionClient, adminId: string) {
  const actor = await tx.user.findUnique({ where: { id: adminId }, select: { role: true, isSuperAdmin: true, bannedAt: true } })
  if (!actor || actor.role !== 'admin' || !actor.isSuperAdmin || actor.bannedAt) throw new DataAccessError(403, 'SUPER_ADMIN_REQUIRED', '该操作仅限超级管理员。')
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('platform-model-catalog'))`
  return (await tx.aiModelConfig.findMany({ where: { ownerUserId: null, archivedAt: null, tier: { not: null } }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }))
    .filter(row => isBuiltInModelTier(row.tier))
}
function assertCatalogOrder(actual: string[], expected: string[]) {
  if (actual.length !== expected.length || actual.some((id, index) => id !== expected[index])) throw new DataAccessError(409, 'MODEL_CATALOG_CONFLICT', '模型列表已变化，请刷新后重试。')
}
export async function createAdminModel(adminId: string, input: UpdateAdminModelInput, expectedOrder: string[]) {
  return creditTransaction(async tx => {
    const rows = await lockCatalog(tx, adminId)
    assertCatalogOrder(rows.map(row => row.id), expectedOrder)
    const modelKind = input.modelKind ?? 'text'
    if (modelKind !== 'text' && (input.selectable || input.isDefault)) throw new DataAccessError(400, 'MODEL_KIND_INVALID', '工具与图片服务仅供内部使用，不能设为文本默认模型。')
    const tier = modelKind === 'text' ? `builtin_${randomBytes(8).toString('hex')}` : null
    const model = await tx.aiModelConfig.create({ data: { key: tier ?? `tool:variant:${randomUUID()}`, tier, metadata: { modelKind }, provider: input.provider ?? 'openai', displayName: input.displayName ?? '新模型',
      modelName: 'unconfigured', enabled: false, selectable: false, isDefault: false, sortOrder: Math.max(-1, ...rows.map(row => row.sortOrder)) + 1 } })
    const changed = await updateAdminModelWithTx(tx, model.id, { ...input, expectedRevision: undefined })
    await assertAppReleaseModelCapabilities(tx, adminId, changed.after, input)
    await syncCatalogRate(tx, adminId, changed.after)
    await tx.adminAuditLog.create({ data: { adminId, action: 'models.create', targetType: 'aiModelConfig', targetId: model.id, detail: { tier, displayName: input.displayName ?? model.displayName } } })
    return { id: model.id, tier }
  })
}
export async function reorderAdminModels(adminId: string, order: string[], expectedOrder: string[]) {
  return creditTransaction(async tx => {
    const rows = await lockCatalog(tx, adminId)
    const actual = rows.map(row => row.id)
    assertCatalogOrder(actual, expectedOrder)
    if (order.length !== actual.length || new Set(order).size !== actual.length || order.some(id => !actual.includes(id))) throw new DataAccessError(400, 'MODEL_ORDER_INVALID', '请提交完整且无重复的模型顺序。')
    for (const [sortOrder, id] of order.entries()) {
      const model = rows.find(row => row.id === id)!
      if (model.sortOrder !== sortOrder) { await captureAdminModelVersion(tx, model); await tx.aiModelConfig.update({ where: { id }, data: { sortOrder, revision: { increment: 1 } } }) }
    }
    await tx.adminAuditLog.create({ data: { adminId, action: 'models.reorder', targetType: 'aiModelConfig', detail: { previousOrder: actual, order } } })
    return { ok: true as const }
  })
}
