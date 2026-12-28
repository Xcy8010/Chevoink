import { COVER_DESIGN_TIMEOUT_MS } from '../../shared/cover-prompt-timeout.js'
import { readAgentActivityTitle } from '../../shared/agent-activity-title.js'
import { hasAuthorUpdate, previewAuthorUpdate, takeAuthorUpdate } from './agent/author-updates.js'
import { inputUsageProfile } from './agent/input-usage.js'
import { sceneDraft, sceneSchema } from './agent/local-chapter-draft.js'
import { withCoverRequest } from './governance-cover-requests.js'
import { hasCoverScene } from '../../shared/cover-scene.js'
import { coverReferenceOrder, COVER_EDIT_BRIEF, COVER_EDIT_PROMPT, COVER_PROMPT_DESIGN, COVER_REFERENCE_DESCRIPTION, COVER_REFERENCE_GUIDANCE, coverByline, coverImageBrief, coverImagePrompt, withCoverByline } from './cover-design.js'
import { recordRefusalLead } from './governance-observation.js'
import { assertGovernanceAllowed } from './governance-access.js'
import { readCurrentModelPlan } from './model-plan.js'
import { imageModelForDisplay, publicImagePrice } from './billing/public-model-price.js'
import { AGENT_PROVIDER_REFUSAL_MESSAGE, COVER_PROMPT_CONTENT_POLICY, COVER_PROVIDER_REFUSAL_MESSAGE, contentPolicyEnabledForUser, coverRefusalMessage, isFullContentRefusal, usesAgentContentPolicy } from './generative-content-policy.js'
import { resolveSystemModelConfig } from './model-lifecycle.js'
import { decryptSecret } from './secret-box.js'
import { createHmac, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { requiresToolReasoning, toProviderMessages } from './agent/tool-turn-history.js'
import { textOnlyWebQuestionGuidance } from './agent/public-web-verification.js'
import { reviewResponseFormatPayload, type ReviewResponseFormat } from './ai-response-format.js'
import type { Prisma } from '@prisma/client'
import { currentGoalExecution, withGoalExecutionContext, withoutGoalEffects } from './agent/goal-context.js'
import { readGoalExecution } from './agent/goal-fence.js'
import { assertGoalProviderAdmission, reserveGoalUsage, syncGoalLegacyUsage } from './agent/goal-budget.js'
import { beginTextRequest, recordTextRequestFailure, type TextRequestRecord } from './text-request-trace.js'
import { isKnownTextRequestBilling, isKnownZeroTextRequestBilling } from './agent/text-request-billing.js'
import { SseDataDecoder, readWithIdleTimeout, finishSseBody } from './ai-sse.js'
import { buildResponsesToolRequest, createResponsesToolFrameAdapter, responsesUsageToChat } from './ai-responses-tools.js'
import { requiresResponsesToolProtocol, resolveResponsesEndpoint } from './ai-responses-route.js'
import type { ResponsesContinuation } from './ai-responses-continuation.js'
import { createNextPromptStream, isNovelSetupPredictionTurn, splitNextPrompt } from './agent/next-prompt.js'
import { recordYunshuResponse, yunshuResponseId } from './yunshu-request-link.js'
import { yunshuImageRequestHeaders } from './yunshu-image-result.js'
import { reviewReasoningForRoute, type ReviewReasoning } from './review-reasoning-capability.js'
import { providerPreviewBatchChars, providerPreviewBatchIntervalMs, providerPreviewMaxBatches } from './agent/runtime-provider-preview.js'
import { beginDurableChat, type DurableChatExecution } from './agent/runtime-provider.js'
import { validateModelCursor } from './agent/runtime-model-cursor.js'
import { PROVIDER_AUTH_ERROR_MESSAGE, PROVIDER_QUOTA_EXCEEDED_MESSAGE, PROVIDER_SERVICE_UNAVAILABLE_MESSAGE } from '../../shared/agent-interruption.js'
import type { ToolHistoryReceipt } from './agent/runtime-model-history.js'
import { unsafeCreditSnapshot } from './agent/tools/account-credit-snapshot.js'
import { withVerifiedCreditPages } from './agent/tools/account-credit-archive.js'
import { projectPersonalizedMessages, type PersonalizationContext } from './agent/personalization-context.js'
import { STALE_PERSONALIZATION_REQUEST } from './agent/runtime-personalization.js'
import type { settleProviderOperation } from './agent/runtime-settlement.js'
import { withLeaseHeartbeat } from './agent/runtime-heartbeat.js'
import { resolveDurableTokenPrice, resolveTokenPrice } from './billing/resolve-token-price.js'
import { effectiveModelMultiplier, type ModelPromotion } from '../../shared/model-promotion.js'

import { fetch as undiciFetch, Agent as UndiciAgent, FormData } from 'undici'
import { isLocalModelProvider } from '../../shared/local-model.js'
import { assertLocalModelReady, localModelFetch } from './local-model-transport.js'
import { withAgentModelConnection } from './agent-model-connection.js'
import { captureModelConnectionStop } from './agent/connection-owner.js'
import { LocalModelTransportError } from './local-model-broker.js'

import { prisma, DataAccessError } from './prisma.js'
import { env } from '../config/env.js'
import { invokeExactRouteWithRateLimitRetry, ModelRouteRejected, routeRejectionMayRetry, withModelRoutePool } from './model-route-pool.js'
import { isProviderQuotaError, isTransientStreamFailure, providerQuotaError } from './provider-quota-error.js'
import { getToolModelRuntime } from './tool-model-config.js'
import { selectWeightedModelRuntime, weightedRouteEvidence } from './model-weighted-routing.js'
import type { WeightedRouteSelection } from '../../shared/contracts/model-weighted-routes.js'
import { assignedTaskModel, resolveTextActionTask } from './agent/model-assignment-context.js'
import type {
  ChapterAssistRequest,
  GenerateCoverImageRequest,
  GenerateCoverPromptRequest,
  GenerateOutlineRequest,
} from '../../shared/contracts/index.js'
import { createCoverAssetsData, ensureNovelOwner } from './data-access.js'
import { assertCreditAccess, consumeCredits, consumeTokenCredits, reserveTokenCredits, getModelTierRuntime, getAuxiliaryModelRuntime, IMAGE_CALL_MILLI, recordImageRefundIntent, reconcileCreditRefunds } from './credits.js'
import { confirmPrechargedMembershipCycleByKey } from './membership-wallet.js'
import { FALLBACK_USAGE_POLICY, priceTokenEvidence } from './billing/reservation-policy.js'
import { tokenPriceSchema, frozenTokenPriceMatchesModel, operationModelMultiplier, type TokenPrice } from './billing/token-price.js'
import type { CreditModelTier } from '../../shared/contracts/index.js'
import {
  FANQIE_ALL_CATEGORIES,
  FANQIE_CONTENT_EMOTION_TAGS,
  FANQIE_CONTENT_PLOT_TAGS,
  FANQIE_CONTENT_ROLE_TAGS,
  FANQIE_CONTENT_WORLDVIEW_TAGS,
  FANQIE_PLOT_TAGS,
  FANQIE_ROLE_TAGS,
  FANQIE_THEME_TAGS,
  sanitizePublishAdvice,
  type PublishAdvice,
} from '../../shared/contracts/index.js'

type TextCompletionOptions = {
  /** Internal structured review contract; capability checked at the final route. */
  responseFormat?: ReviewResponseFormat
  coverContentPolicy?: boolean
  signal?: AbortSignal
  userId: string
  action: string
  novelId?: string | null
  chapterId?: string | null
  /** Server-owned run identity for an isolated, consent-bound check. */
  agentRunId?: string | null
  targetType?: string
  targetId?: string | null
  temperature?: number
  /** 思考强度按调用覆盖：简单分类/打标类任务用 low 提速，默认走 env 全局值 */
  reasoningEffort?: import('../../shared/contracts/credits.js').ModelReasoningEffort
  /** A separately confirmed selection, e.g. a frozen style-learning job. */
  explicitModelSelection?: boolean
  /** Server-only restriction: no route pool or HTTP retry. It grants no fee,
   * reservation, model or price authority. */
  singlePhysicalRequest?: true
  modelTier?: CreditModelTier
  /** Explicit original operation/job price; runtime caches alone grant no price authority. */
  operationPrice?: TokenPrice
  /** Server-resolved runtime only; never accept provider credentials from tool arguments. */
  modelRuntime?: Awaited<ReturnType<typeof getModelTierRuntime>>
  multiplierBps?: number
  /** 每次调用的输出 token 上限：仅在显式传入时随请求下发 max_tokens；不传则保持历史行为（交由供应商默认）。 */
  maxOutputTokens?: number
  /** 有界评审调用（critic/独立复核）。网关可按模型特性收紧采样：输出契约不变，仅影响过程开销。 */
  localStudioStream?: boolean
  boundedReview?: boolean
  /** Server-only consent-bound request. Never deserialize this from tool args. */
  authorizedRequest?: {
    price: TokenPrice
    inputTokenCeiling: number
    maxCreditMilli: number
    beforeDispatch: () => Promise<void>
    /** Authenticated exact answer on the original continuity operation. */
  }
  /** Actual observed transport payload, including incomplete SSE; completeness and usage remain separate. */
  onObservedCompletion?: (value: { usageId: string; content: string; finishReason: string | null; toolCalls: unknown[]; transportComplete?: false }) => void
  /** Server-only request ownership journal; must commit before provider send. */
  beforeProviderDispatch?: (usageId: string) => Promise<void>
}

function ensureTextProviderConfigured(apiKey?: string | null) {
  if ((!env.aiTextApiKeyConfigured || !env.aiTextApiKey) && !apiKey) {
    throw new DataAccessError(503, 'AI_TEXT_PROVIDER_UNAVAILABLE', '文本模型尚未配置。')
  }
}

function ensureImageProviderConfigured(apiKey: string) {
  if (!apiKey) {
    throw new DataAccessError(503, 'AI_IMAGE_PROVIDER_UNAVAILABLE', '图片模型尚未配置。')
  }
}

/** 生图专用连接池：头/体超时都放宽到 aiImageTimeoutMs，避免慢响应被默认 5 分钟限制中断 */
const imageFetchAgent = new UndiciAgent({
  headersTimeout: env.aiImageTimeoutMs,
  bodyTimeout: env.aiImageTimeoutMs,
  // undici 8 默认开启 HTTP/2；生图提供方按 HTTP/1.1 语义放宽超时，保持既有行为显式关闭 H2。
  allowH2: false,
})

/**
 * 少数 OpenAI-compatible 网关不会返回 usage。此时不能把一次真实调用记成 0 Credits；
 * 中文按每个非 ASCII 字符约 1 token、ASCII 按约 4 字符 1 token 做保守估算。
 * Provider 返回 usage 时始终以真实值为准。
 */
function estimateTokenCount(value: string): number {
  let ascii = 0
  let nonAscii = 0
  for (const character of value) {
    if (character.codePointAt(0)! <= 0x7f) ascii += 1
    else nonAscii += 1
  }
  return Math.max(1, Math.ceil(ascii / 4 + nonAscii))
}

/** Enrich a settled estimate without reopening it or replacing a confirmed report.
 * A partial frame can fill a missing side, but must never erase the other side. */
async function saveLateTokenObservation(identity: Prisma.AiUsageLogWhereInput, observation: {
  requestTokens: number | null; responseTokens: number | null
  promptCacheHitTokens: number | null; promptCacheMissTokens: number | null; durationMs?: number
}) {
  const { requestTokens, responseTokens, promptCacheHitTokens, promptCacheMissTokens, durationMs } = observation
  if (requestTokens === null && responseTokens === null) return
  const complete = requestTokens !== null && responseTokens !== null
  await prisma.aiUsageLog.updateMany({
    where: { ...identity, providerType: 'text', billingStatus: 'settled', usageSource: { not: 'reported' },
      ...(!complete && (requestTokens !== null ? { requestTokens: null } : { responseTokens: null })) },
    data: { requestTokens: requestTokens ?? undefined, responseTokens: responseTokens ?? undefined,
      promptCacheHitTokens: promptCacheHitTokens ?? undefined, promptCacheMissTokens: promptCacheMissTokens ?? undefined,
      ...(complete ? { usageSource: 'reported' } : {}), durationMs },
  })
}

async function recordUsage(input: {
  imageCharge?: { chargeKey: string; amountMilli: number }
  preparedUsageId?: string
  usageSource?: 'reported' | 'estimated' | 'unknown'
  userId: string
  providerType: 'text' | 'image'
  action: string
  modelName: string
  novelId?: string | null
  chapterId?: string | null
  targetType?: string
  targetId?: string | null
  agentRunId?: string | null
  providerName?: string | null
  requestTokens?: number | null
  responseTokens?: number | null
  turn?: number | null
  promptCacheHitTokens?: number | null
  promptCacheMissTokens?: number | null
  durationMs: number
  modelTier?: CreditModelTier | null
  multiplierBps?: number
}) {
  return withoutGoalEffects(async () => {
  const data = {
      userId: input.userId,
      novelId: input.novelId ?? null,
      chapterId: input.chapterId ?? null,
      coverAssetId: null,
      targetType: input.targetType ?? input.providerType,
      targetId: input.targetId ?? null,
      providerType: input.providerType,
      providerMode: env.aiProviderMode,
      providerName: input.providerName ?? null,
      modelName: input.modelName,
      action: input.action,
      requestTokens: input.requestTokens ?? null,
      responseTokens: input.responseTokens ?? null,
      turn: input.turn ?? null,
      promptCacheHitTokens: input.promptCacheHitTokens ?? null,
      promptCacheMissTokens: input.promptCacheMissTokens ?? null,
      agentRunId: input.agentRunId ?? null,
      modelTier: input.modelTier ?? null,
      multiplierBps: input.multiplierBps ?? 10000,
      durationMs: input.durationMs,
      usageSource: input.usageSource ?? null,
      ...(input.preparedUsageId ? { billingRetryAt: null } : {}),
      billingStatus: input.preparedUsageId ? input.modelTier === 'custom' ? 'exempt'
        : input.usageSource === 'unknown' && (input.requestTokens == null || input.responseTokens == null) ? 'pending_usage' : 'observed' : null,
      ...(input.imageCharge ? { billingSnapshot: input.imageCharge, creditChargeMilli: input.imageCharge.amountMilli,
        billingStatus: 'observed' } : {}),
  }
  const preparedId = input.preparedUsageId
  const identity = { userId: input.userId, providerType: input.providerType, modelName: input.modelName, action: input.action }
  const usageLog = preparedId
    ? await prisma.aiUsageLog.update({ where: { id: preparedId, ...identity, billingStatus: { not: 'settled' } }, data })
      .catch(async (error: unknown) => {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2025') throw error
        // The sweep may have settled an estimate during the stream. Keep its
        // terminal state even if this process stops immediately after the write.
        const settled = { id: preparedId, ...identity, billingStatus: 'settled', targetId: data.targetId,
          modelTier: data.modelTier, multiplierBps: data.multiplierBps }
        await saveLateTokenObservation(settled, data)
        return prisma.aiUsageLog.findUniqueOrThrow({ where: settled })
      })
    : await prisma.aiUsageLog.create({ data })
  if (usageLog.billingStatus !== 'settled' && input.providerType === 'text' && input.modelTier !== 'custom'
    && !(input.preparedUsageId && input.usageSource === 'unknown' && (input.requestTokens == null || input.responseTokens == null))) {
    try {
      const charged = await consumeTokenCredits({
        userId: input.userId,
        usageLogId: usageLog.id,
        requestTokens: input.requestTokens ?? 0,
        responseTokens: input.responseTokens ?? 0,
        modelTier: input.modelTier ?? 'speed',
        multiplierBps: input.multiplierBps ?? 10000,
        referenceId: input.targetId ?? usageLog.id,
      })
      usageLog.creditChargeMilli = charged.chargedMilli
    } catch (error) {
      // The observation is already durable. Do not throw away paid output or
      // generate it again merely because settlement needs to retry.
      if (!input.preparedUsageId) throw error
      await prisma.aiUsageLog.updateMany({ where: { id: usageLog.id, billingStatus: { in: ['observed', 'pending_settlement'] } },
        data: { billingStatus: 'pending_settlement', billingRetryAt: new Date(Date.now() + 30_000) } }).catch(() => undefined)
      console.error('[credits] 已保存模型结果的用量等待结算重试', { usageLogId: usageLog.id })
    }
    // 30 CR01: zero remaining balance governs the NEXT paid request. This
    // response is already generated and its usage saved; discarding it loses tool args
    // and makes continuation repeat paid work. All public generation entrypoints
    // retain assertCreditAccess before contacting the provider.
  }
  await syncGoalLegacyUsage(usageLog.id)
  return usageLog
  })
}

/** Save the rate before contacting a provider. A later configuration change
 * cannot reprice this call. No charge or guessed usage is recorded here. */
async function prepareTextUsage(input: {
  userId: string; action: string; modelName: string; modelTier: CreditModelTier; multiplierBps: number;
  novelId?: string | null; chapterId?: string | null; targetType?: string; targetId?: string | null;
  agentRunId?: string | null; turn?: number | null; providerName?: string | null;
  inputEstimate: number; maxOutput: number; operationPrice?: TokenPrice; frozenPrice?: TokenPrice; routeEvidence?: Prisma.InputJsonObject;
}) {
  const { inputEstimate, maxOutput, frozenPrice, operationPrice, routeEvidence, ...identity } = input
  const price = frozenPrice || operationPrice ? tokenPriceSchema.parse(frozenPrice ?? operationPrice) : input.modelTier === 'custom' ? { version: 'byok-exempt' }
    : await resolveTokenPrice(input.modelTier, input.multiplierBps, { freshOperation: true, userId: input.userId })
  if (!frozenPrice && !operationPrice && 'multiplierBps' in price) identity.multiplierBps = operationModelMultiplier(price, identity.multiplierBps)
  if (frozenPrice && !frozenTokenPriceMatchesModel(frozenPrice, input.modelTier, input.multiplierBps)) {
    throw new DataAccessError(409, 'TEXT_REQUEST_PRICE_CONFLICT', '本次检查的冻结费率与当前模型不一致。')
  }
  const data: import('@prisma/client').Prisma.AiUsageLogUncheckedCreateInput = { ...identity, targetType: input.targetType ?? 'text',
    providerType: 'text', providerMode: env.aiProviderMode, durationMs: 0,
    billingEvidence: { ...routeEvidence, policy: FALLBACK_USAGE_POLICY, inputEstimate, outputEstimate: 0, responseObserved: false },
    billingSnapshot: price, usageSource: 'prepared', billingStatus: frozenPrice ? 'authorized_pending' : 'prepared' }
  const prepared = await prisma.aiUsageLog.create({ data })
  try {
    await reserveGoalUsage(`legacy:${prepared.id}`, inputEstimate + maxOutput)
    if (input.modelTier !== 'custom') await reserveTokenCredits(input.userId, prepared.id, inputEstimate, maxOutput, frozenPrice ? {
      price: frozenPrice, newCallId: input.targetId!, runId: input.agentRunId!, novelId: input.novelId!, chapterId: input.chapterId!,
    } : undefined)
  } catch (error) { await markUnobservedUsage(prepared.id, false); throw error }
  return prepared
}

async function markUnobservedUsage(id: string | undefined, dispatched = true, authorizationHeld = false) {
  if (!id) return
  await prisma.aiUsageLog.updateMany({ where: { id, billingStatus: { in: ['prepared', 'authorized_pending'] } },
    data: { usageSource: 'unknown', billingRetryAt: null, billingStatus: dispatched ? authorizationHeld ? 'pending_authorization' : 'pending_usage' : 'not_dispatched',
      ...(!dispatched ? { reservedCreditMilli: 0, reservationExpiresAt: null } : {}) } }).catch(() => undefined)
  await syncGoalLegacyUsage(id)
}

async function assertPreparedConnectionIsCurrent(userId: string, usageId: string) {
  const row = await prisma.aiUsageLog.findUnique({ where: { id: usageId, userId }, select: { billingStatus: true, reservationExpiresAt: true } })
  if (!row || row.billingStatus !== 'prepared' || row.reservationExpiresAt && row.reservationExpiresAt.getTime() <= Date.now()) {
    throw new DataAccessError(409, 'TEXT_REQUEST_RESERVATION_EXPIRED', '本次模型请求的原额度预留已结束。')
  }
}

/** An HTTP status/token shape is only a candidate. Automatic replay requires
 * the exact original account row to have reached known, zero-charge billing;
 * recordUsage may have retained an observation with settlement still pending. */
async function hasKnownZeroProviderRejection(id: string | undefined, userId: string, status: number): Promise<boolean> {
  if (!id) return false
  const usage = await prisma.aiUsageLog.findUnique({ where: { id, userId }, select: {
    usageSource: true, billingStatus: true, requestTokens: true, responseTokens: true,
    reservedCreditMilli: true, creditChargeMilli: true, promptCacheHitTokens: true, promptCacheMissTokens: true, billingEvidence: true,
  } }).catch(() => null)
  if (!usage || !isKnownZeroTextRequestBilling(usage)) return false
  if (usage.billingStatus === 'provider_rejected') return true
  // Preserve the real HTTP rejection separately from successful empty 0/0
  // output. Later review consumers must not infer this fact from price alone.
  const evidence = usage.billingEvidence && typeof usage.billingEvidence === 'object' && !Array.isArray(usage.billingEvidence)
    ? usage.billingEvidence as Record<string, unknown> : {}
  if (evidence.responseObserved === true) return false
  const recorded = await prisma.aiUsageLog.updateMany({ where: { id, userId, billingStatus: usage.billingStatus,
    usageSource: 'reported', requestTokens: 0, responseTokens: 0, creditChargeMilli: 0, reservedCreditMilli: 0 },
    data: { billingEvidence: { ...evidence, providerRejection: { status } } as Prisma.InputJsonValue } }).catch(() => null)
  return recorded?.count === 1
}

async function saveOutputEvidence(id: string, inputEstimate: number, output: string, routeEvidence?: Prisma.InputJsonObject, streamIdleMs?: number) {
  if (!output) return
  await prisma.aiUsageLog.updateMany({ where: { id, billingStatus: { in: ['prepared', 'authorized_pending'] } }, data: {
    // A stream may outlive its reservation. Defer only the fallback sweep,
    // never the release of funds or the processing of an actual receipt.
    ...(streamIdleMs ? { billingRetryAt: new Date(Date.now() + streamIdleMs + 1000) } : {}),
    billingEvidence: { ...routeEvidence, policy: FALLBACK_USAGE_POLICY, inputEstimate, outputEstimate: estimateTokenCount(output), responseObserved: true },
  } })
}

/** Accept SSE when supported and JSON from compatible non-streaming gateways.
 * Persist only counts, never manuscript text or credentials, for interruption billing. */
async function readAuxiliaryResponse(response: Response, userId: string, usageId: string, inputEstimate: number, custom: boolean, authorizationHeld = false,
  onObservedCompletion?: TextCompletionOptions['onObservedCompletion'], routeEvidence?: Prisma.InputJsonObject, coverContentPolicy = false, idleMs = env.aiTextStreamIdleMs): Promise<JsonProviderPayload> {
  if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) return { ...await parseJsonResponse(response, idleMs), localOutputEstimate: undefined }
  let content = '', reasoning = '', done = false, truncated = false, lastSaved = 0
  let finishReason: string | null = null
  const toolCalls: unknown[] = []
  let usage: JsonProviderPayload['usage']
  let reasoningTokens: number | undefined
  const decoder = new TextDecoder()
  const reader = response.body.getReader()
  const frames = new SseDataDecoder(data => {
    if (data.trim() === '[DONE]') { done = true; return }
    if (!data.trim()) return
    let frame
    try { frame = JSON.parse(data) }
    catch { throw new DataAccessError(502, 'AI_PROVIDER_INVALID_RESPONSE', '模型流式响应格式异常，未取得完整检查结果。') }
    if (frame.usage) {
      usage ??= {}
      for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const) {
        const count = frame.usage[key]
        if (count == null) continue
        if (!Number.isSafeInteger(count) || count < 0 || count > 2147483647) throw new DataAccessError(502, 'AI_USAGE_INVALID', '供应商用量无效。')
        usage[key] = count
      }
      const cache = extractCacheTokens(frame.usage)
      if (cache.hit !== null) usage.prompt_cache_hit_tokens = cache.hit
      if (cache.miss !== null) usage.prompt_cache_miss_tokens = cache.miss
      const reasoningCount = frame.usage.completion_tokens_details?.reasoning_tokens
      if (typeof reasoningCount === 'number' && Number.isSafeInteger(reasoningCount) && reasoningCount >= 0 && reasoningCount <= 2147483647) reasoningTokens = reasoningCount
    }
    if (frame.error) throw isProviderQuotaError(frame.error) ? providerQuotaError(custom)
      : new DataAccessError(502, 'AI_PROVIDER_ERROR', '模型服务返回错误。')
    if (coverContentPolicy && finishReason === 'content_filter') return
    if (coverContentPolicy && frame.choices?.[0]?.finish_reason === 'content_filter') {
      finishReason = 'content_filter'
      done = true
      content = ''
      reasoning = ''
      toolCalls.length = 0
      return
    }
    if (typeof frame.choices?.[0]?.finish_reason === 'string') finishReason = frame.choices[0].finish_reason
    if (frame.choices?.[0]?.finish_reason === 'length') truncated = true
    if (frame.choices?.[0]?.finish_reason === 'stop') done = true
    const delta = frame.choices?.[0]?.delta
    if (Array.isArray(delta?.tool_calls)) toolCalls.push(...delta.tool_calls)
    if (typeof delta?.content === 'string') content += delta.content
    if (typeof delta?.reasoning_content === 'string') reasoning += delta.reasoning_content
  })
  try {
    for (;;) {
      // 静默看门狗：网关挂死时快速释放，不占用整次调用的等待上限
      const chunk = await readWithIdleTimeout(reader, idleMs, () => new DataAccessError(504, 'AI_PROVIDER_TIMEOUT',
        '模型流式响应长时间无新数据，已中止本次请求；检查未完成，已保存正文保留。'))
      if (chunk.done) break
      frames.push(decoder.decode(chunk.value, { stream: true }))
      if (Date.now() - lastSaved >= 1000) { await saveOutputEvidence(usageId, inputEstimate, reasoning + content, routeEvidence, custom || authorizationHeld ? undefined : idleMs); lastSaved = Date.now() }
    }
    frames.push(decoder.decode(), true)
    if (truncated) throw new DataAccessError(502, 'AI_PROVIDER_OUTPUT_LIMIT', '模型输出达到上限，未将部分检查结果当作完成。')
    if (!done) throw new DataAccessError(502, 'AI_PROVIDER_INCOMPLETE', '模型连接提前结束，未将部分检查结果当作完成。')
    return { choices: [{ message: { content, tool_calls: toolCalls }, ...(finishReason ? { finish_reason: finishReason } : {}) }], usage, localOutputEstimate: estimateTokenCount(reasoning + content), reasoningTokens }
  } catch (error) {
    try {
      if (content.trim()) onObservedCompletion?.({ usageId, content, finishReason, toolCalls, transportComplete: false })
    } catch {
      // Observation failure cannot hide the original provider failure.
    }
    throw error
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
    await saveOutputEvidence(usageId, inputEstimate, reasoning + content, routeEvidence)
    // A final usage frame received before interruption is stronger than estimates.
    if (usage?.prompt_tokens != null || usage?.completion_tokens != null) {
      const cache = extractCacheTokens(usage!)
      const observation = { requestTokens: usage!.prompt_tokens ?? null, responseTokens: usage!.completion_tokens ?? null,
        promptCacheHitTokens: cache.hit, promptCacheMissTokens: cache.miss }
      const recorded = await prisma.aiUsageLog.updateMany({ where: { id: usageId, userId, billingStatus: { in: ['prepared', 'authorized_pending'] } }, data: {
        ...observation, usageSource: observation.requestTokens !== null && observation.responseTokens !== null ? 'reported' : 'unknown',
        billingRetryAt: null, billingStatus: authorizationHeld ? 'pending_authorization' : custom ? 'exempt' : 'observed',
      } })
      if (!recorded.count && !custom && !authorizationHeld) await saveLateTokenObservation({ id: usageId, userId }, observation)
    }
  }
}

