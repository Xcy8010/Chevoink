import { z } from 'zod'
import { env } from '../config/env.js'
import { prisma, DataAccessError } from './prisma.js'
import { coverImageRequestEndpoint, parseCoverImageResponse, resolveCoverImageRuntime } from './ai-service.js'
import { readPendingWorkshopImage, closePendingWorkshopImage } from './image-operation.js'
import { readYunshuImageRecoveryBinding, recoverYunshuImageResponse } from './yunshu-image-result.js'
import { readImageResponse } from './agent/provider-image-storage.js'
import { coverRouteWork, type CoverWork } from './agent/runtime-cover-contract.js'
import { coverNoResultDecision, readCoverAdmission, writeCoverUnit } from './agent/runtime-cover-accounting.js'
import { lockOwnedAttempt, recordProviderResult } from './agent/runtime-operations.js'
import { runtimeJson } from './agent/runtime-common.js'
import { withoutGoalEffects } from './agent/goal-context.js'
import { recordImageRefundIntentInTransaction } from './credits.js'

const windowMs = () => env.aiImageTimeoutMs + 60_000
type Result = 'sealed' | 'closed' | 'retry' | 'not-owned'
type Route = CoverWork['route']

async function fetchOriginal(identity: { userId: string; attemptId: string; requestHash: string },
  binding: NonNullable<ReturnType<typeof readYunshuImageRecoveryBinding>>, route: Route, deadline: number, usageId: string) {
  const local = await readImageResponse(identity)
  if (local) return local
  const pool = await resolveCoverImageRuntime(route).catch(error => {
    if (error instanceof DataAccessError) return null
    throw error
  })
  if (!pool) return null
  const runtime = route.routeId && route.routeId !== pool.route.routeId
    ? pool.fallbackRuntimes?.find(candidate => candidate.route.routeId === route.routeId) : pool
  if (!runtime) return null
  const { modelConfigId: _id, modelConfigRevision: _revision, ...legacy } = runtime.route
  if (runtimeJson(route.modelConfigId ? runtime.route : legacy).hash !== runtimeJson(route).hash) return null
  const result = await recoverYunshuImageResponse(identity, binding, runtime.apiKey, deadline, undefined, usageId)
  return result.kind === 'saved' ? result.saved : null
}

async function workshop(usageId: string): Promise<Result> {
  const admitted = await prisma.$transaction(tx => readPendingWorkshopImage(tx, usageId))
  if (!admitted) return 'not-owned'
  const { identity, binding, route, log, work } = admitted
  const saved = await fetchOriginal(identity, binding, route, log.createdAt.getTime() + windowMs(), usageId)
  if (saved) {
    try { parseCoverImageResponse(saved.pointer.httpStatus, saved.body, work.contentPolicy); return 'sealed' }
    catch (error) { if (!(error instanceof DataAccessError)) throw error }
  }
  return await closePendingWorkshopImage(usageId) ? 'closed' : 'retry'
}

