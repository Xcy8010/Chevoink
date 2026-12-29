import { pendingBatch } from './write-batch-progress.js'
import { confirmedAuxiliaryRejection } from './model-route-rejection-evidence.js'
import { agentWork, recoveryCap, taskOutputLimit, taskTurnBudget } from './task-output-policy.js'
import { focusedDetailPlan } from './task-guidance.js'
import { localDetailPlan, localPlanProgress } from './local-plan-progress.js'
import type { DeviceToolWindow } from '../../../shared/contracts/agent-device-tool-window.js'
import { readSessionFileReferences, renderSessionFileReferences } from './session-attachment-inventory.js'
import { applyDeviceModelToolWindow, deviceToolWork, draftDeliveryTarget, readRequestedDeviceTools } from './runtime-device-tool-window.js'
import type { DeviceChapterResult } from '../../../shared/contracts/agent-device-chapter.js'
import type { DeviceEffectIntent } from '../../../shared/contracts/agent-device-effect.js'
import { selectWeightedModelRuntime, resolveWeightedModelRuntime } from '../model-weighted-routing.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'
import { pauseExplanation } from '../../../shared/agent-interruption.js'
import { contextUsageSchema } from '../../../shared/contracts/context-compaction-contracts.js'
import { currentNativeToolViews, readFrozenModelToolViews, readPreparedModelRequest } from './runtime-tool-view.js'
import { resolveResponsesEndpoint } from '../ai-responses-route.js'
import { readEffectiveNativeTooling } from './native-tool-policy.js'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { creditModelTierSchema } from '../../../shared/contracts/credits.js'
import { env } from '../../config/env.js'
import { chatWithTools, type ChatMessage } from '../ai-service.js'
import { openChapterPreview } from './runtime-chapter-preview.js'
import { durableMessageId } from './runtime-frame-events.js'
import { reportProjection } from './report-continuation.js'
import { draftContext } from './replacement-draft.js'
import { actionReminderStage, actionTactics, todoCorrection, requiresToolReasoning, argumentRepairTools, correctingToolInput, cutoffRecoveryStage, cutoffRecoveryTactics, nativeCallStage, nativeCallTactics, emptyOutputCutoff, lastTurnSavedDraft, nativeRepairTools, pendingDraftRepair, recoveringEmptyTurn, truncatedPlanRepair, withArgumentRepair, withCutoffRecovery, writeRepairStage, writeRepairTactics } from './tool-turn-history.js'
import { projectLegacyIndexes, readLegacyIndexes } from './runtime-legacy-index.js'
import { projectDurableModelHistory } from './runtime-model-history.js'
import { projectModelCollaborationFacts, withDraftDeliveryGuidance } from './writing-collaboration.js'
import { formatFullContentRefusal, isFullContentRefusal, usesAgentContentPolicy } from '../generative-content-policy.js'
import { readManagedImageDataUrl } from '../agent-attachment-storage.js'
import { getModelTierRuntime } from '../credits.js'
import { DataAccessError } from '../prisma.js'
import { resolveDurableTokenPrice } from '../billing/resolve-token-price.js'
import { databaseNow, runtimeError, runtimeJson } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { withLeaseHeartbeat } from './runtime-heartbeat.js'
import { readExecutionFrame, readExecutionStateInTransaction, saveExecutionStateInTransaction } from './runtime-state.js'
import { executeDurableToolStep } from './runtime-tool-step.js'
import { hasCancelledDurableQuestion, parkDurableQuestion, validateHistoricalQuestionReceipt } from './runtime-question.js'
import { assertProviderBudget } from './runtime-budget.js'
import { PlacedLocalModelUnavailable } from './runtime-provider.js'
import { retryDurableStep } from './runtime-retry-step.js'
import { ModelRouteRejected } from '../model-route-pool.js'
import { continueBrokenStream } from './runtime-stream-recovery.js'
import { observeInterruptedTurn } from './runtime-interrupted-turn.js'
import { waitForCapacity } from './runtime-capacity.js'
import { hasRecoveredResponsesProtocol, scheduleModelRecovery, planModelRecovery, readModelRecoverySource, recoverTransientModel } from './runtime-model-recovery.js'
import { advanceRejectedModelRoute, hasProviderServiceUnavailableReceipt, readRejectedRoute, resolveDurablePhysicalRoute } from './runtime-model-failover.js'
import { hasIndependentObservation, hasServerToolWindow, isCloudExecutionPlacement, isDeviceExecutionPlacement } from './execution-placement.js'
import { advanceDurableCheckpoint, advanceDurableContext } from './runtime-checkpoint-step.js'
import { callDurableContextSummary } from './runtime-semantic-call.js'
import { advanceDurableContinuation, advanceDurableCompletionObligations, advanceDurableToolStagnation } from './runtime-continuation.js'
import { pauseDurableTaskForAttention, finalizeDurableTask } from './runtime-lifecycle.js'
import { collectDurableCompletionEvidence } from './runtime-completion-evidence.js'
import { advanceDurableWritingDelivery } from './runtime-writing-delivery.js'
import { advanceMissingReview, missingReviewNotice, pendingReviewBoundary } from './runtime-missing-review.js'
import { deferReviewProposalInTransaction } from './runtime-review-deferral.js'
import { CHAPTER_MEMORY_MARKER, CHAPTER_MEMORY_TOOLS } from './tool-execution-guidance.js'
import { advanceDurableMemory } from './runtime-memory.js'
import { chapterReadBudget, estimateChatMessageTokens, estimateProviderMessagesTokens, estimateToolDefinitionTokens, fitDraftOutputTokens, resolveAgentContextBudget, resolveDurableInputLimit, resolveSessionContextWindow } from './context-budget.js'
import { readDurableImportBoundary, waitForDurableImport } from './runtime-import.js'
import { modelRouteRevision, recordRequestContext } from './runtime-model-cursor.js'
import { consumeDurableGoalConsent } from './goal-consent.js'
import { consumeDurableConfigurationConsent } from './configuration-journal.js'
import { awaitDurableChildren, wakeDurableChildren } from './runtime-child-tools.js'
import { verifyChildGrant } from './runtime-child.js'
import { renderWritingPresentation, writingPresentationPreference } from './writing-request-context.js'
import { NOVEL_SETUP_BLOCKED_NOTICE } from './novel-initialization.js'
import { loadPersonalizationContext, projectPersonalizedMessages } from './personalization-context.js'
import { STALE_PERSONALIZATION_REQUEST } from './runtime-personalization.js'
import { executeDurablePublicWeb, isDurablePublicWebOperation, prepareDurablePublicWeb } from './runtime-public-web.js'
import { isTextOnlyModel, textOnlyWebQuestionGuidance } from './public-web-verification.js'
import { markRunInputsConsumed, pendingRunInputRows, readPendingRunInputs } from './live-run-input.js'
import { LIVE_INPUT_CONTINUE_GUIDANCE, LIVE_INPUT_REPLY_GUIDANCE, LIVE_INPUT_RESUME_GUIDANCE, liveInputReference } from './goal-steering-message.js'
import { isPlainRunContinuation } from '../../../shared/contracts/agent-queue.js'
import { liveAttachmentToolAllowed } from './runtime-live-attachments.js'

const reasoning = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const durableModelTier = creditModelTierSchema

function rejectedModelPause(frame: Awaited<ReturnType<typeof readExecutionFrame>>, httpStatus: number) {
  const pauseReason = httpStatus === 401 ? 'provider_auth_error'
    : httpStatus === 503 ? 'provider_service_unavailable' : 'provider_routes_exhausted'
  return { kind: 'needs_attention' as const, frame, pauseReason, reason: pauseExplanation(pauseReason)! }
}

async function applyModelRecovery(lease: RunLeaseToken, signal: AbortSignal, decision: NonNullable<Awaited<ReturnType<typeof planModelRecovery>>>) {
  const recovered = decision.recovery && await recoverTransientModel(lease, signal, decision.recovery)
  if (recovered) return { kind: 'context' as const, frame: recovered }
  if ('httpStatus' in decision.failure) return rejectedModelPause(decision.frame, decision.failure.httpStatus)
  return { kind: 'needs_attention' as const, frame: decision.frame, authorInputRequired: true,
    reason: '模型请求未发送，任务已暂停。可以重试原任务。' }
}

function recordedPauseReason(reason: string | undefined, inputRequired: boolean) {
  switch (reason) {
    case 'review_retry_decision':
    case 'review_receipt_pending':
    case 'model_receipt_pending':
    case 'provider_routes_exhausted':
    case 'provider_auth_error':
    case 'provider_service_unavailable':
    case 'connection_lost':
      return reason
    default:
      return inputRequired ? 'needs_input' : 'model_stalled'
  }
}

const steeringPart = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }).strict(),
  z.object({ type: z.literal('attachment'), kind: z.enum(['image', 'file']), name: z.string(), url: z.string(), size: z.number().int().nonnegative().optional() }).strict(),
])
const steeringEvent = z.object({ version: z.literal(1), messageId: z.string(), partsHash: z.string().regex(/^[a-f0-9]{64}$/),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), sourceRevision: z.number().int().nonnegative(),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/), revision: z.number().int().positive(), snapshotHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()

function renderDurableSteering(parts: unknown) {
  const parsed = z.array(steeringPart).min(1).safeParse(parts)
  if (!parsed.success) return runtimeError('RUNTIME_SOURCE_REQUIRED', '作者补充消息格式无效，不能写入原执行帧。')
  const text = parsed.data.map(part => part.type === 'text'
    ? part.text
    : part.kind === 'image' ? `[附件图片：${part.name}，地址：${part.url}]` : `[附件文件：${part.name}，地址：${part.url}]`).filter(Boolean).join('\n')
  if (!text.trim()) return runtimeError('RUNTIME_SOURCE_REQUIRED', '作者补充消息为空，不能写入原执行帧。')
  return { parts: parsed.data, text }
}

type DurableSteeringCandidate = {
  messageId: string
  parts: z.infer<typeof steeringPart>[]
  partsHash: string
  sourceRevision: number
  sourceHash: string
  model: { tier: string; customModelId: string | null; reasoningEffort: string; modelConfigId?: string; modelConfigRevision?: number; provider?: string; modelName?: string | null; tokenPrice?: import('../billing/token-price.js').TokenPrice }
}
type SteeringImagePart = { type: 'attachment'; kind: 'image'; name: string; url: string; size?: number }

type DurableSteeringContent = Exclude<ChatMessage, { role: 'system' | 'assistant' | 'tool' }>['content']

/** Materialize images only on a route whose current, resolved model advertises vision.
 * Vision routes must receive the authorized bytes; a missing source is an error rather
 * than a silent URL-only downgrade. Non-vision routes retain the managed source in the
 * textual attachment marker so the existing view_image flow can inspect it. */
