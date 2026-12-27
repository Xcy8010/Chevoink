import { recordCreationFailure } from './creation-failure.js'
import { recordYunshuResponse } from './yunshu-request-link.js'
import { isYunshuImageEndpoint, readYunshuImageRecoveryBinding, recoverYunshuImageResponse, yunshuImageRecoveryBinding } from './yunshu-image-result.js'
import { setTimeout as delay } from 'node:timers/promises'
import { recordRefusalLead } from './governance-observation.js'
import { coverReferenceOrder, COVER_EDIT_BRIEF, COVER_REFERENCE_DESCRIPTION, coverImageBrief, coverImagePrompt } from './cover-design.js'
import { assertGovernanceAllowed } from './governance-access.js'
import { withCoverRequest } from './governance-cover-requests.js'
import { currentGoalExecution, withoutGoalEffects } from './agent/goal-context.js'
import { assertGoalProviderAdmission, reserveGoalUsageInTransaction, syncGoalLegacyUsage } from './agent/goal-budget.js'
import { assertGoalFence } from './agent/goal-fence.js'
import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma, DataAccessError } from './prisma.js'
import { creditTransaction } from './credit-policy.js'
import { confirmPrechargedMembershipCycleByKey } from './membership-wallet.js'
import { consumeCreditsInTransaction, recordImageRefundIntentInTransaction, reconcileCreditRefunds } from './credits.js'
import { createCoverAssetsInTransaction, recoverCoverAssetStorageData } from './data-access.js'
import { runtimeJson } from './agent/runtime-common.js'
import { coverRouteSchema } from './agent/runtime-cover-contract.js'
import { imagePriceSchema } from './billing/image-price.js'
import { imageBlobSchema, prepareImageResponseStorage, readImageResponse, storeImageResponse } from './agent/provider-image-storage.js'
import { coverImageFailureMayRetry, coverImageRequestEndpoint, coverImageRuntimes, parseCoverImageResponse, prepareCoverProviderRequest, readCoverReference, requestCoverImages, resolveCoverImageRuntime, type CoverImageRuntime } from './ai-service.js'
import { env } from '../config/env.js'
import { COVER_PROVIDER_REFUSAL_MESSAGE, contentPolicyEnabledForUser } from './generative-content-policy.js'
import type { GenerateCoverImageRequest, GenerateCoverImageResponse, WorkshopImageStatus } from '../../shared/contracts/index.js'

