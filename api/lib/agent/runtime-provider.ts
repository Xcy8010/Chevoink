import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import type { ChatCompletionResult } from '../ai-service.js'
import { isRuntimeSerializationConflict, runtimeError, runtimeJson } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { markProviderDispatched, markProviderNotDispatched, prepareProviderAttempt, recordProviderResult, recordProviderUsage, type ProviderUsageObservation } from './runtime-operations.js'
import { preparePricedProviderOperation, settleProviderOperation, type DurableTokenPrice } from './runtime-settlement.js'
import { durableChatResultSchema } from './runtime-common.js'
import { prepareModelCursorOperation, type ModelExecutionCursor } from './runtime-model-cursor.js'
import { reduceExecutionReceipt } from './runtime-reducer.js'
import { prepareAuxiliaryModelOperation, type AuxiliaryModelStep } from './runtime-auxiliary-model.js'
import { observeGoalUsage } from './goal-budget.js'
import { readGoalExecution } from './goal-fence.js'
import { estimateProviderRequestTokens } from './context-budget.js'
import { DataAccessError } from '../prisma.js'
import { LocalModelTransportError } from '../local-model-broker.js'
import { argumentRepairTools, pendingDraftRepair } from './tool-turn-history.js'
import { persistProviderPreview } from './runtime-provider-preview.js'
import { providerRequestOutputLimit } from '../ai-responses-route.js'
import { SEMANTIC_ACTION, prepareSemanticModelOperation, type SummarySource } from './runtime-semantic-cursor.js'

export class PlacedLocalModelUnavailable extends LocalModelTransportError {
  constructor(cause: LocalModelTransportError) {
    super(false, cause.message, true)
  }
}

export type DurableChatExecution = { lease: RunLeaseToken; operationKey: string; attemptKey: string; parentOperationId?: string; cursor?: ModelExecutionCursor;
  auxiliaryStep?: AuxiliaryModelStep;
  summarySource?: SummarySource;
  waitForLocalModel?: true;
  /** Server-frozen admission price, never sourced from model output. */
  price?: DurableTokenPrice }
const resultSchema = durableChatResultSchema