async function materializeDurableSteering(candidate: Pick<DurableSteeringCandidate, 'messageId' | 'parts' | 'model'>, userId: string, runId: string, live = false) {
  const imageParts = candidate.parts.filter((part): part is SteeringImagePart => part.type === 'attachment' && part.kind === 'image')
  let nativeImages: string[] = []
  if (imageParts.length) {
    const tier = durableModelTier.safeParse(candidate.model.tier)
    const effort = reasoning.safeParse(candidate.model.reasoningEffort)
    if (!tier.success || !effort.success || tier.data === 'custom' && !candidate.model.customModelId) {
      return runtimeError('RUNTIME_MODEL_ADAPTER_REQUIRED', '原模型附件能力尚未接入持久执行，不能降级或替换。')
    }
    const runtime = await getModelTierRuntime(tier.data as import('../../../shared/contracts/index.js').CreditModelTier, userId,
      tier.data === 'custom' ? candidate.model.customModelId : null, effort.data, { userId, runId, modelConfigId: candidate.model.modelConfigId, modelConfigRevision: candidate.model.modelConfigRevision, provider: candidate.model.provider, modelName: candidate.model.modelName }, false, candidate.model.tokenPrice)
    if (runtime.tier !== tier.data) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '原模型档位不可用，不能静默回退。')
    if (runtime.visionEnabled) {
      const resolved = await Promise.all(imageParts.map(async part => readManagedImageDataUrl(part.url, userId)))
      if (!live && resolved.some((dataUrl): dataUrl is null => dataUrl === null)) {
        return runtimeError('RUNTIME_SOURCE_REQUIRED', '视觉模型的作者图片来源无法读取，已保留补充消息等待重试。')
      }
      // A live message can fall back to its real attachment tools. Keep all
      // sources together so a missing image is never mistaken for one sent.
      if (resolved.every((url): url is string => url !== null)) nativeImages = resolved
    }
  }
  const sourceText = candidate.parts.map(part => part.type === 'text'
    ? part.text
    : part.kind === 'image' ? `[附件图片：${part.name}，地址：${part.url}]` : `[附件文件：${part.name}，地址：${part.url}]`).filter(Boolean).join('\n')
  if (!sourceText.trim()) return runtimeError('RUNTIME_SOURCE_REQUIRED', '作者补充消息为空，不能写入原执行帧。')
  const preference = writingPresentationPreference(candidate.parts.filter(part => part.type === 'text').map(part => part.text).join('\n'))
  const summary = preference ? renderWritingPresentation({ mode: preference, sourceRunId: 'consumed-steering', sourceMessageId: candidate.messageId }) : null
  const text = summary ? `${sourceText}\n\n${summary}` : sourceText
  const content: DurableSteeringContent = nativeImages.length
    ? [{ type: 'text', text }, ...nativeImages.map(url => ({ type: 'image_url' as const, image_url: { url, detail: 'auto' as const } }))]
    : text
  return { content, contentHash: runtimeJson(content).hash }
}

/** Consume a goal steering message exactly once at an idle saved-frame boundary.
 * The message is a new author input, while task scope, tool grants and budget
 * stay on the original root. An outbox receipt binds the message to the frame
 * so a worker crash cannot append it again. */
async function consumeDurableSteering(token: RunLeaseToken) {
  const candidate = await withRunLease(token, async tx => {
    const binding = await tx.agentGoalExecution.findUnique({ where: { runId: token.runId }, select: { trigger: true } })
    if (binding?.trigger !== 'steering') return false
    const run = await tx.agentRun.findUniqueOrThrow({ where: { id: token.runId }, select: { sessionId: true, modelTier: true, customModelId: true, reasoningEffort: true } })
    const messages = await tx.agentMessage.findMany({ where: { runId: token.runId, sessionId: run.sessionId,
      role: 'user', NOT: { id: { startsWith: 'live-' } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, parts: true } })
    if (messages.length !== 1) return runtimeError('RUNTIME_SOURCE_REQUIRED', '目标补充消息缺少唯一作者来源。')
    const message = messages[0]
    const rendered = renderDurableSteering(message.parts)
    const partsHash = runtimeJson(rendered.parts).hash
    const eventKey = `goal-steering:${token.taskRootId}:${message.id}`
    const existing = await tx.agentExecutionOutbox.findUnique({ where: { eventKey } })
    const current = await readExecutionStateInTransaction(tx, token.taskRootId)
    if (existing) {
      const payload = steeringEvent.safeParse(existing.payload)
      if (!payload.success || existing.taskRootId !== token.taskRootId || existing.runId !== token.runId
        || existing.type !== 'goal.steering.consumed' || payload.data.messageId !== message.id || payload.data.partsHash !== partsHash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '作者补充消息回执与执行帧不一致。')
      }
      const source = await readExecutionFrame(tx, token.taskRootId, payload.data.sourceRevision)
      const result = await readExecutionFrame(tx, token.taskRootId, payload.data.revision)
      const actualContentHash = runtimeJson(result.state.messages.at(-1)?.content).hash
      const expectedContentHash = payload.data.contentHash ?? runtimeJson(rendered.text).hash
      if (source.snapshotHash !== payload.data.sourceHash || result.snapshotHash !== payload.data.snapshotHash
        || result.state.messages.length !== source.state.messages.length + 1
        || result.state.messages.at(-1)?.role !== 'user'
        || actualContentHash !== expectedContentHash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '作者补充消息没有绑定到唯一执行帧。')
      }
      return false
    }
    if (current.frame.state.phase === 'completed') return runtimeError('RUNTIME_STATE_CONFLICT', '已完成执行帧不能接收新的目标补充消息。')
    // A pending provider/tool operation must be reduced first. The message is
    // retained in AgentMessage and will be consumed on the next idle boundary.
    if (current.frame.state.phase !== 'idle') return false
    return { messageId: message.id, parts: rendered.parts, partsHash, sourceRevision: current.frame.revision,
      sourceHash: current.frame.snapshotHash, model: { ...current.configuration.model, tier: run.modelTier, customModelId: run.customModelId, reasoningEffort: run.reasoningEffort } } satisfies DurableSteeringCandidate
  })
  if (!candidate) return false
  const content = await materializeDurableSteering(candidate, token.userId, token.runId)
  return withRunLease(token, async tx => {
    const binding = await tx.agentGoalExecution.findUnique({ where: { runId: token.runId }, select: { trigger: true } })
    if (binding?.trigger !== 'steering') return false
    const run = await tx.agentRun.findUniqueOrThrow({ where: { id: token.runId }, select: { sessionId: true } })
    const messages = await tx.agentMessage.findMany({ where: { runId: token.runId, sessionId: run.sessionId, role: 'user', NOT: { id: { startsWith: 'live-' } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, parts: true } })
    if (messages.length !== 1 || messages[0].id !== candidate.messageId
      || runtimeJson(renderDurableSteering(messages[0].parts).parts).hash !== candidate.partsHash) return false
    const eventKey = `goal-steering:${token.taskRootId}:${candidate.messageId}`
    const existing = await tx.agentExecutionOutbox.findUnique({ where: { eventKey } })
    if (existing) return false
    const current = await readExecutionStateInTransaction(tx, token.taskRootId)
    if (current.frame.state.phase === 'completed') return runtimeError('RUNTIME_STATE_CONFLICT', '已完成执行帧不能接收新的目标补充消息。')
    if (current.frame.state.phase !== 'idle') return false
    if (current.frame.revision !== candidate.sourceRevision || current.frame.snapshotHash !== candidate.sourceHash) return false
    const last = current.frame.state.messages.at(-1)
    if (last?.role === 'user' && runtimeJson(last.content).hash === content.contentHash) {
      return runtimeError('RUNTIME_RECEIPT_INVALID', '作者补充消息已进入执行帧但缺少消费回执。')
    }
    const next = await saveExecutionStateInTransaction(tx, token, {
      expectedRevision: current.frame.revision, expectedHash: current.frame.snapshotHash,
      snapshot: { ...current.frame.state, messages: [...current.frame.state.messages, { role: 'user', content: content.content }] },
    })
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: token.taskRootId, runId: token.runId,
      eventKey, type: 'goal.steering.consumed', payload: { version: 1, messageId: candidate.messageId, partsHash: candidate.partsHash,
        contentHash: content.contentHash, sourceRevision: current.frame.revision, sourceHash: current.frame.snapshotHash,
        revision: next.revision, snapshotHash: next.snapshotHash } } })
    return true
  })
}