// A synthetic message for an unreadable gateway response is not evidence
// of a completed refusal. This marker cannot be supplied by a JSON provider.
const unreadableRejection = Symbol('unreadableRejection')
type JsonProviderPayload = {
  [unreadableRejection]?: true
  /** Server-only measurement; JSON gateways cannot supply this field. */
  localOutputEstimate?: number
  /** 供应商报告的思考 token（completion_tokens_details.reasoning_tokens）；仅用于观测。 */
  reasoningTokens?: number
  error?: { message?: unknown; code?: unknown; type?: unknown; param?: unknown }
  data?: unknown
  choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown[] }; finish_reason?: unknown }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    input_tokens?: unknown
    output_tokens?: unknown
    input_tokens_details?: { cached_tokens?: unknown }
    prompt_cache_hit_tokens?: unknown
    prompt_cache_miss_tokens?: unknown
    prompt_tokens_details?: { cached_tokens?: unknown }
  }
}

async function parseJsonResponse(response: Response, idleMs?: number): Promise<JsonProviderPayload> {
  let text = ''
  if (!idleMs || !response.body) text = await response.text()
  else {
    const reader = response.body.getReader(), decoder = new TextDecoder()
    try {
      for (;;) {
        const chunk = await readWithIdleTimeout(reader, idleMs, () => new DataAccessError(504, 'AI_PROVIDER_TIMEOUT',
          '模型响应长时间无新数据，已中止本次请求；检查未完成，已保存正文保留。'))
        if (chunk.done) break
        text += decoder.decode(chunk.value, { stream: true })
      }
      text += decoder.decode()
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }

  if (!text) return response.ok ? {} : { [unreadableRejection]: true }

  try {
    const payload = JSON.parse(text) as JsonProviderPayload
    if (!response.ok && (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Object.keys(payload).length))
      return { [unreadableRejection]: true }
    return payload
  } catch {
    if (!response.ok && isProviderQuotaError(text)) return { error: { message: text.trim() } }
    if (!response.ok) return { [unreadableRejection]: true, error: { message: [408, 504].includes(response.status)
      ? `模型网关超时（HTTP ${response.status}），未取得完整结果。`
      : `模型网关返回 HTTP ${response.status}，未取得有效响应。` } }
    throw new DataAccessError(502, 'AI_PROVIDER_INVALID_RESPONSE', '模型返回了无法解析的内容。')
  }
}

const providerRequestFields = new Set([
  'model', 'messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning_effort', 'thinking',
  'stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'response_format',
  'temperature', 'top_p', 'logprobs', 'top_logprobs', 'frequency_penalty', 'presence_penalty', 'stop', 'seed',
  'input', 'reasoning', 'store',
])

function redactProviderErrorParam(param: unknown): string | null {
  if (typeof param !== 'string') return null
  // Retain known wire fields and structural indices, never provider-supplied
  // tool property names, message contents, or arbitrary error text.
  const candidate = param.slice(0, 160)
  const path = candidate.match(/^(tools(?:\[\d{1,4}\]|\.\d{1,4})(?:\.function(?:\.(?:name|parameters|strict))?|\.(?:name|parameters|strict))|messages(?:\[\d{1,4}\]|\.\d{1,4})\.(?:role|content|tool_calls|tool_call_id)|stream_options\.include_usage|reasoning\.effort)(?=$|\.|\[)/)?.[1]
  if (path) return path
  const field = candidate.match(/^([a-z_]+)(?=$|\.|\[)/)?.[1]
  return field && providerRequestFields.has(field) ? field : null
}

async function readProviderHttpRejection(
  response: Response,
  context: { agentRunId?: string | null; action: string; turn?: number | null },
  idleMs?: number,
): Promise<JsonProviderPayload> {
  let payload: JsonProviderPayload | undefined
  try {
    payload = await parseJsonResponse(response, idleMs)
    return payload
  } finally {
    const upstream = URL.parse(response.url)
    const requestId = upstream?.origin === 'https://yunshu.chevolink.com' && ['/v1/chat/completions', '/v1/responses'].includes(upstream.pathname)
      ? response.headers.get('X-Oneapi-Request-Id')
      : null
    console.warn('[ai-provider-http-rejection]', JSON.stringify({
      agentRunId: context.agentRunId ?? null,
      action: context.action,
      turn: context.turn ?? null,
      upstreamStatus: response.status,
      errorParam: redactProviderErrorParam(payload?.error?.param),
      gatewayRequestId: requestId && /^[0-9]{23}[0-9A-Za-z]{16}$/.test(requestId) ? requestId : null,
    }))
  }
}

// ---------------------------------------------------------------------------
// 原生工具调用通道（Agent Loop 专用，OpenAI 兼容 tools + stream）
// ---------------------------------------------------------------------------

export type ChatImageContentPart = { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } }
export type ChatTextContentPart = { type: 'text'; text: string }
export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | Array<ChatTextContentPart | ChatImageContentPart>; sessionReadingMaterial?: true; historySourceId?: string }
  | { role: 'assistant'; content: string | null; reasoning?: string; toolCalls?: ToolCallRequest[]; responsesContinuation?: ResponsesContinuation; historySourceId?: string; coverSelectionSource?: string }
  | { role: 'tool'; toolCallId: string; content: string; argumentRejected?: true; verifiedRead?: true; historyReceipt?: ToolHistoryReceipt }

export type ToolCallRequest = {
  /** Provider exhausted output budget; never execute a syntactically repaired partial call. */
  incomplete?: boolean
  id: string
  name: string
  arguments: string
}

export type OpenAIToolDefinition = {
  type: 'function'
  function: {
    name: string
    strict?: boolean
    description: string
    parameters: Record<string, unknown>
  }
}

export type ChatTokenUsage = {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** null 表示供应商未返回缓存观测；0 表示供应商明确返回了 0。 */
  promptCacheHitTokens: number | null
  promptCacheMissTokens: number | null
}

/** 供应商 usage 载荷中与缓存命中相关的字段（双格式） */
export type ProviderUsageCachePayload = {
  prompt_tokens?: unknown
  prompt_cache_hit_tokens?: unknown
  prompt_cache_miss_tokens?: unknown
  prompt_tokens_details?: { cached_tokens?: unknown }
}

/**
 * 从供应商 usage 提取缓存命中/未命中：DeepSeek 返回顶层 prompt_cache_hit/miss_tokens，
 * GLM/OpenAI 兼容网关返回 prompt_tokens_details.cached_tokens；均未返回时保持 null/null。
 * 显式 0 命中是有效观测，必须保留并据 prompt_tokens 推导全部未命中。
 */
export function extractCacheTokens(usage: ProviderUsageCachePayload): { hit: number | null; miss: number | null } {
  const tokenCount = (value: unknown): number | null => (
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
  )
  const promptTokens = tokenCount(usage.prompt_tokens)
  const deepseekHit = tokenCount(usage.prompt_cache_hit_tokens)
  const deepseekMiss = tokenCount(usage.prompt_cache_miss_tokens)

  // DeepSeek 顶层字段优先；任意一个字段有效即说明本次 usage 可观测。
  if (deepseekHit !== null || deepseekMiss !== null) {
    const hit = Math.min(
      deepseekHit ?? Math.max(0, (promptTokens ?? deepseekMiss ?? 0) - (deepseekMiss ?? 0)),
      promptTokens ?? Number.MAX_SAFE_INTEGER,
    )
    const miss = Math.min(
      deepseekMiss ?? Math.max(0, (promptTokens ?? hit) - hit),
      promptTokens === null ? Number.MAX_SAFE_INTEGER : Math.max(0, promptTokens - hit),
    )
    return { hit, miss }
  }

  // 智谱 GLM 与其他 OpenAI 兼容网关使用 cached_tokens；显式 0 不能当作字段缺失。
  const compatibleHit = tokenCount(usage.prompt_tokens_details?.cached_tokens)
  if (compatibleHit !== null) {
    const hit = Math.min(compatibleHit, promptTokens ?? Number.MAX_SAFE_INTEGER)
    return { hit, miss: Math.max(0, (promptTokens ?? hit) - hit) }
  }

  return { hit: null, miss: null }
}

export type ChatStreamChunk =
  | { type: 'text-delta'; delta: string }
  | { type: 'reasoning-delta'; delta: string }
  | { type: 'tool-call-start'; id: string; name: string }
  | { type: 'tool-call-arguments-delta'; id: string; delta: string }

export type ChatCompletionResult = {
  content: string
  nextPrompt?: string
  nextPromptSuppressed?: true
  reasoning: string
  responsesContinuation?: ResponsesContinuation
  toolCalls: ToolCallRequest[]
  finishReason: 'stop' | 'tool_calls' | 'length'
  usage: ChatTokenUsage
  /** Durable path only. Pending/exhausted never authorizes the next paid operation or tool. */
  billing?: Awaited<ReturnType<typeof settleProviderOperation>>
}

type ProviderReasoningInput = {
  reviewReasoning?: ReviewReasoning
  localStudioStream?: boolean
  boundedReview?: boolean
  thinkingEnabled?: boolean
  reasoningParameterMode?: 'native' | 'omit'
  provider?: string | null
  providerBaseUrl?: string | null
  model: string
  reasoningEffort: import('../../shared/contracts/index.js').ModelReasoningEffort
}

function isDeepSeekProvider(input: { provider?: string | null; providerBaseUrl?: string | null; model: string }): boolean {
  if (input.provider?.trim().toLowerCase() === 'deepseek' || /(?:^|\/)deepseek[-_]/i.test(input.model.trim())) return true
  try { return new URL(input.providerBaseUrl ?? '').hostname.toLowerCase() === 'api.deepseek.com' }
  catch { return false }
}

function isGlmProvider(input: { provider?: string | null; providerBaseUrl?: string | null; model: string }): boolean {
  const provider = input.provider?.trim().toLowerCase() ?? ''
  const baseUrl = input.providerBaseUrl?.trim().toLowerCase() ?? ''
  const model = input.model.trim().toLowerCase()
  return provider === 'zhipu'
    || provider === 'bigmodel'
    || provider === 'glm'
    || baseUrl.includes('bigmodel.cn')
    || model.startsWith('glm-')
}

function parseGlmVersion(model: string): { major: number; minor: number } | null {
  const match = /^glm-(\d+)(?:\.(\d+))?/i.exec(model.trim())
  return match ? { major: Number(match[1]), minor: Number(match[2] ?? 0) } : null
}

function supportsGlmThinking(model: string): boolean {
  const version = parseGlmVersion(model)
  return Boolean(version && (version.major > 4 || (version.major === 4 && version.minor >= 5)))
}

/** This model always reasons; version >= 4.5 is not proof of an off switch.
 * https://docs.nvidia.com/nim/vision-language-models/latest/get-started/advanced/get-started-glm-5-3-flash.html */
function isGlmThinkingOnly(model: string): boolean {
  return model.trim().toLowerCase() === 'glm-5.3-flash'
}

function supportsGlmReasoningEffort(model: string): boolean {
  const version = parseGlmVersion(model)
  return Boolean(version && (version.major > 5 || (version.major === 5 && version.minor >= 2)))
}

/** MiMo（小米）网关只认 max_completion_tokens，因此按供应商/模型名/主机名三路识别。 */
export function isMimoProvider(input: { provider?: string | null; providerBaseUrl?: string | null; model: string }): boolean {
  const provider = input.provider?.trim().toLowerCase() ?? ''
  if (provider === 'xiaomi' || provider === 'mimo' || provider === 'xiaomimimo') return true
  const model = input.model.trim().toLowerCase()
  if (model.startsWith('mimo-') || model.startsWith('mimo_') || model.startsWith('xiaomi/')) return true
  let hostname = ''
  try { hostname = new URL(input.providerBaseUrl ?? '').hostname.toLowerCase() } catch { /* model/provider still identify proxies */ }
  return hostname === 'xiaomimimo.com' || hostname.endsWith('.xiaomimimo.com')
}

/** Ling-3.0-flash has an on/off thinking switch on the official API.
 * A matching model name alone does not establish a proxy's protocol. */
function isAntLingFlashProvider(input: { provider?: string | null; providerBaseUrl?: string | null; model: string }): boolean {
  if (input.model.trim().toLowerCase() !== 'ling-3.0-flash') return false
  if (input.providerBaseUrl?.trim()) {
    try { return new URL(input.providerBaseUrl).hostname.toLowerCase() === 'api.ant-ling.com' }
    catch { return false }
  }
  return ['ant ling', 'ant-ling', 'antling'].includes(input.provider?.trim().toLowerCase() ?? '')
}

/**
 * 各 OpenAI-compatible 供应商的推理参数并不完全兼容。
 * GLM 缓存无需请求参数；这里只避免旧版 GLM 收到仅 5.2+ 支持的 reasoning_effort。
 */
export function buildProviderReasoningPayload(input: ProviderReasoningInput): Record<string, unknown> {
  if (isGlmThinkingOnly(input.model) && input.reasoningEffort === 'none') return {}
  // Validated BYOK thinking=true describes capability, not a mandate for every
  // request. Critics must override it before the generic native branch.
  if (input.boundedReview && input.thinkingEnabled !== false
    && (isDeepSeekProvider(input) || isMimoProvider(input) || isGlmProvider(input) && supportsGlmThinking(input.model) && !isGlmThinkingOnly(input.model))) {
    return { thinking: { type: 'disabled' } }
  }
  if (input.reasoningParameterMode) return {
    ...(input.thinkingEnabled ? { thinking: { type: 'enabled' } } : {}),
    ...(input.reasoningParameterMode === 'native' ? { reasoning_effort: input.reasoningEffort } : {}),
  }
  if (isAntLingFlashProvider(input)) {
    return { thinking: { type: input.reasoningEffort === 'none' ? 'disabled' : 'enabled' } }
  }
  if (isDeepSeekProvider(input)) {
    return {
      thinking: { type: input.reasoningEffort === 'none' ? 'disabled' : 'enabled' },
      ...(input.reasoningEffort === 'none' ? {} : { reasoning_effort: input.reasoningEffort }),
    }
  }
  if (isGlmProvider(input)) {
    if (!supportsGlmThinking(input.model)) return {}
    return {
      thinking: { type: input.reasoningEffort === 'none' ? 'disabled' : 'enabled' },
      ...(input.reasoningEffort !== 'none' && supportsGlmReasoningEffort(input.model)
        ? { reasoning_effort: input.reasoningEffort }
        : {}),
    }
  }
  // MiMo 思考只能开/关（默认开），不发送会被它忽略的 reasoning_effort
  if (isMimoProvider(input)) {
    return { thinking: { type: input.reasoningEffort === 'none' ? 'disabled' : 'enabled' } }
  }
  return { reasoning_effort: input.reasoningEffort }
}

export function supportsYunshuThinkingSwitch(baseUrl: string | null | undefined, model: string) {
  if (!baseUrl || !URL.canParse(baseUrl)) return false
  const endpoint = new URL(baseUrl)
  return endpoint.origin === 'https://yunshu.chevolink.com'
    && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash
    && endpoint.pathname.replace(/\/$/, '') === '/v1' && ['mimo-v2.6-flash', 'deepseek-flash'].includes(model)
}

/** Review requests keep the selected route and use only its supported controls. */
function buildReviewReasoningPayload(input: ProviderReasoningInput & {
  reasoningEfforts?: import('../../shared/contracts/index.js').ModelReasoningEffort[]
}, preferLow: boolean): Record<string, unknown> {
  const setting = preferLow && input.reviewReasoning?.protocol !== 'responses' ? input.reviewReasoning : undefined
  if (setting?.kind === 'off') return setting.parameter === 'thinking'
    ? { thinking: { type: 'disabled' } } : { reasoning_effort: 'none' }
  if (setting?.kind === 'effort') return {
    ...(input.thinkingEnabled ? { thinking: { type: 'enabled' } } : {}),
    reasoning_effort: setting.effort,
  }
  const useLow = preferLow && input.reasoningParameterMode !== 'omit'
    && input.reasoningEffort !== 'none' && input.reasoningEffort !== 'minimal'
    && input.reasoningEfforts?.includes('low')
  const configured = { ...input, boundedReview: false, reasoningEffort: useLow ? 'low' as const : input.reasoningEffort }
  if (isGlmThinkingOnly(input.model)) return buildProviderReasoningPayload(configured)
  let endpoint: URL | undefined
  try { endpoint = new URL(input.providerBaseUrl ?? '') } catch { /* no protocol proof */ }
  const hostname = endpoint?.hostname.toLowerCase() ?? ''
  // YunShu's public status identifies New API rc.47; its OpenAI adaptor
  // preserves these configured upstreams' thinking field. Protocol, not latency.
  // https://github.com/QuantumNous/new-api/blob/v1.0.0-rc.47/relay/channel/openai/adaptor.go
  // https://mimo.mi.com/docs/en-US/quick-start/usage-guide/other/deep-thinking
  // https://api-docs.deepseek.com/api/create-chat-completion/
  const yunshuSwitch = supportsYunshuThinkingSwitch(input.providerBaseUrl, input.model)
  if (yunshuSwitch && input.thinkingEnabled !== false) return { thinking: { type: 'disabled' } }
  // Verified endpoint/model pairs; a proxy or a matching name is not proof.
  // https://cloud.tencent.com/document/product/1823/132248
  const tokenHubModels = new Set(['deepseek/deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-pro',
    'deepseek-v4-flash-202605', 'deepseek-v4-pro-202606', 'deepseek-v4-flash-0731', 'deepseek-v4-pro-0813',
    'deepseek/deepseek-v4-flash', 'deepseek/deepseek-v4-pro', 'deepseek/deepseek-v4-flash-0731',
    'deepseek/deepseek-v4-pro-0813', 'deepseek/deepseek-v4-flash-vision-exp'])
  const tokenHubDeepSeek = hostname === 'tokenhub.tencentmaas.com'
    && tokenHubModels.has(input.model)
    && new URL(input.providerBaseUrl!).protocol === 'https:'
  if (tokenHubDeepSeek) return { thinking: { type: 'disabled' } }
  const switchSupported = isAntLingFlashProvider(input)
    || hostname === 'api.deepseek.com' && !/reasoner|(?:^|[/_-])r1(?:$|[^a-z0-9])/i.test(input.model)
    || hostname === 'api.xiaomimimo.com'
    || (hostname === 'bigmodel.cn' || hostname.endsWith('.bigmodel.cn')) && supportsGlmThinking(input.model)
  // Only send an off switch when this route supports it. Other routes retain
  // their configured reasoning protocol, including the provider default.
  if (input.reasoningParameterMode === 'native' && input.reasoningEfforts?.includes('none')) return {
    reasoning_effort: 'none',
    ...(input.thinkingEnabled === true && switchSupported ? { thinking: { type: 'disabled' } } : {}),
  }
  if (input.thinkingEnabled !== false && switchSupported) return { thinking: { type: 'disabled' } }
  return buildProviderReasoningPayload(configured)
}

/**
 * MiMo 不识别 max_tokens；仅在调用方显式给出输出预算（连续性/评审等有界调用）时
 * 切换到 max_completion_tokens，无预算的辅助调用保持既有回退行为以避免新的截断面。
 * 模型配置里显式验证过的 outputTokenParameter 始终优先。
 */
export function resolveTextOutputTokenParameter(
  explicit: 'max_tokens' | 'max_completion_tokens' | undefined,
  input: { provider?: string | null; providerBaseUrl?: string | null; model: string },
  hasExplicitOutputBudget: boolean,
): 'max_tokens' | 'max_completion_tokens' {
  if (explicit) return explicit
  return hasExplicitOutputBudget && isMimoProvider(input) ? 'max_completion_tokens' : 'max_tokens'
}

/**
 * 有界评审调用（critic/复核/修订）统一关闭思考：MiMo 思考不可控（无预算参数），实测关思考后
 * 20-45s 完成且 findings 检出保持一致；deepseek/GLM 的 payload 构建均已支持 none→关闭思考，
 * 一并纳入以缩短评审耗时。未知第三方网关不发送 none 语义，避免 400。
 */
export function resolveBoundedReviewReasoningEffort(
  boundedReview: boolean | undefined,
  effort: import('../../shared/contracts/index.js').ModelReasoningEffort,
  input: { provider?: string | null; providerBaseUrl?: string | null; model: string },
): import('../../shared/contracts/index.js').ModelReasoningEffort {
  if (!boundedReview || effort === 'none' || isGlmThinkingOnly(input.model)) return effort
  // 判定集与 buildProviderReasoningPayload 的显式分支保持一致，避免“判定 none 但走通用分支”的错配
  return isMimoProvider(input) || isDeepSeekProvider(input) || isGlmProvider(input) ? 'none' : effort
}

/** DeepSeek thinking accepts native tools, but rejects forced tool choice.
 * Detect custom routes by model/host too; never disable reasoning to force a call. */
export function buildProviderToolChoice(input: ProviderReasoningInput, requested?: 'required'): Record<string, unknown> {
  if (!requested) return {}
  const model = input.model.trim().toLowerCase()
  // These Claude models reject forced tool use at every effort, including
  // through gateways mapping "required" to "any". Keep the tools available.
  // https://platform.claude.com/docs/en/build-with-claude/thinking/reference/tool-use
  if (/(?:^|[/:.])claude-(?:(?:sonnet|opus)-5[.-]5|(?:fable|mythos)-5[.-][12])(?:$|[-:@])/u.test(model)) return {}
  if (requiresToolReasoning(input)) return {}
  return { tool_choice: requested }
}

export type ChatWithToolsParams = {
  admittedTaskPrice?: TokenPrice
  semanticCompaction?: true
  semanticCompactionEvidence?: { modelConfigId: string | null; modelConfigRevision: number | null; ownerSeq: number; ownerHash: string }
  beforeProviderDispatch?: (usageId: string) => Promise<void>
  operationPrice?: TokenPrice
  weightedRoute?: WeightedRouteSelection
  modelRouteBinding?: { id: string; revision: number }
  physicalRouteId?: string
  /** Internal structured auxiliary response contract, frozen with its route. */
  responseFormat?: ReviewResponseFormat
  /** Internal critic/repair calls only; main creative turns retain author effort. */
  localStudioStream?: boolean
  boundedReview?: boolean
  /** A short tool-free answer inside an active run, before resuming its work. */
  briefAuthorReply?: true
  /** Server-resolved offer; reevaluate only before a new provider operation. */
  freePromotion?: ModelPromotion | null
  /** Internal protocol correction only; never grants additional tool authority. */
  toolChoice?: 'required'
  localDialogueDraft?: true
  /** Internal callers freeze this value with their durable request. */
  maxOutputTokens?: number
  /** Internal server capability. Never populated from model/user JSON. */
  durableExecution?: DurableChatExecution
  /** Internal, hash-verified prepared auxiliary request. Never sourced from tool arguments. */
  preparedAuxiliaryRequest?: { endpoint: string; body: Record<string, unknown> }
  /** Keep receiving a dispatched chapter critic's receipt when the writer stops. */
  retainReviewReceipt?: true
  reviewReasoning?: ReviewReasoning
  /** Exact durable main request prepared before dispatch and recovered by cursor. */
  preparedMainRequest?: { endpoint: string; body: Record<string, unknown>; personalizationMemoryEpoch?: number; windowSchemas?: Record<string, string> }
  /** Server projection for a fresh main request. Saved execution frames keep the original messages. */
  personalization?: PersonalizationContext
  /** Server-built outbound history for a fresh durable main request. */
  modelHistory?: ChatMessage[]
  observedContextWindow?: number
  observedModelRevision?: number
  /** Model-only catalog for the effective native tool view. */
  streamAuthorText?: boolean
  deviceToolWindowNote?: string
  windowSchemas?: Record<string, string>
  messages: ChatMessage[]
  tools: OpenAIToolDefinition[]
  model?: string
  providerBaseUrl?: string | null
  providerApiKey?: string | null
  provider?: string
  reasoningEffort?: import('../../shared/contracts/index.js').ModelReasoningEffort
  /** Allowed reasoning levels of the selected model route. */
  reasoningEfforts?: import('../../shared/contracts/index.js').ModelReasoningEffort[]
  thinkingEnabled?: boolean
  outputTokenParameter?: 'max_tokens' | 'max_completion_tokens'
  reasoningParameterMode?: 'native' | 'omit'
  temperature?: number
  recoveredResponsesProtocol?: boolean
  toolCallingProtocol?: import('../../shared/contracts/index.js').ToolCallingProtocol
  /** Verified capability of the selected physical route. */
  textOnlyModel?: boolean
  /** Read-only instruction for a main text-only request without a public query. */
  textOnlyWebQuestionRequired?: boolean
  onChunk?: (chunk: ChatStreamChunk) => void
  /** Server-owned tool-free continuation on the already selected physical route. */
  singlePhysicalRequest?: true
  onCompletedModelRoute?: (route: Pick<ChatWithToolsParams, 'model' | 'provider' | 'physicalRouteId' | 'weightedRoute' | 'operationPrice'>) => void
  /** Internal output side channel for an opted-in author turn. */
  nextPromptMarker?: string
  /** Internal budget observation, not a success event or executable result. */
  onUsage?: (usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null }) => void
  signal?: AbortSignal
  usageLog: {
    userId: string
    action: string
    novelId?: string | null
    chapterId?: string | null
    targetType?: string
    targetId?: string | null
    agentRunId?: string | null
    turn?: number | null
    modelTier?: CreditModelTier
    multiplierBps?: number
  }
}