/** Exact serialized body/route, excluding credentials. A replay never requests the provider again. */
export async function beginDurableChat(input: {
  execution: DurableChatExecution; streamAuthorText?: boolean; userId: string; agentRunId?: string | null; action: string;
  provider: string; model: string; request: Prisma.InputJsonValue; price: DurableTokenPrice;
  admit: () => Promise<void>
}) {
  const execution = { ...input.execution, lease: { ...input.execution.lease }, ...(input.execution.cursor ? { cursor: { ...input.execution.cursor } } : {}),
    ...(input.execution.summarySource ? { summarySource: { ...input.execution.summarySource } } : {}) }
  if (input.userId !== execution.lease.userId || (input.agentRunId && input.agentRunId !== execution.lease.runId)) {
    runtimeError('RUNTIME_SCOPE_MISMATCH', '模型调用与执行租约主体不一致。')
  }
  const request = runtimeJson(input.request).value
  const operationInput = {
    key: execution.operationKey, action: input.action, request, price: input.price, parentOperationId: execution.parentOperationId,
  }
  if (Boolean(execution.parentOperationId) !== Boolean(execution.auxiliaryStep) || execution.auxiliaryStep && (execution.cursor || execution.attemptKey !== '1')) return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '独立模型步骤必须使用唯一尝试，不能伪装主模型或绕过未知结果重试。')
  if (Boolean(execution.summarySource) !== (input.action === SEMANTIC_ACTION) || execution.summarySource
    && (execution.cursor || execution.auxiliaryStep || execution.parentOperationId || execution.attemptKey !== '1')) {
    return runtimeError('RUNTIME_EFFECT_NOT_AUTHORIZED', '上下文摘要只能使用原帧的一次独立尝试。')
  }
  const prepared = execution.cursor ? await prepareModelCursorOperation(execution.lease, execution.cursor, operationInput) : undefined
  const operation = prepared?.operation ?? (execution.summarySource
    ? await prepareSemanticModelOperation(execution.lease, execution.summarySource, operationInput)
    : execution.parentOperationId && execution.auxiliaryStep
      ? await prepareAuxiliaryModelOperation(execution.lease, { ...operationInput, parentOperationId: execution.parentOperationId, step: execution.auxiliaryStep })
      : await preparePricedProviderOperation(execution.lease, operationInput))
  const attempt = await prepareProviderAttempt(execution.lease, { operationId: operation.id, attemptKey: execution.attemptKey, provider: input.provider, model: input.model, request, ...(execution.auxiliaryStep ? { retryUnsentAuxiliary: true } : {}) })
  const pending = prepared?.pending
  const identity = { userId: input.userId, attemptId: attempt.id, requestHash: attempt.requestHash }
  const goalContext = await readGoalExecution(input.userId, execution.lease.runId)
  const goalUsageKey = `durable:${attempt.id}`
  const withSettlement = async (result: ChatCompletionResult): Promise<ChatCompletionResult> => {
    const billing = await settleProviderOperation({ ...identity, lease: execution.lease })
    await observeGoalUsage(goalUsageKey, { inputTokens: result.usage.promptTokens, outputTokens: result.usage.completionTokens,
      creditsMilli: billing.status === 'settled' ? billing.chargedMilli : 0, status: billing.status === 'settled' ? 'known' : 'unknown' })
    if (pending) await reduceExecutionReceipt(execution.lease, { expectedRevision: pending.revision, expectedHash: pending.snapshotHash, operationId: operation.id })
    return { ...result, billing }
  }
  let replay: ChatCompletionResult | undefined
  if (attempt.status === 'succeeded') {
    const parsed = z.object({ outcome: z.literal('succeeded'), result: resultSchema }).strict().safeParse(attempt.result)
    if (!parsed.success || !attempt.resultHash || runtimeJson(attempt.result).hash !== attempt.resultHash) {
      return runtimeError('RUNTIME_RECEIPT_INVALID', '已完成模型回执不能安全恢复。')
    }
    if (execution.auxiliaryStep || execution.summarySource) await withRunLease(execution.lease, async tx => {
      const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` } })
      if (!event || event.taskRootId !== execution.lease.taskRootId || event.operationId !== operation.id || event.type !== 'provider.result.recorded'
        || runtimeJson(event.payload).hash !== runtimeJson({ attemptId: attempt.id, status: 'succeeded', resultHash: attempt.resultHash }).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '独立模型结果缺少匹配的持久事件。')
    })
    replay = await withSettlement(parsed.data.result)
  } else if (attempt.status === 'failed' || attempt.status === 'cancelled') {
    if (!attempt.result || !attempt.resultHash) return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原失败模型请求尚无完整回执，不能自动重新请求。')
    // Execution failure is a terminal receipt, not an unknown dispatch. Replay
    // only the original owned/hash-bound error; its accounting may still be
    // unknown and is never settled or released by this readonly path.
    const terminal = await withRunLease(execution.lease, async tx => {
      const saved = await tx.agentProviderAttempt.findFirst({ where: { id: attempt.id, operationId: operation.id,
        operation: { taskRootId: execution.lease.taskRootId } }, include: { operation: true } })
      if (!saved || saved.operationId !== operation.id || saved.operation.taskRootId !== execution.lease.taskRootId
        || saved.status !== attempt.status || saved.operation.status !== saved.status
        || !saved.requestSnapshot || saved.requestHash !== attempt.requestHash || runtimeJson(saved.requestSnapshot).hash !== saved.requestHash
        || !saved.operation.inputSnapshot || runtimeJson(saved.operation.inputSnapshot).hash !== saved.operation.inputHash
        || !saved.resultHash || runtimeJson(saved.result).hash !== saved.resultHash) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '原失败模型回执不能安全恢复。')
      }
      const failed = z.object({ outcome: z.literal('failed'), result: z.object({ httpStatus: z.number().int().min(100).max(599),
        responsesRequired: z.literal(true).optional(), code: z.literal('AI_PROVIDER_QUOTA_EXCEEDED').optional(), cleanQuotaRefusal: z.literal(true).optional() }).strict() }).strict()
      const cancelled = z.object({ outcome: z.literal('cancelled'), result: z.object({ code: z.string().min(1).max(96).regex(/^[A-Z0-9_]+$/),
        dispatched: z.literal(false) }).strict() }).strict()
      const parsed = saved.status === 'failed' ? failed.safeParse(saved.result) : cancelled.safeParse(saved.result)
      if (!parsed.success || saved.status === 'failed' && !saved.dispatchedAt || saved.status === 'cancelled' && saved.dispatchedAt) {
        return runtimeError('RUNTIME_RECEIPT_INVALID', '原失败模型回执状态不一致。')
      }
      const unsent = parsed.data.outcome === 'cancelled'
      const code = parsed.data.outcome === 'cancelled' ? parsed.data.result.code : parsed.data.result.code
        ?? (parsed.data.result.httpStatus === 401 ? 'AI_PROVIDER_AUTH_ERROR'
            : [408, 504].includes(parsed.data.result.httpStatus) ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_ERROR')
      const eventKey = unsent ? `provider.not_dispatched:${saved.id}` : `result:${saved.id}:${saved.resultHash}`
      const event = await tx.agentExecutionOutbox.findUnique({ where: { eventKey } })
      const expected = unsent ? { attemptId: saved.id, requestHash: saved.requestHash, code, resultHash: saved.resultHash }
        : { attemptId: saved.id, status: 'failed', resultHash: saved.resultHash }
      if (!event || event.taskRootId !== execution.lease.taskRootId || event.operationId !== operation.id || event.runId !== saved.runId
        || event.type !== (unsent ? 'provider.not_dispatched' : 'provider.result.recorded')
        || runtimeJson(event.payload).hash !== runtimeJson(expected).hash) return runtimeError('RUNTIME_RECEIPT_INVALID', '原失败模型结果缺少匹配的持久事件。')
      return { code, unsent }
    })
    throw new DataAccessError(terminal.unsent ? 409 : 502, terminal.code,
      terminal.unsent ? '原模型请求在派发前已终止，未再次请求供应商。' : '原模型请求已取得失败回执，未再次请求供应商；原用量和账记状态保留。')
  } else {
    if (attempt.status !== 'prepared') runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原模型请求已派发但结果未确认，不能自动重新请求。')
    let goalTokenEstimate: number | undefined
    if (goalContext) {
      const output = providerRequestOutputLimit(request as Parameters<typeof providerRequestOutputLimit>[0])
      const estimate = estimateProviderRequestTokens(request)
      const reserve = typeof output === 'number' && Number.isSafeInteger(output) && output > 0 ? output : 32768
      goalTokenEstimate = estimate + reserve
    }
    try {
      await input.admit()
      const scope = execution.auxiliaryStep === 'research_dossier_synthesis' || execution.auxiliaryStep === 'chapter_review_batch'
        ? { parentOperationId: execution.parentOperationId!, kind: execution.auxiliaryStep } : undefined
      const permit = scope ? await markProviderDispatched(execution.lease, attempt.id, goalTokenEstimate, scope)
        : await markProviderDispatched(execution.lease, attempt.id, goalTokenEstimate)
      if (!permit.dispatchGranted) {
        runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '派发权已使用，不能重复请求供应商。')
      }
    } catch (error) {
      // A connector that was already offline never used the dispatch marker.
      // Keep the exact prepared attempt available to the next eligible executor.
      if (execution.waitForLocalModel && error instanceof LocalModelTransportError && error.temporary && !error.dispatched) {
        throw new PlacedLocalModelUnavailable(error)
      }
      // The marker is the only boundary after which a provider call may have
      // happened.  Before it, every failure is deterministic and can close the
      // prepared attempt; after it, this catch is never reached.  If cleanup
      // itself is unavailable, retain the original error and let reconciliation
      // hold the operation rather than guessing that it was sent.
      try {
        const closed = await markProviderNotDispatched({ userId: input.userId, attemptId: attempt.id, requestHash: attempt.requestHash,
          code: isRuntimeSerializationConflict(error) ? 'RUNTIME_UNSENT_SAVE_CONFLICT'
            : typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'RUNTIME_PRE_DISPATCH_FAILED' })
        // A reservation may exist when recovering a row created by an older
        // executor. Release it only after the same helper proves the attempt
        // was closed without a dispatch timestamp; an ambiguous commit must
        // remain held for receipt reconciliation.
        if (closed.status === 'cancelled' && !closed.dispatchedAt) await observeGoalUsage(goalUsageKey, {
          inputTokens: null, outputTokens: null, creditsMilli: 0, status: 'rejected',
        })
      } catch { /* The original failure remains the actionable result. */ }
      throw error
    }
  }
  let revision = 0
  let previousUsageHash: string | undefined
  return {
    replay,
    attemptId: attempt.id,
    // During a correction wait for the actual call before showing prose.
    preview: (execution.lease.device || input.streamAuthorText) && pending && !replay && !argumentRepairTools(pending.state.messages).length && !pendingDraftRepair(pending.state.messages)
      ? (batch: number, delta: string) => persistProviderPreview(execution.lease, pending, { ...identity, operationId: operation.id }, batch, delta)
      : undefined,
    async observe(usage: ProviderUsageObservation) {
      const hash = runtimeJson(usage).hash
      if (hash === previousUsageHash) return
      await recordProviderUsage({ ...identity, revision: revision + 1, usage })
      revision += 1
      previousUsageHash = hash
    },
    async finish(result: ChatCompletionResult): Promise<ChatCompletionResult> {
      const parsed = resultSchema.parse(result)
      await recordProviderResult({ ...identity, outcome: 'succeeded', result: runtimeJson(parsed).value })
      return withSettlement(parsed)
    },
    async interrupted(reason: 'transport_error' | 'stream_error' | 'aborted' | 'provider_refusal', partial?: { content: string; reasoning: string }) {
      await recordProviderResult({ ...identity, outcome: 'unknown', result: { reason, ...(partial ?? {}) } })
      await observeGoalUsage(goalUsageKey, { inputTokens: null, outputTokens: null, creditsMilli: 0, status: 'unknown' })
    },
    async rejected(httpStatus: number, rejection?: { quotaExceeded: boolean; retryAfterMs?: number; responsesRequired?: true; cleanQuotaRefusal?: boolean; usage?: ProviderUsageObservation }) {
      if (rejection?.usage) {
        await recordProviderUsage({ ...identity, revision: revision + 1, usage: rejection.usage })
        revision += 1
        previousUsageHash = runtimeJson(rejection.usage).hash
      }
      await recordProviderResult({ ...identity, outcome: 'failed', retryAfterMs: rejection?.retryAfterMs, result: { httpStatus,
        ...(rejection?.responsesRequired && operation.action === 'workspaceAgent' && !operation.parentOperationId
          ? { responsesRequired: true } : {}),
        ...(rejection?.cleanQuotaRefusal && operation.action === 'workspaceAgent' && !operation.parentOperationId
          ? { cleanQuotaRefusal: true } : {}),
        ...(rejection?.quotaExceeded ? { code: 'AI_PROVIDER_QUOTA_EXCEEDED' } : {}) } })
      const usage = rejection?.usage
      const reportedZero = usage?.source === 'reported' && usage.promptTokens === 0 && usage.completionTokens === 0
        && !usage.cacheHitTokens && !usage.cacheMissTokens
      // Supplier quota rejection does not prove a zero charge. Keep reported
      // counts, and hold unknown accounting for normal reconciliation.
      await observeGoalUsage(goalUsageKey, { inputTokens: rejection?.usage?.promptTokens ?? null,
        outputTokens: rejection?.usage?.completionTokens ?? null, creditsMilli: 0,
        status: !rejection?.quotaExceeded && (reportedZero || !usage && [400, 401, 403, 404, 422, 429].includes(httpStatus))
          ? 'rejected' : 'unknown' })
    },
  }
}