async function consumeLiveRunInputs(token: RunLeaseToken, signal: AbortSignal) {
  const candidate = await withRunLease(token, async tx => {
    const run = await tx.agentRun.findUniqueOrThrow({ where: { id: token.runId }, select: { novelId: true, sessionId: true,
      modelTier: true, customModelId: true, reasoningEffort: true } })
    const scope = { runId: token.runId, userId: token.userId, novelId: run.novelId, sessionId: run.sessionId }
    const rows = await pendingRunInputRows(tx, scope)
    if (!rows.length) return null
    const { frame, configuration } = await readExecutionStateInTransaction(tx, token.taskRootId)
    // Reconcile dispatched work before reading references. Only a prepared
    // tool could be redirected, subject to deferUnsentTool's full checks below.
    if (frame.state.phase !== 'idle' && (!frame.state.pendingOperationId || !await tx.agentOperation.findFirst({
      where: { id: frame.state.pendingOperationId, taskRootId: token.taskRootId, kind: 'tool', status: 'prepared' }, select: { id: true },
    }))) return null
    const inputs = await readPendingRunInputs(tx, scope, rows)
    if (!inputs.length) return null
    const redirect = inputs.some(input => !isPlainRunContinuation(input))
    const reason = '作者补充了新要求，本次操作未执行。请先阅读最新消息，再决定是否需要执行。'
    if (frame.state.phase !== 'idle') {
      // Retire only work proven unsent. Dispatched or ambiguous children retain
      // their original reconciliation path, including their price and usage.
      if (!redirect || frame.state.phase !== 'awaiting_operation' || !frame.state.pendingOperationId) return null
      const { deferUnsentTool } = await import('./runtime-operations.js')
      const operationId = await deferUnsentTool(tx, token, frame.state.pendingOperationId, reason)
      if (!operationId) return null
      return { reduce: { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, operationId } }
    }
    // Never insert a user message between a native tool call and its last result.
    const messages = frame.state.messages
    let index = messages.length - 1
    while (messages[index]?.role === 'tool') index--
    const assistant = messages[index]
    const next = assistant?.role === 'assistant' && assistant.toolCalls?.find(call =>
      !messages.slice(index + 1).some(result => result.role === 'tool' && result.toolCallId === call.id))
    if (next) {
      if (!redirect || next.incomplete) return null
      const { deferToolProposalInTransaction } = await import('./runtime-review-deferral.js')
      return { deferred: await deferToolProposalInTransaction(tx, token, frame, next, reason, 'author') }
    }
    return { scope, inputs, frame, model: { ...configuration.model, tier: run.modelTier, customModelId: run.customModelId, reasoningEffort: run.reasoningEffort } }
  })
  if (!candidate) return null
  if (candidate.deferred) return candidate.deferred
  if (candidate.reduce) return (await import('./runtime-reducer.js')).reduceExecutionReceipt(token, candidate.reduce)
  const resumedInstruction = candidate.inputs.every(input => !!input.resumeRunId && input.attachments.length === 0)
  const continuing = candidate.frame.state.liveInputPhase !== 'reply' && (resumedInstruction || candidate.inputs.every(isPlainRunContinuation))
  const delivered = await Promise.all(candidate.inputs.map(async input => {
    const parts = [{ type: 'text' as const, text: liveInputReference(input) }, ...input.attachments.map(({ kind, url, name, size }) =>
      ({ type: 'attachment' as const, kind, url, name, size }))]
    const { content } = await materializeDurableSteering({ parts, model: candidate.model, messageId: input.messageId }, token.userId, token.runId, true)
    return { message: { role: 'user' as const, content, historySourceId: input.messageId },
      attachments: input.attachments.filter(item => item.kind === 'file' || typeof content === 'string').map(({ url, kind }) => ({ url, kind })) }
  }))
  signal.throwIfAborted()
  return withRunLease(token, async tx => {
    const { frame } = await readExecutionStateInTransaction(tx, token.taskRootId)
    if (frame.snapshotHash !== candidate.frame.snapshotHash || frame.revision !== candidate.frame.revision) return null
    // Attachment materialization runs outside this transaction. Never commit
    // a cached excerpt after its revision or permission changed.
    const referenced = candidate.inputs.filter(item => item.contextRefs?.length)
    if (referenced.length) {
      const rows = await pendingRunInputRows(tx, candidate.scope, referenced.map(item => item.id))
      const current = await readPendingRunInputs(tx, candidate.scope, rows)
      if (current.length !== referenced.length || current.some((item, index) =>
        item.id !== referenced[index].id || item.referenceData !== referenced[index].referenceData)) return frame
    }
    const saved = await saveExecutionStateInTransaction(tx, token, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
      snapshot: { ...frame.state, ...(!continuing ? { liveInputPhase: 'reply' as const,
        liveInputAttachments: [...(frame.state.liveInputPhase === 'reply' ? frame.state.liveInputAttachments ?? [] : []), ...delivered.flatMap(item => item.attachments)] } : {}),
        messages: [...frame.state.messages, { role: 'system', content: continuing ? (resumedInstruction ? '\u4f5c\u8005\u5728\u6682\u65f6\u4e2d\u65ad\u7684\u4efb\u52a1\u4e2d\u63d0\u4f9b\u4e86\u65b0\u7684\u8981\u6c42\u3002\u76f4\u63a5\u6309\u4f5c\u8005\u6700\u65b0\u8981\u6c42\u4ece\u5df2\u4fdd\u5b58\u7684\u8fdb\u5ea6\u7ee7\u7eed\u539f\u4efb\u52a1\uff1b\u4e0d\u91cd\u590d\u6b64\u524d\u5df2\u5b8c\u6210\u7684\u5de5\u4f5c\uff0c\u4e0d\u5355\u72ec\u53d1\u8d77\u786e\u8ba4\u3002' : LIVE_INPUT_CONTINUE_GUIDANCE) : LIVE_INPUT_REPLY_GUIDANCE },
          ...delivered.map(item => item.message)] } })
    await markRunInputsConsumed(tx, candidate.scope, candidate.inputs.map(item => item.id))
    return saved
  })
}

/** Apply a newly selected goal model to the existing durable root. The root,
 * saved messages, tool policy and budget remain immutable; only the frozen
 * model route changes, with a durable receipt. */
async function refreshDurableGoalModel(token: RunLeaseToken) {
  const requested = await withRunLease(token, async tx => {
    const binding = await tx.agentGoalExecution.findUnique({ where: { runId: token.runId }, select: { trigger: true } })
    if (!binding || binding.trigger === 'author') return null
    const run = await tx.agentRun.findUniqueOrThrow({ where: { id: token.runId }, select: { modelTier: true, customModelId: true, reasoningEffort: true } })
    const state = await readExecutionStateInTransaction(tx, token.taskRootId)
    const model = state.configuration.model
    if (model.tier === run.modelTier && model.customModelId === run.customModelId && model.reasoningEffort === run.reasoningEffort) return null
    if (state.frame.state.phase !== 'idle') return null
    return { tier: run.modelTier, customModelId: run.customModelId, reasoningEffort: run.reasoningEffort }
  })
  if (!requested) return false
  const effort = reasoning.safeParse(requested.reasoningEffort)
  if (!effort.success) return runtimeError('RUNTIME_MODEL_ADAPTER_REQUIRED', '目标续跑的推理配置无效。')
  const runtime = selectWeightedModelRuntime(await getModelTierRuntime(requested.tier as import('../../../shared/contracts/index.js').CreditModelTier, token.userId,
    requested.tier === 'custom' ? requested.customModelId : null, effort.data))
  if (runtime.tier !== requested.tier) return runtimeError('RUNTIME_MODEL_ADAPTER_REQUIRED', '目标续跑模型路由未按原档位解析。')
  const modelName = runtime.modelName ?? env.aiTextModel
  const endpoint = `${(runtime.baseUrl ?? env.aiTextBaseUrl).replace(/\/$/, '')}/chat/completions`
  const protocol = runtime.toolCallingProtocol ? { toolCallingProtocol: runtime.toolCallingProtocol } : {}
  const routeRevision = modelRouteRevision({ provider: runtime.provider, model: modelName, endpoint, reasoningEffort: runtime.reasoningEffort,
    ...protocol, ...(runtime.weightedRoute ? { weightedRoute: runtime.weightedRoute } : {}) })
  return withRunLease(token, async tx => {
    const binding = await tx.agentGoalExecution.findUnique({ where: { runId: token.runId }, select: { trigger: true } })
    if (!binding || binding.trigger === 'author') return false
    const run = await tx.agentRun.findUniqueOrThrow({ where: { id: token.runId }, select: { modelTier: true, customModelId: true, reasoningEffort: true } })
    if (run.modelTier !== requested.tier || run.reasoningEffort !== requested.reasoningEffort) return runtimeError('RUNTIME_STATE_CONFLICT', '目标模型选项在续跑过程中发生变化，请重新继续。')
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: token.taskRootId } })
    const state = await readExecutionStateInTransaction(tx, token.taskRootId)
    if (state.frame.state.phase !== 'idle') return false
    const [pendingOperations, pendingAttempts] = await Promise.all([
      tx.agentOperation.count({ where: { taskRootId: token.taskRootId, status: { in: ['prepared', 'dispatched'] } } }),
      tx.agentProviderAttempt.count({ where: { operation: { taskRootId: token.taskRootId }, status: { in: ['prepared', 'dispatched', 'unknown'] } } }),
    ])
    if (pendingOperations || pendingAttempts) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '目标仍有未决模型操作，不能切换模型路由。')
    if (state.configuration.model.tier === run.modelTier && state.configuration.model.customModelId === run.customModelId
      && state.configuration.model.reasoningEffort === run.reasoningEffort) return false
    const { weightedRoute: _oldWeightedRoute, physicalRouteId: _oldPhysicalRoute, modelConfigId: _oldConfigId, modelConfigRevision: _oldRevision, customModelRevision: _oldCustomRevision,
      tokenPrice: _oldPrice, toolCallingProtocol: _oldProtocol, draftRecoveryLimit: _oldRecoveryLimit, ...previousModel } = state.configuration.model
    const nextConfiguration = { ...state.configuration, model: { ...previousModel, ...(runtime.modelConfigId ? { modelConfigId: runtime.modelConfigId, modelConfigRevision: runtime.modelConfigRevision } : {}), ...(runtime.tokenPrice ? { tokenPrice: runtime.tokenPrice } : {}), ...(runtime.weightedRoute ? { weightedRoute: runtime.weightedRoute } : {}),
      ...(runtime.tier === 'custom' && runtime.customModelRevision ? { customModelRevision: runtime.customModelRevision,
        tokenPrice: { version: 'credits-v1-exact' as const, modelTier: 'custom' as const, multiplierBps: runtime.multiplierBps } } : {}),
      tier: runtime.tier, provider: runtime.provider, modelName, customModelId: runtime.tier === 'custom' ? run.customModelId : null,
      maxOutputTokens: taskOutputLimit(agentWork(taskSpecSchema.parse(state.originalSpec)), runtime),
      contextWindowTokens: resolveSessionContextWindow(env.agentContextWindowTokens, runtime.contextWindowTokens),
      reasoningEffort: runtime.reasoningEffort, routeRevision, ...protocol } }
    const configuration = runtimeJson(nextConfiguration)
    const configurationHash = runtimeJson({ configuration: configuration.value, inputHash: root.inputHash }).hash
    const eventKey = `goal-model:${token.taskRootId}:${token.runId}`
    const existing = await tx.agentExecutionOutbox.findUnique({ where: { eventKey } })
    if (existing) {
      if (existing.taskRootId !== token.taskRootId || existing.runId !== token.runId || existing.type !== 'goal.model.changed'
        || runtimeJson(existing.payload).hash !== runtimeJson({ version: 1, runId: token.runId, fromHash: state.head.configurationHash,
          toHash: configurationHash, tier: runtime.tier, reasoningEffort: runtime.reasoningEffort }).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '目标模型切换回执与冻结配置不一致。')
      if (state.head.configurationHash !== configurationHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '目标模型切换回执已写入但配置未更新。')
      return false
    }
    await tx.agentExecutionState.update({ where: { taskRootId: token.taskRootId }, data: { configuration: configuration.value, configurationHash } })
    await tx.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: token.taskRootId, runId: token.runId,
      eventKey, type: 'goal.model.changed', payload: { version: 1, runId: token.runId, fromHash: state.head.configurationHash,
        toHash: configurationHash, tier: runtime.tier, reasoningEffort: runtime.reasoningEffort } } })
    return true
  })
}

/** Internal worker entry. The saved cursor chooses work; callers cannot supply
 * messages, tool args, a new task prompt, a price, or an operation sequence.
 * Completion review is a handoff, never proof that the user task is complete. */
export function executeDurableStep(token: RunLeaseToken, signal: AbortSignal) {
  return advanceDurableFrame(token, signal)
}