/**
 * 多轮 Agent Loop 的底层通道：流式解析 text / reasoning_content / tool_calls 增量，
 * 支持 AbortSignal 真实中断上游请求，每次调用都落 AiUsageLog。
 */
export async function chatWithTools(params: ChatWithToolsParams): Promise<ChatCompletionResult> {
  // Snapshot durable inputs before the first await. Callers commonly reuse the
  // request object to prepare a replay; a mutation while the goal context is
  // being loaded must never change the frozen model request.
  const frozenParams = snapshotDurableChatParams(params)
  const runId = frozenParams.usageLog.agentRunId ?? (frozenParams.usageLog.targetType === 'agentRun' ? frozenParams.usageLog.targetId : undefined)
  const stopOnDisconnect = runId ? captureModelConnectionStop(frozenParams.usageLog.userId, runId) : undefined
  // An automatically suggested author message was never submitted by the author.
  const authorRequest = !(params.singlePhysicalRequest && params.usageLog.action === 'agentNextPromptSupplement')
  const context = currentGoalExecution() ?? (runId ? await readGoalExecution(frozenParams.usageLog.userId, runId) : undefined)
  try {
    const result = await withGoalExecutionContext(context, () => withoutGoalEffects(() => chatWithGoalAccounting(frozenParams)))
    if (authorRequest && runId && usesAgentContentPolicy(frozenParams.messages) && result.finishReason === 'stop' && !result.toolCalls.length && (isFullContentRefusal(result.content) || result.content === AGENT_PROVIDER_REFUSAL_MESSAGE)) {
      await recordRefusalLead(frozenParams.usageLog.userId, 'agent', runId, runId)
    }
    return result
  } catch (error) {
    if (error instanceof DataAccessError && error.code === 'AGENT_CONNECTION_RETRIES_EXHAUSTED') stopOnDisconnect?.(error.message)
    if (authorRequest && runId && error instanceof DataAccessError && error.code === 'AGENT_CONTENT_REFUSED') {
      await recordRefusalLead(frozenParams.usageLog.userId, 'agent_provider', runId, runId)
    }
    throw error
  }
}

class ResponsesToolProtocolRequired extends Error {}
const responsesToolRouteHints = new Map<string, number>()

function rememberResponsesToolRoute(key: string) {
  if (responsesToolRouteHints.size >= 512 && !responsesToolRouteHints.has(key)) {
    const oldest = responsesToolRouteHints.keys().next().value
    if (oldest) responsesToolRouteHints.delete(oldest)
  }
  responsesToolRouteHints.set(key, Date.now() + 30 * 60_000)
}

function snapshotDurableChatParams(params: ChatWithToolsParams): ChatWithToolsParams {
  if (!params.durableExecution) return params
  return { ...params, messages: JSON.parse(JSON.stringify(params.messages)), tools: JSON.parse(JSON.stringify(params.tools)),
    ...(params.reasoningEfforts ? { reasoningEfforts: [...params.reasoningEfforts] } : {}),
    ...(params.preparedAuxiliaryRequest ? { preparedAuxiliaryRequest: structuredClone(params.preparedAuxiliaryRequest) } : {}),
    ...(params.preparedMainRequest ? { preparedMainRequest: structuredClone(params.preparedMainRequest) } : {}),
    ...(params.modelHistory ? { modelHistory: structuredClone(params.modelHistory) } : {}),
    ...(params.personalization ? { personalization: { ...params.personalization } } : {}),
    durableExecution: { ...params.durableExecution, lease: { ...params.durableExecution.lease },
      ...(params.durableExecution.summarySource ? { summarySource: { ...params.durableExecution.summarySource } } : {}),
      ...(params.durableExecution.price ? { price: structuredClone(params.durableExecution.price) } : {}),
      ...(params.durableExecution.cursor ? { cursor: { ...params.durableExecution.cursor } } : {}) } }
}

async function chatWithGoalAccounting(params: ChatWithToolsParams): Promise<ChatCompletionResult> {
  if (!params.durableExecution && !params.operationPrice && params.freePromotion && params.usageLog.modelTier !== 'custom') {
    params = { ...params, usageLog: { ...params.usageLog, multiplierBps: effectiveModelMultiplier({
      multiplierBps: params.usageLog.multiplierBps ?? 10000, metadata: { freePromotion: params.freePromotion },
    }) } }
  }
  params = { ...params, usageLog: { ...params.usageLog } }
  if (!params.durableExecution && !params.operationPrice && params.usageLog.modelTier !== 'custom') {
    const operationPrice = await resolveTokenPrice(params.usageLog.modelTier ?? 'speed', params.usageLog.multiplierBps ?? 10000, { freshOperation: true, userId: params.usageLog.userId })
    params = { ...params, operationPrice, usageLog: { ...params.usageLog, multiplierBps: operationModelMultiplier(operationPrice, params.usageLog.multiplierBps ?? 10000) } }
  }
  if (!params.durableExecution && params.operationPrice) params = { ...params, usageLog: { ...params.usageLog, multiplierBps: operationModelMultiplier(params.operationPrice, params.usageLog.multiplierBps ?? 10000) } }
  if (params.semanticCompaction) {
    if (params.tools.length || params.messages.length !== 2 || params.messages[0].role !== 'system'
      || params.messages[1].role !== 'user' || typeof params.messages[1].content !== 'string'
      || params.personalization || params.nextPromptMarker || params.preparedMainRequest
      || (params.preparedAuxiliaryRequest && !params.durableExecution?.summarySource))
      throw new DataAccessError(409, 'RUNTIME_SCOPE_MISMATCH', '摘要必须使用独立的无工具请求。')
    if (!params.durableExecution) return chatWithToolsImpl(params)
  }
  if (!params.durableExecution && params.singlePhysicalRequest && !params.tools.length) return chatWithToolsImpl(params)
  if (!params.durableExecution) return withModelRoutePool(params, async route => {
    // Route fallback may have a different reasoning contract. Keep its
    // normal request settings unless this is the selected provider/model.
    if (params.briefAuthorReply && (params.provider !== route.provider || params.model !== route.model
      || params.providerBaseUrl !== route.providerBaseUrl)) {
      route = { ...route, briefAuthorReply: undefined }
    }
    let result: ChatCompletionResult
    try { result = await chatWithToolsImpl(route) }
    catch (error) {
      if (!(error instanceof ResponsesToolProtocolRequired)) throw error
      route.signal?.throwIfAborted()
      result = await chatWithToolsImpl(route, true)
    }
    params.onCompletedModelRoute?.({ model: route.model, provider: route.provider, physicalRouteId: route.physicalRouteId,
      weightedRoute: route.weightedRoute, operationPrice: route.operationPrice })
    return result
  })
  return withLeaseHeartbeat(params.durableExecution.lease, params.signal, signal => chatWithToolsImpl({ ...params, signal }))
}

type PhysicalTextDispatch = { record?: TextRequestRecord; dispatched: boolean }

// Each physical route owns its own reservation, including when the response
// stream throws. A nested agent must expose that outcome to its caller.
async function chatWithToolsImpl(params: ChatWithToolsParams, useConfirmedAlternative = false): Promise<ChatCompletionResult> {
  const dispatch: PhysicalTextDispatch = { dispatched: false }
  try {
    return await sendChatWithTools(params, useConfirmedAlternative, dispatch)
  } finally {
    if (dispatch.record?.status === 'prepared') await finishTextRequest(dispatch.record, dispatch.dispatched)
  }
}

