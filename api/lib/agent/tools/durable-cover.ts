import { recordYunshuResponse } from '../../yunshu-request-link.js'
import { readYunshuImageRecoveryBinding, recoverYunshuImageResponse, yunshuImageRecoveryBinding } from '../../yunshu-image-result.js'
import { env } from '../../../config/env.js'
import { createHash, randomUUID } from 'node:crypto'
import { assertGovernanceAllowed } from '../../governance-access.js'
import { recordRefusalLead } from '../../governance-observation.js'
import { z } from 'zod'
import { FIXED_NOVEL_COVER_SIZE } from '../../../../shared/contracts/index.js'
import { coverImageRuntimes, prepareCoverProviderRequest, coverImageFailureMayRetry, parseCoverImageResponse, requestCoverImages, resolveCoverImageRuntime, type CoverImageRuntime } from '../../ai-service.js'
import { COVER_PROVIDER_REFUSAL_MESSAGE, contentPolicyEnabledForUser } from '../../generative-content-policy.js'
import { consumeCreditsInTransaction, recordImageRefundIntentInTransaction, reconcileCreditRefunds } from '../../credits.js'
import { createCoverAssetsInTransaction, recoverCoverAssetStorageData } from '../../data-access.js'
import { DataAccessError, prisma } from '../../prisma.js'
import { withoutGoalEffects } from '../goal-context.js'
import { syncGoalDurableUsage } from '../goal-budget.js'
import { COVER_EDIT_BRIEF, coverReferenceOrder, coverByline, coverImageBrief } from '../../cover-design.js'
import { coverProviderPrompt, coverChargeKey, coverChildSchema, coverProjection, coverRequest, coverRouteWork, coverWorkSchema, type CoverWork } from '../runtime-cover-contract.js'
import { readCoverUnit, writeCoverUnit, readRefundedCoverNoResult, recordRefundedCoverNoResult, coverNoResultDecision } from '../runtime-cover-accounting.js'
import type { RuntimeTx } from '../runtime-common.js'
import { imageBlobSchema, prepareImageResponseStorage, readImageResponse, storeImageResponse } from '../provider-image-storage.js'
import { runtimeError, runtimeJson } from '../runtime-common.js'
import { withManuscriptRunLease, withRunLease, type RunLeaseToken } from '../runtime-lease.js'
import { prepareToolCursorOperation, readAdmittedToolOperation } from '../runtime-tool-cursor.js'
import { assertCurrentToolPolicy, prepareOperationInTransaction, prepareProviderAttempt, markProviderDispatchedInTransaction,
  recordProviderResult, lockOwnedAttempt, commitOperationEffect, recordToolFailure, recordToolFailureInTransaction,
  markProviderNotDispatchedInTransaction } from '../runtime-operations.js'
import { readPendingRunInputs } from '../live-run-input.js'
import { isPlainRunContinuation } from '../../../../shared/contracts/agent-queue.js'
import { failedToolResultSchema, readFailedToolResult, reduceExecutionReceipt } from '../runtime-reducer.js'
import { coverAttachments, coverGenerateTool, savedCoverPrompt } from './cover-tools.js'
import { enforceCoverTitleInPrompt } from './cover-prompt.js'
import { agentReviewReadbackEnabled } from '../chapter-review-rollout.js'
import { coverCandidateCount, readCoverGenerationSource, type CoverGenerationSource } from '../cover-generation-authority.js'
import { normalizeToolInput } from './input-validation.js'
import type { AgentTool, ToolContext, ToolResult } from './types.js'

function assertPublicRoute(route: CoverWork['route']) {
  const url = new URL(route.baseUrl)
  // Do not freeze embedded credentials into operation JSON. Legacy HTTP routes
  // retain their existing behavior; strict recovery must have a public identity.
  if (url.username || url.password || url.search || url.hash) return runtimeError('RUNTIME_INPUT_INVALID', '图片服务路由含不可持久化的认证参数。')
}

/** Every predecessor must have a sealed retryable result and a completed refund.
 * An unknown, cancellation, storage failure or incomplete refund cannot advance. */
async function assertRouteAdvance(tx: RuntimeTx, parentId: string, work: CoverWork, index: number) {
  if (!index) return
  const parent = await tx.agentOperation.findUniqueOrThrow({ where: { id: parentId } })
  for (let previous = 0; previous < index; previous++) {
    const operation = await tx.agentOperation.findUnique({ where: { taskRootId_operationKey: { taskRootId: parent.taskRootId, operationKey: `cover:${parentId}:${previous}` } }, include: { attempts: true } })
    const unit = operation?.attempts.length === 1 ? await readCoverUnit(tx, operation.attempts[0].id) : null
    const pointer = unit ? z.object({ result: imageBlobSchema }).parse(unit.attempt.result).result : null
    if (!unit || !pointer || !coverImageFailureMayRetry(pointer.httpStatus, unit.proof.outcome === 'empty' ? 'AI_PROVIDER_EMPTY_RESPONSE' : undefined)
      || unit.proof.outcome === 'images' || unit.input.workHash !== runtimeJson(work).hash) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原图片线路未确认失败，不能切换备用线路。')
    if (unit.work.amountMilli === 0) continue
    const refund = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: `refund:${unit.input.chargeKey}` } })
    const metadata = refund?.metadata as { originalEntryId?: string } | null
    if (!refund || refund.userId !== unit.debit.userId || refund.kind !== 'refund' || refund.sourceType !== 'image_generation'
      || refund.deltaMilli !== unit.work.amountMilli || metadata?.originalEntryId !== unit.debit.id) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原图片退款尚未完成，未请求备用线路。')
  }
}