// A transaction can commit and lose its acknowledgment. Re-enter only a
// proven terminal cursor. The normal step owns settlement and reduction.
async function committedAfterTimeout(lease: RunLeaseToken, error: unknown, startingRevision: number) {
  if ((error as { code?: string } | null)?.code !== 'P2028') return null
  return withRunLease(lease, async tx => {
    const { frame } = await readExecutionStateInTransaction(tx, lease.taskRootId)
    const pending = frame.state.phase === 'awaiting_operation' ? frame
      : frame.state.phase === 'idle' && frame.revision > startingRevision
        ? await readExecutionFrame(tx, lease.taskRootId, frame.revision - 1) : null
    if (pending?.state.phase !== 'awaiting_operation' || !pending.state.pendingOperationId) return null
    const operation = await tx.agentOperation.findFirst({
      where: { id: pending.state.pendingOperationId, taskRootId: lease.taskRootId, parentOperationId: null },
      select: { kind: true, status: true, action: true, effectReceipt: { select: { operationId: true } } },
    })
    const confirmed = operation?.kind === 'tool' && operation.effectReceipt && ['succeeded', 'failed'].includes(operation.status)
      || operation?.kind === 'provider' && operation.action === 'workspaceAgent' && operation.status === 'succeeded'
    if (!confirmed) return null
    // No cursor progress: retryDurableStep owns backoff, cancellation and wait reporting.
    if (frame.revision === startingRevision) return runtimeError('RUNTIME_CONTENTION_TIMEOUT', '操作结果已保存，正在等待数据库确认。')
    return frame
  })
}