async function agent(usageId: string): Promise<Result> {
  const log = await prisma.aiUsageLog.findUnique({ where: { id: usageId } })
  const binding = readYunshuImageRecoveryBinding(log?.billingSnapshot)
  const scope = z.object({ taskRootId: z.string(), operationId: z.string() }).strict().safeParse(log?.billingEvidence)
  if (!log || !binding || !scope.success) return 'not-owned'
  const admitted = await prisma.$transaction(async tx => {
    const original = await readCoverAdmission(tx, binding.attemptId)
    if (!original || original.input.usageLogId !== usageId || original.operation.id !== scope.data.operationId
      || original.operation.taskRootId !== scope.data.taskRootId || original.operation.taskRoot.userId !== log.userId
      || !original.attempt.dispatchedAt || !['dispatched', 'unknown', 'succeeded', 'failed'].includes(original.attempt.status)
      || await tx.agentProviderUsageReceipt.findUnique({ where: { attemptId: binding.attemptId } })
      || await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `cover.assets:${original.parent.id}` } })
      || await tx.creditRefundIntent.findUnique({ where: { originalEntryId: original.debit.id } })) return null
    return original
  })
  if (!admitted) return 'not-owned'
  // The active executor already owns its recovery cursor. Never restart or
  // cancel a user task from the billing sweep.
  if (await prisma.agentRun.count({ where: { taskRootId: scope.data.taskRootId, status: { in: ['queued', 'running', 'awaiting_approval'] } } })) return 'retry'
  const work = coverRouteWork(admitted.work, admitted.input.routeIndex ?? 0), route = work.route
  if (binding.endpoint !== coverImageRequestEndpoint(route, Boolean(work.references?.length))) return 'not-owned'
  const identity = { userId: log.userId, attemptId: admitted.attempt.id, requestHash: admitted.attempt.requestHash }
  if (await prisma.$transaction(tx => coverNoResultDecision(tx, identity.attemptId))) return 'closed'
  const saved = await fetchOriginal(identity, binding, route, log.createdAt.getTime() + windowMs(), usageId)
  if (saved) {
    let outcome: 'empty' | 'rejected' | 'invalid'
    try { parseCoverImageResponse(saved.pointer.httpStatus, saved.body, work.contentPolicy); return 'sealed' }
    catch (error) {
      if (!(error instanceof DataAccessError)) throw error
      outcome = saved.pointer.httpStatus < 200 || saved.pointer.httpStatus >= 300 ? 'rejected'
        : error.code === 'AI_PROVIDER_EMPTY_RESPONSE' ? 'empty' : 'invalid'
    }
    await recordProviderResult({ ...identity, outcome: saved.pointer.httpStatus >= 200 && saved.pointer.httpStatus < 300 ? 'succeeded' : 'failed', result: saved.pointer })
    return withoutGoalEffects(() => prisma.$transaction(async tx => {
      await lockOwnedAttempt(tx, log.userId, identity.attemptId, identity.requestHash)
      if (await coverNoResultDecision(tx, identity.attemptId)) return 'closed'
      const current = await readCoverAdmission(tx, identity.attemptId)
      if (!current || await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `cover.assets:${current.parent.id}` } })) return 'retry'
      await writeCoverUnit(tx, identity.attemptId, outcome)
      if (work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, log.userId, current.input.chargeKey,
        { outcome: outcome === 'invalid' ? 'unknown' : outcome, deliveredImages: 0 })
      return 'closed'
    }))
  }
  return withoutGoalEffects(() => prisma.$transaction(async tx => {
    await lockOwnedAttempt(tx, log.userId, identity.attemptId, identity.requestHash)
    if (await readImageResponse(identity)) return 'retry'
    if (!await coverNoResultDecision(tx, identity.attemptId, true)) return 'retry'
    if (work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, log.userId, admitted.input.chargeKey, { outcome: 'unknown', deliveredImages: 0 })
    return 'closed'
  }))
}

/** Reuse the existing once-per-minute maintenance, two old opt-in attempts at
 * most. A DB claim survives process overlap; clearing the existing maintenance schedule
 * never claims zero upstream cost or changes existing user billing amounts. */
export async function reconcileYunshuImageResults(now = new Date()) {
  const cutoff = new Date(now.getTime() - windowMs())
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM ai_usage_logs
    WHERE provider_type = 'image' AND action = 'generateCoverImage'
      AND billing_status = 'pending_usage' AND usage_source = 'unknown'
      AND billing_snapshot->'yunshuImageRecovery' IS NOT NULL
      AND created_at <= ${cutoff}
      AND billing_retry_at <= ${now}
    ORDER BY created_at ASC, id ASC LIMIT 2
  `
  return Promise.all(rows.map(async row => {
    const claim = await prisma.aiUsageLog.updateMany({ where: { id: row.id, billingStatus: 'pending_usage', usageSource: 'unknown',
      billingRetryAt: { lte: now } },
      data: { billingRetryAt: new Date(now.getTime() + 90_000) } })
    if (!claim.count) return 'retry'
    try {
      const log = await prisma.aiUsageLog.findUnique({ where: { id: row.id } })
      if (!log) return 'not-owned'
      const result = !readYunshuImageRecoveryBinding(log.billingSnapshot) ? 'not-owned'
        : log.targetId?.startsWith('image:http:') ? await workshop(row.id) : await agent(row.id)
      // Original billing snapshots are immutable. Clear only this existing
      // maintenance schedule once evidence is closed or the file is sealed.
      if (result !== 'retry') await prisma.aiUsageLog.updateMany({ where: { id: row.id },
        data: { billingRetryAt: null } })
      return result
    } catch {
      // A temporary read/DB failure cannot authorize a refund or a POST.
      console.warn('[yunshu] 原图片定时恢复暂不可用')
      return 'retry'
    }
  }))
}