async function sendChatWithTools(params: ChatWithToolsParams, useConfirmedAlternative: boolean, dispatch: PhysicalTextDispatch): Promise<ChatCompletionResult> {
  if (!params.durableExecution) {
    ensureTextProviderConfigured(params.providerApiKey)
    if (params.admittedTaskPrice) await assertCreditAccess(params.usageLog.userId, params.usageLog.modelTier ?? 'speed', false, params.admittedTaskPrice)
    else await assertCreditAccess(params.usageLog.userId, params.usageLog.modelTier ?? 'speed', false)
  }

  const startedAt = Date.now()
  const legacyRecovery = !params.durableExecution && (params.usageLog.action === 'agentLoopTurn' || params.usageLog.action === 'agentSubagentTurn')
    ? { system: JSON.stringify(params.messages), content: JSON.stringify(params.tools) }
    : undefined
  const model = params.model ?? env.aiTextModel
  const baseUrl = params.providerBaseUrl ?? env.aiTextBaseUrl
  const chatEndpoint = `${baseUrl.replace(/\/$/, '')}/chat/completions`
  const lowest = params.semanticCompaction && (['none', 'minimal', 'low'] as const).find(effort =>
    !(effort === 'none' && isGlmThinkingOnly(model)) && params.reasoningEfforts?.includes(effort))
  const reasoningEffort = lowest || params.reasoningEffort || env.aiReasoningEffort
  const briefReply = params.briefAuthorReply && !params.tools.length
  const frozenAuxiliary = params.preparedAuxiliaryRequest
  const frozenMain = params.preparedMainRequest
  const route = { model, baseUrl, reasoningEffort, reasoningParameterMode: params.reasoningParameterMode }
  const localRoute = isLocalModelProvider(params.provider ?? '')
  const possibleResponses = localRoute ? null : resolveResponsesEndpoint({ ...route, toolCallingProtocol: 'responses' })
  const key = params.providerApiKey ?? env.aiTextApiKey ?? ''
  const routeIdentity = [params.usageLog.userId, params.provider ?? env.aiTextProvider, possibleResponses, model]
  const toolRouteKey = possibleResponses && key ? createHmac('sha256', key)
    .update(JSON.stringify(['responses-tool-route', ...routeIdentity])).digest('hex') : null
  const observed = toolRouteKey ? responsesToolRouteHints.get(toolRouteKey) : undefined
  const responsesEndpoint = possibleResponses && (useConfirmedAlternative || frozenMain?.endpoint === possibleResponses
    || (params.semanticCompaction && frozenAuxiliary?.endpoint === possibleResponses)
    || (params.toolCallingProtocol !== 'chat' && (params.recoveredResponsesProtocol || observed !== undefined && observed > Date.now()))
    || resolveResponsesEndpoint({ ...route, toolCallingProtocol: params.toolCallingProtocol })) ? possibleResponses : null
  const frozenSummary = params.semanticCompaction && params.durableExecution?.summarySource && params.usageLog.action === 'agent_context_summary'
  const summaryResponses = frozenSummary && frozenAuxiliary?.endpoint === responsesEndpoint
  if (frozenAuxiliary && ((!frozenSummary && (!params.durableExecution?.auxiliaryStep || params.durableExecution.auxiliaryStep !== params.usageLog.action))
    || params.tools.length || (!summaryResponses && frozenAuxiliary.endpoint !== chatEndpoint) || frozenAuxiliary.body.model !== model
    || frozenAuxiliary.body.stream !== true || (summaryResponses && frozenAuxiliary.body.store !== false)
    || !Array.isArray(summaryResponses ? frozenAuxiliary.body.input : frozenAuxiliary.body.messages)
    || (frozenAuxiliary.body.tools !== undefined && !(summaryResponses && Array.isArray(frozenAuxiliary.body.tools) && !frozenAuxiliary.body.tools.length)))) {
    throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '原辅助请求与冻结路由不匹配。')
  }
  if (frozenMain && (!params.durableExecution?.cursor || frozenAuxiliary || params.durableExecution.auxiliaryStep
    || (frozenMain.endpoint !== chatEndpoint && frozenMain.endpoint !== responsesEndpoint)
    || frozenMain.body.model !== model || frozenMain.body.stream !== true
    || !Array.isArray(frozenMain.endpoint === responsesEndpoint ? frozenMain.body.input : frozenMain.body.messages))) {
    throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '原主模型请求与冻结路由不匹配。')
  }
  const frozenRequest = frozenMain ?? frozenAuxiliary
  const responsesBinding = responsesEndpoint ? createHmac('sha256', key)
    .update(JSON.stringify(['responses-tool-continuation', ...routeIdentity,
      params.durableExecution?.lease.taskRootId ?? params.usageLog.agentRunId ?? null,
      params.usageLog.targetId ?? null])).digest('hex') : undefined
  const taskRootId = params.durableExecution?.lease.taskRootId
  const projectedMessages = frozenRequest ? params.messages : await withVerifiedCreditPages(prisma, taskRootId,
    verified => projectPersonalizedMessages(params.modelHistory ?? params.messages, params.personalization, verified))
  if (!frozenRequest && params.textOnlyModel && params.textOnlyWebQuestionRequired) {
    projectedMessages.push({ role: 'system', content: textOnlyWebQuestionGuidance })
  }
  if (!frozenRequest && params.deviceToolWindowNote) {
    const firstConversation = projectedMessages.findIndex(message => message.role !== 'system')
    projectedMessages.splice(firstConversation < 0 ? projectedMessages.length : firstConversation, 0,
      { role: 'system', content: params.deviceToolWindowNote })
  }
  const requireToolReasoning = !responsesEndpoint && requiresToolReasoning({ provider: params.provider ?? env.aiTextProvider,
    providerBaseUrl: baseUrl, model, reasoningEffort, thinkingEnabled: params.thinkingEnabled })
  const providerMessages = frozenRequest ? null : toProviderMessages(projectedMessages, responsesBinding, params.textOnlyModel, requireToolReasoning)
  const hasToolWork = params.tools.length > 0 || providerMessages?.some(message => message.role === 'tool')
  if (params.toolCallingProtocol === 'responses' && !responsesEndpoint && hasToolWork) {
    throw new DataAccessError(400, 'AI_TOOL_PROTOCOL_UNAVAILABLE', 'Responses 工具调用需要支持该接口的 HTTPS 模型地址。')
  }
  const useResponses = responsesEndpoint !== null && (frozenRequest
    ? frozenRequest.endpoint === responsesEndpoint
    : hasToolWork || params.semanticCompaction || params.singlePhysicalRequest
      || briefReply && params.toolCallingProtocol === 'responses')
  const endpoint = useResponses ? responsesEndpoint : chatEndpoint
  if (useResponses && frozenMain) {
    const opaqueItems = (frozenMain.body.input as Array<{ type?: unknown } | null>).filter(item => item?.type === 'reasoning')
    if (opaqueItems.length) {
      const currentItems = toProviderMessages(params.messages, responsesBinding).flatMap(message =>
        Array.isArray(message.responses_reasoning) ? message.responses_reasoning : [])
      if (!isDeepStrictEqual(opaqueItems, currentItems)) {
        throw new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '原模型的推理上下文与当前凭据不匹配，尚未派发请求。')
      }
    }
  }
  const auxiliaryReview = params.tools.length === 0 && params.durableExecution?.auxiliaryStep === params.usageLog.action
    && ['creative_critique', 'chapter_review_batch', 'quality_critic', 'quality_format_recovery', 'quality_evidence_correction', 'quality_repair', 'quality_repair_retry',
      'continuity_critic', 'continuity_format_recovery', 'continuity_evidence_correction', 'continuity_reassessment', 'continuity_repair', 'continuity_repair_retry', 'continuity_coordinated_revision'].includes(params.usageLog.action)
  const boundedReview = params.tools.length === 0 && params.boundedReview === true
  const useReviewSetting = auxiliaryReview || boundedReview && params.reviewReasoning !== undefined
  const isolatedReview = !frozenRequest && (useReviewSetting || params.semanticCompaction)
  const reviewTransport = auxiliaryReview || params.semanticCompaction || boundedReview
  const reviewReasoning = isolatedReview ? buildReviewReasoningPayload({ ...params, model,
    providerBaseUrl: params.providerBaseUrl ?? env.aiTextBaseUrl, reasoningEffort }, useReviewSetting) : undefined
  const responsesEffort = useResponses && useReviewSetting && params.reviewReasoning?.protocol === 'responses'
    ? params.reviewReasoning.kind === 'off' ? 'none' : params.reviewReasoning.effort
    : params.reasoningParameterMode === 'omit' ? undefined : reasoningEffort
  const toolChoice = !frozenRequest && params.tools.length > 0 ? buildProviderToolChoice({
    provider: params.provider ?? env.aiTextProvider, providerBaseUrl: baseUrl, model, reasoningEffort, thinkingEnabled: params.thinkingEnabled,
  }, params.toolChoice) : {}
  const body: Record<string, unknown> = frozenRequest ? structuredClone(frozenRequest.body)
    : useResponses ? buildResponsesToolRequest({
      model, messages: providerMessages!, tools: params.tools,
      reasoningEffort: responsesEffort,
      maxOutputTokens: params.maxOutputTokens ?? env.aiTextMaxOutputTokens,
      toolChoice: toolChoice.tool_choice === 'required' ? 'required' : undefined,
    }) : {
    model,
    // Sampling is optional and not universally supported with reasoning. A
    // missing protocol declaration must not force a sampling parameter onto
    // an active reasoning request. Frozen requests above retain their body.
    ...(params.reasoningParameterMode || reasoningEffort !== 'none' ? {} : { temperature: params.temperature ?? 0.6 }),
    // 显式拉满单轮输出上限：不传时 DeepSeek 默认仅 4096，
    // Agent 写 3000+ 字长章时工具参数 JSON 会被 length 截断导致写入失败
    [params.semanticCompaction || params.singlePhysicalRequest ? resolveTextOutputTokenParameter(params.outputTokenParameter, { provider: params.provider, providerBaseUrl: baseUrl, model }, true)
      : params.outputTokenParameter ?? 'max_tokens']: params.maxOutputTokens ?? env.aiTextMaxOutputTokens,
    stream: true,
    stream_options: { include_usage: true },
    messages: providerMessages,
    ...(params.tools.length === 0 ? reviewResponseFormatPayload(params.responseFormat, params.providerBaseUrl ?? env.aiTextBaseUrl, model) : {}),
  }

  if (!frozenRequest && !useResponses) Object.assign(body, reviewReasoning ?? buildProviderReasoningPayload({
    boundedReview: params.boundedReview,
    thinkingEnabled: params.thinkingEnabled,
    reasoningParameterMode: params.reasoningParameterMode,
    provider: params.provider,
    providerBaseUrl: params.providerBaseUrl,
    model,
    reasoningEffort,
  }))

  // Loopback chat servers can emit unbounded free text before a required tool.
  // Constrain this single, already selected operation to its argument schema.
  const draftTool = params.localDialogueDraft && !frozenRequest && !useResponses && !params.durableExecution
    && params.toolChoice === 'required' && params.tools.length === 1 && params.tools[0].function.name === 'chapter_create'
    && /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(params.providerBaseUrl ?? '')
    ? params.tools[0].function : null
  const proseDraft = draftTool && 'content' in ((draftTool.parameters as {properties?: object}).properties ?? {})
  if (draftTool) {
    body.response_format = { type:'json_schema', json_schema:{name:draftTool.name,strict:true,schema:proseDraft ? sceneSchema : draftTool.parameters} }
  } else if (!frozenRequest && !useResponses && params.tools.length > 0) {
    body.tools = params.tools
    Object.assign(body, toolChoice)
  }
  const updateTools = new Set(!useResponses && Array.isArray(body.tools)
    ? (body.tools as OpenAIToolDefinition[]).filter(hasAuthorUpdate).map(tool => tool.function.name) : [])
  const encodedBody = JSON.stringify(body)
  const routeEvidence = { ...weightedRouteEvidence(params.weightedRoute, params.provider ?? env.aiTextProvider, model, params.physicalRouteId),
    ...(params.semanticCompactionEvidence ? { semanticCompaction: params.semanticCompactionEvidence } : {}) }
  const tier = params.usageLog.modelTier ?? 'speed'
  const retryAgentConnection = Boolean(params.usageLog.agentRunId || params.durableExecution || params.usageLog.targetType === 'agentRun') && !params.singlePhysicalRequest
  const assertRetryOwner = async () => {
    if (params.durableExecution) await (await import('./agent/runtime-lease.js')).withRunLease(params.durableExecution.lease, async () => undefined)
    await assertGovernanceAllowed(params.usageLog.userId, 'agent')
    await assertGoalProviderAdmission()
  }
  const checkLocalReady = async () => {
    if (!isLocalModelProvider(params.provider ?? '')) return
    const check = () => assertLocalModelReady({ userId: params.usageLog.userId, provider: params.provider!, baseUrl: params.providerBaseUrl!,
      apiKey: params.providerApiKey!, body: encodedBody, signal: params.signal })
    await (retryAgentConnection && !params.durableExecution?.waitForLocalModel
      ? withAgentModelConnection(check, params.signal ?? AbortSignal.timeout(env.aiTextTimeoutMs), assertRetryOwner) : check())
  }
  if (params.durableExecution?.cursor) await validateModelCursor(params.durableExecution.lease, params.durableExecution.cursor, {
    operationKey: params.durableExecution.operationKey, parentOperationId: params.durableExecution.parentOperationId,
    messages: params.messages, tools: params.tools, tier,
    // Keep the configured route digest stable for old tasks. The operation
    // and provider attempt below separately bind the exact wire URL and body.
    route: { provider: params.provider ?? env.aiTextProvider, model, endpoint: chatEndpoint, reasoningEffort,
      ...(params.toolCallingProtocol ? { toolCallingProtocol: params.toolCallingProtocol } : {}),
      ...(params.weightedRoute ? { weightedRoute: params.weightedRoute } : {}) },
  })
  if (params.durableExecution?.price && params.durableExecution.price.modelTier !== tier) throw new DataAccessError(409, 'RUNTIME_PRICE_INVALID', '冻结价目与模型档位不一致。')
  const windowSchemas = frozenMain ? frozenMain.windowSchemas : params.windowSchemas
  const personalizationMemoryEpoch = frozenMain?.personalizationMemoryEpoch ?? params.personalization?.memoryEpoch
  const durable = params.durableExecution ? await beginDurableChat({
    streamAuthorText: params.streamAuthorText || updateTools.size > 0, execution: params.durableExecution, userId: params.usageLog.userId, agentRunId: params.usageLog.agentRunId,
    action: params.usageLog.action, provider: params.provider ?? env.aiTextProvider, model,
    request: { endpoint, body: JSON.parse(encodedBody), ...routeEvidence, ...(windowSchemas ? { windowSchemas } : {}),
      ...(personalizationMemoryEpoch === undefined ? {} : { personalizationMemoryEpoch }) },
    price: params.durableExecution.price ?? await resolveDurableTokenPrice(params.durableExecution.lease, params.durableExecution.operationKey,
      tier, params.usageLog.multiplierBps ?? 10000),
    admit: async () => {
      // Only an unsent attempt reaches admission. Keep its frozen body and any earlier receipt intact.
      if (frozenRequest && await withVerifiedCreditPages(prisma, taskRootId, verified => unsafeCreditSnapshot(frozenRequest.body, verified))) {
        throw new DataAccessError(409, 'RUNTIME_ACCOUNT_CONTEXT_STALE', '原请求里有旧版额度明细，已停止发送。请在原会话重新查询最新用量。')
      }
      await assertGovernanceAllowed(params.usageLog.userId, 'agent')
      params.signal?.throwIfAborted()
      ensureTextProviderConfigured(params.providerApiKey)
      if (params.durableExecution?.price) await assertCreditAccess(params.usageLog.userId, tier, false, params.durableExecution.price)
      else await assertCreditAccess(params.usageLog.userId, tier, false)
      await checkLocalReady()
    },
  }) : undefined
  if (durable?.replay) return durable.replay
  if (!durable) await assertGovernanceAllowed(params.usageLog.userId, 'agent')
  if (!durable) await checkLocalReady()
  params.signal?.throwIfAborted()
  const prepared = durable ? undefined : await prepareTextUsage({ ...params.usageLog, modelName: model,
    inputEstimate: estimateTokenCount(encodedBody), maxOutput: params.maxOutputTokens ?? env.aiTextMaxOutputTokens,
    modelTier: tier, multiplierBps: params.usageLog.multiplierBps ?? 10000,
    providerName: params.provider ?? env.aiTextProvider, operationPrice: params.operationPrice, routeEvidence })
  if (legacyRecovery && prepared) dispatch.record = beginTextRequest(prepared.id).record
  if (params.signal?.aborted) {
    await markUnobservedUsage(prepared?.id, false)
    params.signal.throwIfAborted()
  }
  let dispatchMs: number | undefined
  let response: Response
  const firstResponse = reviewTransport ? new AbortController() : undefined
  // Admission still uses the run signal. After dispatch, a stopped writer can
  // leave this read-only critic to record the same response and usage.
  const transportSignal = params.retainReviewReceipt && auxiliaryReview ? undefined : params.signal
  const requestSignal = firstResponse
    ? transportSignal ? AbortSignal.any([transportSignal, firstResponse.signal]) : firstResponse.signal
    : transportSignal
  try {
    await assertGoalProviderAdmission()
    if (!durable && personalizationMemoryEpoch !== undefined) {
      if (env.appEnv === 'production' && !await (await import('./app-releases.js')).hasAgentPersonalizationCapability(params.usageLog.userId))
        throw new DataAccessError(409, STALE_PERSONALIZATION_REQUEST, '当前版本的个性化权限已变化，本次旧上下文未发送。')
      const { getPersonalizationMemoryEpoch } = await import('./agent/personalization.js')
      if (await getPersonalizationMemoryEpoch(params.usageLog.userId) !== personalizationMemoryEpoch)
        throw new DataAccessError(409, STALE_PERSONALIZATION_REQUEST, '全局记忆已更新，本次旧上下文未发送。')
    }
    params.signal?.throwIfAborted()
    if (prepared && params.beforeProviderDispatch) await params.beforeProviderDispatch(prepared.id)
    params.signal?.throwIfAborted()
    const requestInit = {
      method: 'POST',
      ...(useResponses || params.semanticCompaction || params.singlePhysicalRequest ? { redirect: 'error' as const } : {}),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.providerApiKey ?? env.aiTextApiKey}`,
      },
      body: encodedBody,
      signal: requestSignal,
    }
    // Reviews can stream for longer than a single wait window. Bound only the
    // first response here; each body read has its own idle watchdog below.
    const firstResponseTimer = firstResponse ? setTimeout(() => firstResponse.abort(new DataAccessError(504, 'AI_PROVIDER_TIMEOUT',
      '模型未在等待时间内开始响应，已中止本次请求；检查未完成。')), env.aiTextTimeoutMs) : undefined
    try {
      const connect = () => {
        dispatchMs = Date.now() - startedAt
        dispatch.dispatched = true
        return isLocalModelProvider(params.provider ?? '') ? localModelFetch({ userId: params.usageLog.userId,
          provider: params.provider!, baseUrl: params.providerBaseUrl!, apiKey: params.providerApiKey!, body: encodedBody, signal: requestSignal }) : fetch(endpoint, requestInit)
      }
      response = retryAgentConnection ? await withAgentModelConnection(connect, requestSignal ?? AbortSignal.timeout(env.aiTextTimeoutMs), async () => {
        await assertRetryOwner()
        if (prepared) await assertPreparedConnectionIsCurrent(params.usageLog.userId, prepared.id)
      }, () => { dispatch.dispatched = false }) : await connect()
    } finally { clearTimeout(firstResponseTimer) }
  } catch (error) {
    if (error instanceof LocalModelTransportError && !error.dispatched) dispatch.dispatched = false
    await durable?.interrupted(params.signal?.aborted ? 'aborted' : 'transport_error')
    await markUnobservedUsage(prepared?.id, dispatch.dispatched)
    if (!params.signal?.aborted && error instanceof TypeError && error.message === 'terminated') {
      throw new DataAccessError(502, 'AI_PROVIDER_INCOMPLETE', '模型连接中途断开，未取得完整结果；本轮工具未执行，已保存内容和已知用量保留。请稍后继续当前任务。')
    }
    if (!params.signal?.aborted && error instanceof TypeError && error.message === 'fetch failed') {
      // 连接层失败（DNS/握手/连接超时，Node undici 统一报 fetch failed）：包装为可分类的
      // 供应商故障，避免裸 TypeError 冒到运行循环顶层退化成通用“内部异常”，也让工具路径
      // 能按供应商故障给出可恢复指引。本路径不自动重试，不会重复扣费。
      throw new DataAccessError(502, 'AI_PROVIDER_ERROR', '模型服务网络连接失败，本轮请求未完成；已保存内容和已知用量保留。请稍后继续当前任务。')
    }
    throw error
  }

  const headersMs = Date.now() - startedAt
  if (tier !== 'custom') await recordYunshuResponse(response, params.usageLog.userId, durable?.attemptId ? { kind: 'attempt', id: durable.attemptId } : prepared ? { kind: 'usage', id: prepared.id } : null)
  if (!response.ok || !response.body) {
    let payload: JsonProviderPayload
    const idleMs = reviewTransport ? env.aiTextStreamIdleMs : undefined
    try {
      payload = response.ok ? await parseJsonResponse(response, idleMs)
        : await readProviderHttpRejection(response, params.usageLog, idleMs)
    }
    catch (error) {
      if (reviewTransport) {
        await durable?.interrupted(params.signal?.aborted ? 'aborted' : 'stream_error')
        await markUnobservedUsage(prepared?.id)
      }
      throw error
    }
    const quotaRejected = isProviderQuotaError(payload.error ?? (!response.ok ? payload : undefined))
    let observedUsage = payload.usage
    let invalidResponsesUsage = false
    if (useResponses) {
      try { observedUsage = responsesUsageToChat(payload.usage) ?? observedUsage }
      catch { invalidResponsesUsage = true }
    }
    const reportedPrompt = observedUsage?.prompt_tokens
    const reportedCompletion = observedUsage?.completion_tokens
    const durableMain = durable && params.usageLog.action === 'workspaceAgent'
    // Check the original counters before normalizing dialects or clamping
    // cache counts. A contradictory zero must never become retry evidence.
    const raw = payload.usage
    const conflictingZero = (durableMain || durable && auxiliaryReview) && reportedPrompt === 0 && reportedCompletion === 0 && raw
      && [raw.total_tokens, raw.prompt_tokens, raw.completion_tokens, raw.input_tokens, raw.output_tokens,
        raw.prompt_cache_hit_tokens, raw.prompt_cache_miss_tokens, raw.prompt_tokens_details?.cached_tokens,
        raw.input_tokens_details?.cached_tokens].some(value => value != null && value !== 0)
    if (invalidResponsesUsage || conflictingZero || [reportedPrompt, reportedCompletion].some(count =>
      count != null && (!Number.isSafeInteger(count) || count < 0 || count > 2147483647))) {
      await durable?.rejected(response.status, { quotaExceeded: quotaRejected, usage: {
        source: 'unknown', promptTokens: null, completionTokens: null, cacheHitTokens: null, cacheMissTokens: null,
      } })
      throw new DataAccessError(502, 'AI_USAGE_INVALID', '供应商返回了无效用量，不能据此结算。')
    }
    const cache = extractCacheTokens(observedUsage ?? {})
    const cleanRejection = !payload[unreadableRejection] && !response.redirected && !Object.keys(payload).some(field => ['output', 'choices', 'content'].includes(field))
    const modelAccessDenied = !durable && tier === 'lite' && Boolean(params.physicalRouteId)
      && response.status === 403
    const workspaceUnavailable = response.status === 503 && ['workspaceAgent', 'agentLoopTurn'].includes(params.usageLog.action)
    // An explicit gateway rejection is distinct from an ambiguous transport failure.
    const retryableGateway = durable && (durableMain || auxiliaryReview)
      && ([408, 425].includes(response.status) || response.status >= 500 && response.status < 600)
      && (payload.usage == null || reportedPrompt === 0 && reportedCompletion === 0)
    // Only a provider's explicit tool-protocol refusal permits a fresh request on
    // the same HTTPS route. Never reinterpret generic 400s or partial output.
    const protocolRefusal = !useResponses && params.toolCallingProtocol !== 'chat' && toolRouteKey && hasToolWork
      && cleanRejection && !quotaRejected && (payload.usage == null || reportedPrompt === 0 && reportedCompletion === 0)
      && requiresResponsesToolProtocol(response.status, payload.error?.message ?? payload.error)
    const recoverProtocol = durableMain && !params.durableExecution?.parentOperationId && protocolRefusal
    const retryable = cleanRejection && !quotaRejected && (recoverProtocol || retryableGateway
      || routeRejectionMayRetry(response.status, reportedPrompt, reportedCompletion, params.physicalRouteId, modelAccessDenied))
    const rejection = retryable ? new ModelRouteRejected(response.status, response.headers.get('retry-after'),
      workspaceUnavailable ? PROVIDER_SERVICE_UNAVAILABLE_MESSAGE : undefined, modelAccessDenied) : null
    await durable?.rejected(response.status, { quotaExceeded: quotaRejected,
      ...(recoverProtocol ? { responsesRequired: true } : {}),
      ...(durableMain && rejection && response.status !== 404 ? { retryAfterMs: rejection.retryAfterMs } : {}),
      ...(quotaRejected && response.status === 402 && cleanRejection && payload.usage == null ? { cleanQuotaRefusal: true } : {}),
      ...((reportedPrompt != null || reportedCompletion != null || quotaRejected || payload.usage != null || !cleanRejection) ? { usage: {
      source: cleanRejection && reportedPrompt != null && reportedCompletion != null ? 'reported' : 'unknown',
      promptTokens: reportedPrompt ?? null, completionTokens: reportedCompletion ?? null,
      cacheHitTokens: cache.hit, cacheMissTokens: cache.miss,
    } } : {}) })
    if (prepared && (reportedPrompt != null || reportedCompletion != null || cache.hit != null || cache.miss != null)) {
      await recordUsage({ ...params.usageLog, preparedUsageId: prepared.id, providerType: 'text', modelName: model,
        providerName: params.provider ?? env.aiTextProvider, requestTokens: reportedPrompt ?? null, responseTokens: reportedCompletion ?? null,
        promptCacheHitTokens: cache.hit, promptCacheMissTokens: cache.miss, durationMs: Date.now() - startedAt,
        usageSource: reportedPrompt != null && reportedCompletion != null ? 'reported' : 'unknown' })
    }
    if (prepared && !quotaRejected && [400, 401, 403, 404, 422, 429].includes(response.status) && payload.usage == null && reportedPrompt == null && reportedCompletion == null) {
      await prisma.aiUsageLog.updateMany({ where: { id: prepared.id, billingStatus: 'prepared' },
        data: { billingStatus: 'provider_rejected', reservedCreditMilli: 0, reservationExpiresAt: null } })
      await syncGoalLegacyUsage(prepared.id)
    } else await markUnobservedUsage(prepared?.id)
    if (quotaRejected) throw providerQuotaError(tier === 'custom')
    if (protocolRefusal && toolRouteKey && !recoverProtocol) {
      // Durable requests already have an exact failed receipt. Keep their
      // immutable payload and choose the observed route on the next new turn.
      if (durable) rememberResponsesToolRoute(toolRouteKey)
      else if (!useConfirmedAlternative && await hasKnownZeroProviderRejection(prepared?.id, params.usageLog.userId, response.status)) {
        rememberResponsesToolRoute(toolRouteKey)
        throw new ResponsesToolProtocolRequired()
      }
    }
    if (rejection && (durable || await hasKnownZeroProviderRejection(prepared?.id, params.usageLog.userId, response.status))) {
      throw rejection
    }
    if (workspaceUnavailable && !durable) throw new DataAccessError(502, 'AI_PROVIDER_SERVICE_UNAVAILABLE', PROVIDER_SERVICE_UNAVAILABLE_MESSAGE)
    throw new DataAccessError(
      502,
      response.status === 401 ? 'AI_PROVIDER_AUTH_ERROR' : 'AI_PROVIDER_ERROR',
      response.status === 401 ? PROVIDER_AUTH_ERROR_MESSAGE : '模型服务暂时不可用。',
    )
  }

  let content = ''
  let reasoning = ''
  let finishReason: ChatCompletionResult['finishReason'] = 'stop'
  const contentPolicy = usesAgentContentPolicy(params.messages)
  let providerRefused = false
  const nextPromptStream = params.nextPromptMarker && (params.onChunk || durable?.preview) ? createNextPromptStream(params.nextPromptMarker) : null
  let previewText = ''
  let previewBatch = 0
  let previewClock = 0
  let previewSealed = false
  const publishPreview = durable?.preview
  const addPreview = (delta: string) => {
    if (!publishPreview || previewSealed) return
    // A transport read can carry several SSE frames. The reader waits for
    // these batches before pulling more data. An oversized provider frame
    // can omit the remaining preview, while the receipt still owns final text.
    const capacity = 64 * 1024 - previewText.length
    previewText += delta.slice(0, capacity)
    if (delta.length > capacity) previewSealed = true
  }
  const flushPreview = async (complete = false) => {
    if (!publishPreview) return
    const interval = previewBatch < 12 ? providerPreviewBatchIntervalMs : previewBatch < 36 ? 2_000 : 4_000
    const emitTail = complete || previewSealed || Date.now() - previewClock >= interval
    while (previewText && !params.signal?.aborted && (emitTail || previewText.length >= providerPreviewBatchChars)) {
      let end = Math.min(previewText.length, providerPreviewBatchChars)
      const last = previewText.charCodeAt(end - 1)
      if (last >= 0xd800 && last <= 0xdbff) end--
      if (!end) break
      const delta = previewText.slice(0, end)
      previewText = previewText.slice(end)
      try {
        await publishPreview(++previewBatch, delta)
        previewClock = Date.now()
        if (previewBatch < providerPreviewMaxBatches) continue
      } catch {
        // A lost lease or presentation write never changes an upstream receipt.
      }
      previewSealed = true
      previewText = ''
    }
  }
  const usage: ChatTokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, promptCacheHitTokens: null, promptCacheMissTokens: null }
  let promptUsageObserved = false
  let completionUsageObserved = false
  let firstUsage: { input: number | null; output: number | null; cached: number | null } | undefined
  let argumentFragments = 0, largestFragmentChars = 0, lastArgumentsMs: number | undefined
  let firstChunkMs: number | undefined, firstReasoningMs: number | undefined, lastReasoningMs: number | undefined
  let usageFrames = 0, firstToolMs: number | undefined, firstTextMs: number | undefined, firstArgumentsMs: number | undefined
  const streamTiming = { reads: 0, bytes: 0, readMs: 0, maxReadMs: 0, decodeMs: 0, observeMs: 0, previewMs: 0, maxProcessMs: 0 }
  const reportTransport = (interrupted: boolean) => {
    const runId = params.usageLog.agentRunId
    const action = params.usageLog.action
    const requestBytes = Buffer.byteLength(encodedBody)
    if (durable || (promptUsageObserved && usage.promptTokens > requestBytes)) {
      const profile = inputUsageProfile(body, requestBytes, promptUsageObserved ? usage.promptTokens : null,
        usage.promptCacheHitTokens, params.observedContextWindow, runId && action === 'workspaceAgent'
          ? JSON.stringify([runId, model, params.physicalRouteId, params.observedModelRevision, useResponses]) : undefined)
      const metrics = { ...profile, runId, action, attemptId: durable?.attemptId, model, provider: params.provider,
        route: params.physicalRouteId, effort: reasoningEffort, protocol: useResponses ? 'responses' : 'chat',
        revision: params.observedModelRevision, gatewayLinked: tier !== 'custom' && !!yunshuResponseId(response), firstUsage,
        interrupted, streamTiming, dispatchMs, headersMs, firstChunkMs, firstReasoningMs, lastReasoningMs, firstToolMs, firstTextMs, firstArgumentsMs, lastArgumentsMs, argumentFragments, largestFragmentChars,
        durationMs: Date.now() - startedAt, usageFrames,
        reportedOutput: completionUsageObserved ? usage.completionTokens : null }
      if (profile.anomaly) console.warn('[ai-input-usage-anomaly]', { ...metrics, estimatedInput: estimateTokenCount(encodedBody) })
      else if (durable) console.info('[agent-model-usage]', metrics)
    }
  }
  const recordStreamUsage = (allowEstimates: boolean) => recordUsage({
    preparedUsageId: prepared?.id,
    usageSource: promptUsageObserved && completionUsageObserved ? 'reported' : allowEstimates ? 'estimated' : 'unknown',
    userId: params.usageLog.userId, providerType: 'text', action: params.usageLog.action, modelName: model,
    novelId: params.usageLog.novelId ?? null, chapterId: params.usageLog.chapterId ?? null,
    targetType: params.usageLog.targetType ?? 'agentRun', targetId: params.usageLog.targetId ?? null,
    agentRunId: params.usageLog.agentRunId ?? null, providerName: params.provider ?? env.aiTextProvider,
    requestTokens: promptUsageObserved ? usage.promptTokens : null,
    responseTokens: completionUsageObserved ? usage.completionTokens : null,
    turn: params.usageLog.turn ?? null, promptCacheHitTokens: usage.promptCacheHitTokens,
    promptCacheMissTokens: usage.promptCacheMissTokens, durationMs: Date.now() - startedAt,
    modelTier: params.usageLog.modelTier ?? 'speed', multiplierBps: params.usageLog.multiplierBps ?? 10000,
  })
  let lastEvidenceSave = 0
  let savedUsageFrame = -1
  const persistObservation = async (force = false) => {
    if (!durable) {
      if (prepared && !params.semanticCompaction && (force || Date.now() - lastEvidenceSave >= 1000)) {
        const output = content + reasoning + [...toolCallsByIndex.values()].map(call => call.arguments).join('')
        await saveOutputEvidence(prepared.id, estimateTokenCount(encodedBody), output, routeEvidence, tier === 'custom' ? undefined : env.aiTextStreamIdleMs)
        lastEvidenceSave = Date.now()
      }
      return
    }
    // Persist initial unknown evidence once. Retry failed writes on flush.
    if (savedUsageFrame === usageFrames) return
    await durable.observe({
      source: promptUsageObserved && completionUsageObserved ? 'reported' : 'unknown',
      promptTokens: promptUsageObserved ? usage.promptTokens : null,
      completionTokens: completionUsageObserved ? usage.completionTokens : null,
      cacheHitTokens: usage.promptCacheHitTokens, cacheMissTokens: usage.promptCacheMissTokens,
    })
    savedUsageFrame = usageFrames
  }
  let previewedUpdate: string | undefined
  const toolCallsByIndex = new Map<number, { id: string; name: string; arguments: string }>()

  const decoder = new TextDecoder()
  const reader = response.body.getReader()
  let streamFinished = false
  let streamFailure: 'provider_transient' | 'provider_failed' | 'early_eof' | 'quota' | 'transport_closed' | undefined

  const handleDelta = (parsed: {
    error?: unknown
    usage?: {
      prompt_tokens?: number
      completion_tokens?: number
      total_tokens?: number
      prompt_cache_hit_tokens?: number
      prompt_cache_miss_tokens?: number
      prompt_tokens_details?: { cached_tokens?: unknown }
    }
    choices?: Array<{
      finish_reason?: unknown
      delta?: {
        reasoning_content?: unknown
        content?: unknown
        tool_calls?: Array<{ index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } }>
      }
    }>
  }) => {
    if (parsed.usage) {
      {
        const incoming = parsed.usage
        const invalid = () => { throw new DataAccessError(502, 'RUNTIME_USAGE_INVALID', '供应商用量不合法或倒退，已保留此前可信观测并停止本次执行。') }
        for (const value of [incoming.prompt_tokens, incoming.completion_tokens, incoming.total_tokens,
          incoming.prompt_cache_hit_tokens, incoming.prompt_cache_miss_tokens, incoming.prompt_tokens_details?.cached_tokens]) {
          if (value != null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 2147483647)) invalid()
        }
        if ((promptUsageObserved && incoming.prompt_tokens != null && incoming.prompt_tokens < usage.promptTokens)
          || (completionUsageObserved && incoming.completion_tokens != null && incoming.completion_tokens < usage.completionTokens)) invalid()
        const prompt = incoming.prompt_tokens ?? (promptUsageObserved ? usage.promptTokens : null)
        const hit = incoming.prompt_cache_hit_tokens ?? incoming.prompt_tokens_details?.cached_tokens
        const miss = incoming.prompt_cache_miss_tokens
        // Validate the complete cumulative observation before mutating it.
        // A previously observed split cannot be discarded or attached to a
        // different total. Keep the last coherent observation for reconciliation.
        if (hit != null || miss != null) {
          if (prompt === null) invalid()
          const split = extractCacheTokens({ ...incoming, prompt_tokens: prompt ?? undefined })
          if ((split.hit ?? 0) < (usage.promptCacheHitTokens ?? 0) || (split.miss ?? 0) < (usage.promptCacheMissTokens ?? 0)) invalid()
        } else if (usage.promptCacheHitTokens != null && prompt !== usage.promptTokens) invalid()
        if (prompt !== null && ((typeof hit === 'number' && hit > prompt) || (miss != null && miss > prompt)
          || (typeof hit === 'number' && miss != null && hit + miss !== prompt))) invalid()
      }
      usageFrames++
      if (parsed.usage.prompt_tokens != null) promptUsageObserved = true
      if (parsed.usage.completion_tokens != null) completionUsageObserved = true
      usage.promptTokens = parsed.usage.prompt_tokens ?? usage.promptTokens
      usage.completionTokens = parsed.usage.completion_tokens ?? usage.completionTokens
      usage.totalTokens = parsed.usage.total_tokens ?? usage.totalTokens
      const cache = extractCacheTokens(durable && promptUsageObserved ? { ...parsed.usage, prompt_tokens: usage.promptTokens } : parsed.usage)
      firstUsage ??= { input: parsed.usage.prompt_tokens ?? null, output: parsed.usage.completion_tokens ?? null, cached: cache.hit }
      if (cache.hit !== null && cache.miss !== null) {
        if (durable && !promptUsageObserved) throw new DataAccessError(502, 'RUNTIME_USAGE_INVALID', '缓存观测缺少输入总量，不能补造计量。')
        usage.promptCacheHitTokens = cache.hit
        usage.promptCacheMissTokens = cache.miss
      }
      params.onUsage?.({ promptTokens: promptUsageObserved ? usage.promptTokens : null,
        completionTokens: completionUsageObserved ? usage.completionTokens : null,
        totalTokens: parsed.usage.total_tokens ?? null })
    }
    if (parsed.error) {
      streamFailure = isProviderQuotaError(parsed.error) ? 'quota' : isTransientStreamFailure(parsed.error) ? 'provider_transient' : 'provider_failed'
      if (streamFailure === 'quota') throw providerQuotaError(tier === 'custom')
      throw new DataAccessError(502, 'AI_PROVIDER_INCOMPLETE', '模型在流式生成中返回错误，未执行工具；请重试当前任务。')
    }

    const choice = parsed.choices?.[0]
    if (!choice || providerRefused) return
    if (contentPolicy && choice.finish_reason === 'content_filter') {
      providerRefused = true
      finishReason = 'stop'
      streamFinished = true
      content = ''
      reasoning = ''
      toolCallsByIndex.clear()
      return
    }

    if (choice.finish_reason === 'tool_calls' || choice.finish_reason === 'length' || choice.finish_reason === 'stop') {
      finishReason = choice.finish_reason
      streamFinished = true
    }

    const delta = choice.delta ?? ({} as NonNullable<NonNullable<Parameters<typeof handleDelta>[0]['choices']>[number]['delta']>)

    if (delta.tool_calls?.length) firstToolMs ??= Date.now() - startedAt
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      lastReasoningMs = Date.now() - startedAt
      firstReasoningMs ??= lastReasoningMs
      reasoning += delta.reasoning_content
      params.onChunk?.({ type: 'reasoning-delta', delta: delta.reasoning_content })
    }

    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content
      const visibleDelta = nextPromptStream ? nextPromptStream.push(delta.content) : delta.content
      if (visibleDelta && !draftTool && !previewedUpdate) {
        firstTextMs ??= Date.now() - startedAt
        addPreview(visibleDelta)
        params.onChunk?.({ type: 'text-delta', delta: visibleDelta })
      }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const item of delta.tool_calls) {
        const knownIndex = typeof item.id === 'string' ? [...toolCallsByIndex].find(([, value]) => value.id === item.id)?.[0] : undefined
        let index = typeof item.index === 'number' ? item.index : knownIndex
        if (index === undefined) {
          if (toolCallsByIndex.size === 0) index = 0
          else if (typeof item.id === 'string' && item.id) index = Math.max(...toolCallsByIndex.keys()) + 1
          else if (toolCallsByIndex.size === 1) index = [...toolCallsByIndex.keys()][0]
          else index = -1
        }
        if (index < 0) throw new Error('模型工具参数缺少调用编号，无法安全关联，未执行工具。')
        let entry = toolCallsByIndex.get(index)

        if (!entry) {
          entry = { id: '', name: '', arguments: '' }
          toolCallsByIndex.set(index, entry)
        }

        if (typeof item.id === 'string' && item.id) {
          entry.id = item.id
        }

        if (typeof item.function?.name === 'string' && item.function.name) {
          if (entry.name !== item.function.name) entry.name += item.function.name
          params.onChunk?.({ type: 'tool-call-start', id: entry.id, name: entry.name })
        }

        if (typeof item.function?.arguments === 'string' && item.function.arguments) {
          entry.arguments += item.function.arguments
          if (index === 0 && !previewedUpdate && updateTools.has(entry.name) && entry.arguments.length - item.function.arguments.length < 2048
            && !readAgentActivityTitle(content).text.trim()) {
            const update = previewAuthorUpdate(entry.arguments.slice(0, 2048))
            if (update) {
              const visible = params.nextPromptMarker ? splitNextPrompt(update, params.nextPromptMarker, false).content : update
              if (visible) {
                const separator = content.trim() && !content.endsWith('\n') ? '\n' : ''
                previewedUpdate = content + separator + update
                const delta = (nextPromptStream?.finish() ?? '') + separator + visible
                firstTextMs ??= Date.now() - startedAt
                addPreview(delta)
                params.onChunk?.({ type: 'text-delta', delta })
              }
            }
          }
          lastArgumentsMs = Date.now() - startedAt
          firstArgumentsMs ??= lastArgumentsMs
          argumentFragments++
          largestFragmentChars = Math.max(largestFragmentChars, item.function.arguments.length)
          params.onChunk?.({ type: 'tool-call-arguments-delta', id: entry.id, delta: item.function.arguments })
        } else if (item.function?.arguments != null && typeof item.function.arguments !== 'string') {
          throw new Error('模型返回非字符串工具参数，协议不兼容，未执行工具。')
        }
      }
    }
  }

  const responsesFrame = useResponses ? createResponsesToolFrameAdapter(contentPolicy) : null
  let receivedDone = false
  const frames = new SseDataDecoder(data => {
    if (receivedDone) return
    if (data.trim() === '[DONE]') {
      if (!responsesFrame || responsesFrame.completed()) {
        streamFinished = true
        receivedDone = true
      }
      return
    }
    if (!data.trim()) return
    let parsed: Parameters<typeof handleDelta>[0]
    try { parsed = JSON.parse(data) } catch {
      throw new Error('模型流式事件损坏，未执行工具；请重试当前任务。')
    }
    const frame = responsesFrame ? responsesFrame(parsed) : parsed
    if (frame) handleDelta(frame)
  })
  try {
    for (;;) {
      const beforeRead = performance.now()
      const { done, value } = await (reviewTransport
        ? readWithIdleTimeout(reader, env.aiTextStreamIdleMs, () => new DataAccessError(504, 'AI_PROVIDER_TIMEOUT',
          '模型响应长时间没有新内容，已中止本次请求；检查未完成。'))
        : reader.read()).catch((error: unknown) => {
        // A body reader can abort independently of the run controller. Never
        // translate a transport failure into a user stop or a dispatch retry.
        if (!requestSignal?.aborted && !params.signal?.aborted && error instanceof Error
          && (error.name === 'AbortError' || /abort/i.test(error.message))) {
          streamFailure = 'transport_closed'
          throw new DataAccessError(502, 'AI_PROVIDER_INCOMPLETE', '模型连接中途断开，未取得完整结果；本轮工具未执行，已保存内容和已知用量保留。请稍后继续当前任务。')
        }
        throw error
      })
      const received = performance.now()
      const wait = received - beforeRead
      streamTiming.reads++
      streamTiming.readMs += wait
      streamTiming.maxReadMs = Math.max(streamTiming.maxReadMs, wait)
      if (done) break
      streamTiming.bytes += value.byteLength
      firstChunkMs ??= Date.now() - startedAt
      frames.push(decoder.decode(value, { stream: true }))
      const decoded = performance.now()
      streamTiming.decodeMs += decoded - received
      if (!durable || savedUsageFrame !== usageFrames) await persistObservation()
      const observed = performance.now()
      streamTiming.observeMs += observed - decoded
      if (previewText) await flushPreview(firstToolMs !== undefined)
      const processed = performance.now()
      streamTiming.previewMs += processed - observed
      streamTiming.maxProcessMs = Math.max(streamTiming.maxProcessMs, processed - received)
      // The SSE terminator closes the response even if the gateway keeps the socket open.
      if (receivedDone) break
    }
    frames.push(decoder.decode(), true)
    if (!streamFinished) {
      streamFailure = 'early_eof'
      throw new DataAccessError(502, 'AI_PROVIDER_INCOMPLETE', '模型连接提前结束，未执行未确认完整的工具；请继续当前任务。')
    }
    const visibleTail = providerRefused || previewedUpdate ? undefined : nextPromptStream?.finish()
    if (visibleTail) {
      addPreview(visibleTail)
      params.onChunk?.({ type: 'text-delta', delta: visibleTail })
    }
    await persistObservation(true)
    if (previewText) await flushPreview(true)
  } catch (error) {
    // Correlate interrupted calls without recording upstream payloads, prompts or errors.
    const gatewayRequestId = tier === 'custom' ? null : yunshuResponseId(response)
    if (gatewayRequestId) {
      const cause = streamFailure ?? (requestSignal?.aborted
        ? requestSignal.reason?.name === 'TimeoutError' ? 'timeout' : 'local_abort'
        : error instanceof TypeError && error.message === 'terminated' ? 'transport_closed'
        : error instanceof DataAccessError && error.code === 'AI_PROVIDER_TIMEOUT' ? 'timeout' : 'processing_error')
      console.warn('[yunshu-stream-interrupted]', JSON.stringify({
        gatewayRequestId, cause, hasContent: Boolean(content), hasUsage: promptUsageObserved && completionUsageObserved,
        hasToolFragments: toolCallsByIndex.size > 0, terminalObserved: streamFinished,
      }))
    }
    // A bad later frame/read must not erase usage already parsed from this read.
    reportTransport(true)
    try { await persistObservation(true) }
    finally {
      await durable?.interrupted(params.signal?.aborted ? 'aborted' : streamFailure === 'quota' || streamFailure === 'provider_failed'
        ? 'provider_refusal' : 'stream_error', { content, reasoning })
    }
    if (!durable && (promptUsageObserved || completionUsageObserved)) {
      // Keep only provider-observed amounts on interruption, including explicit
      // zero. Missing fields remain null; never estimate from partial tool JSON.
      // This records accounting, not a successful response or executable tool.
      try { await recordStreamUsage(false) }
      catch {
        console.error('[ai-service] 中断调用的已知用量未完整结算', { agentRunId: params.usageLog.agentRunId ?? null, action: params.usageLog.action })
      }
    }
    await markUnobservedUsage(prepared?.id)
    if (!params.signal?.aborted && error instanceof TypeError && error.message === 'terminated') {
      throw new DataAccessError(502, 'AI_PROVIDER_INCOMPLETE', '模型连接中途断开，未取得完整结果；本轮工具未执行，已保存内容和已知用量保留。请稍后继续当前任务。')
    }
    throw error
  } finally {
    if (receivedDone) void finishSseBody(reader)
    else {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }

  const truncated = (finishReason as ChatCompletionResult['finishReason']) === 'length'
  const toolCalls: ToolCallRequest[] = [...toolCallsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, entry], index) => ({
      id: entry.id || `call_${index}`,
      name: entry.name,
      arguments: entry.arguments || '{}',
      ...(truncated ? { incomplete: true } : {}),
    }))
    .filter((call) => call.name)

  if (draftTool && !providerRefused && !truncated && finishReason === 'stop' && !toolCalls.length) {
    try {
      const value = JSON.parse(content)
      const draft = proseDraft ? sceneDraft(value) : value?.turns && typeof value.turns === 'object' ? value : undefined
      if (typeof draft?.title === 'string' && draft.title.trim()) {
        toolCalls.push({id:randomUUID(),name:draftTool.name,arguments:JSON.stringify(draft)})
        content = ''
      }
    } catch { /* A plain response is not a chapter write. */ }
  }
  if (toolCalls.length > 0 && !truncated) {
    finishReason = 'tool_calls'
  }

  reportTransport(false)
  if (!providerRefused && !promptUsageObserved) {
    usage.promptTokens = estimateTokenCount(JSON.stringify({ messages: frozenRequest
      ? frozenRequest.body.messages ?? frozenRequest.body.input : providerMessages, tools: params.tools }))
  }
  if (!providerRefused && !completionUsageObserved) {
    usage.completionTokens = estimateTokenCount(JSON.stringify({ content, reasoning, toolCalls }))
  }
  if (usage.totalTokens <= 0) usage.totalTokens = usage.promptTokens + usage.completionTokens

  // Estimate usage above, but never display partial tool arguments as prose.
  if (draftTool && !providerRefused) content = ''
  for (const call of toolCalls) {
    if (!updateTools.has(call.name)) continue
    const update = takeAuthorUpdate(call)
    if (!update || providerRefused) continue
    // Use one public channel for a tool turn, including out-of-order batches.
    if (previewedUpdate && call === toolCalls[0]) content = previewedUpdate
    else if (!readAgentActivityTitle(content).text.trim()) content = content.trim() ? content.trimEnd() + '\n' + update : update
  }
  const delivery = providerRefused ? { content: AGENT_PROVIDER_REFUSAL_MESSAGE } : params.nextPromptMarker
    ? splitNextPrompt(content, params.nextPromptMarker, finishReason === 'stop' && toolCalls.length === 0,
      isNovelSetupPredictionTurn(finishReason, toolCalls))
    : { content }
  const reasoningItems = responsesFrame?.reasoningItems()
  const result: ChatCompletionResult = { ...delivery, reasoning, toolCalls, finishReason, usage,
    ...((params.nextPromptMarker || params.singlePhysicalRequest) && (truncated || providerRefused) ? { nextPromptSuppressed: true as const } : {}),
    ...(finishReason === 'tool_calls' && responsesBinding && reasoningItems?.length
      ? { responsesContinuation: { binding: responsesBinding, items: reasoningItems } } : {}) }
  if (durable) return durable.finish(result)

  await recordStreamUsage(!params.semanticCompaction && !providerRefused)

  if (legacyRecovery && dispatch.record) {
    // Even a complete native call can be rejected by its schema. Do not
    // equate receipt of a tool proposal with a settled correction budget.
    await finishTextRequest(dispatch.record, true)
    recordTextRequestFailure(result, dispatch.record, legacyRecovery.system, legacyRecovery.content, params.usageLog)
  }
  return result
}

export async function generateTextCompletion(
  systemPrompt: string,
  userPrompt: string,
  options: TextCompletionOptions,
) {
  const stopOnDisconnect = options.agentRunId ? captureModelConnectionStop(options.userId, options.agentRunId) : undefined
  try { return await withoutGoalEffects(() => generateGoalTextCompletion(systemPrompt, userPrompt, options)) }
  catch (error) {
    if (error instanceof DataAccessError && error.code === 'AGENT_CONNECTION_RETRIES_EXHAUSTED') stopOnDisconnect?.(error.message)
    throw error
  }
}

async function generateGoalTextCompletion(systemPrompt: string, userPrompt: string, options: TextCompletionOptions) {
  options = { ...options }
  options.signal?.throwIfAborted()
  const task = resolveTextActionTask(options.action)
  const review = task === 'quality' || task === 'continuity' || task === 'creative_critique'
  if (review && !options.modelRuntime && !options.modelTier) throw new DataAccessError(409, 'RUNTIME_MODEL_ADAPTER_REQUIRED', '检查缺少当前选择的模型身份，未派发请求。')
  const assigned = task && !review && !options.explicitModelSelection ? await assignedTaskModel(options.userId, options.novelId, task) : undefined
  if (assigned) options = { ...options, modelRuntime: assigned.runtime, reasoningEffort: assigned.runtime.reasoningEffort, multiplierBps: undefined, boundedReview: false }
  const resolvedRuntime = options.modelRuntime ?? await getModelTierRuntime(options.modelTier ?? 'speed', options.userId)
  const sourceRuntime = review || options.authorizedRequest || options.singlePhysicalRequest ? resolvedRuntime : selectWeightedModelRuntime(resolvedRuntime)
  const resolvedModelRuntime = sourceRuntime.tier === 'custom' ? sourceRuntime : { ...sourceRuntime, multiplierBps: effectiveModelMultiplier({
    multiplierBps: sourceRuntime.multiplierBps, metadata: { freePromotion: sourceRuntime.freePromotion },
  }) }
  const operationPrice = options.authorizedRequest?.price ?? options.operationPrice ?? sourceRuntime.admittedTaskPrice ?? (sourceRuntime.tier === 'custom' ? undefined
    : await resolveTokenPrice(sourceRuntime.tier, review ? resolvedModelRuntime.multiplierBps : options.multiplierBps ?? resolvedModelRuntime.multiplierBps, { freshOperation: true, userId: options.userId }))
  const selectedMultiplier = review ? resolvedModelRuntime.multiplierBps : options.multiplierBps ?? resolvedModelRuntime.multiplierBps
  const operationMultiplier = operationPrice ? operationModelMultiplier(operationPrice, selectedMultiplier) : selectedMultiplier
  options = { ...options, operationPrice, multiplierBps: operationMultiplier }
  const modelRuntime = operationPrice ? { ...resolvedModelRuntime, multiplierBps: operationMultiplier } : resolvedModelRuntime
  // Exact author-bound requests bypass HTTP rate-limit retries. In particular,
  // a supplemental continuity answer buys one physical request only.
  if (options.authorizedRequest || options.singlePhysicalRequest) return generateTextCompletionImpl(systemPrompt, userPrompt, {
    ...options, ...(review ? { multiplierBps: undefined } : {}), modelRuntime,
  })
  if (review || options.boundedReview) return invokeExactRouteWithRateLimitRetry({ messages: [], tools: [], boundedReview: true, model: modelRuntime.modelName ?? env.aiTextModel,
    provider: modelRuntime.provider, providerBaseUrl: modelRuntime.baseUrl, providerApiKey: modelRuntime.apiKey,
    weightedRoute: modelRuntime.weightedRoute, signal: options.signal, usageLog: { userId: options.userId, action: options.action, modelTier: modelRuntime.tier } }, route => {
    return generateTextCompletionImpl(systemPrompt, userPrompt, { ...options, multiplierBps: undefined,
      modelRuntime, signal: route.signal })
  })
  return withModelRoutePool({ messages: [], tools: [], model: modelRuntime.modelName ?? undefined,
    provider: modelRuntime.provider, providerBaseUrl: modelRuntime.baseUrl, providerApiKey: modelRuntime.apiKey,
    weightedRoute: modelRuntime.weightedRoute, signal: options.signal, usageLog: { userId: options.userId, action: options.action, modelTier: modelRuntime.tier } }, route => {
    return generateTextCompletionImpl(systemPrompt, userPrompt, { ...options, signal: route.signal, modelRuntime: { ...modelRuntime,
      weightedRoute: route.weightedRoute, physicalRouteId: route.physicalRouteId, provider: route.provider ?? modelRuntime.provider, modelName: route.model ?? modelRuntime.modelName,
      baseUrl: route.providerBaseUrl ?? modelRuntime.baseUrl, apiKey: route.providerApiKey ?? modelRuntime.apiKey } })
  })
}

async function finishTextRequest(record: TextRequestRecord, dispatched: boolean) {
  const usage = await prisma.aiUsageLog.findUnique({ where: { id: record.usageId }, select: {
    usageSource: true, billingStatus: true, requestTokens: true, responseTokens: true, reservedCreditMilli: true,
  } }).catch(() => null)
  record.billingKnown = !!usage && isKnownTextRequestBilling(usage)
  record.status = record.billingKnown ? !dispatched ? 'not_dispatched' : 'terminal' : 'unknown'
}

async function generateTextCompletionImpl(systemPrompt: string, userPrompt: string, options: TextCompletionOptions & { modelRuntime: Awaited<ReturnType<typeof getModelTierRuntime>> }) {
  const modelRuntime = options.modelRuntime
  const routeEvidence = weightedRouteEvidence(modelRuntime.weightedRoute, modelRuntime.provider, modelRuntime.modelName ?? env.aiTextModel, (modelRuntime as typeof modelRuntime & { physicalRouteId?: string }).physicalRouteId)
  const requestedReasoning = options.reasoningEffort ?? modelRuntime.reasoningEffort
  const completionReasoning = modelRuntime.reasoningEfforts && !modelRuntime.reasoningEfforts.includes(requestedReasoning)
    ? modelRuntime.reasoningEffort : requestedReasoning
  const reviewTask = resolveTextActionTask(options.action)
  const reviewReasoning = (options.boundedReview || reviewTask === 'quality' || reviewTask === 'continuity' || reviewTask === 'creative_critique'
    || options.action === 'chapter_review_batch')
    ? buildReviewReasoningPayload({ ...modelRuntime, model: modelRuntime.modelName ?? env.aiTextModel,
      providerBaseUrl: modelRuntime.baseUrl ?? env.aiTextBaseUrl, reasoningEffort: completionReasoning,
      reviewReasoning: reviewReasoningForRoute(modelRuntime) }, true) : undefined
  ensureTextProviderConfigured(modelRuntime.apiKey)
  const authorized = options.authorizedRequest
  if (authorized) {
    const price = tokenPriceSchema.parse(authorized.price)
    if (!Number.isSafeInteger(authorized.inputTokenCeiling) || authorized.inputTokenCeiling <= 0
      || options.action !== 'agent3HumanityAuthorReplacement' || options.targetType !== 'chapter'
      || [options.userId, options.novelId, options.chapterId, options.agentRunId, options.targetId].some(id => typeof id !== 'string' || !id)
      || !Number.isSafeInteger(authorized.maxCreditMilli) || authorized.maxCreditMilli < 0
      || !Number.isSafeInteger(options.maxOutputTokens) || (options.maxOutputTokens ?? 0) <= 0
      || !frozenTokenPriceMatchesModel(price, modelRuntime.tier, modelRuntime.multiplierBps)
      || Buffer.byteLength(`${systemPrompt}\n${userPrompt}`, 'utf8') > authorized.inputTokenCeiling
      || priceTokenEvidence(price, authorized.inputTokenCeiling, options.maxOutputTokens!, 0) !== authorized.maxCreditMilli) {
      throw new DataAccessError(409, 'TEXT_REQUEST_AUTHORIZATION_CONFLICT', '正文、当前模型或正常计费报价与本次确认不一致，未派发检查。')
    }
  }
  if (modelRuntime.admittedTaskPrice) await assertCreditAccess(options.userId, modelRuntime.tier, false, modelRuntime.admittedTaskPrice)
  else await assertCreditAccess(options.userId, modelRuntime.tier, false)

  const startedAt = Date.now()
  const endpoint = `${(modelRuntime.baseUrl ?? env.aiTextBaseUrl).replace(/\/$/, '')}/chat/completions`
  const outputTokenParameter = resolveTextOutputTokenParameter(modelRuntime.outputTokenParameter,
    { provider: modelRuntime.provider, providerBaseUrl: modelRuntime.baseUrl, model: modelRuntime.modelName ?? env.aiTextModel },
    options.maxOutputTokens != null)
  await assertGovernanceAllowed(options.userId, 'agent')
  const prepared = await prepareTextUsage({ userId: options.userId, action: options.action,
    inputEstimate: estimateTokenCount(`${systemPrompt}\n${userPrompt}`), maxOutput: options.maxOutputTokens ?? env.aiTextMaxOutputTokens,
    modelName: modelRuntime.modelName ?? env.aiTextModel, modelTier: modelRuntime.tier,
    multiplierBps: options.multiplierBps ?? modelRuntime.multiplierBps,
    novelId: options.novelId, chapterId: options.chapterId, agentRunId: options.agentRunId, targetType: options.targetType, targetId: options.targetId,
    providerName: modelRuntime.provider, frozenPrice: options.authorizedRequest?.price, operationPrice: options.operationPrice, routeEvidence })
  let dispatched = false
  const request = beginTextRequest(prepared.id)
  try {
  options.signal?.throwIfAborted()
  await options.authorizedRequest?.beforeDispatch()
  await options.beforeProviderDispatch?.(prepared.id)
  options.signal?.throwIfAborted()
  await assertGoalProviderAdmission()
  // Bound the wait for HTTP headers, then let body activity drive the idle
  // watchdog. An active review stream must not be cut off by total elapsed time.
  const coverDesign = options.action === 'generateCoverPrompt'
  const firstResponse = new AbortController()
  const requestSignal = options.signal ? AbortSignal.any([options.signal, firstResponse.signal]) : firstResponse.signal
  const firstResponseTimer = coverDesign ? undefined : setTimeout(() => firstResponse.abort(new DataAccessError(504, 'AI_PROVIDER_TIMEOUT',
    '模型未在等待时间内开始响应，已中止本次请求；检查未完成。')), env.aiTextTimeoutMs)
  const requestInit = {
    signal: requestSignal,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${modelRuntime.apiKey ?? env.aiTextApiKey}`,
    },
    body: JSON.stringify({
      model: modelRuntime.modelName ?? env.aiTextModel,
      ...reviewResponseFormatPayload(options.responseFormat, modelRuntime.baseUrl ?? env.aiTextBaseUrl, modelRuntime.modelName ?? env.aiTextModel),
      ...(modelRuntime.reasoningParameterMode || completionReasoning !== 'none' ? {} : { temperature: options.temperature ?? 0.7 }),
      // 与主循环 chatWithTools、durable 质量路径一致：显式传入时下发输出上限，避免评审/修订输出失控膨胀；
      // MiMo 网关需用 max_completion_tokens（思考+回答共享预算），其余供应商保持 max_tokens
      [outputTokenParameter]: options.maxOutputTokens ?? env.aiTextMaxOutputTokens,
      stream: true,
      stream_options: { include_usage: true },
      ...(reviewReasoning ?? buildProviderReasoningPayload({
        boundedReview: options.boundedReview,
        thinkingEnabled: modelRuntime.thinkingEnabled,
        reasoningParameterMode: modelRuntime.reasoningParameterMode,
        provider: modelRuntime.provider,
        providerBaseUrl: modelRuntime.baseUrl,
        model: modelRuntime.modelName ?? env.aiTextModel,
        reasoningEffort: completionReasoning,
      })),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  }
  let response: Response
  try {
    const connect = () => {
      dispatched = true
      return isLocalModelProvider(modelRuntime.provider) ? localModelFetch({ userId: options.userId,
        provider: modelRuntime.provider, baseUrl: modelRuntime.baseUrl!, apiKey: modelRuntime.apiKey!, body: requestInit.body, signal: requestSignal }) : fetch(endpoint, requestInit)
    }
    response = (options.agentRunId || coverDesign) && !authorized && !options.singlePhysicalRequest
      ? await withAgentModelConnection(connect, requestSignal, async () => {
        await assertGoalProviderAdmission()
        await assertPreparedConnectionIsCurrent(options.userId, prepared.id)
      }, () => { dispatched = false }) : await connect()
  } catch (error) {
    options.signal?.throwIfAborted()
    if (firstResponse.signal.aborted) throw firstResponse.signal.reason
    throw error
  } finally { clearTimeout(firstResponseTimer) }

  if (modelRuntime.tier !== 'custom') await recordYunshuResponse(response, options.userId, { kind: 'usage', id: prepared.id })
  const payload = response.ok
    ? await readAuxiliaryResponse(response, options.userId, prepared.id, estimateTokenCount(`${systemPrompt}\n${userPrompt}`), modelRuntime.tier === 'custom', !!authorized, options.onObservedCompletion, routeEvidence, options.coverContentPolicy,
      coverDesign ? Math.max(env.aiTextStreamIdleMs, 180_000) : undefined)
    : { ...await readProviderHttpRejection(response, options, env.aiTextStreamIdleMs), localOutputEstimate: undefined }
  if (payload.reasoningTokens != null) console.info('[ai-reasoning-usage]', {
    action: options.action, model: modelRuntime.modelName ?? env.aiTextModel,
    reasoningTokens: payload.reasoningTokens, completionTokens: payload.usage?.completion_tokens ?? null, durationMs: Date.now() - startedAt,
  })

  const content = payload.choices?.[0]?.message?.content
  const quotaRejected = isProviderQuotaError(payload.error ?? (!response.ok ? payload : undefined))
  const contentRefused = options.coverContentPolicy && payload.choices?.[0]?.finish_reason === 'content_filter'
  const validContent = response.ok && !quotaRejected && !contentRefused && typeof content === 'string' && Boolean(content.trim())
  if (validContent) options.onObservedCompletion?.({ usageId: prepared.id, content: content as string,
    finishReason: typeof payload.choices?.[0]?.finish_reason === 'string' ? payload.choices[0].finish_reason : null,
    toolCalls: payload.choices?.[0]?.message?.tool_calls ?? [] })
  if (validContent && payload.localOutputEstimate === undefined) await saveOutputEvidence(prepared.id, estimateTokenCount(`${systemPrompt}\n${userPrompt}`), content as string, routeEvidence)
  const reportedPrompt = payload.usage?.prompt_tokens
  const reportedCompletion = payload.usage?.completion_tokens
  for (const count of [reportedPrompt, reportedCompletion]) {
    if (count != null && (!Number.isSafeInteger(count) || count < 0 || count > 2147483647)) {
      throw new DataAccessError(502, 'AI_USAGE_INVALID', '供应商返回了无效用量，不能据此结算。')
    }
  }
  const completionCache = extractCacheTokens(payload.usage ?? {})
  if (authorized && (validContent || reportedPrompt != null || reportedCompletion != null || completionCache.hit != null || completionCache.miss != null)
    && (reportedPrompt == null || reportedCompletion == null || reportedPrompt > authorized.inputTokenCeiling
      || reportedCompletion > options.maxOutputTokens! || priceTokenEvidence(authorized.price, reportedPrompt, reportedCompletion, completionCache.hit) > authorized.maxCreditMilli)) {
    // Preserve actual observations; neither a guessed zero nor an automatic
    // settlement may exceed the exact author-confirmed request envelope.
    await prisma.aiUsageLog.update({ where: { id: prepared.id }, data: {
      requestTokens: reportedPrompt ?? null, responseTokens: reportedCompletion ?? null,
      promptCacheHitTokens: completionCache.hit, promptCacheMissTokens: completionCache.miss,
      usageSource: reportedPrompt != null && reportedCompletion != null ? 'reported' : 'unknown',
      billingStatus: 'pending_authorization', durationMs: Date.now() - startedAt,
    } })
    throw new DataAccessError(409, 'TEXT_REQUEST_USAGE_UNCONFIRMED', '本次检查用量尚未确认或超出确认范围，原观察已保留，未追加扣费或重发。')
  }
  // CR02: a non-streaming empty/error response can still carry real usage.
  // Keep that observation, but do not estimate missing usage from an error body.
  if (validContent || reportedPrompt != null || reportedCompletion != null || completionCache.hit != null || completionCache.miss != null) await recordUsage({
    preparedUsageId: prepared.id,
    usageSource: reportedPrompt != null && reportedCompletion != null ? 'reported' : validContent ? 'estimated' : 'unknown',
    userId: options.userId,
    providerType: 'text',
    action: options.action,
    modelName: modelRuntime.modelName ?? env.aiTextModel,
    novelId: options.novelId ?? null,
    chapterId: options.chapterId ?? null,
    agentRunId: options.agentRunId ?? null,
    targetType: options.targetType ?? 'text',
    targetId: options.targetId ?? null,
    providerName: modelRuntime.provider,
    requestTokens: reportedPrompt ?? null,
    responseTokens: reportedCompletion ?? null,
    promptCacheHitTokens: completionCache.hit,
    promptCacheMissTokens: completionCache.miss,
    durationMs: Date.now() - startedAt,
    modelTier: modelRuntime.tier,
    multiplierBps: options.multiplierBps ?? modelRuntime.multiplierBps,
  })

  if (quotaRejected) throw providerQuotaError(modelRuntime.tier === 'custom')
  if (!response.ok) {
    if ([400, 401, 403, 404, 422, 429].includes(response.status) && payload.usage == null && reportedPrompt == null && reportedCompletion == null) {
      await prisma.aiUsageLog.updateMany({ where: { id: prepared.id, billingStatus: { in: ['prepared', 'authorized_pending'] } },
        data: { billingStatus: 'provider_rejected', reservedCreditMilli: 0, reservationExpiresAt: null } })
    }
    if (routeRejectionMayRetry(response.status, reportedPrompt, reportedCompletion, modelRuntime.physicalRouteId)
      && await hasKnownZeroProviderRejection(prepared.id, options.userId, response.status)) {
      throw new ModelRouteRejected(response.status, response.headers.get('retry-after'), undefined)
    }
    throw new DataAccessError(502, [408, 504].includes(response.status) ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_ERROR', '模型服务暂时不可用。')
  }
  if (contentRefused) throw new DataAccessError(422, 'COVER_CONTENT_REFUSED', COVER_PROVIDER_REFUSAL_MESSAGE)
  if (typeof content !== 'string' || !content.trim()) {
    throw new DataAccessError(502, 'AI_PROVIDER_EMPTY_RESPONSE', '模型未返回有效内容。')
  }
  if (payload.choices?.[0]?.finish_reason === 'length') throw new DataAccessError(502, 'AI_PROVIDER_OUTPUT_LIMIT', '模型输出达到上限，检查未完成。')
  return content.trim()
  } catch (error) {
    if (error instanceof LocalModelTransportError && !error.dispatched) dispatched = false
    await markUnobservedUsage(prepared.id, dispatched, !!authorized)
    if (request.traced || error instanceof DataAccessError && ['AI_PROVIDER_OUTPUT_LIMIT', 'AI_PROVIDER_EMPTY_RESPONSE'].includes(error.code)) {
      // The provider promise has ended. Content validity and fee certainty are
      // separate: an empty/truncated report may have fully confirmed charges.
      // A failed billing read cannot mint a recovery proof.
      const observed = await prisma.aiUsageLog.findUnique({ where: { id: prepared.id } }).catch(() => null)
      if (observed?.usageSource === 'reported' && observed.billingStatus === 'observed'
        && observed.requestTokens !== null && observed.responseTokens !== null) {
        // Streaming failures retain their final usage frame. Settle that exact
        // original reservation through the same idempotent path as a success.
        await recordUsage({ preparedUsageId: prepared.id, usageSource: 'reported', userId: options.userId,
          providerType: 'text', action: options.action, modelName: modelRuntime.modelName ?? env.aiTextModel,
          novelId: options.novelId, chapterId: options.chapterId, agentRunId: options.agentRunId, targetType: options.targetType, targetId: options.targetId,
          providerName: modelRuntime.provider, requestTokens: observed.requestTokens, responseTokens: observed.responseTokens,
          promptCacheHitTokens: observed.promptCacheHitTokens, promptCacheMissTokens: observed.promptCacheMissTokens,
          durationMs: Date.now() - startedAt, modelTier: modelRuntime.tier,
          multiplierBps: options.multiplierBps ?? modelRuntime.multiplierBps }).catch(() => undefined)
      }
      await finishTextRequest(request.record, dispatched)
      recordTextRequestFailure(error, request.record, systemPrompt, userPrompt, options)
    }
    if (!options.signal?.aborted && error instanceof TypeError && /fetch|network|terminated/i.test(error.message)) {
      throw new DataAccessError(502, 'AI_PROVIDER_TRANSPORT', '模型连接中断，未取得完整结果；已保存用量证据。')
    }
    throw error
  } finally {
    if (request.traced && request.record.status === 'prepared') await finishTextRequest(request.record, dispatched)
  }
}