async function advanceDurableFrame(token: RunLeaseToken, signal: AbortSignal, deviceIntent?: DeviceEffectIntent, deviceChapter?: DeviceChapterResult, toolWindow?: DeviceToolWindow) {
  const lease = { ...token }
  signal.throwIfAborted()
  const localCompletion = await validateHistoricalQuestionReceipt(lease)
  const steering = !lease.parent && await consumeDurableSteering(lease)
  const closing = localCompletion?.state.messages.at(-1)
  const cancelled = closing?.role === 'assistant' && (closing.localCompletion?.kind === 'question_cancelled' || closing.localCompletion?.kind === 'question_unanswered')
  const inserted = !cancelled && await consumeLiveRunInputs(lease, signal)
  if (inserted) return { kind: 'context' as const, frame: inserted }
  if (localCompletion && !steering) {
    const last = localCompletion.state.messages.at(-1)
    if (last?.role === 'assistant' && last.localCompletion?.kind === 'novel_setup_blocked') {
      return { kind: 'needs_attention' as const, authorInputRequired: true, reason: NOVEL_SETUP_BLOCKED_NOTICE, frame: localCompletion }
    }
    return { kind: 'completion_review' as const, frame: localCompletion,
      evidence: await collectDurableCompletionEvidence(lease, { expectedRevision: localCompletion.revision, expectedHash: localCompletion.snapshotHash }) }
  }
  const importBoundary = await readDurableImportBoundary(lease)
  if (importBoundary) return importBoundary
  // Goal continuations carry the author's real steering message in AgentMessage;
  // append it to the immutable execution frame only once, at an idle boundary.
  if (!lease.parent) {
    await consumeDurableGoalConsent(lease)
    await consumeDurableConfigurationConsent(lease)
  }
  // A resumed goal may have an explicitly selected model. Update only the
  // frozen route while retaining the original root, frame history and budget.
  if (!lease.parent) await refreshDurableGoalModel(lease)
  let startingRevision = 0
  const prepared = await withRunLease(lease, async tx => {
    const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
    startingRevision = state.frame.revision
    const last = state.frame.state.messages.at(-1)
    if (state.frame.state.phase === 'idle' && (last?.role === 'tool' || last?.role === 'assistant')
      && state.frame.state.messages.some(message => message.role === 'tool' && message.content === missingReviewNotice)) {
      const messages = state.frame.state.messages
      const assistant = [...messages].reverse().find(message => message.role !== 'tool')
      if (assistant?.role === 'assistant') {
        const next = assistant.toolCalls?.find(call => !messages.some(message => message.role === 'tool' && message.toolCallId === call.id))
        const boundary = await pendingReviewBoundary(tx, lease, state.frame.revision, next)
        if (boundary?.deferProposal && next) {
          return { refreshed: await deferReviewProposalInTransaction(tx, lease, state.frame, next, boundary.deferProposal) }
        }
        if (boundary && 'pauseReason' in boundary) return { boundary, frame: state.frame }
      }
    }
    if (state.frame.state.phase === 'idle' && state.frame.state.liveInputPhase && last?.role === 'assistant' && !last.toolCalls?.length && !last.localCompletion) {
      const { liveInputPhase, liveInputAttachments: _handled, ...original } = state.frame.state
      const refreshed = await saveExecutionStateInTransaction(tx, lease, { expectedRevision: state.frame.revision, expectedHash: state.frame.snapshotHash,
        snapshot: liveInputPhase === 'reply' ? { ...original, liveInputPhase: 'apply',
          messages: [...original.messages, { role: 'system', content: LIVE_INPUT_RESUME_GUIDANCE }] } : original })
      return { refreshed }
    }
    if (state.frame.state.phase === 'idle' && usesAgentContentPolicy(state.frame.state.messages)
      && last?.role === 'assistant' && !last.toolCalls?.length && isFullContentRefusal(last.content)) {
      throw new DataAccessError(422, 'AGENT_CONTENT_REFUSED', formatFullContentRefusal(last.content))
    }
    if (state.frame.state.phase !== 'awaiting_operation') return null
    const operation = await tx.agentOperation.findUniqueOrThrow({ where: { id: state.frame.state.pendingOperationId! } })
    if (isDurablePublicWebOperation(operation)) return { publicWeb: operation }
    if (operation.kind !== 'provider') return null
    if (operation.status === 'cancelled') {
      const recovery = await planModelRecovery(tx, lease, state, operation, 0)
      if (recovery) return { recovery }
      const stale = await tx.agentProviderAttempt.findFirst({ where: { operationId: operation.id, status: 'cancelled', dispatchedAt: null,
        result: { path: ['result', 'code'], equals: STALE_PERSONALIZATION_REQUEST } }, select: { id: true } })
      if (stale) {
        // Replacing this unsent operation would lose the automatic retry's
        // dispatch fence. Keep its verified cursor for explicit author retry.
        if (await readModelRecoverySource(tx, lease, operation.operationKey)) {
          return { rejectedProvider: state.frame, httpStatus: 503 }
        }
        const { frame } = state
        const refreshed = await saveExecutionStateInTransaction(tx, lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
          snapshot: { ...frame.state, phase: 'idle', pendingOperationId: null } })
        return { refreshed }
      }
    }
    if (operation.status === 'failed' && operation.action === 'workspaceAgent' && !operation.parentOperationId) {
      const recovery = await planModelRecovery(tx, lease, state, operation, null)
      if (recovery) return { recovery }
    }
    const nextRoute = await advanceRejectedModelRoute(tx, lease, state, operation)
    if (nextRoute) return nextRoute
    if (!lease.parent && hasIndependentObservation(state.root) && !operation.parentOperationId
      && operation.action === 'workspaceAgent' && ['unknown', 'dispatched'].includes(operation.status)) {
      return { interruptedProvider: state.frame }
    }
    if (lease.device && ['failed', 'cancelled'].includes(operation.status)) {
      const rejected = await readRejectedRoute(tx, state, operation)
      if (rejected?.httpStatus === 401) return { rejectedProvider: state.frame, httpStatus: 401 }
      if (!lease.parent && await hasProviderServiceUnavailableReceipt(tx, state.root.id, operation.id)) {
        return { rejectedProvider: state.frame, httpStatus: 503 }
      }
      return { terminalProvider: state.frame }
    }
    if (operation.status !== 'prepared') return null
    if (await tx.agentProviderAttempt.count({ where: { operationId: operation.id, OR: [{ dispatchedAt: { not: null } }, { status: { not: 'prepared' } }] } })) return null
    const source = await readExecutionFrame(tx, lease.taskRootId, state.frame.revision - 1)
    if (source.state.phase !== 'idle' || operation.operationKey !== `exec:${source.state.nextOperationSequence}`
      || state.frame.state.turn !== source.state.turn + 1 || state.frame.state.nextOperationSequence !== source.state.nextOperationSequence + 1
      || runtimeJson(state.frame.state.messages).hash !== runtimeJson(source.state.messages).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '未派发模型请求缺少原准入位置。')
    await assertProviderBudget(tx, lease.taskRootId, true)
    if (runtimeJson(operation.inputSnapshot).hash !== operation.inputHash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原模型请求输入损坏。')
    const measurement = await tx.agentExecutionOutbox.findUnique({
      where: { eventKey: `context-usage:${operation.id}` },
      select: { taskRootId: true, operationId: true, type: true, payload: true },
    })
    const usage = measurement?.operationId === operation.id && measurement.taskRootId === lease.taskRootId
      && measurement.type === 'execution.context.measured' ? contextUsageSchema.safeParse(measurement.payload) : undefined
    return { state: { ...state, frame: source }, preparedTools: readFrozenModelToolViews(operation.inputSnapshot),
      request: readPreparedModelRequest(operation.inputSnapshot), admittedContext: usage?.data }
  })
  await wakeDurableChildren(lease)
  if (prepared && 'boundary' in prepared) return { kind: 'needs_attention' as const, frame: prepared.frame!, ...prepared.boundary! }
  if (prepared && 'recovery' in prepared) return applyModelRecovery(lease, signal, prepared.recovery!)
  if (prepared && 'refreshed' in prepared) return { kind: 'context' as const, frame: prepared.refreshed! }
  if (prepared && 'exhaustedRoutes' in prepared) return rejectedModelPause(prepared.exhaustedRoutes!, prepared.httpStatus!)
  if (prepared && 'interruptedProvider' in prepared) return { kind: 'needs_attention' as const,
    observeProvider: true as const, pauseReason: 'model_receipt_pending' as const, frame: prepared.interruptedProvider!,
    reason: pauseExplanation('model_receipt_pending')! }
  if (prepared && 'rejectedProvider' in prepared) return rejectedModelPause(prepared.rejectedProvider!, prepared.httpStatus!)
  if (prepared?.terminalProvider) return { kind: 'needs_attention' as const, authorInputRequired: true, frame: prepared.terminalProvider, reason: '原模型请求已取得失败回执，保留原任务和用量以供核对。' }
  if (prepared && 'publicWeb' in prepared) return executeDurablePublicWeb(lease, prepared.publicWeb!, signal)
  if (!prepared) {
    const writingDelivery = await advanceDurableWritingDelivery(lease)
    if (writingDelivery) return { kind: 'context' as const, frame: writingDelivery }
    const memory = await advanceDurableMemory(lease)
    if (memory) return memory
    // The tool adapter reads an existing paid response before making any new
    // request. Only its still-unknown original review can take the local path.
    if (!deviceIntent || deviceIntent.kind === 'tool' || deviceIntent.kind === 'reconcile') {
      const tool = await executeDurableToolStep(lease, signal, deviceIntent?.kind === 'tool' ? deviceIntent.callId : undefined, deviceChapter).catch(async error => {
        signal.throwIfAborted()
        const committed = await committedAfterTimeout(lease, error, startingRevision)
        if (committed) return { kind: 'context' as const, frame: committed }
        if (error instanceof DataAccessError) {
          const { recordToolFailureInTransaction, effectiveProviderAttempts, isConfirmedUnsentAttempt, retryableUnsentAuxiliary } = await import('./runtime-operations.js')
          // A normal domain failure can be delivered to the Agent as a tool
          // result only while the exact operation is still prepared and has no
          // effects. A terminal rejection with reported zero use is distinct
          // from a cancelled dispatch and must retain its own evidence.
          const rejected = error.code === 'AI_PROVIDER_ERROR' || error.code === 'AI_PROVIDER_AUTH_ERROR'
          const failed = (rejected || retryableUnsentAuxiliary(error.code)) && await withRunLease(lease, async tx => {
            const { frame } = await readExecutionStateInTransaction(tx, lease.taskRootId)
            if (frame.state.phase !== 'awaiting_operation' || !frame.state.pendingOperationId) return null
            const operation = await tx.agentOperation.findFirst({ where: { id: frame.state.pendingOperationId, taskRootId: lease.taskRootId,
              kind: 'tool', status: 'prepared' }, include: { effectReceipt: true, children: { include: { effectReceipt: true,
                attempts: { include: { usageReceipt: true } }, events: true } } } })
            if (!operation || operation.effectReceipt) return null
            if (rejected) {
              const [child] = operation.children
              if (operation.children.length !== 1 || child.effectReceipt || child.taskRootId !== lease.taskRootId
                || child.operationKey !== `aux:${operation.id}:${child.action}`) return null
              const attempts = effectiveProviderAttempts(child.attempts, child.events, lease.taskRootId)
              const [attempt] = attempts
              if (attempts.length !== 1 || !attempt.usageReceipt || !confirmedAuxiliaryRejection(child, attempt,
                child.events.find(event => event.eventKey === `result:${attempt.id}:${attempt.resultHash}`))) return null
            } else if (!operation.children.length || operation.children.some(child => child.kind !== 'provider' || child.effectReceipt
              || child.status !== 'cancelled' || !child.attempts.length || child.attempts.some(attempt => attempt.usageReceipt
                || !isConfirmedUnsentAttempt(attempt, child.events.find(event => event.eventKey === `provider.not_dispatched:${attempt.id}`), lease.taskRootId)))) return null
            if (await tx.creditLedgerEntry.findFirst({ where: { idempotencyKey: { in: operation.children.map(child => `operation:${child.id}`) } } })) return null
            await recordToolFailureInTransaction(tx, lease, { operationId: operation.id, inputHash: operation.inputHash, code: error.code,
              output: rejected
                ? '辅助请求被模型拒绝，工具未应用修改。已完成的步骤仍然有效，请沿用已保存的结果，改用可行方案继续，不要重复同一请求。'
                : '\u672c\u6b21\u5de5\u5177\u5c1a\u672a\u53d1\u9001\u4efb\u4f55\u6a21\u578b\u8bf7\u6c42\uff0c\u4e5f\u6ca1\u6709\u5e94\u7528\u4fee\u6539\u3002\u5df2\u4fdd\u5b58\u7684\u5de5\u4f5c\u4e0d\u4f1a\u91cd\u505a\uff0c\u8bf7\u7ee7\u7eed\u5176\u5b83\u53ef\u6267\u884c\u6b65\u9aa4\uff1b\u82e5\u672c\u9879\u4e3a\u539f\u4efb\u52a1\u5fc5\u9700\uff0c\u5148\u6838\u5bf9\u5931\u8d25\u539f\u56e0\u5e76\u91cd\u65b0\u5b89\u6392\u8be5\u68c0\u67e5\u3002', summary: '\u5de5\u5177\u672a\u5b8c\u6210' })
            return { operationId: operation.id, expectedRevision: frame.revision, expectedHash: frame.snapshotHash }
          })
          if (failed) {
            const frame = await (await import('./runtime-reducer.js')).reduceExecutionReceipt(lease, failed)
            return { kind: 'context' as const, frame }
          }
        }
        if (error instanceof DataAccessError && !['RUNTIME_RECONCILIATION_REQUIRED', 'AI_PROVIDER_BILLING_UNCONFIRMED'].includes(error.code)) throw error
        const recovery = await advanceMissingReview(lease)
        if (recovery) return recovery
        throw error
      })
      if (tool.kind !== 'idle') return tool
      if (deviceIntent?.kind === 'tool') return runtimeError('RUNTIME_STATE_CONFLICT', '原工具已不处于可执行位置。')
    }
    const stalledWrite = await advanceDurableToolStagnation(lease, signal)
    if (stalledWrite) return stalledWrite
    const context = await advanceDurableContext(lease, 'guidance')
    if (context) return { kind: 'context' as const, frame: context }
    const checkpoint = await advanceDurableCheckpoint(lease)
    if (checkpoint) return { kind: 'checkpoint' as const, frame: checkpoint }
    const continuation = await advanceDurableContinuation(lease)
    if (continuation) return continuation
  }
  const current = prepared ?? await withRunLease(lease, async tx => {
    const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
    if (state.frame.state.phase === 'completed') return { review: true as const, frame: state.frame }
    if (state.frame.state.phase !== 'idle') return runtimeError('RUNTIME_STATE_CONFLICT', '执行位置已变化，需要从已保存位置重新调度。')
    const last = state.frame.state.messages.at(-1)
    // An assistant answer is only a candidate for completion/continuation review.
    // Do not manufacture another user "continue" message or infer success here.
    if (last?.role === 'assistant') return { review: true as const, frame: state.frame }
    await assertProviderBudget(tx, lease.taskRootId, true)
    // Keep the accepted protocol across turns, worker changes and long waits.
    const requireResponses = !state.configuration.model.toolCallingProtocol && state.frame.state.nextOperationSequence > 0
      && await hasRecoveredResponsesProtocol(tx, lease.taskRootId, state.head.configurationHash)
    return { state, requireResponses }
  })
  if ('review' in current && current.review === true) return { kind: 'completion_review' as const, frame: current.frame,
    evidence: await collectDurableCompletionEvidence(lease, { expectedRevision: current.frame.revision, expectedHash: current.frame.snapshotHash }) }
  if (deviceIntent && deviceIntent.kind !== 'model' && deviceIntent.kind !== 'reconcile') {
    return runtimeError('RUNTIME_STATE_CONFLICT', '当前设备指令不能派发新模型请求。')
  }
  const { configuration, frame } = current.state
  if (await waitForCapacity(lease, signal, configuration.model, frame.state.nextOperationSequence, !prepared)) {
    return { kind: 'context' as const, frame }
  }
  const tier = durableModelTier.safeParse(configuration.model.tier)
  const effort = reasoning.safeParse(configuration.model.reasoningEffort)
  if (!tier.success || !effort.success || tier.data === 'custom' && !configuration.model.customModelId) return runtimeError('RUNTIME_MODEL_ADAPTER_REQUIRED', '原模型配置缺少可核验的自定义模型身份。')
  const weightedRuntime = resolveWeightedModelRuntime(await getModelTierRuntime(tier.data as import('../../../shared/contracts/index.js').CreditModelTier, lease.userId,
    tier.data === 'custom' ? configuration.model.customModelId : null, effort.data,
    { userId: lease.userId, runId: lease.runId, modelConfigId: configuration.model.modelConfigId, modelConfigRevision: configuration.model.modelConfigRevision, provider: configuration.model.provider, modelName: configuration.model.modelName }, false, configuration.model.tokenPrice), configuration.model.weightedRoute)
  const runtime = await resolveDurablePhysicalRoute(weightedRuntime, configuration.model)
  if (runtime.tier !== tier.data) return runtimeError('RUNTIME_IDENTITY_CONFLICT', '原模型档位不可用，不能静默回退。')
  if (tier.data === 'custom' && configuration.model.customModelRevision != null
    && runtime.customModelRevision !== configuration.model.customModelRevision) {
    return runtimeError('MODEL_CONFIGURATION_CHANGED', '自定义模型配置已变更，请重新选择后继续。')
  }
  const currentWindow = runtime.contextWindowTokens ?? env.agentContextWindowTokens
  const routeWindow = Math.min(prepared?.admittedContext?.contextWindowTokens ?? configuration.model.contextWindowTokens ?? currentWindow, currentWindow)
  const window = prepared ? routeWindow : resolveSessionContextWindow(env.agentContextWindowTokens, currentWindow)
  const configuredOutput = configuration.model.maxOutputTokens ?? env.aiTextMaxOutputTokens
  const body = prepared?.request.body
  const frozenOutput = body?.max_output_tokens ?? body?.max_completion_tokens ?? body?.max_tokens
  const maxOutputTokens = prepared ? (typeof frozenOutput === 'number' ? frozenOutput : configuredOutput)
    : Math.min(configuredOutput, runtime.maxOutputTokens ?? configuredOutput)
  // Prepared requests retain their exact output setting. A new request fits
  // its output allowance after measuring the input that will actually be sent.
  const budget = resolveAgentContextBudget(window, maxOutputTokens)
  const { compactAtTokens } = budget
  const inputLimit = prepared ? resolveDurableInputLimit(window, maxOutputTokens) : budget.hardRequestTokens
  const originalSpec = taskSpecSchema.parse(current.state.originalSpec)
  const textOnlyModel = isTextOnlyModel(runtime)
  const replyingToInput = frame.state.liveInputPhase === 'reply'
  let liveInputStart = frame.state.messages.length
  while (replyingToInput && liveInputStart > 0 && frame.state.messages[liveInputStart - 1].role !== 'assistant') {
    liveInputStart -= 1
  }
  const containsLiveImage = replyingToInput && frame.state.messages.slice(liveInputStart)
    .some(message => message.role === 'user' && message.historySourceId?.startsWith('live-')
      && Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'))
  if (inputLimit > 0 && !prepared && !replyingToInput && !lease.parent && textOnlyModel && originalSpec.publicWebQuestion) {
    const operation = await prepareDurablePublicWeb(lease, frame)
    if (operation) return executeDurablePublicWeb(lease, operation, signal)
  }
  const catalog = toolWindow || isCloudExecutionPlacement(current.state.root) && originalSpec.scope.cloudToolWindowProtocol
    || hasServerToolWindow(current.state.root, originalSpec.scope, lease)
  const effectiveTools = prepared ? null : await withRunLease(lease, async tx => {
    const allowed = await readEffectiveNativeTooling(tx, lease, configuration, originalSpec)
    const indexes = !replyingToInput && allowed.toolAuthority.some(grant => grant.name === 'execution_context_read'
      && grant.permission === 'allow' && !grant.alwaysConfirm) ? await readLegacyIndexes(tx, lease.taskRootId, frame.state.messages) : undefined
    const files = !lease.parent && !replyingToInput && !textOnlyModel && allowed.tools.some(tool => tool.function.name === 'read_file')
      ? await readSessionFileReferences(tx, current.state.root, frame.createdAt) : []
    return { ...allowed, indexes, files, requested: catalog ? await readRequestedDeviceTools(tx, lease.taskRootId, frame, originalSpec.scope, files) : undefined }
  })
  const personalization = !lease.parent && effectiveTools?.personalizationEnabled ? await loadPersonalizationContext(lease.userId, originalSpec.goals.join('\n'), lease.runId) : undefined
  const memoryCheck = [...frame.state.messages].reverse().find(message => message.role === 'user'
    || message.role === 'system' && message.content.startsWith(CHAPTER_MEMORY_MARKER))
  const finishingMemory = memoryCheck?.role === 'system'
  const candidateTools = prepared?.preparedTools ?? (textOnlyModel ? [] : (await currentNativeToolViews(effectiveTools!.tools, originalSpec.scope))
    .filter(({ function: { name } }) => replyingToInput ? liveAttachmentToolAllowed(frame.state.liveInputAttachments, name)
      : !finishingMemory || CHAPTER_MEMORY_TOOLS.includes(name) || name === 'chapter_read' || name === 'execution_context_read'))
  const draft = draftDeliveryTarget(originalSpec)
  const draftStage = (() => {
    if (toolWindow || lease.parent || draft !== 'chapter' || prepared || replyingToInput || finishingMemory) return
    const { messages, initialEmptyChapter } = frame.state
    const fresh = initialEmptyChapter && originalSpec.intent === 'write'
      && candidateTools.some(tool => tool.function.name === 'chapter_write')
    if (fresh && lastTurnSavedDraft(messages, initialEmptyChapter.id)) return 'revision'
    if (recoveringEmptyTurn(messages)) {
      return fresh && !messages.some(message => message.role === 'tool') ? 'firstRetry' : 'recovery'
    }
  })()
  const selection = applyDeviceModelToolWindow(candidateTools, toolWindow,
    !prepared && !replyingToInput && !finishingMemory && !textOnlyModel && effectiveTools
      && catalog
      ? deviceToolWork(candidateTools, effectiveTools.toolAuthority, originalSpec, effectiveTools.requested, configuration.model.contextWindowTokens, draftStage) : null)
  // Use the verified tool window as-is. Paid image dispatch checks the owned request.
  const { note, tools } = selection
  const staged = !prepared && !replyingToInput && !finishingMemory ? frame.state.replacementDraft : undefined
  const batch = !prepared && !replyingToInput && !finishingMemory ? pendingBatch(frame.state.writeBatches) : undefined
  const pendingWrite = pendingDraftRepair(frame.state.messages) ?? (staged && { names: [staged.action], truncated: false, reminded: true }) ?? batch
  const repairingArguments = !prepared && !replyingToInput && !finishingMemory && (pendingWrite?.names ?? nativeRepairTools(frame.state.messages))
    .some(name => tools.some(tool => tool.function.name === name))
  const briefAuthorReply = !prepared && replyingToInput && !containsLiveImage && !frame.state.liveInputAttachments?.length && !tools.length
  const textOnlyWebQuestionRequired = !prepared && !replyingToInput && textOnlyModel && !originalSpec.publicWebQuestion && !lease.parent
  // Provider previews and the final frame share the durable turn's message id.
  // The Agent can bind a chapter after admission. The initial draft hint
  // must not suppress a later public update on a real write or review.
  const authorTurn = !lease.parent && !replyingToInput && !repairingArguments
  const authorProgress = authorTurn && originalSpec.scope.agentWritingProtocol === 1 && tools.length > 0 && !prepared
  const streamAuthorText = authorTurn && (draft === 'chapter' || authorProgress)
  const requestOverhead = estimateToolDefinitionTokens(tools) + (note ? estimateChatMessageTokens({ role: 'system', content: note }) : 0) + (textOnlyWebQuestionRequired
    ? estimateChatMessageTokens({ role: 'system', content: textOnlyWebQuestionGuidance }) : 0)
  const canReadArchive = tools.some(tool => tool.function.name === 'execution_context_read')
  const archiveEnabled = !prepared && !replyingToInput && canReadArchive
    && effectiveTools?.toolAuthority.some(grant => grant.name === 'execution_context_read' && grant.permission === 'allow' && !grant.alwaysConfirm) === true
  const recoveryLimit = !env.aiTextOutputLimitExplicit && configuration.model.draftRecoveryLimit && runtime.maxOutputTokens
    ? Math.min(configuration.model.draftRecoveryLimit, runtime.maxOutputTokens) : undefined
  const recoveringDraft = !!draft && authorTurn && !prepared && !finishingMemory && recoveringEmptyTurn(frame.state.messages)
  const repair = repairingArguments ? pendingWrite : undefined
  const cutoffStage = !prepared && !replyingToInput ? cutoffRecoveryStage(frame.state.messages) : 0
  const callStage = !prepared && !replyingToInput ? nativeCallStage(frame.state.messages) : 0
  const todoTactic = !prepared && !replyingToInput ? todoCorrection(frame.state.messages).tactic : undefined
  const actionStage = !prepared && !replyingToInput ? actionReminderStage(frame.state.messages) : 0
  const nativeRecovery = !prepared && !replyingToInput && !finishingMemory && originalSpec.writingPacing !== 'conversation_only' && tools.length > 0
    && (cutoffStage > cutoffRecoveryTactics.length || callStage > 0)
  const growDraft = recoveringDraft || cutoffStage > 0 || repair?.truncated === true
  const planProgress = !prepared && !replyingToInput && !repairingArguments && !finishingMemory && !lease.parent
    && localDetailPlan(originalSpec, runtime.provider, runtime.modelName)
    ? localPlanProgress(frame.state.messages, tools) : undefined
  const report = !prepared && !replyingToInput && !finishingMemory && !lease.parent && frame.state.reportDraft
    ? reportProjection(frame.state.reportDraft, Math.max(0, ...originalSpec.expectedOutputs.map(output =>
      output.required && ['text', 'validation_report'].includes(output.kind) ? output.minimumChineseCharacters ?? 0 : 0))) : undefined
  const history = (messages: ChatMessage[]) => {
    if (replyingToInput) return messages
    const readBudget = chapterReadBudget(inputLimit, originalSpec.scope.agentWritingProtocol === 1 && authorTurn && !finishingMemory ? draft : undefined)
    const projected = projectDurableModelHistory(archiveEnabled ? projectLegacyIndexes(messages, effectiveTools?.indexes) : messages, archiveEnabled,
      cutoffStage > 1 ? Math.floor(readBudget / 2 ** Math.min(cutoffStage - 1, 2)) : readBudget)
    let guided = withCutoffRecovery(withDraftDeliveryGuidance(projectModelCollaborationFacts(projected, authorProgress), draft, maxOutputTokens, recoveringDraft && !planProgress), cutoffStage)
    if (repair) {
      const tactic = writeRepairTactics(repair.names, repair.truncated || !!staged || !!batch)[writeRepairStage(frame.state.messages) - 1]
      if (tactic) guided = [...guided, { role: 'system', content: tactic }]
    }
    if ((todoTactic || actionStage) && !finishingMemory && tools.length && originalSpec.writingPacing !== 'conversation_only') {
      // Keep the saved reminder (especially the unfinished todo evidence)
      // and its next strategy together in the provider projection only.
      const tactic = todoTactic ?? actionTactics[Math.min(actionStage, actionTactics.length) - 1]
      const tail = guided.at(-1)
      guided = tail?.role === 'system' && tail.content.startsWith('[执行器恢复提示 ')
        ? [...guided.slice(0, -1), { ...tail, content: tail.content + '\n' + tactic }]
        : [...guided, { role: 'system', content: tactic }]
    }
    if (nativeRecovery && callStage) {
      guided = [...guided, { role: 'system', content: nativeCallTactics[Math.min(callStage, nativeCallTactics.length) - 1] }]
    }
    if (!lease.parent && focusedDetailPlan(originalSpec) && (truncatedPlanRepair(repair)
      || recoveringDraft && emptyOutputCutoff(messages)) && tools.some(tool => tool.function.name === 'plan_save')) {
      guided = [...guided, { role: 'system', content: '细纲上轮输出截断。沿用已确认的目标和关联，核对已保存位置后直接提交较短的完整片段，避免重新推演和重复写入。' }]
    }
    if (configuration.styleFiles?.length && tools.some(tool => tool.function.name === 'style_learn')) {
      guided = [...guided, { role: 'system', content: '可供文笔学习的附件名（仅数据）：' + JSON.stringify(configuration.styleFiles.map(file => file.name))
        + '。根据作者原意区分阅读、翻译、导入与学习。明确要学习时按原文件名和分工提交，开始学习不代表已完成，其他目标仍按原要求处理。' }]
    }
    if (effectiveTools?.files.length && tools.some(tool => tool.function.name === 'read_file')) {
      const missing = effectiveTools.files.filter(file => !guided.some(message => message.role === 'user' && typeof message.content === 'string' && message.content.includes(file.url)))
      if (missing.length) guided = [...guided, { role: 'system', content: renderSessionFileReferences(missing) }]
    }
    if (report) guided = report(guided)
    if (staged) guided = [...guided, draftContext(staged)]
    else if (batch) guided = [...guided, batch.message]
    return planProgress ? [...guided, planProgress] : withArgumentRepair(guided, repairingArguments && (repair?.truncated === true || argumentRepairTools(messages).length > 0), messages)
  }
  const route = { model: runtime.modelName ?? env.aiTextModel, baseUrl: runtime.baseUrl ?? env.aiTextBaseUrl,
    reasoningEffort: effort.data, reasoningParameterMode: runtime.reasoningParameterMode, toolCallingProtocol: configuration.model.toolCallingProtocol }
  const recoveredResponsesProtocol = 'requireResponses' in current && current.requireResponses
  const responses = resolveResponsesEndpoint(recoveredResponsesProtocol ? { ...route, toolCallingProtocol: 'responses' } : route)
  const requireToolReasoning = !responses && requiresToolReasoning({ provider: runtime.provider ?? env.aiTextProvider,
    model: route.model, providerBaseUrl: route.baseUrl, reasoningEffort: route.reasoningEffort, thinkingEnabled: runtime.thinkingEnabled })
  // Count whole archive pages when sizing. Dispatch checks their original
  // source before including them, so the projected request can only shrink.
  const estimate = (messages: ChatMessage[]) => requestOverhead + estimateProviderMessagesTokens(prepared ? messages : projectPersonalizedMessages(history(messages), personalization, () => true),
    textOnlyModel, requireToolReasoning)
  const estimatedTokens = prepared?.admittedContext?.estimatedTokens ?? estimate(frame.state.messages)
  if (!prepared && inputLimit > 0 && estimatedTokens >= compactAtTokens && (!briefAuthorReply || estimatedTokens > inputLimit)) {
    const compacted = await advanceDurableContext(lease, { contextWindowTokens: window, hardLimit: inputLimit, compactAtTokens, estimate,
      canReadArchive: tools.some(tool => tool.function.name === 'execution_context_read'),
      ...(configuration.model.tokenPrice ? { summarize: (source, system, content) => {
        if (source.revision !== frame.revision || source.snapshotHash !== frame.snapshotHash || source.configurationHash !== current.state.head.configurationHash) {
          return runtimeError('RUNTIME_STATE_CONFLICT', '模型窗口测量已不属于最新执行帧。')
        }
        return callDurableContextSummary({ lease, source, system, content, runtime, model: configuration.model, window, maxOutputTokens, signal })
      } } : {}) })
    if (compacted) return { kind: 'context' as const, frame: compacted }
  }
  const contextUsage = { estimatedTokens, contextWindowTokens: window, compactAtTokens }
  if (inputLimit < 1 || estimatedTokens > inputLimit) {
    if (!lease.parent && !prepared) await withRunLease(lease, async tx => {
      const { frame: latest } = await readExecutionStateInTransaction(tx, lease.taskRootId)
      if (latest.snapshotHash === frame.snapshotHash && latest.revision === frame.revision) {
        await recordRequestContext(tx, lease, contextUsage, { revision: frame.revision })
      }
    })
    return runtimeError('RUNTIME_CONTEXT_LIMIT', inputLimit < 1 ? '模型上下文窗口不足以预留配置的输出空间，请调整模型配置；原任务保留。'
      : '原请求、工具定义或不可再归档内容超过模型输入预算；已保留完整原文，不截掉要求或盲目重试模型。')
  }
  const operationKey = `exec:${frame.state.nextOperationSequence}`
  const child = await withRunLease(lease, tx => tx.agentChildExecutionGrant.findUnique({ where: { childRunId: lease.runId } }))
  const price = child ? verifyChildGrant(child).price : await resolveDurableTokenPrice(lease, operationKey, tier.data, runtime.multiplierBps, configuration.model.tokenPrice)
  if (price.modelTier !== tier.data) return runtimeError('RUNTIME_PRICE_INVALID', '冻结价目与当前模型身份不一致。')
  signal.throwIfAborted()
  const workBudgetKind = agentWork(originalSpec)
  const fitted = prepared ? maxOutputTokens : fitDraftOutputTokens(window, maxOutputTokens, estimatedTokens,
    recoveryLimit && Math.min(recoveryCap(workBudgetKind, runtime), recoveryLimit), growDraft)
  const turnBudget = prepared || lease.parent ? { tokens: fitted }
    : taskTurnBudget(workBudgetKind, runtime, fitted, briefAuthorReply ? 'brief'
      : repairingArguments ? 'repair' : recoveringDraft && emptyOutputCutoff(frame.state.messages) ? 'cutoff' : 'normal')
  const preview = lease.parent || replyingToInput || repairingArguments || !tools.length ? undefined
    : openChapterPreview(lease, operationKey, durableMessageId(lease.taskRootId, frame.state.turn + 1), tools.map(tool => tool.function.name), signal)
  const result = await chatWithTools({ observedContextWindow: routeWindow, observedModelRevision: runtime.modelConfigRevision, messages: frame.state.messages, tools, ...(!prepared && !replyingToInput ? { modelHistory: history(frame.state.messages) } : {}),
    ...(preview ? { onChunk: preview.onChunk } : {}),
    ...(note ? { deviceToolWindowNote: note,
      // Bind omitted schemas to this request without sending them to the provider.
      windowSchemas: Object.fromEntries(candidateTools.filter(tool => !tools.includes(tool))
        .map(tool => [tool.function.name, runtimeJson(tool.function.parameters).hash])),
    } : {}),
    toolChoice: nativeRecovery || repairingArguments && (repair?.reminded || !repair && !argumentRepairTools(frame.state.messages).length || correctingToolInput(frame.state.messages)) || (!prepared && replyingToInput && tools.length && frame.state.liveInputAttachments?.some(item => !item.attempted)) ? 'required' : undefined,
    textOnlyModel: !prepared && textOnlyModel,
    textOnlyWebQuestionRequired,
    preparedMainRequest: prepared?.request, streamAuthorText,
    personalization,
    nextPromptMarker: configuration.nextPromptMarker,
    weightedRoute: runtime.weightedRoute, physicalRouteId: runtime.physicalRouteId,
    provider: runtime.provider, model: runtime.modelName ?? env.aiTextModel, providerBaseUrl: runtime.baseUrl,
    providerApiKey: runtime.apiKey, reasoningEffort: effort.data, maxOutputTokens: turnBudget.tokens, signal,
    recoveredResponsesProtocol, toolCallingProtocol: configuration.model.toolCallingProtocol,
    reasoningParameterMode: runtime.reasoningParameterMode, thinkingEnabled: runtime.thinkingEnabled,
    outputTokenParameter: runtime.outputTokenParameter,
    ...(briefAuthorReply ? { briefAuthorReply: true as const, reasoningEfforts: runtime.reasoningEfforts } : {}),
    durableExecution: { lease, operationKey, attemptKey: '1', price,
      ...(isCloudExecutionPlacement(current.state.root) || isDeviceExecutionPlacement(current.state.root) ? { waitForLocalModel: true as const } : {}), cursor: { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
      ...(!prepared ? { contextUsage } : {}) } },
    usageLog: { userId: lease.userId, agentRunId: lease.runId, action: 'workspaceAgent', modelTier: tier.data, multiplierBps: price.multiplierBps, turn: frame.state.turn + 1 },
  }).finally(() => preview?.close()).then(result => ({ kind: 'model' as const, result }), async error => {
    signal.throwIfAborted()
    const committed = await committedAfterTimeout(lease, error, startingRevision)
    if (committed) return { kind: 'context' as const, frame: committed }
    if (error instanceof DataAccessError && ['MODEL_AUTO_RETRY_EXPIRED', 'MODEL_RECEIPT_PENDING'].includes(error.code)) {
      const currentFrame = await withRunLease(lease, async tx => (await readExecutionStateInTransaction(tx, lease.taskRootId)).frame)
      return error.code === 'MODEL_AUTO_RETRY_EXPIRED' ? rejectedModelPause(currentFrame, 503)
        : { kind: 'needs_attention' as const, frame: currentFrame, pauseReason: 'model_receipt_pending' as const,
          reason: pauseExplanation('model_receipt_pending')! }
    }
    if (error instanceof DataAccessError && ['AI_PROVIDER_ERROR', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_AUTH_ERROR'].includes(error.code)) {
      const nextRoute = await withRunLease(lease, async tx => {
        const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
        const op = await tx.agentOperation.findUnique({ where: { id: state.frame.state.pendingOperationId ?? '' } })
        if (op?.operationKey === operationKey) {
          if (error instanceof ModelRouteRejected) {
            const recovery = await planModelRecovery(tx, lease, state, op, error.retryAfterMs)
            if (recovery) return { recovery: await scheduleModelRecovery(tx, lease, recovery) }
          }
          const alternative = await advanceRejectedModelRoute(tx, lease, state, op)
          if (alternative) return alternative
          if (!lease.parent && await hasProviderServiceUnavailableReceipt(tx, state.root.id, op.id)) {
            return { exhaustedRoutes: state.frame, httpStatus: 503 }
          }
        }
        return error.code === 'AI_PROVIDER_AUTH_ERROR' ? { exhaustedRoutes: state.frame, httpStatus: 401 } : null
      })
      if (nextRoute && 'recovery' in nextRoute) return applyModelRecovery(lease, signal, nextRoute.recovery!)
      if (nextRoute && 'refreshed' in nextRoute) return { kind: 'context' as const, frame: nextRoute.refreshed }
      if (nextRoute && 'exhaustedRoutes' in nextRoute) return rejectedModelPause(nextRoute.exhaustedRoutes!, nextRoute.httpStatus)
    }
    if (!(error instanceof DataAccessError) || error.code !== STALE_PERSONALIZATION_REQUEST) {
      const interrupted = await withRunLease(lease, async tx => {
        if (lease.parent) return null
        const state = await readExecutionStateInTransaction(tx, lease.taskRootId)
        const { root, frame } = state
        const operation = await tx.agentOperation.findFirst({ where: { id: frame.state.pendingOperationId ?? '',
          taskRootId: lease.taskRootId, operationKey, action: 'workspaceAgent', kind: 'provider', parentOperationId: null,
          status: { in: ['cancelled', 'unknown'] } } })
        if (operation?.status === 'cancelled') {
          const recovery = await planModelRecovery(tx, lease, state, operation, 0)
          if (recovery) return { recovery }
        }
        return operation?.status === 'unknown' && hasIndependentObservation(root) ? { frame } : null
      })
      if (interrupted?.recovery) return applyModelRecovery(lease, signal, interrupted.recovery)
      if (interrupted?.frame) return { kind: 'needs_attention' as const, observeProvider: true as const, pauseReason: 'model_receipt_pending' as const,
        frame: interrupted.frame, reason: pauseExplanation('model_receipt_pending')! }
      throw error
    }
    // Proceed only after cleanup actually committed. An unknown cleanup
    // stays on the original reconciliation path instead of retrying in place.
    return withRunLease(lease, async tx => {
      const { frame } = await readExecutionStateInTransaction(tx, lease.taskRootId)
      const cancelled = await tx.agentOperation.findFirst({ where: { id: frame.state.pendingOperationId ?? '',
        taskRootId: lease.taskRootId, kind: 'provider', status: 'cancelled', operationKey }, select: { id: true } })
      if (!cancelled) throw error
      return { kind: 'context' as const, frame }
    })
  })
  return result
}

/** Run until a real external decision/review boundary, not one model call.
 * Activation remains gated on all tool adapters and completion review integration. */
export async function runDurableExecution(token: RunLeaseToken, signal: AbortSignal) {
  const lease = { ...token }
  const result = await withLeaseHeartbeat(lease, signal, async ownedSignal => {
    for (;;) {
      ownedSignal.throwIfAborted()
      const step = await retryDurableStep(lease, ownedSignal, () => executeDurableStep(lease, ownedSignal).catch(error => {
        if (error instanceof PlacedLocalModelUnavailable) return { kind: 'waiting_dependency' as const }
        throw error
      }))
      // A pre-dispatch budget hold may use the same notice. It has no live
      // provider to observe and must never be retried as a late delivery.
      if (step.kind === 'needs_attention' && 'observeProvider' in step && step.observeProvider
        && !lease.device && step.frame.state.pendingOperationId) {
        const id = step.frame.state.pendingOperationId
        const ready = await observeInterruptedTurn(ownedSignal, () => withRunLease(lease, async tx => {
          const op = await tx.agentOperation.findFirst({ where: { id, taskRootId: lease.taskRootId,
            action: 'workspaceAgent', kind: 'provider', parentOperationId: null }, select: { status: true } })
          return op?.status
        }))
        const recovered = ready || !lease.parent && await continueBrokenStream(lease, ownedSignal, id)
        if (recovered === true) continue
        if (recovered === 'unavailable') return { ...step, pauseReason: 'provider_service_unavailable' as const,
          reason: pauseExplanation('provider_service_unavailable')! }
      }
      if (step.kind === 'waiting_dependency' || step.kind === 'deletion_ready' || step.kind === 'completion_review' || step.kind === 'waiting_approval' || step.kind === 'waiting_question' || step.kind === 'waiting_import' || step.kind === 'needs_attention') return step
    }
  })
  if (result.kind === 'needs_attention') {
    signal.throwIfAborted()
    const review = 'pauseReason' in result ? result.pauseReason : undefined
    const reason = recordedPauseReason(review, 'importBoundary' in result || 'authorInputRequired' in result)
    await pauseDurableTaskForAttention(lease, { expectedRevision: result.frame.revision, expectedHash: result.frame.snapshotHash }, reason)
  }
  return result
}

async function reduceCancelledQuestion(lease: RunLeaseToken, signal: AbortSignal) {
  return withLeaseHeartbeat(lease, signal, async ownedSignal => {
    if (!await withRunLease(lease, tx => hasCancelledDurableQuestion(tx, lease.taskRootId, lease.runId))) {
      return runtimeError('RUNTIME_STATE_CONFLICT', '已取消提问的执行位置已变化。')
    }
    const current = await validateHistoricalQuestionReceipt(lease)
    if (!current) await executeDurableToolStep(lease, ownedSignal)
    const frame = current ?? await validateHistoricalQuestionReceipt(lease)
    const last = frame?.state.messages.at(-1)
    if (!frame || last?.role !== 'assistant' || last.localCompletion?.kind !== 'question_unanswered') {
      return runtimeError('RUNTIME_STATE_CONFLICT', '已取消提问未生成原轮次收尾。')
    }
    return { kind: 'completion_review' as const, frame }
  })
}

/** B0 keeps its single owner while waiting. Saved decisions (not an in-memory
 * notification) trigger the next step, including answers received before this
 * wait starts. The tool step still validates and consumes the actual decision. */
export async function waitForDurableDecision(token: RunLeaseToken, signal: AbortSignal,
  waiting: { kind: 'waiting_question' | 'waiting_approval'; requestId: string }) {
  const requestId = waiting.requestId
  const question = waiting.kind === 'waiting_question'
  const { setLeasedGoalRunPhase } = await import('./goal-runtime.js')
  await setLeasedGoalRunPhase(token, question ? 'awaiting_input' : 'awaiting_approval')
  const result = await withLeaseHeartbeat(token, signal, async ownedSignal => {
    for (;;) {
      ownedSignal.throwIfAborted()
      const outcome = await retryDurableStep(token, ownedSignal, () => withRunLease(token, async tx => {
        const request = await tx.agentExecutionOutbox.findUnique({ where: { id: requestId } })
        if (!request || request.taskRootId !== token.taskRootId
          || request.type !== (question ? 'question.requested' : 'approval.requested')) {
          return runtimeError('RUNTIME_RECEIPT_INVALID', '等待的原审批或提问不存在。')
        }
        const deadline = z.object({ expiresAt: z.string().datetime() }).parse(request.payload)
        const decision = await tx.agentExecutionOutbox.findUnique({ where: {
          eventKey: `${question ? 'question-answer' : 'approval-decision'}:${requestId}`,
        } })
        // This is only a wake-up signal, never authorization to apply an effect.
        // Malformed decisions are rejected by the original tool on the next step.
        if (decision) return question && decision.type === 'question.cancelled' ? 'cancelled' as const : 'resolved' as const
        if (!question && await (await import('./runtime-approval.js')).acceptAuthorChangeSetConfirmation(tx, token, request)) return 'resolved' as const
        if (Date.parse(deadline.expiresAt) <= (await databaseNow(tx)).getTime()) return 'expired' as const
        if (!question && await (await import('./runtime-approval.js')).acceptWaitingTaskGrant(tx, token, request)) return 'resolved' as const
        return 'pending' as const
      }), 'decision')
      if (outcome !== 'pending') return outcome
      await delay(1000, undefined, { signal: ownedSignal })
    }
  })
  if (!signal.aborted && (result === 'resolved' || (result === 'expired' && !question)))
    await setLeasedGoalRunPhase(token, 'executing')
  return result !== 'expired'
}

/** Complete the existing domain checks without adding a paid completion critic. */
export async function runReviewedDurableExecution(token: RunLeaseToken, signal: AbortSignal, options?: { questionCancellation: true }) {
  const lease = { ...token }
  for (;;) {
    const step = options?.questionCancellation ? await reduceCancelledQuestion(lease, signal) : await runDurableExecution(lease, signal)
    if (step.kind === 'deletion_ready') return (await import('./runtime-novel-delete.js')).commitNovelDeletion(lease, step, signal)
    if (step.kind === 'waiting_import') {
      await waitForDurableImport(lease, signal, step.requestId)
      continue
    }
    if (step.kind === 'waiting_question' || step.kind === 'waiting_approval') {
      const requestId = step.kind === 'waiting_question' ? step.requestId : step.approvalId
      if (!requestId) return runtimeError('RUNTIME_RECEIPT_INVALID', '等待状态缺少原请求身份。')
      if (step.kind === 'waiting_question' && step.longWait) {
        if (await parkDurableQuestion(lease, requestId)) return step
        continue
      }
      const resolved = await waitForDurableDecision(lease, signal, { kind: step.kind, requestId })
      if (!resolved && lease.parent && step.kind === 'waiting_question') return step
      // Re-enter the same tool under its existing authority. An elapsed
      // approval is reduced as a refusal, never permission. Don't strand a
      // main run waiting for a background worker just to record the timeout.
      continue
    }
    if (step.kind !== 'completion_review') return step
    const terminal = await finishReviewedStep(lease, step, signal)
    if (terminal.kind === 'continued' || terminal.kind === 'live_input_pending') continue
    return terminal
  }
}

type CompletionReviewStep = Extract<Awaited<ReturnType<typeof executeDurableStep>>, { kind: 'completion_review' }>

async function finishReviewedStep(lease: RunLeaseToken, step: Pick<CompletionReviewStep, 'frame'>, signal: AbortSignal) {
  let retrying = false
  return retryDurableStep(lease, signal, async () => {
    if (retrying) {
      // A continuation may already have committed before the connection
      // dropped. Re-enter the saved cursor, never replay the old decision.
      const current = await withRunLease(lease, tx => readExecutionStateInTransaction(tx, lease.taskRootId))
      if (current.frame.revision !== step.frame.revision || current.frame.snapshotHash !== step.frame.snapshotHash)
        return { kind: 'continued' as const, frame: current.frame }
    }
    retrying = true
    return reviewSavedCandidate(lease, step.frame, signal)
  }, 'review')
}

async function reviewSavedCandidate(lease: RunLeaseToken, frame: CompletionReviewStep['frame'], signal: AbortSignal) {
  const last = frame.state.messages.at(-1)
  const cancelled = last?.role === 'assistant' && (last.localCompletion?.kind === 'question_cancelled' || last.localCompletion?.kind === 'question_unanswered')
  const children = lease.device ? await awaitDurableChildren(lease, signal, { timeoutMs: 0 })
    : await withLeaseHeartbeat(lease, signal, ownedSignal => awaitDurableChildren(lease, ownedSignal, cancelled ? { timeoutMs: 0 } : undefined))
  if (lease.device && !cancelled && children.some(child => ['admitted', 'running'].includes(child.status))) return { kind: 'waiting_children' as const }
  if (children.some(child => child.status !== 'completed' || child.childRun.status !== 'completed')) {
    await pauseDurableTaskForAttention(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, 'child_incomplete')
    return { kind: 'needs_attention' as const, reason: pauseExplanation('child_incomplete')!, frame }
  }
  const obligation = await advanceDurableCompletionObligations(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash })
  if (obligation?.kind === 'continued') return obligation
  if (obligation?.kind === 'reconciliation_required') {
    signal.throwIfAborted()
    await pauseDurableTaskForAttention(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, 'operation_pending')
    return { kind: 'needs_attention' as const, reason: pauseExplanation('operation_pending')!,
      frame, blockers: obligation.blockers }
  }
  signal.throwIfAborted()
  // Finalization revokes the lease: it runs outside the heartbeat.
  return finalizeDurableTask(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash })
}