async function prepareImage(ctx: ToolContext, lease: RunLeaseToken, parentId: string, work: CoverWork, index: number) {
  const routeWork = coverRouteWork(work, index)
  const operation = await withRunLease(lease, async tx => {
    const parent = await readAdmittedToolOperation(lease, { operationId: parentId, action: 'cover_generate', novelId: ctx.novelId, callId: ctx.callId }, tx)
    if (parent.operation.status !== 'prepared' || runtimeJson(parent.input.work).hash !== runtimeJson(work).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '封面工作与原调用不一致。')
    await assertCurrentToolPolicy(tx, lease, parent.operation)
    await assertRouteAdvance(tx, parentId, work, index)
    return prepareOperationInTransaction(tx, lease, { key: `cover:${parentId}:${index}`, kind: 'provider', action: 'cover_generate_image', parentOperationId: parentId,
      input: runtimeJson({ version: 1, parentInputHash: parent.operation.inputHash, workHash: runtimeJson(work).hash, chargeKey: coverChargeKey(parentId, index),
        ...(index ? { routeIndex: index } : {}), usageLogId: createHash('sha256').update(`cover:${parentId}:${index}`).digest('hex'), request: coverRequest(routeWork) }).value })
  })
  const input = coverChildSchema.parse(z.object({ input: z.unknown() }).parse(operation.inputSnapshot).input)
  const attempt = await prepareProviderAttempt(lease, { operationId: operation.id, attemptKey: '1', provider: routeWork.route.provider,
    model: routeWork.route.modelName, request: runtimeJson(input.request).value })
  return { operation, input, attempt }
}

async function refundNoResult(userId: string, attemptId: string, requestHash: string, chargeKey: string, outcome: 'rejected' | 'empty' | 'unknown') {
  const decided = await withoutGoalEffects(() => prisma.$transaction(async tx => {
    const attempt = await lockOwnedAttempt(tx, userId, attemptId, requestHash)
    if (!attempt.dispatchedAt) return runtimeError('RUNTIME_RECEIPT_INVALID', '未派发图片调用不能创建退款。')
    const debit = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: chargeKey } })
    if (!await coverNoResultDecision(tx, attemptId, true)) return false
    if (debit?.deltaMilli === 0) return true
    await recordImageRefundIntentInTransaction(tx, userId, chargeKey, { outcome, deliveredImages: 0 })
    return true
  }))
  if (decided) await withoutGoalEffects(() => reconcileCreditRefunds({ userId, limit: 10 })).catch(() => { /* Durable original obligation remains. */ })
  return decided
}