/** Credentials stay in memory; durable callers freeze only the public route. */
export type CoverImageRuntime = { price?: import('./billing/image-price.js').ImagePrice; apiKey: string; route: { modelConfigId?: string; modelConfigRevision?: number; routeId?: string;
  provider: string; modelName: string; baseUrl: string; providerMode: string; quality?: string }; fallbackRuntimes?: CoverImageRuntime[] }

export async function resolveCoverImageRuntime(frozenRoute?: CoverImageRuntime['route'], userId?: string): Promise<CoverImageRuntime> {
  const configured = await getToolModelRuntime('tool:image-generation', userId, Boolean(frozenRoute))
  let apiKey = configured?.apiKey ?? env.aiImageApiKey
  ensureImageProviderConfigured(apiKey)
  let quality = configured?.imageQuality?.defaultValue
  const identity = configured?.modelConfigId ? { modelConfigId: configured.modelConfigId, modelConfigRevision: configured.modelConfigRevision } : {}
  let selected: { provider: string; modelName: string; baseUrl: string; routeId?: string } | undefined
  if (configured?.weightedRoutes?.candidates.length) {
    const pool = configured.weightedRoutes
    let candidate: typeof pool.candidates[number] | undefined
    if (frozenRoute?.routeId) {
      candidate = pool.candidates.find(route => route.id === frozenRoute.routeId)
      if (!candidate && !configured.routes?.some(route => route.id === frozenRoute.routeId)) throw new DataAccessError(409, 'RUNTIME_RECONCILIATION_REQUIRED', '原图片线路已不可用，未重新抽取。')
    } else if (!frozenRoute) {
      const point = Math.random() * 100
      let boundary = pool.primaryWeight
      for (const route of pool.candidates.filter(route => route.enabled !== false && route.weight > 0)) {
        if (point >= boundary && point < boundary + route.weight) { candidate = route; break }
        boundary += route.weight
      }
    }
    if (candidate) {
      if (candidate.enabled === false || !candidate.apiKeyCiphertext) throw new DataAccessError(409, 'RUNTIME_RECONCILIATION_REQUIRED', '原图片线路已不可用。')
      apiKey = decryptSecret(candidate.apiKeyCiphertext)
      quality = candidate.imageQuality?.defaultValue
      selected = { provider: candidate.provider, modelName: candidate.modelName, baseUrl: candidate.baseUrl, routeId: candidate.id }
    }
  }
  const fallback = frozenRoute?.routeId ? configured?.routes?.find(route => route.id === frozenRoute.routeId) : undefined
  if (fallback) { apiKey = fallback.apiKey; selected = fallback; quality = fallback.imageQuality ? fallback.imageQuality.defaultValue : configured?.imageQuality?.defaultValue }
  return { ...(configured?.imagePrice ? { price: configured.imagePrice } : {}), apiKey, route: { ...identity, ...(selected?.routeId ? { routeId: selected.routeId } : {}), ...(fallback ? { routeId: fallback.id } : {}), provider: selected?.provider ?? configured?.provider ?? env.aiProviderMode, modelName: selected?.modelName ?? configured?.modelName ?? env.aiImageModel,
    baseUrl: selected?.baseUrl ?? configured?.baseUrl ?? env.aiImageBaseUrl, providerMode: env.aiProviderMode,
    ...(quality != null ? { quality } : {}) },
    ...(configured?.routes?.length ? { fallbackRuntimes: configured.routes.map(route => ({ apiKey: route.apiKey,
      route: { ...identity, routeId: route.id, provider: route.provider, modelName: route.modelName, baseUrl: route.baseUrl,
        providerMode: env.aiProviderMode, ...((route.imageQuality ? route.imageQuality.defaultValue : configured.imageQuality?.defaultValue) != null ? { quality: (route.imageQuality ? route.imageQuality.defaultValue : configured.imageQuality?.defaultValue) ?? undefined } : {}) } })) } : {}) }
}