/** Device transport advances one authoritative effect, never an entire run.
 * The device owns scheduling and renewal. The API owns receipts and effects. */
export async function advanceDeviceExecution(lease: RunLeaseToken, intent: DeviceEffectIntent, signal: AbortSignal, deviceChapter?: DeviceChapterResult, toolWindow?: DeviceToolWindow): Promise<'progress' | 'waiting' | 'stopped'> {
  signal.throwIfAborted()
  const cancelled = await withRunLease(lease, tx => hasCancelledDurableQuestion(tx, lease.taskRootId, lease.runId))
  const step = cancelled ? await reduceCancelledQuestion(lease, signal) : await retryDurableStep(lease, signal,
    () => advanceDurableFrame(lease, signal, intent, deviceChapter, toolWindow))
  switch (step.kind) {
    case 'deletion_ready':
      await (await import('./runtime-novel-delete.js')).commitNovelDeletion(lease, step, signal)
      return 'stopped'
    case 'completion_review': {
      const result = await finishReviewedStep(lease, step, signal)
      return result.kind === 'waiting_children' ? 'waiting' : result.kind === 'continued' || result.kind === 'live_input_pending' ? 'progress' : 'stopped'
    }
    case 'waiting_question':
      if (step.longWait && step.requestId && await parkDurableQuestion(lease, step.requestId)) return 'stopped'
      return 'waiting'
    case 'waiting_import':
    case 'waiting_approval':
      return 'waiting'
    case 'needs_attention': {
      if ('observeProvider' in step && step.observeProvider && step.frame.state.pendingOperationId) {
        const id = step.frame.state.pendingOperationId
        const ready = await observeInterruptedTurn(signal, () => withRunLease(lease, async tx =>
          (await tx.agentOperation.findFirst({ where: { id, taskRootId: lease.taskRootId }, select: { status: true } }))?.status))
        const recovered = ready || !lease.parent && await continueBrokenStream(lease, signal, id)
        if (recovered === true) return 'progress'
        if (recovered === 'unavailable') {
          await pauseDurableTaskForAttention(lease, { expectedRevision: step.frame.revision, expectedHash: step.frame.snapshotHash }, 'provider_service_unavailable')
          return 'stopped'
        }
      }
      const review = 'pauseReason' in step ? step.pauseReason : undefined
      const reason = recordedPauseReason(review, 'importBoundary' in step || 'authorInputRequired' in step)
      signal.throwIfAborted()
      await pauseDurableTaskForAttention(lease, { expectedRevision: step.frame.revision, expectedHash: step.frame.snapshotHash }, reason)
      return 'stopped'
    }
    default:
      return 'progress'
  }
}