async function generateRoute(ctx: ToolContext, lease: RunLeaseToken, parentId: string, frozenWork: CoverWork, index: number) {
  const work = coverRouteWork(frozenWork, index)
  const prepared = await prepareImage(ctx, lease, parentId, frozenWork, index)
  const identity = { userId: ctx.userId, attemptId: prepared.attempt.id, requestHash: prepared.attempt.requestHash }
  let saved: Awaited<ReturnType<typeof readImageResponse>>
  const recoverOriginal = async (originalRuntime?: CoverImageRuntime) => {
    const log = await prisma.aiUsageLog.findUnique({ where: { id: prepared.input.usageLogId }, select: { userId: true, createdAt: true, billingSnapshot: true } })
    if (log?.userId !== ctx.userId) return null
    const binding = readYunshuImageRecoveryBinding(log.billingSnapshot)
    if (!binding) return null
    let runtime = originalRuntime
    if (!runtime) {
      const pool = await resolveCoverImageRuntime(work.route).catch(error => {
        if (error instanceof DataAccessError) return null
        throw error
      })
      if (!pool) return null
      runtime = work.route.routeId && pool.route.routeId !== work.route.routeId
        ? pool.fallbackRuntimes?.find(candidate => candidate.route.routeId === work.route.routeId) : pool
    }
    if (!runtime) return null
    const { modelConfigId: _id, modelConfigRevision: _revision, ...legacy } = runtime.route
    if (runtimeJson(work.route.modelConfigId ? runtime.route : legacy).hash !== runtimeJson(work.route).hash) return null
    const recovered = await recoverYunshuImageResponse(identity, binding, runtime.apiKey,
      log.createdAt.getTime() + env.aiImageTimeoutMs + 60_000, ctx.signal, prepared.input.usageLogId)
    if (recovered.kind === 'pending') return runtimeError('IMAGE_RESULT_UNKNOWN', '原封面请求结果等待恢复。')
    return recovered.kind === 'saved' ? recovered.saved : null
  }
  const noResult = { failure: true as const, retryable: false, refused: false }
  const closeRefunded = async () => {
    ctx.signal.throwIfAborted()
    if (!await refundNoResult(ctx.userId, identity.attemptId, identity.requestHash, prepared.input.chargeKey, 'unknown')) return false
    return withRunLease(lease, async tx => {
      await lockOwnedAttempt(tx, ctx.userId, identity.attemptId, identity.requestHash)
      return recordRefundedCoverNoResult(tx, identity.attemptId)
    })
  }
  // A late sealed provider result remains evidence, not a second delivery.
  if (await withRunLease(lease, tx => readRefundedCoverNoResult(tx, identity.attemptId))) return noResult
  if (await withRunLease(lease, tx => coverNoResultDecision(tx, identity.attemptId))) {
    if (await closeRefunded()) return noResult
    return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原封面退款尚未完成。')
  }
  if (['succeeded', 'failed'].includes(prepared.attempt.status)) {
    if (!prepared.attempt.resultHash || runtimeJson(prepared.attempt.result).hash !== prepared.attempt.resultHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '封面原响应损坏。')
    const pointer = z.object({ result: imageBlobSchema }).parse(prepared.attempt.result).result
    try { saved = await readImageResponse(identity, pointer) }
    catch (error) {
      // A missing original file may be restored from the same provider bytes;
      // never replace a corrupt/unreadable existing sealed response.
      if (await readImageResponse(identity) || !await recoverOriginal()) throw error
      saved = await readImageResponse(identity, pointer)
    }
  } else if (['dispatched', 'unknown'].includes(prepared.attempt.status)) {
    // File publication can precede a lost DB reply. Reconcile only this one
    // complete, sealed original response; absence never authorizes HTTP.
    saved = await readImageResponse(identity)
    if (!saved) saved = await recoverOriginal()
    if (!saved) {
      // A process may have died immediately after atomic charge+dispatch, before
      // its catch could journal the original no-result refund obligation.
      if (await closeRefunded()) return noResult
      return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原封面请求结果未知，退款义务已记录；未重新生成或扣费。')
    }
    await recordProviderResult({ ...identity, outcome: saved.pointer.httpStatus >= 200 && saved.pointer.httpStatus < 300 ? 'succeeded' : 'failed', result: saved.pointer })
  } else {
    if (prepared.attempt.status !== 'prepared') return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原封面调用已终止，未重新生成。')
    const pool = await resolveCoverImageRuntime(work.route)
    const runtime = work.route.routeId && pool.route.routeId !== work.route.routeId
      ? pool.fallbackRuntimes?.find(candidate => candidate.route.routeId === work.route.routeId) : pool
    if (!runtime) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '原图片备用线路已不可用，尚未派发。')
    const { modelConfigId: _currentId, modelConfigRevision: _currentRevision, ...legacyRoute } = runtime.route
    const comparableRoute = work.route.modelConfigId ? runtime.route : legacyRoute
    if (runtimeJson(comparableRoute).hash !== runtimeJson(work.route).hash) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '图片服务路由已变化，尚未派发。')
    ctx.signal.throwIfAborted()
    const payload = { prompt: coverProviderPrompt(work), size: work.size, count: work.count }
    // Resolve only owned local image bytes before the debit. Never invoke a vision fallback here.
    if (work.references) coverImageRuntimes({ ...runtime, fallbackRuntimes: [] }, true, work.references.length > 1)
    const providerRequest = work.references ? await prepareCoverProviderRequest(runtime, {
      ...payload, novelId: work.novelId, referenceImageUrl: work.references[0].url,
      additionalReferenceImageUrls: work.references.slice(1).map(item => item.url),
    }, ctx.userId, ctx.signal) : payload
    const recoveryBinding = yunshuImageRecoveryBinding(('edit' in providerRequest ? providerRequest.edit?.url : undefined) ?? runtime.route.baseUrl, identity.attemptId, runtime.apiKey)
    ctx.signal.throwIfAborted()
    await prepareImageResponseStorage(identity)
    const permit = await withManuscriptRunLease(lease, async tx => {
      await assertGovernanceAllowed(ctx.userId, 'agent', tx)
      const parent = await readAdmittedToolOperation(lease, { operationId: parentId, action: 'cover_generate', novelId: ctx.novelId, callId: ctx.callId }, tx)
      await assertCurrentToolPolicy(tx, lease, parent.operation)
      await assertRouteAdvance(tx, parentId, frozenWork, index)
      if (!await tx.novel.findFirst({ where: { id: work.novelId, authorId: ctx.userId, status: { not: 'archived' } }, select: { id: true } })) return runtimeError('RUNTIME_SCOPE_MISMATCH', '作品已不可用于生成封面。')
      const current = await tx.agentProviderAttempt.findUniqueOrThrow({ where: { id: prepared.attempt.id } })
      if (current.status !== 'prepared') return { dispatchGranted: false }
      const binding = { version: 1, taskRootId: lease.taskRootId, parentOperationId: parentId, parentInputHash: parent.operation.inputHash,
        operationId: prepared.operation.id, requestHash: current.requestHash, workHash: runtimeJson(frozenWork).hash, tariff: work.tariff,
        amountMilli: work.amountMilli, chargeKey: prepared.input.chargeKey }
      if (await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: prepared.input.chargeKey } })) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原图片扣费与派发状态不一致，未重复扣费。')
      const amendments = await readPendingRunInputs(tx, { userId: lease.userId, runId: lease.runId,
        sessionId: ctx.sessionId, novelId: ctx.novelId })
      if (amendments.some(input => !isPlainRunContinuation(input))) {
        const code = 'AUTHOR_INPUT_SUPERSEDED'
        const stopped = await markProviderNotDispatchedInTransaction(tx, { ...identity, code })
        if (stopped.status !== 'cancelled') return { dispatchGranted: false }
        const deferred = await recordToolFailureInTransaction(tx, lease, { operationId: parentId, inputHash: parent.operation.inputHash,
          code, output: '作者补充了新要求，未发出本次图片请求。请按最新消息继续。', summary: '已搁置生图' })
        return { deferred }
      }
      await consumeCreditsInTransaction(tx, { userId: ctx.userId, amountMilli: work.amountMilli, kind: 'usage', sourceType: 'image_generation', deferMembershipActivation: true,
        idempotencyKey: prepared.input.chargeKey, referenceId: prepared.operation.id, ...(work.version === 2 ? { multiplierBps: work.price.effectiveMultiplierBps } : {}), metadata: { novelId: work.novelId, agentCover: binding, ...(work.version === 2 ? { price: work.price, ...(work.price.activity ? { activity: work.price.activity } : {}) } : {}) } })
      await tx.aiUsageLog.create({ data: { id: prepared.input.usageLogId, userId: ctx.userId, novelId: work.novelId, agentRunId: parent.operation.originRunId,
        providerType: 'image', providerMode: work.route.providerMode, modelName: work.route.modelName, action: 'generateCoverImage', durationMs: 0,
        targetType: 'imageCharge', targetId: prepared.input.chargeKey, billingSnapshot: { amountMilli: work.amountMilli, ...(recoveryBinding ? { yunshuImageRecovery: recoveryBinding } : {}) },
        ...(recoveryBinding ? { billingRetryAt: new Date(Date.now() + env.aiImageTimeoutMs + 60_000) } : {}), creditChargeMilli: work.amountMilli, usageSource: 'unknown', billingStatus: 'pending_usage',
        billingEvidence: { taskRootId: lease.taskRootId, operationId: prepared.operation.id } } })
      const marked = await markProviderDispatchedInTransaction(tx, lease, current.id, 0)
      if (!marked.dispatchGranted) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原图片派发未能原子提交。')
      return marked
    })
    if (!('dispatchGranted' in permit)) return { failure: 'deferred' as const, retryable: false, receipt: permit.deferred }
    if (!permit.dispatchGranted) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原封面派发权已使用，未重复请求。')
    // No await/abort after the committed permit and before the single HTTP.
    // Transport/partial body/storage failure keeps the original attempt unknown.
    try {
      const response = await requestCoverImages(runtime, providerRequest, ctx.signal, ...(recoveryBinding ? [identity.attemptId] as const : []))
      await recordYunshuResponse(response, ctx.userId, { kind: 'usage', id: prepared.input.usageLogId })
      saved = await storeImageResponse(identity, response.status, response.body ?? (async function* () { /* Complete empty HTTP body. */ })())
    } catch (error) {
      // Publication may already have succeeded before a storage/DB exception.
      // Prefer the intact original, never refund or repeat a sealed response.
      // An unreadable store is not evidence of absence. Let its next owner
      // reconcile the same response; do not refund an unreadable sealed file.
      saved = await readImageResponse(identity)
      if (!saved) {
        if (ctx.signal.aborted) {
          // A paused opt-in cloud request can still complete in Yunshu.
          // Keep its original attempt recoverable; do not refund before GET.
          if (!recoveryBinding) await refundNoResult(ctx.userId, identity.attemptId, identity.requestHash, prepared.input.chargeKey, 'unknown').catch(() => undefined)
          throw error
        }
        saved = await recoverOriginal(runtime)
        if (!saved) {
          if (await closeRefunded()) return noResult
          throw error
        }
      }
    }
    // Failure here is result reconciliation, never a no-result refund/retry.
    await recordProviderResult({ ...identity, outcome: saved.pointer.httpStatus >= 200 && saved.pointer.httpStatus < 300 ? 'succeeded' : 'failed', result: saved.pointer })
  }
  if (!saved) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原图片响应尚未恢复。')
  // Original response may finish after another owner closed the no-result
  // refund. Keep its blob for investigation; do not create a late candidate.
  if (await prisma.$transaction(tx => readRefundedCoverNoResult(tx, identity.attemptId))) return noResult
  let urls: string[] = [], embeddedUrls: string[] = [], outcome: 'images' | 'empty' | 'rejected' | 'invalid' = 'images'
  let failureCode: string | undefined
  try {
    embeddedUrls = parseCoverImageResponse(saved.pointer.httpStatus, saved.body, work.contentPolicy, true).slice(0, work.count)
    const binding = await prisma.agentExecutionOutbox.findUnique({ where: { eventKey: `cover.assets:${parentId}` } })
    const prior = z.object({ providerOperationId: z.literal(prepared.operation.id), imageHashes: z.array(z.string()) }).safeParse(binding?.payload)
    const preferredHashes = embeddedUrls.map(url => createHash('sha256').update(url).digest('hex'))
    // New physical responses use embedded bytes when present. A legacy
    // candidate binding can only be interpreted using its original hashes.
    urls = prior.success && runtimeJson(prior.data.imageHashes).hash !== runtimeJson(preferredHashes).hash
      ? parseCoverImageResponse(saved.pointer.httpStatus, saved.body, work.contentPolicy).slice(0, work.count) : embeddedUrls
  }
  catch (error) {
    if (!(error instanceof DataAccessError)) throw error
    failureCode = error.code
    if (failureCode === 'COVER_CONTENT_REFUSED') await recordRefusalLead(ctx.userId, 'agent_cover', parentId, lease.runId)
    outcome = saved.pointer.httpStatus < 200 || saved.pointer.httpStatus >= 300 ? 'rejected'
      : failureCode === 'AI_PROVIDER_EMPTY_RESPONSE' ? 'empty' : 'invalid'
  }
  const closed = await withoutGoalEffects(() => prisma.$transaction(async tx => {
    await lockOwnedAttempt(tx, ctx.userId, identity.attemptId, identity.requestHash)
    if (await coverNoResultDecision(tx, identity.attemptId)) return true
    await writeCoverUnit(tx, identity.attemptId, outcome)
    if (outcome !== 'images' && work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, ctx.userId, prepared.input.chargeKey,
      { outcome: outcome === 'invalid' ? 'unknown' : outcome, deliveredImages: 0 })
    return false
  }))
  if (closed) {
    if (await closeRefunded()) return noResult
    return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原封面退款尚未完成。')
  }
  await syncGoalDurableUsage(identity.attemptId)
  if (outcome !== 'images') {
    await withoutGoalEffects(() => reconcileCreditRefunds({ userId: ctx.userId, limit: 10 })).catch(() => undefined)
    return { failure: true as const, retryable: coverImageFailureMayRetry(saved.pointer.httpStatus, failureCode), refused: failureCode === 'COVER_CONTENT_REFUSED' }
  }
  ctx.signal.throwIfAborted()
  const imageIds = work.assetIds.slice(0, urls.length)
  const newCandidates = await withManuscriptRunLease(lease, async tx => {
    const parent = await readAdmittedToolOperation(lease, { operationId: parentId, action: 'cover_generate', novelId: ctx.novelId, callId: ctx.callId }, tx)
    await assertCurrentToolPolicy(tx, lease, parent.operation)
    const eventKey = `cover.assets:${parentId}`, payload = { operationId: parentId, providerOperationId: prepared.operation.id,
      resultHash: (await tx.agentProviderAttempt.findUniqueOrThrow({ where: { id: identity.attemptId } })).resultHash!,
      assetIds: imageIds, imageHashes: urls.map(url => createHash('sha256').update(url).digest('hex')) }
    const old = await tx.agentExecutionOutbox.findUnique({ where: { eventKey } })
    if (old) {
      if (old.type !== 'cover.assets.persisted' || runtimeJson(old.payload).hash !== runtimeJson(payload).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '封面候选回执损坏。')
      const rows = await tx.coverAsset.findMany({ where: { id: { in: imageIds }, ownerUserId: ctx.userId, novelId: work.novelId } })
      if (rows.length !== imageIds.length || rows.some(row => row.prompt !== work.prompt || row.modelName !== work.route.modelName || row.sourceType !== 'ai_generated')) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原候选已删除或变化，未重新生成或补建。')
      return false
    }
    await createCoverAssetsInTransaction(tx, { userId: ctx.userId, novelId: work.novelId, prompt: work.prompt, count: work.count,
      modelName: work.route.modelName, imageUrls: urls }, work.assetIds)
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: lease.taskRootId, operationId: parentId,
      runId: parent.operation.originRunId, eventKey, type: 'cover.assets.persisted', payload } })
    return true
  })
  const images = [], missing: string[] = []
  let storagePending: DataAccessError | undefined
  for (const [index, id] of imageIds.entries()) {
    ctx.signal.throwIfAborted()
    // The existing asset hash binds the URL to this exact sealed response item.
    // Prefer its embedded bytes if the legacy binding was URL-only.
    const fallback = urls[index] !== embeddedUrls[index] && /^https?:\/\//.test(urls[index]) && embeddedUrls[index]?.startsWith('data:')
      ? { sourceUrl: urls[index], dataUrl: embeddedUrls[index] } : undefined
    try { images.push(await recoverCoverAssetStorageData(ctx.userId, id, fallback)) } catch (error) {
      if (!(error instanceof DataAccessError)) throw error
      if (error.code === 'COVER_STORAGE_SOURCE_MISSING') missing.push(id)
      else if (error.code === 'COVER_STORAGE_PENDING') storagePending = error
      else throw error
    }
  }
  if (images.length) return { failure: false as const, images }
  if (storagePending) throw storagePending
  if (missing.length === imageIds.length) {
    // Refund only fresh candidates with no prior projection or application,
    // whose original URLs all failed permanently before any local image existed.
    // Never refund an old asset which was possibly already delivered elsewhere.
    if (newCandidates && work.amountMilli > 0) {
      const refund = await withManuscriptRunLease(lease, async tx => {
        await lockOwnedAttempt(tx, ctx.userId, identity.attemptId, identity.requestHash)
        const original = await readCoverUnit(tx, identity.attemptId)
        const rows = await tx.coverAsset.findMany({ where: { id: { in: imageIds }, ownerUserId: ctx.userId, novelId: work.novelId },
          include: { novelAsCover: { select: { id: true } } } })
        if (!original || original.proof.outcome !== 'images'
          || await tx.agentEffectReceipt.findUnique({ where: { operationId: parentId } })
          || rows.length !== imageIds.length || rows.some(row => row.novelAsCover || row.imageUrl !== urls[imageIds.indexOf(row.id)])) return false
        await recordImageRefundIntentInTransaction(tx, ctx.userId, prepared.input.chargeKey, { outcome: 'source_missing', deliveredImages: 0 })
        return true
      })
      if (refund) await withoutGoalEffects(() => reconcileCreditRefunds({ userId: ctx.userId, limit: 10 })).catch(() => undefined)
    }
    return noResult
  }
  return { failure: false as const, images }
}