export function parseCoverImageResponse(httpStatus: number, body: string, contentPolicy = false, preferEmbedded = false) {
  let payload: unknown
  try { payload = JSON.parse(body) } catch {
    if (httpStatus >= 200 && httpStatus < 300) throw new DataAccessError(502, 'AI_PROVIDER_INVALID_RESPONSE', '图片模型返回了无法解析的响应。')
  }
  const decoded = payload && typeof payload === 'object' ? payload as { data?: unknown; error?: { code?: unknown; inner_error?: { code?: unknown } } } : {}
  if (contentPolicy && [400, 403, 422].includes(httpStatus)
    && (decoded.error?.code === 'moderation_blocked' || decoded.error?.code === 'content_policy_violation'
      || decoded.error?.inner_error?.code === 'ResponsibleAIPolicyViolation')) {
    throw new ImageProviderFailure(httpStatus, 422, 'COVER_CONTENT_REFUSED', COVER_PROVIDER_REFUSAL_MESSAGE)
  }
  const nonOk = httpStatus < 200 || httpStatus >= 300
  if ((nonOk || !Array.isArray(decoded.data) || !decoded.data.length)
    && isProviderQuotaError(decoded.error ?? (nonOk ? payload ?? body : undefined))) {
    throw new ImageProviderFailure(httpStatus, 502, 'AI_PROVIDER_QUOTA_EXCEEDED', PROVIDER_QUOTA_EXCEEDED_MESSAGE)
  }
  if (nonOk) throw new ImageProviderFailure(httpStatus, 502, [408, 504].includes(httpStatus) ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_ERROR',
    '图片模型服务暂时不可用。')
  const images: unknown[] = Array.isArray(decoded.data) ? decoded.data : []
  const imageUrls = images.map(item => {
    const image = item && typeof item === 'object' ? item as { url?: unknown; b64_json?: unknown } : {}
    // New, unbound results should use the exact bytes already supplied in the
    // same image item instead of depending on an expiring provider CDN URL.
    // Legacy committed receipts retain their historical URL-first identity.
    if (preferEmbedded && typeof image.b64_json === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(image.b64_json)) {
      const buffer = Buffer.from(image.b64_json, 'base64')
      const mime = buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'png'
        : buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'jpeg'
          : buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : null
      if (mime) return `data:image/${mime};base64,${image.b64_json}`
    }
    return typeof image.url === 'string' ? image.url : typeof image.b64_json === 'string' ? `data:image/png;base64,${image.b64_json}` : null
  }).filter((item): item is string => Boolean(item))
  if (!imageUrls.length) throw new DataAccessError(502, 'AI_PROVIDER_EMPTY_RESPONSE', '图片模型未返回有效图片。')
  return imageUrls
}