const inputSchema = z.object({ prompt: z.string(), size: z.string(), count: z.number().int().min(1).max(4),
  purpose: z.literal('illustration').optional(),
  novelId: z.string().nullable(), negativePrompt: z.string().nullable(), referenceImageUrl: z.string().optional(), additionalReferenceImageUrls: z.array(z.string().min(1)).min(1).max(3).optional(), editOriginal: z.literal(true).optional(),
}).strict().refine(input => (!input.additionalReferenceImageUrls && !input.editOriginal) || Boolean(input.referenceImageUrl))
const goalSchema = z.object({ goalId: z.string(), revision: z.number().int(), epoch: z.string().regex(/^\d+$/), userId: z.string(), novelId: z.string(), sessionId: z.string(), runId: z.string() }).strict()
// Requests admitted before the design update used this exact vision instruction.
const LEGACY_REFERENCE_DESCRIPTION = '请简短描述这张封面参考图的构图、色彩、光线和美术风格，供新作品封面参考。只描述画面，图中文字无需抄录。'
const snapshotSchema = z.object({ version: z.literal(1), request: inputSchema, routes: z.array(coverRouteSchema).min(1).max(8),
  goal: goalSchema.optional(), contentPolicy: z.literal(true).optional(), designBrief: z.string().optional(), referenceInstruction: z.string().optional(),
  attempts: z.array(z.string().uuid()).min(1).max(8), assetIds: z.array(z.string().uuid()).min(1).max(4), price: imagePriceSchema.optional(), amountMilli: z.number().int().min(0).max(2147483647),
}).strict().refine(value => value.routes.length === value.attempts.length && value.assetIds.length === value.request.count && value.amountMilli === (value.price?.amountMilli ?? 6000))
const reconciliation = () => new DataAccessError(409, 'IMAGE_RECONCILIATION_REQUIRED', '原图片请求需要核对，未重新生成。')
const chargeKey = (id: string) => 'image:http:' + id
async function lock(tx: Prisma.TransactionClient, userId: string, operationId: string) {
  const key = userId + ':' + operationId
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${key}))`
}
function publicRoute(route: z.infer<typeof coverRouteSchema>) {
  const url = new URL(route.baseUrl)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new DataAccessError(409, 'MODEL_ROUTES_INVALID', '图片线路地址不可用。')
  return route
}
function verifiedWork(operation: { inputSnapshot: Prisma.JsonValue; requestHash: string }) {
  const envelope = z.object({ work: snapshotSchema, hash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(operation.inputSnapshot)
  if (runtimeJson(envelope.work).hash !== envelope.hash || runtimeJson(envelope.work.request).hash !== operation.requestHash) throw reconciliation()
  return envelope.work
}

async function ownedWorkshopImage(userId: string, novelId: string, operationId: string) {
  const owned = await prisma.novel.findFirst({ where: { id: novelId, authorId: userId }, select: { id: true } })
  if (!owned) throw new DataAccessError(404, 'NOVEL_NOT_FOUND', '未找到作品。')
  const operation = await prisma.imageOperation.findUnique({ where: { userId_operationId: { userId, operationId } } })
  if (!operation) return null
  const work = verifiedWork(operation)
  if (work.goal || work.request.novelId !== novelId) throw reconciliation()
  return { operation, work }
}

// Read-only. Never dispatch, refund or disclose a route or prompt while checking a lost response.
export async function readWorkshopImageStatus(userId: string, novelId: string, operationId: string): Promise<WorkshopImageStatus> {
  const saved = await ownedWorkshopImage(userId, novelId, operationId)
  if (!saved) return { state: 'missing' }
  const { operation, work } = saved
  if (operation.state === 'succeeded') return { state: 'succeeded' }
  if (operation.state === 'prepared' && operation.routeIndex === 0) return { state: 'prepared', amountMilli: work.amountMilli }
  if (operation.state === 'prepared' || operation.state === 'route_failed') return { state: 'fallback' }
  if (operation.state !== 'failed') return { state: 'pending' }
  if (operation.errorCode === 'COVER_CONTENT_REFUSED') return { state: 'refused' }
  if (!work.amountMilli && ['IMAGE_GENERATION_FAILED', 'IMAGE_CANCELLED'].includes(operation.errorCode ?? '')) return { state: 'pending' }
  if (work.amountMilli) {
    const key = chargeKey(operation.id)
    const debit = await prisma.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } })
    const intent = debit && await prisma.creditRefundIntent.findUnique({ where: { originalEntryId: debit.id } })
    if (!intent?.settledAt || !z.object({ outcome: z.enum(['rejected', 'empty', 'source_missing']), deliveredImages: z.literal(0) }).safeParse(intent.evidence).success)
      return { state: 'pending' }
    const refund = await prisma.creditLedgerEntry.findUnique({ where: { idempotencyKey: 'refund:' + key } })
    if (!debit || debit.userId !== userId || debit.deltaMilli !== -work.amountMilli || debit.sourceType !== 'image_generation'
      || !refund || refund.userId !== userId || refund.kind !== 'refund' || refund.sourceType !== 'image_generation'
      || refund.deltaMilli !== work.amountMilli || !z.object({ originalEntryId: z.literal(debit.id) }).safeParse(refund.metadata).success) return { state: 'pending' }
  }
  return { state: 'retryable' }
}

// Recover the original response and finish storage. A status lookup can be
// stale by the time this runs, so only the server chooses the execution mode.
export async function recoverWorkshopImage(userId: string, novelId: string, operationId: string) {
  const saved = await ownedWorkshopImage(userId, novelId, operationId)
  if (!saved) throw new DataAccessError(404, 'IMAGE_OPERATION_MISSING', '未找到原请求，可以按原方案重新生成。')
  const request = saved.work.request
  return withCoverRequest(userId, undefined, signal => executeImageOperation(userId, {
    ...request, operationId, size: z.literal('768x1024').parse(request.size),
  }, signal, 'recovery'))
}

const needsGeneration = () => new DataAccessError(409, 'IMAGE_GENERATION_REQUIRED', '原请求尚未生成候选，请点击继续生成。')

export async function frozenAgentImage(userId: string, novelId: string, operationIds: string[]) {
  const operation = await prisma.imageOperation.findFirst({ where: { userId, operationId: { in: operationIds } }, orderBy: { createdAt: 'asc' } })
  if (!operation) return
  const work = verifiedWork(operation)
  if (work.request.novelId !== novelId) throw reconciliation()
  return { ...work.request, operationId: operation.operationId, size: z.literal('768x1024').parse(work.request.size) }
}

// Only closes a provably unposted illustration, under the very same lock
// as admission. A reset revokes the ticket even if no operation row exists.
// Never abandon an ambiguous or dispatched attempt based on its age.
export async function closeIdleIllustration(userId: string, operationId: string) {
  if (!operationId.startsWith('ink-art:')) return false
  const stopped = await creditTransaction(async tx => {
    await lock(tx, userId, operationId)
    const [ticket] = await tx.$queryRaw<{ dismissed: boolean; idle: boolean }[]>`
      SELECT dismissed, created <= now() - interval '3 minutes' AS idle
      FROM ink_assistant_drawings
      WHERE owner = ${userId} AND operation_id = ${operationId} AND asset_id IS NULL FOR UPDATE
    `
    if (!ticket || (!ticket.dismissed && !ticket.idle)) return false
    const op = await tx.imageOperation.findUnique({ where: { userId_operationId: { userId, operationId } } })
    if (op) {
      if (op.state !== 'prepared' && op.state !== 'route_failed') return false
      if (!ticket.dismissed && Date.now() - op.updatedAt.getTime() < 180000) return false
      const work = verifiedWork(op)
      if (work.request.purpose !== 'illustration' || work.goal || op.routeIndex >= work.attempts.length) return false
      const key = chargeKey(op.id)
      const debit = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } })
      const rejected = op.routeIndex + (op.state === 'route_failed' ? 1 : 0)
      for (const [index, id] of work.attempts.entries()) {
        const row = await tx.aiUsageLog.findUnique({ where: { id } })
        if (index >= rejected ? !!row : !row || row.userId !== userId || row.targetId !== key ||
          row.billingStatus !== 'provider_rejected' || row.usageSource !== 'fixed_unit') return false
      }
      if (!rejected && debit) return false
      if (rejected && work.amountMilli > 0) {
        if (!debit || debit.userId !== userId || debit.referenceId !== op.id || debit.kind !== 'usage' ||
          debit.deltaMilli !== -work.amountMilli || debit.sourceType !== 'image_generation' ||
          !z.object({ requestHash: z.literal(op.requestHash), imageOperationId: z.literal(op.id) }).safeParse(debit.metadata).success) return false
        await recordImageRefundIntentInTransaction(tx, userId, key, { outcome: 'rejected', deliveredImages: 0 })
      }
      await tx.imageOperation.update({ where: { id: op.id }, data: { state: 'failed', errorCode: 'INK_DRAWING_CLOSED' } })
    }
    await tx.$executeRaw`
      UPDATE ink_assistant_drawings SET dismissed = true WHERE owner = ${userId} AND operation_id = ${operationId}
    `
    return { refund: !!op && (op.routeIndex > 0 || op.state === 'route_failed') }
  })
  if (stopped && stopped.refund) await reconcileCreditRefunds({ userId, limit: 10 }).catch(() => undefined)
  return !!stopped
}

/** Used dispatch permits recover sealed responses; they never grant another HTTP. */
export async function executeImageOperation(userId: string, input: GenerateCoverImageRequest & { negativePrompt?: string | null }, signal?: AbortSignal, origin?: 'http' | 'recovery', bookTitle?: string, byline?: string,
  purpose?: 'illustration'): Promise<GenerateCoverImageResponse['data']> {
  return withoutGoalEffects(async () => {
  const goal = currentGoalExecution()
  if (goal && (goal.userId !== userId || goal.novelId !== input.novelId)) throw new DataAccessError(409, 'GOAL_SCOPE_MISMATCH', '图片请求与目标归属不一致。')
  const originalGoal = goal ? { ...goal, epoch: goal.epoch.toString() } : undefined
  const operationId = z.string().min(1).max(100).regex(/^[A-Za-z0-9:_-]+$/).parse(input.operationId)
  // Server-only purpose. Old workshop and Agent requests retain byte-for-byte
  // request identities. A standalone illustration has no default typography.
  if (purpose) {
    const source = input.referenceImageUrl
    const extra = input.additionalReferenceImageUrls
    if (goal || !origin || !operationId.startsWith('ink-art:') || input.novelId != null || input.negativePrompt ||
        input.count !== 1 || !input.prompt.trim() || !!source !== !!input.editOriginal ||
        source && !/^\/api\/ink-assistant\/uploads\/[0-9a-f-]{36}$/iu.test(source) ||
        extra && (!source || extra.length !== 1 || extra[0] !== source + '-aux')) throw reconciliation()
  }
  const request = inputSchema.parse({ prompt: input.prompt, size: input.size, count: input.count, ...(purpose ? { purpose } : {}),
    novelId: input.novelId ?? null, negativePrompt: input.negativePrompt ?? null,
    ...(input.referenceImageUrl ? { referenceImageUrl: input.referenceImageUrl } : {}),
    ...(input.additionalReferenceImageUrls ? { additionalReferenceImageUrls: input.additionalReferenceImageUrls } : {}),
    ...(input.editOriginal ? { editOriginal: true } : {}),
  })
  const requestHash = runtimeJson(request).hash
  const recoverOnly = origin === 'recovery'
  let operation = await creditTransaction(async tx => {
    await lock(tx, userId, operationId)
    const old = await tx.imageOperation.findUnique({ where: { userId_operationId: { userId, operationId } } })
    if (old) {
      if (old.requestHash !== requestHash) throw new DataAccessError(409, 'IMAGE_OPERATION_CONFLICT', '原操作编号已绑定不同图片请求。')
      return old
    }
    if (recoverOnly) throw reconciliation()
    if (purpose === 'illustration') {
      const { admitDrawing } = await import('./ink-assistant/private-art.js')
      if (!await admitDrawing(tx, userId, operationId)) throw new DataAccessError(409, 'INK_DRAWING_CLOSED', '画图请求已取消。')
    }
    await assertGovernanceAllowed(userId, 'agent', tx)
    const runtime = await resolveCoverImageRuntime(undefined, userId)
    const routes = coverImageRuntimes(runtime, request.editOriginal, Boolean(request.additionalReferenceImageUrls)).map(value => publicRoute(value.route))
    const contentPolicy = await contentPolicyEnabledForUser(userId, tx)
    const snapshot = snapshotSchema.parse({ version: 1, request, routes, designBrief: request.purpose === 'illustration' ? '' : [request.editOriginal ? COVER_EDIT_BRIEF : coverImageBrief(Boolean(request.referenceImageUrl), bookTitle, byline, request.prompt),
        coverReferenceOrder(1 + (request.additionalReferenceImageUrls?.length ?? 0), request.editOriginal)].filter(Boolean).join('\n'),
      ...(request.referenceImageUrl && !request.editOriginal && !request.additionalReferenceImageUrls ? { referenceInstruction: COVER_REFERENCE_DESCRIPTION } : {}),
      ...(originalGoal ? { goal: originalGoal } : {}), attempts: routes.map(() => randomUUID()), assetIds: Array.from({ length: input.count }, () => randomUUID()),
      ...(runtime.price ? { price: runtime.price } : {}), ...(contentPolicy ? { contentPolicy: true } : {}), amountMilli: runtime.price?.amountMilli ?? 6000 })
    return tx.imageOperation.create({ data: { userId, operationId, requestHash, inputSnapshot: runtimeJson({ work: snapshot, hash: runtimeJson(snapshot).hash }).value } })
  }).catch(async error => {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
    const saved = await prisma.imageOperation.findUnique({ where: { userId_operationId: { userId, operationId } } })
    if (!saved) throw error
    if (saved.requestHash !== requestHash) throw new DataAccessError(409, 'IMAGE_OPERATION_CONFLICT', '原操作编号已绑定不同图片请求。')
    return saved
  })
  const work = verifiedWork(operation)
  if (runtimeJson({ goal: work.goal ?? null }).hash !== runtimeJson({ goal: originalGoal ?? null }).hash) throw new DataAccessError(409, 'GOAL_SCOPE_MISMATCH', '原图片请求的目标执行身份不一致。')
  if (operation.requestHash !== requestHash) throw reconciliation()
  if (operation.state === 'succeeded') return operation.result as GenerateCoverImageResponse['data']
  if (operation.state === 'failed' && operation.errorCode === 'COVER_CONTENT_REFUSED') throw new DataAccessError(422, 'COVER_CONTENT_REFUSED', COVER_PROVIDER_REFUSAL_MESSAGE)
  if (operation.state === 'failed') throw new DataAccessError(502, operation.errorCode ?? 'IMAGE_GENERATION_FAILED', '图片生成未得到可用结果，原费用及退款已保留。')
  try {
  while (operation.routeIndex < work.routes.length) {
    const index = operation.routeIndex, route = work.routes[index], key = chargeKey(operation.id)
    const identity = { userId, attemptId: work.attempts[index], requestHash: createHash('sha256').update(requestHash + ':' + index + ':' + runtimeJson(route).hash).digest('hex') }
    const endpoint = coverImageRequestEndpoint(route, Boolean(request.referenceImageUrl))
    const supportsRecovery = isYunshuImageEndpoint(endpoint)
    const hasRefundIntent = async (tx: Prisma.TransactionClient) => {
      const debit = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } })
      return Boolean(debit && await tx.creditRefundIntent.findUnique({ where: { originalEntryId: debit.id } }))
    }
    const recoverOriginal = async (originalRuntime?: CoverImageRuntime) => {
      if (!supportsRecovery) return { kind: 'unavailable' as const, bound: false }
      const log = await prisma.aiUsageLog.findUnique({ where: { id: work.attempts[index] }, select: { userId: true, createdAt: true, billingSnapshot: true } })
      if (log?.userId !== userId) return { kind: 'unavailable' as const, bound: false }
      const binding = readYunshuImageRecoveryBinding(log.billingSnapshot)
      if (!binding || binding.endpoint !== endpoint) return { kind: 'unavailable' as const, bound: false }
      const deadline = log.createdAt.getTime() + env.aiImageTimeoutMs + 60_000
      if (await hasRefundIntent(prisma)) return { kind: 'unavailable' as const, bound: true, deadline: 0 }
      const runtime = originalRuntime ?? await resolveCoverImageRuntime(route).catch(error => {
        if (error instanceof DataAccessError) return null
        throw error
      })
      if (!runtime) return { kind: 'unavailable' as const, bound: true, deadline }
      const { modelConfigId: _id, modelConfigRevision: _revision, ...legacy } = runtime.route
      if (runtimeJson(route.modelConfigId ? runtime.route : legacy).hash !== runtimeJson(route).hash) return { kind: 'unavailable' as const, bound: true, deadline }
      let result = await recoverYunshuImageResponse(identity, binding, runtime.apiKey, deadline, signal, work.attempts[index])
      // Workshop requests have no executor cursor. Briefly poll the original
      // pending result; subsequent clicks retain the same operation ID.
      if (result.kind === 'pending' && Date.now() < deadline) {
        await delay(800, undefined, { signal })
        result = await recoverYunshuImageResponse(identity, binding, runtime.apiKey, deadline, signal, work.attempts[index])
      }
      return { ...result, bound: true, deadline }
    }
    if (operation.state === 'assets_saved') {
      const ids = z.object({ assetIds: z.array(z.string().uuid()).min(1).max(4) }).parse(operation.result).assetIds
      if (request.purpose === 'illustration') {
        if (ids.length !== 1 || ids[0] !== work.assetIds[0]) throw reconciliation()
        const original = await readImageResponse(identity)
        if (!original) throw reconciliation()
        const source = parseCoverImageResponse(original.pointer.httpStatus, original.body, work.contentPolicy, true)[0]
        if (!source) throw reconciliation()
        const { decodePrivateArt, sealPrivateArt, undeliverableArt } = await import('./ink-assistant/private-art.js')
        const data = await decodePrivateArt(source, signal).catch(async error => {
          if (undeliverableArt(error)) return null
          const { PublicHttpError } = await import('./public-http.js')
          if (error instanceof PublicHttpError && (error.status === 404 || error.status === 410)) return null
          throw error
        })
        const final = await creditTransaction(async tx => {
          await lock(tx, userId, operationId)
          const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
          if (current.state === 'succeeded' || current.state === 'failed') return current
          if (current.state !== 'assets_saved' || current.routeIndex !== index ||
            runtimeJson(current.result).hash !== runtimeJson(operation.result).hash || await hasRefundIntent(tx)) throw reconciliation()
          if (!data) {
            if (work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, userId, key, { outcome: 'source_missing', deliveredImages: 0 })
            return tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'failed', errorCode: 'COVER_STORAGE_SOURCE_MISSING' } })
          }
          const image = await sealPrivateArt(tx, userId, operationId, ids[0], data)
          const result = runtimeJson({ images: [image], providerMode: env.aiProviderMode }).value
          return tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'succeeded', result } })
        })
        if (final.state !== 'succeeded') {
          await reconcileCreditRefunds({ userId, limit: 10 }).catch(() => undefined)
          throw reconciliation()
        }
        return final.result as GenerateCoverImageResponse['data']
      }
      const images = []
      // An old assets_saved operation may have selected the URL from an item
      // that also contains exact embedded bytes. The immutable response is
      // still bound to this attempt; recovered bytes must match the old URL.
      const original = await readImageResponse(identity).catch(() => null)
      const prior = original && parseCoverImageResponse(original.pointer.httpStatus, original.body, work.contentPolicy)
      const embedded = original && parseCoverImageResponse(original.pointer.httpStatus, original.body, work.contentPolicy, true)
      for (const [position, id] of ids.entries()) {
        signal?.throwIfAborted()
        const sourceUrl = prior?.[position], dataUrl = embedded?.[position]
        const fallback = sourceUrl && dataUrl && sourceUrl !== dataUrl && dataUrl.startsWith('data:image/') ? { sourceUrl, dataUrl } : undefined
        try { images.push(await recoverCoverAssetStorageData(userId, id, fallback)) }
        catch (error) {
          if (!(error instanceof DataAccessError) || error.code !== 'COVER_STORAGE_SOURCE_MISSING') throw error
        }
      }
      const result = { images, providerMode: env.aiProviderMode }
      const finalized = await creditTransaction(async tx => {
        await lock(tx, userId, operationId)
        const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
        if (current.state === 'succeeded' || current.state === 'failed') return current
        if (current.state !== 'assets_saved' || current.routeIndex !== index) throw reconciliation()
        if (!images.length) {
          // A confirmed missing source is not a provider rejection. Only an
          // operation which never delivered any stored image is refundable.
          const rows = await tx.coverAsset.findMany({ where: { id: { in: ids }, ownerUserId: userId }, select: { imageUrl: true } })
          if (rows.length !== ids.length || rows.some(row => row.imageUrl.startsWith('/api/uploads/novel-covers/'))) throw reconciliation()
          if (work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, userId, key, { outcome: 'source_missing', deliveredImages: 0 })
          return tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'failed', errorCode: 'COVER_STORAGE_SOURCE_MISSING' } })
        }
        return tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'succeeded', result: runtimeJson(result).value } })
      })
      if (finalized.state === 'failed') {
        await reconcileCreditRefunds({ userId, limit: 10 }).catch(() => undefined)
        throw new DataAccessError(502, 'COVER_STORAGE_SOURCE_MISSING', '原始封面图片已失效，未交付的图片费用已登记退还。')
      }
      return finalized.result as GenerateCoverImageResponse['data']
    }
    let saved: Awaited<ReturnType<typeof readImageResponse>> = null
    if (['dispatched', 'unknown', 'received', 'route_failed'].includes(operation.state)) {
      const pointer = imageBlobSchema.safeParse(operation.result)
      try { saved = await readImageResponse(identity, pointer.success ? pointer.data : undefined) }
      catch (error) {
        if (!supportsRecovery || await readImageResponse(identity)) throw error
      }
      if (!saved) {
        const recovered = await recoverOriginal()
        if (recovered.kind === 'saved') {
          saved = pointer.success ? await readImageResponse(identity, pointer.data) : recovered.saved
        } else if (recovered.kind === 'pending') {
          throw new DataAccessError(409, 'IMAGE_RESULT_UNKNOWN', '原图片请求结果等待恢复。')
        } else if (recovered.bound && (operation.state === 'unknown' || ('deadline' in recovered && Date.now() >= recovered.deadline))) {
          // No deliverable original. Do not leave the same operation forever
          // pending, or automatically buy a replacement. Explicit next click
          // can create a new operation using the existing terminal error path.
          const failed = await creditTransaction(async tx => {
            await lock(tx, userId, operationId)
            const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
            if (current.routeIndex !== index || !['dispatched', 'unknown'].includes(current.state)) return false
            if (work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, userId, key, { outcome: 'unknown', deliveredImages: 0 })
            await tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'failed', errorCode: 'IMAGE_GENERATION_FAILED' } })
            return true
          })
          if (failed) {
            await reconcileCreditRefunds({ userId, limit: 10 }).catch(() => undefined)
            throw new DataAccessError(502, 'IMAGE_GENERATION_FAILED', '图片生成未得到可用结果，原费用及退款已保留。')
          }
        }
      }
      if (!saved) throw reconciliation()
    }
    if (operation.state === 'prepared') {
      if (recoverOnly) throw needsGeneration()
      signal?.throwIfAborted()
      await assertGovernanceAllowed(userId, 'agent')
      await assertGoalProviderAdmission(goal)
      const runtime = await resolveCoverImageRuntime(route)
      const { modelConfigId: _id, modelConfigRevision: _revision, ...legacy } = runtime.route
      if (runtimeJson(route.modelConfigId ? runtime.route : legacy).hash !== runtimeJson(route).hash) throw reconciliation()
      // A fallback already has a debit. Resolve its files inside the permit and refund boundary below.
      const privateEdit = request.purpose === 'illustration' && request.editOriginal
      async function readReference(path: string, original = false) {
        if (!privateEdit) return readCoverReference(path, userId, original ? request.novelId : undefined)
        const { readUpload } = await import('./ink-assistant/private-art.js')
        const buffer = await readUpload(prisma, userId, path)
        if (!buffer) throw new DataAccessError(400, 'COVER_REFERENCE_INVALID', '找不到原图，请再发一次。')
        return { buffer, mime: 'image/webp' }
      }
      const reference = (index === 0 || privateEdit) && request.referenceImageUrl
        ? await readReference(request.referenceImageUrl, true) : undefined
      const additional = (index === 0 || privateEdit) && request.additionalReferenceImageUrls
        ? await Promise.all(request.additionalReferenceImageUrls.map(url => readReference(url))) : undefined
      const recoveryBinding = yunshuImageRecoveryBinding(endpoint, identity.attemptId, runtime.apiKey)
      await prepareImageResponseStorage(identity)
      const permit = await creditTransaction(async tx => {
        await lock(tx, userId, operationId)
        const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
        if (current.state !== 'prepared' || current.routeIndex !== index) return false
        if (request.purpose === 'illustration') {
          const { admitDrawing } = await import('./ink-assistant/private-art.js')
          if (!await admitDrawing(tx, userId, operationId)) throw new DataAccessError(409, 'INK_DRAWING_CLOSED', '画图请求已取消。')
        }
        if (request.novelId && !await tx.novel.findFirst({ where: { id: request.novelId, authorId: userId, status: { not: 'archived' } }, select: { id: true } })) throw new DataAccessError(404, 'NOT_FOUND', '作品不存在或无权访问。')
        signal?.throwIfAborted()
        if (goal) {
          await reserveGoalUsageInTransaction(tx, 'legacy:' + work.attempts[index], 0, goal)
          const currentGoal = await tx.agentGoal.findUniqueOrThrow({ where: { id: goal.goalId } })
          if (['awaiting_input', 'awaiting_approval'].includes(currentGoal.phase)) throw new DataAccessError(409, 'GOAL_AUTHOR_INPUT_REQUIRED', '目标等待作者决定，不能派发新模型请求。')
        }
        if (index === 0) await consumeCreditsInTransaction(tx, { userId, amountMilli: work.amountMilli, kind: 'usage', sourceType: 'image_generation', idempotencyKey: key, deferMembershipActivation: true,
          referenceId: operation.id, ...(work.price ? { multiplierBps: work.price.effectiveMultiplierBps } : {}), metadata: { imageOperationId: operation.id, requestHash, routeIndex: index, ...(work.price ? { price: work.price, ...(work.price.activity ? { activity: work.price.activity } : {}) } : {}) } })
        await tx.aiUsageLog.create({ data: { id: work.attempts[index], userId, novelId: request.novelId, agentRunId: goal?.runId, providerType: 'image', providerMode: route.providerMode,
          providerName: route.provider, modelName: route.modelName, action: 'generateCoverImage', targetType: 'imageCharge', targetId: key, durationMs: 0,
          creditChargeMilli: 0, billingStatus: 'pending_usage', usageSource: 'unknown',
          ...(recoveryBinding ? { billingRetryAt: new Date(Date.now() + env.aiImageTimeoutMs + 60_000) } : {}), billingSnapshot: runtimeJson({ amountMilli: work.amountMilli, ...(work.price ? { price: work.price } : {}), ...(recoveryBinding ? { yunshuImageRecovery: recoveryBinding } : {}) }).value } })
        await tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'dispatched' } })
        return true
      })
      if (!permit) throw reconciliation()
      // Only the permit holder can call the vision or image provider.
      let imageDispatched = false
      try {
        // Older operations predate the design brief and must retain their original prompt.
        const imageRequest = work.designBrief ? { ...request, prompt: coverImagePrompt(request, work.designBrief) } : request
        const providerRequest = request.referenceImageUrl
          ? await prepareCoverProviderRequest(runtime, imageRequest, userId, signal, reference, work.referenceInstruction ?? LEGACY_REFERENCE_DESCRIPTION, ...(additional ? [additional] as const : []))
          : imageRequest
        signal?.throwIfAborted()
        imageDispatched = true
        const response = await requestCoverImages(runtime, providerRequest, signal, ...(recoveryBinding ? [identity.attemptId] as const : []))
        await recordYunshuResponse(response, userId, { kind: 'usage', id: work.attempts[index] })
        saved = await storeImageResponse(identity, response.status, response.body ?? (async function* () {})())
      } catch (error) {
        let pendingRecovery = Boolean(imageDispatched && recoveryBinding && signal?.aborted)
        if (imageDispatched && recoveryBinding && !signal?.aborted) {
          saved = await readImageResponse(identity)
          if (!saved) {
            const recovered = await recoverOriginal(runtime)
            if (recovered.kind === 'saved') saved = recovered.saved
            else pendingRecovery = recovered.kind === 'pending'
          }
        }
        if (!saved) {
          const referenceCode = error instanceof DataAccessError && error.code === 'AI_PROVIDER_QUOTA_EXCEEDED'
            ? error.code : 'COVER_REFERENCE_FAILED'
          await creditTransaction(async tx => {
            await lock(tx, userId, operationId)
            const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
            // A concurrent original-result recovery may already have committed.
            if (current.routeIndex !== index || !['dispatched', 'unknown'].includes(current.state)) return
            const failedOriginal = imageDispatched && recoveryBinding && !pendingRecovery
            await tx.imageOperation.update({ where: { id: operation.id }, data: { state: imageDispatched && !failedOriginal ? 'unknown' : 'failed',
              errorCode: imageDispatched ? failedOriginal ? 'IMAGE_GENERATION_FAILED' : 'IMAGE_RESULT_UNKNOWN' : referenceCode } })
            await tx.aiUsageLog.update({ where: { id: work.attempts[index] }, data: imageDispatched ? { billingStatus: 'pending_usage', usageSource: 'unknown' } :
              { billingStatus: 'provider_rejected', usageSource: 'fixed_unit', requestTokens: 0, responseTokens: 0 } })
            if (!pendingRecovery && work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, userId, key, { outcome: imageDispatched ? 'unknown' : 'rejected', deliveredImages: 0 })
          })
          if (!imageDispatched && !signal?.aborted) await recordCreationFailure({source:'cover',operationId:operation.id,userId,stage:'生成作品封面',code:referenceCode})
          if (goal) await syncGoalLegacyUsage(work.attempts[index])
          if (pendingRecovery) {
            if (signal?.aborted) throw error
            throw new DataAccessError(409, 'IMAGE_RESULT_UNKNOWN', '原图片请求结果等待恢复。')
          }
          await reconcileCreditRefunds({ userId, limit: 10 }).catch(() => undefined)
          if (imageDispatched && recoveryBinding && !signal?.aborted) throw new DataAccessError(502, 'IMAGE_GENERATION_FAILED', '图片生成未得到可用结果，原费用及退款已保留。')
          throw error
        }
      }
      await creditTransaction(async tx => {
        await lock(tx, userId, operationId)
        const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
        if (current.routeIndex !== index || !['dispatched', 'unknown'].includes(current.state)) throw reconciliation()
        await tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'received', result: saved!.pointer } })
      })
    }
    if (!saved) throw reconciliation()
    let urls: string[] = [], failure: DataAccessError | null = null
    try { urls = parseCoverImageResponse(saved.pointer.httpStatus, saved.body, work.contentPolicy, true).slice(0, request.count) }
    catch (error) { if (!(error instanceof DataAccessError)) throw error; failure = error }
    if (failure) {
      const retryable = coverImageFailureMayRetry(saved.pointer.httpStatus, failure.code), empty = failure.code === 'AI_PROVIDER_EMPTY_RESPONSE'
      const unknown = failure.code === 'AI_PROVIDER_TIMEOUT' || failure.code === 'AI_PROVIDER_INVALID_RESPONSE'
      const terminal = !retryable || index === work.routes.length - 1 || Boolean(signal?.aborted)
      await creditTransaction(async tx => {
        await lock(tx, userId, operationId)
        const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
        if (current.routeIndex !== index || !['dispatched', 'unknown', 'received', 'route_failed'].includes(current.state)) throw reconciliation()
        await tx.imageOperation.update({ where: { id: operation.id }, data: { state: unknown ? 'unknown' : terminal ? 'failed' : 'route_failed', result: saved!.pointer, errorCode: failure!.code } })
        await tx.aiUsageLog.update({ where: { id: work.attempts[index] }, data: { billingStatus: unknown ? 'pending_usage' : 'provider_rejected', usageSource: unknown ? 'unknown' : 'fixed_unit', requestTokens: unknown ? null : 0, responseTokens: unknown ? null : 0 } })
        if (terminal && work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, userId, key, { outcome: unknown ? 'unknown' : empty ? 'empty' : 'rejected', deliveredImages: 0 })
      })
      if (terminal && !unknown && !signal?.aborted) await recordCreationFailure({source:'cover',operationId:operation.id,userId,stage:'生成作品封面',code:failure.code})
      if (goal) await syncGoalLegacyUsage(work.attempts[index])
      await reconcileCreditRefunds({ userId, limit: 10 }).catch(() => undefined)
      if (failure.code === 'COVER_CONTENT_REFUSED') {
        await recordRefusalLead(userId, origin ? 'cover_http' : 'agent_cover', operation.id, goal?.runId)
        throw failure
      }
      signal?.throwIfAborted()
      if (unknown) throw reconciliation()
      if (terminal) throw failure
      if (recoverOnly) throw needsGeneration()
      operation = await creditTransaction(async tx => {
        await lock(tx, userId, operationId)
        const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
        if (current.routeIndex !== index || current.state !== 'route_failed') throw reconciliation()
        const debit = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } })
        if (!debit || debit.userId !== userId || debit.deltaMilli !== -work.amountMilli) throw reconciliation()
        return tx.imageOperation.update({ where: { id: operation.id }, data: { routeIndex: index + 1, state: 'prepared', result: Prisma.DbNull, errorCode: null } })
      })
      continue
    }
    signal?.throwIfAborted()
    const ids = work.assetIds.slice(0, urls.length)
    operation = await creditTransaction(async tx => {
      await lock(tx, userId, operationId)
      const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
      if (current.state === 'assets_saved' || current.state === 'succeeded') return current
      if (current.routeIndex !== index || !['dispatched', 'unknown', 'received'].includes(current.state)) throw reconciliation()
      if ((supportsRecovery || request.purpose === 'illustration') && await hasRefundIntent(tx)) throw reconciliation()
      signal?.throwIfAborted()
      if (goal) await assertGoalFence(tx, goal)
      if (request.purpose !== 'illustration') {
        await createCoverAssetsInTransaction(tx, { userId, ...request, imageUrls: urls, modelName: route.modelName }, work.assetIds)
      }
      await tx.aiUsageLog.update({ where: { id: work.attempts[index] }, data: { creditChargeMilli: work.amountMilli, billingStatus: 'observed', usageSource: 'fixed_unit', requestTokens: goal ? 0 : null, responseTokens: goal ? 0 : null } })
      if (work.amountMilli > 0) await confirmPrechargedMembershipCycleByKey(tx, userId, key)
      return tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'assets_saved', result: { assetIds: ids } } })
    })
    if (goal) await syncGoalLegacyUsage(work.attempts[index])
    if (operation.state === 'succeeded') return operation.result as GenerateCoverImageResponse['data']
  }
  throw reconciliation()
  } catch (error) {
    if (goal && error instanceof DataAccessError && ['GOAL_EXECUTION_FENCED', 'GOAL_BUDGET_EXHAUSTED', 'GOAL_AUTHOR_INPUT_REQUIRED'].includes(error.code)) {
      await creditTransaction(async tx => {
        await lock(tx, userId, operationId)
        const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
        // A prepared route has no dispatch permit. A previous complete rejection
        // may share the one original debit; stop it without another HTTP.
        if (current.state !== 'prepared') return
        await tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'failed', errorCode: error.code } })
        const key = chargeKey(operation.id), debit = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } })
        if (debit && work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, userId, key, { outcome: 'rejected', deliveredImages: 0 })
      })
      await reconcileCreditRefunds({ userId, limit: 10 }).catch(() => undefined)
    }
    if (!recoverOnly && signal?.aborted) {
      await creditTransaction(async tx => {
        await lock(tx, userId, operationId)
        const current = await tx.imageOperation.findUniqueOrThrow({ where: { id: operation.id } })
        if (['succeeded', 'assets_saved'].includes(current.state)) return
        if (current.state === 'unknown') return
        if (current.state === 'failed' && current.errorCode === 'COVER_CONTENT_REFUSED') return
        if (['dispatched', 'received'].includes(current.state)) {
          const pendingRoute = work.routes[current.routeIndex]
          if (pendingRoute && isYunshuImageEndpoint(coverImageRequestEndpoint(pendingRoute, Boolean(request.referenceImageUrl)))) {
            const log = await tx.aiUsageLog.findUnique({ where: { id: work.attempts[current.routeIndex] }, select: { billingSnapshot: true } })
            if (readYunshuImageRecoveryBinding(log?.billingSnapshot)) return
          }
        }
        await tx.imageOperation.update({ where: { id: operation.id }, data: { state: 'failed', errorCode: 'IMAGE_CANCELLED' } })
        const key = chargeKey(operation.id), debit = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } })
        if (debit && work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, userId, key, { outcome: 'unknown', deliveredImages: 0 })
      })
      await reconcileCreditRefunds({ userId, limit: 10 }).catch(() => undefined)
    }
    throw error
  }
  })
}

/** Read-only original paid workshop admission for the existing maintenance
 * sweep. Never prepares a route, invokes a tool, or grants a POST permit. */
export async function readPendingWorkshopImage(tx: Prisma.TransactionClient, usageId: string) {
  const log = await tx.aiUsageLog.findUnique({ where: { id: usageId } })
  const binding = readYunshuImageRecoveryBinding(log?.billingSnapshot)
  if (!log || !binding || !log.targetId?.startsWith('image:http:') || log.providerType !== 'image'
    || log.action !== 'generateCoverImage' || log.billingStatus !== 'pending_usage' || log.usageSource !== 'unknown') return null
  const operation = await tx.imageOperation.findUnique({ where: { id: log.targetId.slice('image:http:'.length) } })
  if (!operation || operation.userId !== log.userId || !['dispatched', 'unknown', 'received'].includes(operation.state)) return null
  const envelope = z.object({ work: snapshotSchema, hash: z.string() }).strict().safeParse(operation.inputSnapshot)
  if (!envelope.success) return null
  const work = envelope.data.work, index = operation.routeIndex, route = work.routes[index]
  if (!route || runtimeJson(work).hash !== envelope.data.hash || runtimeJson(work.request).hash !== operation.requestHash
    || work.attempts[index] !== log.id || binding.attemptId !== log.id || binding.endpoint !== coverImageRequestEndpoint(route, Boolean(work.request.referenceImageUrl))
    || !z.object({ amountMilli: z.literal(work.amountMilli) }).safeParse(log.billingSnapshot).success
    || log.novelId !== work.request.novelId || log.modelName !== route.modelName || log.providerMode !== route.providerMode || log.providerName !== route.provider) return null
  const debit = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: chargeKey(operation.id) } })
  const metadata = z.object({ imageOperationId: z.literal(operation.id), requestHash: z.literal(operation.requestHash) }).safeParse(debit?.metadata)
  if (!debit || !metadata.success || debit.userId !== log.userId || debit.referenceId !== operation.id || debit.kind !== 'usage'
    || debit.sourceType !== 'image_generation' || debit.deltaMilli !== -work.amountMilli
    || await tx.creditRefundIntent.findUnique({ where: { originalEntryId: debit.id } })) return null
  const identity = { userId: log.userId, attemptId: log.id,
    requestHash: createHash('sha256').update(operation.requestHash + ':' + index + ':' + runtimeJson(route).hash).digest('hex') }
  return { operation, work, route, identity, binding, log, debit }
}

/** No author task is resumed. A refund is only recorded for the exact
 * original operation which still has no delivery or earlier refund. */
export async function closePendingWorkshopImage(usageId: string) {
  return creditTransaction(async tx => {
    const initial = await readPendingWorkshopImage(tx, usageId)
    if (!initial) return false
    await lock(tx, initial.operation.userId, initial.operation.operationId)
    const current = await readPendingWorkshopImage(tx, usageId)
    if (!current) return false
    const saved = await readImageResponse(current.identity)
    let knownFailure: { code: string; status: number } | undefined
    if (saved) {
      try { parseCoverImageResponse(saved.pointer.httpStatus, saved.body, current.work.contentPolicy); return false }
      catch (error) {
        if (!(error instanceof DataAccessError)) throw error
        knownFailure = { code: error.code, status: saved.pointer.httpStatus }
      }
    } else if (current.operation.result || current.operation.state === 'received') return false
    const outcome = knownFailure ? knownFailure.code === 'AI_PROVIDER_EMPTY_RESPONSE' ? 'empty'
      : knownFailure.status >= 200 && knownFailure.status < 300 || [408, 504].includes(knownFailure.status) ? 'unknown' : 'rejected' : 'unknown'
    if (current.work.amountMilli > 0) await recordImageRefundIntentInTransaction(tx, current.log.userId, chargeKey(current.operation.id), { outcome, deliveredImages: 0 })
    await tx.imageOperation.update({ where: { id: current.operation.id }, data: { state: 'failed', errorCode: knownFailure?.code ?? 'IMAGE_GENERATION_FAILED' } })
    if (knownFailure && outcome !== 'unknown') await tx.aiUsageLog.update({ where: { id: usageId },
      data: { billingStatus: 'provider_rejected', usageSource: 'fixed_unit', requestTokens: 0, responseTokens: 0 } })
    return true
  })
}