async function generate(ctx: ToolContext, lease: RunLeaseToken, parentId: string, work: CoverWork) {
  for (let index = 0; index <= (work.fallbackRoutes?.length ?? 0); index++) {
    ctx.signal.throwIfAborted()
    const result = await generateRoute(ctx, lease, parentId, work, index)
    if (!result.failure || !result.retryable || index === (work.fallbackRoutes?.length ?? 0)) return result
  }
  return runtimeError('RUNTIME_RECEIPT_INVALID', '图片线路池为空。')
}

export async function executeDurableCover(ctx: ToolContext, tool: AgentTool, raw: unknown): Promise<ToolResult> {
  const capability = ctx.durableCover
  if (!capability || tool.name !== 'cover_generate' || capability.lease.userId !== ctx.userId || capability.lease.runId !== ctx.runId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '封面生成缺少原任务能力。')
  const lease = { ...capability.lease }, normalize = (value: unknown) => Object.fromEntries(Object.entries(coverGenerateTool.parameters.parse(normalizeToolInput(tool, value))).filter(([, value]) => value !== undefined))
  const args = normalize(raw)
  type Admission = { work?: CoverWork; coverPair?: true; coverBriefHash?: string; source?: CoverGenerationSource
    coverConsentSource?: string; coverDenied?: boolean; authorBrief?: string; reuseOperationId?: string; retryWork?: CoverWork }
  const studio = ctx.agentReviewReadbackEnabled ?? agentReviewReadbackEnabled()
  const admission: Admission = await withRunLease(lease, async tx => {
    const old = await tx.agentOperation.findUnique({ where: { taskRootId_operationKey: { taskRootId: lease.taskRootId, operationKey: capability.operationKey } } })
    if (old) {
      if (runtimeJson(old.inputSnapshot).hash !== old.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '封面原工作损坏。')
      const frozen = z.object({ input: z.object({ work: coverWorkSchema.optional(), coverPair: z.literal(true).optional(), coverBriefHash: z.string().optional(), coverConsentSource: z.string().optional(), coverDenied: z.literal(true).optional(), reuseOperationId: z.string().optional() }) })
        .parse(old.inputSnapshot).input
      if (!frozen.work && !frozen.coverDenied && !frozen.reuseOperationId) return runtimeError('RUNTIME_RECEIPT_INVALID', '封面原工作损坏。')
      return frozen
    }
    // A returned no-result receipt is not permission to silently buy a new
    // image. A new author message or an explicit retry of that exact parent
    // is required, including historical tasks without the newer consent UI.
    const source = await readCoverGenerationSource(tx, ctx)
    const fresh = async () => {
      const used = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: 'cover-consent:' + source.sourceMessageId } })
      if (used?.operationId) return { reuseOperationId: used.operationId }
      // Older grants used a question event ID or no outbox key at all.
      // A real prepared work for this original turn still owns its result.
      if (source.originalRootId && !source.sourceMessageId.startsWith('live-')) {
        const prior = await tx.agentOperation.findFirst({ where: {
          taskRootId: source.originalRootId, action: 'cover_generate', kind: 'tool',
          inputSnapshot: { path: ['input', 'work', 'novelId'], equals: ctx.novelId },
        }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } })
        if (prior) return { reuseOperationId: prior.id }
      }
      return { source, ...(studio && { coverConsentSource: source.sourceMessageId, authorBrief: source.authorBrief }) }
    }
    const noResultEvents = await tx.agentExecutionOutbox.findMany({ where: { taskRootId: lease.taskRootId, type: 'cover.no_result.refunded' }, orderBy: { sequence: 'desc' } })
    if (noResultEvents.length) {
      const latest = noResultEvents[0]
      const payload = z.object({ attemptId: z.string() }).parse(latest.payload)
      const original = await readRefundedCoverNoResult(tx, payload.attemptId)
      if (!original) return { coverDenied: true as const }
      const newSource = await tx.agentMessage.findFirst({
        where: { id: source.sourceMessageId, role: 'user', createdAt: { gt: original.attempt.dispatchedAt! },
          run: { taskRootId: lease.taskRootId, userId: ctx.userId, novelId: ctx.novelId } }, select: { id: true },
      })
      if (newSource) return fresh()
      const retry = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `cover-author-retry:${lease.runId}` } })
      const claim = z.object({ sourceRunId: z.string(), pauseId: z.string(), parentOperationId: z.string() }).strict().safeParse(retry?.payload)
      if (!claim.success || !retry || retry.type !== 'cover.author_retry.authorized' || retry.taskRootId !== lease.taskRootId
        || retry.runId !== lease.runId || retry.operationId !== original.parent.id || claim.data.parentOperationId !== original.parent.id) return { coverDenied: true as const }
      const resume = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `resume:${claim.data.pauseId}` } })
      if (!resume || resume.type !== 'run.resume.queued' || resume.taskRootId !== lease.taskRootId || resume.runId !== lease.runId
        || !z.object({ sourceRunId: z.literal(claim.data.sourceRunId), runId: z.literal(lease.runId), pauseEventId: z.literal(claim.data.pauseId) }).safeParse(resume.payload).success) return { coverDenied: true as const }
      const priorReceipt = await tx.agentEffectReceipt.findUnique({ where: { operationId: original.parent.id } })
      if (!priorReceipt || runtimeJson(priorReceipt.result).hash !== priorReceipt.resultHash
        || !z.object({ toolResult: z.object({ outcome: z.literal('failed'), failureCode: z.literal('IMAGE_GENERATION_FAILED') }) }).safeParse(priorReceipt.result).success) return { coverDenied: true as const }
      const sourceMessageId = `retry:${lease.runId}`
      const used = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `cover-consent:${sourceMessageId}` }, select: { id: true } })
      const parsed = coverGenerateTool.parameters.parse(args)
      const priorArgs = z.object({ input: z.object({ args: z.object({ originalCoverAssetId: z.string().optional() }) }) }).parse(original.parent.inputSnapshot).input.args
      if (used || parsed.originalCoverAssetId !== priorArgs.originalCoverAssetId || runtimeJson(parsed.originalCoverAssetId ? [1] : parsed.referenceImageNumbers ?? []).hash !== runtimeJson(original.work.references?.map(ref => ref.number) ?? []).hash) return { coverDenied: true as const }
      return { source: { sourceMessageId, candidateCount: original.work.count === 2 ? 2 as const : 1 as const },
        coverConsentSource: sourceMessageId, authorBrief: original.work.prompt, retryWork: original.work }
    }
    return fresh()
  })
  let work = admission.work
  if (!work && !admission.coverDenied && !admission.reuseOperationId) {
    const novel = await prisma.novel.findFirst({ where: { id: ctx.novelId, authorId: ctx.userId }, select: { title: true, displayTitle: true, coverPrompt: true, author: { select: { nickname: true } } } })
    if (!novel) return runtimeError('RUNTIME_SCOPE_MISMATCH', '作品不存在或无权访问。')
    const parsed = coverGenerateTool.parameters.parse(args), count = coverCandidateCount(admission.coverConsentSource ? admission.source : undefined, parsed.count)
    if (!admission.retryWork && parsed.savedPromptHash) {
      admission.authorBrief = savedCoverPrompt(parsed.savedPromptHash, novel.coverPrompt)
      admission.coverConsentSource = admission.source!.sourceMessageId
    }
    const prompt = admission.authorBrief ?? enforceCoverTitleInPrompt(parsed.prompt.trim(), novel.title, novel.displayTitle)
    const urls = admission.retryWork ? (admission.retryWork.references ?? []).map(ref => ref.url) : await coverAttachments(ctx, parsed.referenceImageNumbers, admission.source?.imageMessageId ?? admission.source?.sourceMessageId, parsed.originalCoverAssetId)
    const references = urls?.length ? urls.map((url, i) => ({ number: parsed.referenceImageNumbers?.[i] ?? 1, url })) : undefined
    const runtime = await resolveCoverImageRuntime(undefined, ctx.userId)
    const routes = references ? coverImageRuntimes(runtime, true, references.length > 1) : [runtime, ...(runtime.fallbackRuntimes ?? [])]
    for (const candidate of routes) assertPublicRoute(candidate.route)
    const contentPolicy = await contentPolicyEnabledForUser(ctx.userId)
    work = coverWorkSchema.parse({ ...(runtime.price ? { version: 2, tariff: runtime.price.tariff, amountMilli: runtime.price.amountMilli, price: runtime.price } : { version: 1, tariff: 'image_call_6000_v1', amountMilli: 6000 }), novelId: ctx.novelId, title: admission.retryWork?.title ?? novel.title, displayTitle: admission.retryWork ? admission.retryWork.displayTitle : novel.displayTitle, prompt,
      ...(references && { references }),
      designBrief: admission.retryWork ? admission.retryWork.designBrief : [parsed.originalCoverAssetId ? COVER_EDIT_BRIEF : coverImageBrief(Boolean(references), novel.displayTitle?.trim() || novel.title, coverByline(novel.author.nickname), prompt),
        coverReferenceOrder(references?.length ?? 0)].filter(Boolean).join('\n'),
      count, size: FIXED_NOVEL_COVER_SIZE, assetIds: Array.from({ length: count }, () => randomUUID()), route: routes[0].route,
      ...(contentPolicy ? { contentPolicy: true } : {}),
      ...(routes.length > 1 ? { fallbackRoutes: routes.slice(1).map(candidate => candidate.route) } : {}) })
  }
  const coverBriefHash = admission.authorBrief ? runtimeJson(admission.authorBrief).hash : admission.coverBriefHash
  const prepare = (denied: boolean, tx?: RuntimeTx, reuseOperationId = admission.reuseOperationId) => prepareToolCursorOperation(lease, capability.cursor,
    { key: capability.operationKey, action: tool.name, callId: ctx.callId,
      effectDomain: 'metadata', targetId: lease.taskRootId, effectiveArgs: args, normalize, operationInput: runtimeJson({
        novelId: ctx.novelId, callId: ctx.callId, args,
        ...(reuseOperationId ? { reuseOperationId } : !denied && work ? { work } : {}),
        ...(!reuseOperationId && !denied && (admission.work ? admission.coverPair : admission.coverConsentSource && work?.count === 2) && { coverPair: true }),
        ...(!reuseOperationId && !denied && coverBriefHash && { coverBriefHash }),
        ...(!reuseOperationId && !denied && admission.coverConsentSource ? { coverConsentSource: admission.coverConsentSource } : {}),
        ...(denied ? { coverDenied: true } : {}),
      }).value }, tx)
  const key = admission.source?.sourceMessageId ?? admission.coverConsentSource
  const { prepared, reuseOperationId } = key ? await withRunLease(lease, async tx => {
    // Parent and child have distinct root locks. Serialize this shared author
    // turn, including the absence check, before either can acquire a permit.
    const eventKey = 'cover-consent:' + key
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${eventKey}))`
    const used = await tx.agentExecutionOutbox.findUnique({ where: { eventKey }, include: { operation: { select: { operationKey: true } } } })
    const reuseOperationId = used && (used.taskRootId !== lease.taskRootId || used.operation?.operationKey !== capability.operationKey)
      ? used.operationId ?? runtimeError('RUNTIME_RECEIPT_INVALID', '原封面操作关联缺失。') : undefined
    const prepared = await prepare(false, tx, reuseOperationId)
    if (!used) await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: lease.taskRootId,
      runId: lease.runId, operationId: prepared.operation.id, type: 'cover.work.bound', eventKey,
      payload: { sourceMessageId: key, ...(admission.source?.answerId && { answerId: admission.source.answerId }) } } })
    return { prepared, reuseOperationId }
  }) : { prepared: await prepare(Boolean(admission.coverDenied)), reuseOperationId: admission.reuseOperationId }
  if (admission.coverDenied || reuseOperationId) {
    const prior = reuseOperationId && await withRunLease(lease, tx => tx.agentOperation.findFirst({
      where: { id: reuseOperationId, kind: 'tool', action: 'cover_generate', taskRoot: { userId: ctx.userId, novelId: ctx.novelId } },
      include: { effectReceipt: true },
    }))
    const saved = prior && prior.effectReceipt
    if (reuseOperationId && (!prior || runtimeJson(prior.inputSnapshot).hash !== prior.inputHash
      || saved && runtimeJson(saved.result).hash !== saved.resultHash)) return runtimeError('RUNTIME_RECEIPT_INVALID', '封面原回执损坏。')
    const projection = saved && z.object({ toolResult: z.object({ output: z.string() }).passthrough() }).safeParse(saved.result)
    const receipt = saved && projection && projection.success && prior && prior.status === 'succeeded'
      ? await commitOperationEffect(lease, prepared.operation.id, prepared.operation.inputHash, async () => runtimeJson(saved.result).value)
      : await recordToolFailure(lease, { operationId: prepared.operation.id, inputHash: prepared.operation.inputHash,
        code: admission.coverDenied ? 'COVER_GENERATION_NOT_AUTHORIZED' : 'COVER_REQUEST_PENDING',
        output: admission.coverDenied ? '原封面请求未派发，保留原回执。' : '本次封面请求已存在，沿用原操作核对结果，不重复生成。', summary: '未生成新封面' })
    await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: prepared.operation.id })
    if (failedToolResultSchema.safeParse(receipt.result).success) return readFailedToolResult(receipt.result)
    return z.object({ toolResult: z.object({ output: z.string() }).passthrough() }).parse(receipt.result).toolResult as ToolResult
  }
  const admitted = await readAdmittedToolOperation(lease, { operationId: prepared.operation.id, action: tool.name, novelId: ctx.novelId, callId: ctx.callId })
  const frozen = coverWorkSchema.parse(admitted.input.work)
  let receipt = await withRunLease(lease, tx => tx.agentEffectReceipt.findUnique({ where: { operationId: prepared.operation.id } }))
  if (!receipt) {
    const generated = await generate(ctx, lease, prepared.operation.id, frozen)
    ctx.signal.throwIfAborted()
    if (generated.failure === 'deferred') {
      receipt = generated.receipt
    } else if (generated.failure && generated.refused) {
      receipt = await recordToolFailure(lease, { operationId: prepared.operation.id, inputHash: prepared.operation.inputHash,
        code: 'COVER_CONTENT_REFUSED', output: COVER_PROVIDER_REFUSAL_MESSAGE, summary: '封面请求已拒绝' })
    } else {
      const result: ToolResult = generated.failure ? { outcome: 'failed', failureCode: 'IMAGE_GENERATION_FAILED', output: '封面生成未得到可用图片，原请求及已有回执已保留；未重复生成。', summary: '封面生成未完成' }
        : coverProjection(generated.images)
      receipt = await commitOperationEffect(lease, prepared.operation.id, prepared.operation.inputHash, async () => runtimeJson({ toolResult: result }).value)
    }
  }
  if (runtimeJson(receipt.result).hash !== receipt.resultHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '封面投影回执损坏。')
  await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: prepared.operation.id })
  if (failedToolResultSchema.safeParse(receipt.result).success) return readFailedToolResult(receipt.result)
  return z.object({ toolResult: z.object({ output: z.string() }).passthrough() }).parse(receipt.result).toolResult as ToolResult
}