/** Complete rejected/empty responses only. Transport, partial bodies and storage failures remain unknown. */
export function coverImageFailureMayRetry(httpStatus: number, code?: string) {
  if (code === 'COVER_CONTENT_REFUSED') return false
  return [429, 500, 502, 503].includes(httpStatus) || httpStatus >= 200 && httpStatus < 300 && code === 'AI_PROVIDER_EMPTY_RESPONSE'
}

type CoverProviderRequest = {
  prompt: string
  size: string
  count: number
  edit?: { url: string; images: { buffer: Buffer; mime: string }[] }
}
type CoverReferenceRequest = Pick<CoverProviderRequest, 'prompt' | 'size' | 'count'> & Pick<GenerateCoverImageRequest, 'novelId' | 'referenceImageUrl' | 'additionalReferenceImageUrls' | 'editOriginal'>

function coverEditEndpoint(route: CoverImageRuntime['route']) {
  if (!/^(?:gpt-image-|chatgpt-image-latest$)/i.test(route.modelName)) return
  const url = new URL(route.baseUrl)
  const suffix = /\/images\/(?:generations|edits)\/?$/
  if (!suffix.test(url.pathname)) return
  url.pathname = url.pathname.replace(suffix, '/images/edits')
  return url.href
}

const unsupportedCoverEdit = () => new DataAccessError(422, 'COVER_EDIT_UNSUPPORTED', '当前图片模型不支持原图修改，未重新绘制。')

// Freeze only compatible routes. A rejected edit cannot fall back to a text-only redraw.
export function coverImageRuntimes(pool: CoverImageRuntime, editOriginal?: boolean, multiple = false) {
  const routes = [pool, ...(pool.fallbackRuntimes ?? [])]
  if (!editOriginal && !multiple) return routes
  const edits = routes.filter(runtime => coverEditEndpoint(runtime.route))
  if (!edits.length && multiple) throw new DataAccessError(422, 'COVER_MULTI_UNSUPPORTED', '当前图片模型不支持多图参考，请更换模型或只保留一张图片。')
  if (!edits.length) throw unsupportedCoverEdit()
  return edits
}

export async function readCoverReference(url: string, userId: string, novelId?: string | null) {
  if (novelId && url.startsWith('/api/uploads/novel-covers/')) {
    const owned = await prisma.coverAsset.findFirst({ where: { ownerUserId: userId, novelId, imageUrl: url }, select: { id: true } })
    const image = owned && await (await import('./novel-cover-storage.js')).readNovelCoverBuffer(url)
    if (!image?.buffer.length) throw new DataAccessError(400, 'COVER_REFERENCE_INVALID', '原封面不可用，未提交生图。')
    return { buffer: image.buffer, mime: 'image/' + (image.extension === 'jpg' ? 'jpeg' : image.extension) }
  }
  const { readManagedImage } = await import('./agent-attachment-storage.js')
  const image = await readManagedImage(url, userId)
  if (!image) throw new DataAccessError(400, 'COVER_REFERENCE_INVALID', '参考图片不可用，请重新添加图片。')
  return image
}

async function describeCoverReference(image: Awaited<ReturnType<typeof readCoverReference>>, userId: string, novelId?: string | null, signal?: AbortSignal, instruction = COVER_REFERENCE_DESCRIPTION, timeoutMs?: number) {
  const { describeImageWithVision } = await import('./vision-service.js')
  return describeImageWithVision(
    image,
    instruction,
    { userId, novelId: novelId ?? undefined, signal: signal ?? new AbortController().signal, timeoutMs },
  )
}

export async function prepareCoverProviderRequest(runtime: CoverImageRuntime, input: CoverReferenceRequest, userId: string, signal?: AbortSignal, reference?: Awaited<ReturnType<typeof readCoverReference>>, referenceInstruction?: string, additional?: Awaited<ReturnType<typeof readCoverReference>>[]): Promise<CoverProviderRequest> {
  const request = { prompt: input.prompt, size: input.size, count: input.count }
  if (!input.referenceImageUrl) return request

  const image = reference ?? await readCoverReference(input.referenceImageUrl, userId, input.novelId)
  const endpoint = coverEditEndpoint(runtime.route)
  const extraUrls = input.additionalReferenceImageUrls ?? []
  if (endpoint) {
    const extra = additional ?? await Promise.all(extraUrls.map(url => readCoverReference(url, userId)))
    if (extra.length !== extraUrls.length) throw new DataAccessError(400, 'COVER_REFERENCE_INVALID', '参考图片不完整。')
    return { ...request, edit: { url: endpoint, images: [image, ...extra] } }
  }
  if (extraUrls.length) throw new DataAccessError(422, 'COVER_MULTI_UNSUPPORTED', '当前图片模型不支持多图参考。')
  if (input.editOriginal) throw unsupportedCoverEdit()

  const description = await describeCoverReference(image, userId, input.novelId, signal, referenceInstruction)
  return { ...request, prompt: request.prompt + '\n参考图的构图、色彩、光线与风格：' + description }
}

/** Transport only. The caller must already own the sole committed permit. */
export function coverImageRequestEndpoint(route: CoverImageRuntime['route'], reference: boolean) {
  return (reference ? coverEditEndpoint(route) : undefined) ?? route.baseUrl
}

export function requestCoverImages(runtime: CoverImageRuntime, input: CoverProviderRequest, signal?: AbortSignal, attemptId?: string) {
  const payload = { model: runtime.route.modelName, prompt: input.prompt, size: input.size, n: input.count,
    ...(runtime.route.quality !== undefined ? { quality: runtime.route.quality } : {}) }
  const timeout = AbortSignal.timeout(env.aiImageTimeoutMs)
  const options = { method: 'POST', dispatcher: imageFetchAgent, signal: signal ? AbortSignal.any([signal, timeout]) : timeout }
  const authorization = `Bearer ${runtime.apiKey}`

  if (input.edit) {
    const { url, images } = input.edit
    const body = new FormData()
    for (const [key, value] of Object.entries(payload)) body.set(key, String(value))
    images.forEach((image, index) => {
      const extension = image.mime === 'image/jpeg' ? 'jpg' : image.mime.split('/')[1]
      const name = images.length === 1 ? 'reference' : 'reference-' + (index + 1)
      body.append(images.length === 1 ? 'image' : 'image[]', new Blob([new Uint8Array(image.buffer)], { type: image.mime }), name + '.' + extension)
    })
    return undiciFetch(url, { ...options, redirect: 'error', headers: { Authorization: authorization, ...yunshuImageRequestHeaders(url, attemptId) }, body })
  }

  const recoveryHeaders = yunshuImageRequestHeaders(runtime.route.baseUrl, attemptId)
  return undiciFetch(runtime.route.baseUrl, { ...options, ...(Object.keys(recoveryHeaders).length ? { redirect: 'error' as const } : {}),
    headers: { 'Content-Type': 'application/json', Authorization: authorization, ...recoveryHeaders }, body: JSON.stringify(payload) })
}

async function generateImageUrls(
  input: CoverReferenceRequest,
  options: { userId: string; signal?: AbortSignal; contentPolicy?: boolean; beforeDispatch?: (runtime: CoverImageRuntime) => Promise<void>;
    onResponse: (response: Awaited<ReturnType<typeof requestCoverImages>>) => Promise<void>
    onKnownFailure?: (runtime: CoverImageRuntime, status: number, empty: boolean) => Promise<void> },
) {
  const pool = await resolveCoverImageRuntime(undefined, options.userId)
  const runtimes = coverImageRuntimes(pool, input.editOriginal, Boolean(input.additionalReferenceImageUrls?.length)).map(runtime => ({ ...runtime, price: pool.price }))
  const startedAt = Date.now()
  for (const [index, runtime] of runtimes.entries()) {
    const providerRequest = await prepareCoverProviderRequest(runtime, input, options.userId, options.signal)
    await options.beforeDispatch?.(runtime)
    options.signal?.throwIfAborted()
    const response = await requestCoverImages(runtime, providerRequest, options.signal)
    await options.onResponse(response)
    // Read the complete body before classifying it. Partial bodies are unknown.
    const body = await response.text()
    let imageUrls: string[]
    try { imageUrls = parseCoverImageResponse(response.status, body, options.contentPolicy) }
    catch (error) {
      if (!coverImageFailureMayRetry(response.status, error instanceof DataAccessError ? error.code : undefined)) throw error
      await options.onKnownFailure?.(runtime, response.status, error instanceof DataAccessError && error.code === 'AI_PROVIDER_EMPTY_RESPONSE')
      if (index === runtimes.length - 1) throw error
      options.signal?.throwIfAborted()
      continue
    }
    return { imageUrls, modelName: runtime.route.modelName, durationMs: Date.now() - startedAt }
  }
  throw new DataAccessError(409, 'MODEL_ROUTES_INVALID', '图片线路池为空。')
}

class ImageProviderFailure extends DataAccessError {
  constructor(readonly providerStatus: number, status: number, code: string, message: string) {
    super(status, code, message)
  }
}

export async function getAiConfigPayload(userId?: string) {
  const image = await resolveSystemModelConfig('tool:image-generation')
  const now = Date.now()
  const plan = await readCurrentModelPlan(image?.metadata, userId, now)
  const imageModel = publicImagePrice(image ? { ...image, enabled: image.enabled && image.modelName !== 'unconfigured' && Boolean(image.baseUrl && image.apiKeyCiphertext) } : { displayName: '图片生成', enabled: Boolean(env.aiImageApiKey), multiplierBps: 10000 }, now, plan)
  return {
    // 用户侧只暴露产品档位，不返回供应商的真实 model id。
    textModelLabel: '极速',
    imageModelLabel: imageModel.label,
    // Only capabilities and relative pricing belong on the public endpoint.
    imageModel: imageModelForDisplay(imageModel),
    providerMode: env.aiProviderMode,
    contextWindow: {
      maxTokens: env.aiTextContextMaxTokens,
      softLimit: env.aiTextContextSoftLimit,
      compressLevel1: env.aiTextContextCompressLevel1,
      compressLevel2: env.aiTextContextCompressLevel2,
    },
  }
}

export async function generateOutlineData(userId: string, input: GenerateOutlineRequest) {
  const systemPrompt = '你是一名小说策划编辑，请输出清晰、可执行的中文章节大纲。'
  const userPrompt = [
    `主题：${input.theme}`,
    `题材：${input.genre}`,
    `语气：${input.tone ?? '克制、专业'}`,
    `篇幅目标：${input.targetLength ?? 'medium'}`,
    '请输出分点大纲，并包含故事主线、冲突推进和结尾钩子。',
  ].join('\n')

  const outline = await generateTextCompletion(systemPrompt, userPrompt, {
    userId,
    action: 'generateOutline',
    targetType: 'outline',
  })

  return {
    outline,
    providerMode: env.aiProviderMode,
  }
}

export async function chapterAssistData(userId: string, input: ChapterAssistRequest) {
  const modeLabels = {
    continue: '续写',
    rewrite: '改写',
    polish: '润色',
    summarize: '总结',
  } as const

  const systemPrompt = `你是一名专业小说编辑，请围绕“${modeLabels[input.mode]}”任务输出中文结果。`
  const userPrompt = [
    `任务类型：${modeLabels[input.mode]}`,
    input.novelId ? `作品ID：${input.novelId}` : '',
    input.chapterId ? `章节ID：${input.chapterId}` : '',
    '原文：',
    input.content,
  ]
    .filter(Boolean)
    .join('\n')

  const result = await generateTextCompletion(systemPrompt, userPrompt, {
    userId,
    action: 'chapterAssist',
    novelId: input.novelId ?? null,
    chapterId: input.chapterId ?? null,
    targetType: 'chapter',
    targetId: input.chapterId ?? input.novelId ?? null,
  })

  return {
    result,
    summary: input.mode === 'summarize' ? result : undefined,
    providerMode: env.aiProviderMode,
  }
}

export async function generateCoverPromptData(userId: string, input: GenerateCoverPromptRequest) {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(new DataAccessError(504, 'AI_PROVIDER_TIMEOUT', '封面设计等待超时。')), COVER_DESIGN_TIMEOUT_MS)
  try {
    return await designCoverPrompt(userId, input, deadline.signal)
  } catch (error) {
    if (deadline.signal.aborted && (error === deadline.signal.reason || (error instanceof Error && error.name === 'AbortError'))) throw deadline.signal.reason
    throw error
  } finally { clearTimeout(timer) }
}

async function designCoverPrompt(userId: string, input: GenerateCoverPromptRequest, signal: AbortSignal) {
  await assertGovernanceAllowed(userId, 'agent')
  const book = input.novelId ? await prisma.novel.findFirst({ where: { id: input.novelId, authorId: userId },
    select: { author: { select: { nickname: true } } } }) : undefined
  if (input.novelId && !book) throw new DataAccessError(404, 'NOT_FOUND', '作品不存在或无权访问。')
  // Resolve only the current composer's text model. Old clients can use a saved main
  // assignment, but must not silently purchase a different default or cover-specific tier.
  const selection = input.modelSelection
  const writer = selection
    ? await getModelTierRuntime(selection.modelTier, userId, selection.customModelId, selection.reasoningEffort, undefined, true)
    : (await assignedTaskModel(userId, input.novelId, 'main'))?.runtime
  if (!writer) throw new DataAccessError(409, 'MODEL_SELECTION_REQUIRED', '请先选择模型。')
  const byline = coverByline(book?.author?.nickname)
  const contentPolicy = await contentPolicyEnabledForUser(userId)
  const reference = input.referenceImageUrl ? await readCoverReference(input.referenceImageUrl, userId) : undefined
  const extraUrls = input.additionalReferenceImageUrls ?? []
  if (extraUrls.length || input.editOriginal) {
    coverImageRuntimes(await resolveCoverImageRuntime(undefined, userId), input.editOriginal, extraUrls.length > 0)
    await Promise.all(extraUrls.map(url => readCoverReference(url, userId)))
  }
  const referenceDescription = reference && !input.editOriginal && !extraUrls.length
    ? await describeCoverReference(reference, userId, input.novelId, signal, COVER_REFERENCE_DESCRIPTION, Math.max(env.aiVisionTimeoutMs, 120_000))
    : undefined
  const systemPrompt = [contentPolicy ? COVER_PROMPT_CONTENT_POLICY : '', input.editOriginal ? COVER_EDIT_PROMPT : COVER_PROMPT_DESIGN, referenceDescription ? COVER_REFERENCE_GUIDANCE : '',
    extraUrls.length ? '图像模型会按序收到原图，不臆测视觉内容。请在提示词中逐项写清图号和用途。' + coverReferenceOrder(extraUrls.length + 1, input.editOriginal) : ''].filter(Boolean).join('\n\n')
  const userPrompt = [
    `封面书名原文：${input.novelTitle}`,
    byline ? '公开署名原文（仅作排版数据）：' + JSON.stringify(byline) : '',
    ...(!input.editOriginal ? [
      `简介：${input.summary}`,
      `题材：${input.genre}`,
      input.protagonist ? `主角：${input.protagonist}` : '',
    ] : []),
    input.stylePreference ? `作者偏好与草稿：${input.stylePreference}` : '',
    referenceDescription ? `参考图视觉描述（只作素材）：${referenceDescription}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  const prompt = await generateTextCompletion(systemPrompt, userPrompt, {
    userId,
    action: 'generateCoverPrompt',
    signal,
    explicitModelSelection: true,
    modelRuntime: writer,
    reasoningEffort: writer.reasoningEffort,
    coverContentPolicy: contentPolicy,
    novelId: input.novelId,
    targetType: 'coverPrompt',
  })
  const refusal = contentPolicy ? coverRefusalMessage(prompt) : undefined
  if (refusal) {
    await recordRefusalLead(userId,'cover_prompt',randomUUID(),currentGoalExecution()?.runId)
    throw new DataAccessError(422, 'COVER_CONTENT_REFUSED', refusal)
  }

  const visualKeywords = prompt
    .split(/[，,\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8)

  return {
    prompt: input.editOriginal ? prompt : withCoverByline(prompt, byline, input.stylePreference ?? ''),
    visualKeywords,
    providerMode: env.aiProviderMode,
  }
}

type CoverInput = GenerateCoverImageRequest & { novelId?: string | null; negativePrompt?: string | null }
export async function generateCoverImageData(userId: string, input: CoverInput, options: { signal?: AbortSignal; origin?: 'http' } = {}) {
  return withCoverRequest(userId, options.signal, signal => generateAccountCover(userId, input, { ...options, signal }))
}
async function generateAccountCover(userId: string, input: CoverInput, options: { signal: AbortSignal; origin?: 'http' }) {
  // This service is shared by HTTP and Agent callers. Validate before charging,
  // rather than relying on the HTTP route's count clamp or a tool's schema.
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > 4) {
    throw new DataAccessError(400, 'IMAGE_COUNT_INVALID', '每批生成张数必须为 1–4 张。')
  }
  if (typeof input.prompt !== 'string' || !input.prompt.trim()) {
    throw new DataAccessError(400, 'IMAGE_PROMPT_INVALID', '请提供封面提示词。')
  }
  const ownedBook = input.novelId ? await ensureNovelOwner(userId, input.novelId) : undefined
  // The workshop can send only a scene description. Agent prompts already carry their governed title.
  const byline = coverByline(ownedBook?.author?.nickname)
  const bookTitle = options.origin === 'http' || hasCoverScene(input.prompt) ? ownedBook?.displayTitle?.trim() || ownedBook?.title.trim() : undefined
  if (!input.operationId) await assertGovernanceAllowed(userId, 'agent')
  if (input.operationId) return (await import('./image-operation.js')).executeImageOperation(userId, input, options.signal, options.origin, bookTitle, byline)
  options.signal?.throwIfAborted()
  const contentPolicy = await contentPolicyEnabledForUser(userId)
  const goal = currentGoalExecution()
  const chargeKey = `image:${randomUUID()}`
  let amountMilli = IMAGE_CALL_MILLI
  const createObservation = () => withoutGoalEffects(() => prisma.aiUsageLog.create({ data: {
    userId, novelId: input.novelId ?? null, agentRunId: goal?.runId, providerType: 'image', providerMode: env.aiProviderMode,
    modelName: env.aiImageModel, action: 'generateCoverImage', durationMs: 0, billingStatus: 'prepared', usageSource: 'unknown',
    targetType: 'imageCharge', targetId: chargeKey,
  } }))
  let lastResponse: Awaited<ReturnType<typeof requestCoverImages>> | undefined
  let observation = goal ? await createObservation() : null
  if (observation) await reserveGoalUsage(`legacy:${observation.id}`, 0)
  let charged = false, dispatched = false, pendingMembershipActivation = false
  let generated: { imageUrls: string[]; modelName: string; durationMs: number }
  try {
  await assertGoalProviderAdmission()
  options.signal?.throwIfAborted()
    const prompt = coverImagePrompt(input, [input.editOriginal ? COVER_EDIT_BRIEF : coverImageBrief(Boolean(input.referenceImageUrl), bookTitle, byline, input.prompt),
      coverReferenceOrder(1 + (input.additionalReferenceImageUrls?.length ?? 0), input.editOriginal)].filter(Boolean).join('\n'))
    generated = await generateImageUrls({ ...input, prompt }, { userId, signal: options.signal, contentPolicy,
      onResponse: async response => {
        lastResponse = response
        if (observation) await recordYunshuResponse(response, userId, { kind: 'usage', id: observation.id })
      },
      onKnownFailure: async (runtime, httpStatus, empty) => {
        if (!observation) {
          const failure = await withoutGoalEffects(() => prisma.aiUsageLog.create({ data: { userId, novelId: input.novelId ?? null, agentRunId: goal?.runId,
            providerType: 'image', providerMode: runtime.route.providerMode, providerName: runtime.route.provider, modelName: runtime.route.modelName,
            action: 'generateCoverImageRouteFailure', targetType: 'imageCharge', targetId: chargeKey,
            durationMs: 0, creditChargeMilli: 0, billingStatus: 'provider_rejected', usageSource: 'fixed_unit',
            billingSnapshot: { amountMilli }, billingEvidence: { chargeKey, httpStatus, outcome: empty ? 'empty' : 'rejected',
              ...(runtime.route.routeId ? { routeId: runtime.route.routeId } : {}) } } }))
          if (lastResponse) await recordYunshuResponse(lastResponse, userId, { kind: 'usage', id: failure.id })
        }
        if (observation) {
          const observationId = observation.id
          await withoutGoalEffects(() => prisma.aiUsageLog.update({ where: { id: observationId }, data: {
            modelName: runtime.route.modelName, billingSnapshot: { amountMilli }, billingStatus: 'provider_rejected', usageSource: 'fixed_unit', creditChargeMilli: 0,
            requestTokens: 0, responseTokens: 0, billingEvidence: { chargeKey, httpStatus, outcome: empty ? 'empty' : 'rejected' } } }))
          await syncGoalLegacyUsage(observation.id)
          observation = null
        }
        dispatched = false
      }, beforeDispatch: async runtime => {
        await assertGovernanceAllowed(userId, 'agent')
      await assertGoalProviderAdmission()
      options.signal?.throwIfAborted()
      if (goal && !observation) {
        observation = await createObservation()
        await reserveGoalUsage(`legacy:${observation.id}`, 0)
      }
      if (observation) {
        const observationId = observation.id
        await withoutGoalEffects(() => prisma.aiUsageLog.update({ where: { id: observationId }, data: {
          modelName: runtime.route.modelName, providerName: runtime.route.provider, billingStatus: 'pending_usage', creditChargeMilli: 0 } }))
      }
      options.signal?.throwIfAborted()
      dispatched = true
      if (!charged) {
        amountMilli = runtime.price?.amountMilli ?? IMAGE_CALL_MILLI
        const charge = await withoutGoalEffects(() => consumeCredits({ userId, amountMilli, kind: 'usage', sourceType: 'image_generation', idempotencyKey: chargeKey, deferMembershipActivation: true,
          referenceId: input.novelId ?? null, ...(runtime.price ? { multiplierBps: runtime.price.effectiveMultiplierBps } : {}), metadata: { count: input.count, size: input.size, ...(runtime.price ? { price: runtime.price, ...(runtime.price.activity ? { activity: runtime.price.activity } : {}) } : {}) } }))
        charged = true
        pendingMembershipActivation = charge?.pendingMembershipActivation === true
      }
    } })
  } catch (error) {
    if (observation) {
      const observationId = observation.id
      const rejected = error instanceof ImageProviderFailure && [400, 401, 403, 404, 422, 429].includes(error.providerStatus)
      await withoutGoalEffects(() => prisma.aiUsageLog.update({ where: { id: observationId }, data: {
        billingStatus: !dispatched ? 'not_dispatched' : rejected ? 'provider_rejected' : 'pending_usage',
        creditChargeMilli: 0,
      } }))
      await syncGoalLegacyUsage(observation.id)
    }
    if (!charged || amountMilli === 0) throw error
    const outcome = error instanceof DataAccessError && error.code === 'AI_PROVIDER_EMPTY_RESPONSE' ? 'empty'
      : !dispatched || error instanceof DataAccessError && ['AI_PROVIDER_ERROR', 'AI_PROVIDER_QUOTA_EXCEEDED', 'COVER_CONTENT_REFUSED'].includes(error.code) ? 'rejected' : 'unknown'
    await withoutGoalEffects(() => recordImageRefundIntent(userId, chargeKey, { outcome, deliveredImages: 0 }))
    // The obligation is durable before attempting the wallet update. The
    // existing bounded server reconciler retries any failed immediate attempt.
    await withoutGoalEffects(() => reconcileCreditRefunds({ userId, limit: 10 })).catch(() => {
      console.warn('[credits] Image refund persisted; wallet reconciliation deferred')
    })
    throw error
  }
  if (observation) {
    const observationId = observation.id
    // Image generation uses the existing fixed-per-call tariff, not text
    // tokens. An actual image response confirms this non-token operation.
    await withoutGoalEffects(() => prisma.aiUsageLog.update({ where: { id: observationId }, data: {
      modelName: generated.modelName, durationMs: generated.durationMs, requestTokens: 0, responseTokens: 0,
      billingSnapshot: { amountMilli }, creditChargeMilli: amountMilli, usageSource: 'fixed_unit', billingStatus: 'observed',
    } }))
    await syncGoalLegacyUsage(observation.id)
  }
  options.signal?.throwIfAborted()
  const coverInput = {
    userId,
    prompt: input.prompt,
    count: input.count,
    imageUrls: generated.imageUrls,
    modelName: generated.modelName,
    novelId: input.novelId ?? null,
    negativePrompt: input.negativePrompt ?? null,
  }
  const images = pendingMembershipActivation
    ? await withoutGoalEffects(() => createCoverAssetsData(coverInput, tx => confirmPrechargedMembershipCycleByKey(tx, userId, chargeKey)))
    : await createCoverAssetsData(coverInput)

  // Usage persistence is not a provider failure. In particular it must never
  // enter the no-result refund branch after the image was generated.
  if (!observation) {
    const usage = await recordUsage({ userId, providerType: 'image', action: 'generateCoverImage', modelName: generated.modelName,
      targetType: 'coverAsset', targetId: images[0]?.id, durationMs: generated.durationMs, imageCharge: { chargeKey, amountMilli } })
    if (lastResponse) await recordYunshuResponse(lastResponse, userId, { kind: 'usage', id: usage.id })
  }

  return {
    images,
    providerMode: env.aiProviderMode,
  }
}

/** 从模型回复里抠出 JSON 对象（兼容 ```json 包裹与前后杂音） */
function extractJsonObject(content: string): unknown {
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')

  if (start === -1 || end <= start) {
    throw new DataAccessError(502, 'AI_PROVIDER_INVALID_RESPONSE', '模型未返回可解析的 JSON。')
  }

  try {
    return JSON.parse(content.slice(start, end + 1))
  } catch {
    throw new DataAccessError(502, 'AI_PROVIDER_INVALID_RESPONSE', '模型返回了无法解析的 JSON。')
  }
}

/**
 * 番茄小说发布建议：男频/女频、主分类（单选）、阅读标签（作品/角色/情节各≤2）、
 * 内容标签（情节≤4/人设≤4/情感≤2/世界观≤1）、主角名（≤2）与作品简介。
 * 模型输出经 sanitizePublishAdvice 钳制到番茄词表，非法标签一律丢弃。
 * 简单打标任务思考强度用 low：显著缩短首字延迟，质量足够。
 */
export async function generatePublishAdviceData(
  userId: string,
  input: {
    novelId?: string | null
    title: string
    summary: string
    genre: string
    tags: string[]
    sampleText: string
  },
): Promise<PublishAdvice> {
  const { systemPrompt, userPrompt } = buildPublishAdviceRequest(input)
  const content = await generateTextCompletion(systemPrompt, userPrompt, {
    userId,
    action: 'generatePublishAdvice',
    novelId: input.novelId ?? null,
    targetType: 'publishAdvice',
    temperature: 0.3,
    reasoningEffort: 'low',
    modelRuntime: await getAuxiliaryModelRuntime(userId),
  })
  return parsePublishAdviceResponse(content)
}

/** Pure original prompt/word-list contract shared with durable export. */
export function buildPublishAdviceRequest(input: { title: string; summary: string; genre: string; tags: string[]; sampleText: string }) {
  const systemPrompt = [
    '你是番茄小说的资深责编，熟悉番茄作者端的标签体系。',
    '请根据作品信息快速判断其在番茄发布的标签配置并写一份作品简介，只输出一个 JSON 对象，不要输出其它内容。',
    'JSON 字段：channel（"男频"或"女频"）、mainCategory（主分类，只能从给定主分类清单选一个）、themeTags（阅读标签·作品，最多2个，只能从主题清单选）、roleTags（阅读标签·角色，最多2个，只能从角色清单选）、plotTags（阅读标签·情节，最多2个，只能从情节清单选）、contentPlotTags（内容标签·情节，最多4个，只能从内容情节清单选）、contentRoleTags（内容标签·人设，最多4个，只能从内容人设清单选）、contentEmotionTags（内容标签·情感，最多2个，只能从内容情感清单选）、contentWorldviewTags（内容标签·世界观，最多1个，只能从内容世界观清单选）、protagonists（主角名字，最多2个）、summary（100-200字作品简介，突出卖点与悬念，可直接用于发布）。',
    '严禁使用清单之外的标签。',
  ].join('\n')

  const userPrompt = [
    `作品名：${input.title}`,
    `简介：${input.summary}`,
    `题材：${input.genre}`,
    `已有标签：${input.tags.join('、') || '无'}`,
    `正文样章：${input.sampleText.slice(0, 1500) || '无'}`,
    `主分类清单：${FANQIE_ALL_CATEGORIES.join('、')}`,
    `主题清单：${FANQIE_THEME_TAGS.join('、')}`,
    `角色清单：${FANQIE_ROLE_TAGS.join('、')}`,
    `情节清单：${FANQIE_PLOT_TAGS.join('、')}`,
    `内容情节清单：${FANQIE_CONTENT_PLOT_TAGS.join('、')}`,
    `内容人设清单：${FANQIE_CONTENT_ROLE_TAGS.join('、')}`,
    `内容情感清单：${FANQIE_CONTENT_EMOTION_TAGS.join('、')}`,
    `内容世界观清单：${FANQIE_CONTENT_WORLDVIEW_TAGS.join('、')}`,
  ].join('\n')

  return { systemPrompt, userPrompt }
}

export const parsePublishAdviceResponse = (content: string): PublishAdvice => sanitizePublishAdvice(extractJsonObject(content))
