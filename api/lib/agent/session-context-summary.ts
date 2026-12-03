import { type Prisma } from '@prisma/client'
import { env } from '../../config/env.js'
import { chatWithTools, type ChatMessage } from '../ai-service.js'
import { DataAccessError, prisma } from '../prisma.js'
import { estimateChatMessagesTokens, fitAgentOutputTokens, resolveAgentContextBudget, resolveSessionContextWindow } from './context-budget.js'
import { admitAssignedModel, getModelAssignments } from './model-assignments.js'
import { getWindowConfiguration } from './window-configuration.js'
import { isKnownTextRequestBilling } from './text-request-billing.js'

type SessionSource = { userId: string; novelId: string; sourceHash: string }
const summaryTimeoutMs = Math.min(env.aiTextTimeoutMs, env.aiTextStreamIdleMs)
const usageScope = ({ userId, novelId, sourceHash }: SessionSource) =>
  ({ userId, novelId, action: 'agentContextCompaction', targetType: 'agentSessionCompaction', targetId: sourceHash })
const claimCondition = { billingEvidence: { path: ['sessionContextDispatch'], equals: true } }

export async function hasSessionSummaryInProgress(tx: Prisma.TransactionClient, source: SessionSource, ownClaimId?: string) {
  const claim = await tx.aiUsageLog.findFirst({ where: { ...usageScope(source), ...claimCondition,
    ...(ownClaimId && { id: { not: ownClaimId } }),
    billingStatus: { in: ['prepared', 'observed', 'settled', 'exempt', 'pending_settlement'] } }, select: { billingEvidence: true } })
  const claimedAt = (claim?.billingEvidence as Prisma.JsonObject | null)?.sessionContextDispatchAt
  return typeof claimedAt === 'number' && Date.now() - claimedAt < summaryTimeoutMs
}

/** A manual click uses the window's selected model, without borrowing a finished run's lease or budget. */
export async function summarizeSessionContext(input: SessionSource & {
  sessionId: string
  system: string; content: string
  sourceStillCurrent: (tx: Prisma.TransactionClient) => Promise<boolean>
  onClaim: (id: string) => void
}): Promise<{ content: string; model: string } | null> {
  const { userId, sessionId, novelId, system, content, sourceStillCurrent, onClaim } = input
  const { configuration } = await getWindowConfiguration(userId, sessionId)
  const selection = configuration.model ?? (await getModelAssignments(userId, novelId)).effective.main?.selection ?? { modelTier: 'speed' }
  const { runtime, selection: admitted } = await admitAssignedModel(userId, selection)
  const model = runtime.modelName ?? env.aiTextModel
  const messages: ChatMessage[] = [{ role: 'system', content: system }, { role: 'user', content }]
  const window = resolveSessionContextWindow(env.agentContextWindowTokens, runtime.contextWindowTokens)
  const configuredOutput = Math.min(8192, runtime.maxOutputTokens ?? 8192)
  const inputTokens = estimateChatMessagesTokens(messages)
  const maxOutputTokens = fitAgentOutputTokens(window, configuredOutput, inputTokens)
  if (maxOutputTokens < 1 || inputTokens > resolveAgentContextBudget(window, configuredOutput).hardRequestTokens) return null

  const scope = usageScope(input)
  // Bound the whole optional summary while the original HTTP action stays pending.
  const signal = AbortSignal.timeout(summaryTimeoutMs)
  let usageId: string | undefined
  const result = await chatWithTools({
    messages, tools: [], semanticCompaction: true, singlePhysicalRequest: true, signal, maxOutputTokens,
    model, provider: runtime.provider, providerBaseUrl: runtime.baseUrl, providerApiKey: runtime.apiKey,
    physicalRouteId: runtime.physicalRouteId, weightedRoute: runtime.weightedRoute, freePromotion: runtime.freePromotion,
    reasoningEffort: runtime.reasoningEffort, reasoningEfforts: runtime.reasoningEfforts, thinkingEnabled: runtime.thinkingEnabled,
    reasoningParameterMode: runtime.reasoningParameterMode, outputTokenParameter: runtime.outputTokenParameter,
    toolCallingProtocol: runtime.toolCallingProtocol, operationPrice: runtime.tokenPrice,
    usageLog: { ...scope, modelTier: runtime.tier, multiplierBps: runtime.multiplierBps },
    beforeProviderDispatch: async id => {
      await prisma.$transaction(async tx => {
        if (!await sourceStillCurrent(tx)) throw new DataAccessError(409, 'SESSION_COMPACTION_SUPERSEDED', '上下文已变化。')
        const configId = admitted.customModelId ?? runtime.modelConfigId
        const revision = runtime.customModelRevision ?? runtime.modelConfigRevision
        const owner = runtime.tier === 'custom' ? userId : null
        if (configId && !(await tx.$queryRaw<{ id: string }[]>`SELECT id FROM ai_model_configs
          WHERE id = ${configId} AND owner_user_id IS NOT DISTINCT FROM ${owner} AND revision = ${revision ?? 0}
            AND enabled AND archived_at IS NULL FOR SHARE`).length) {
          throw new DataAccessError(409, 'SESSION_COMPACTION_SUPERSEDED', '上下文已变化。')
        }
        const prior = await tx.aiUsageLog.findFirst({ where: { ...scope, ...claimCondition, id: { not: id },
          billingStatus: { not: 'not_dispatched' } }, select: { id: true } })
        if (prior) throw new DataAccessError(409, 'SESSION_COMPACTION_SUPERSEDED', '上下文摘要已尝试。')
        const prepared = await tx.aiUsageLog.findUniqueOrThrow({ where: { id, userId }, select: { billingEvidence: true } })
        // The session lock makes this award one dispatch for a particular source across workers.
        await tx.aiUsageLog.update({ where: { id }, data: {
          billingEvidence: { ...(prepared.billingEvidence as Prisma.JsonObject), sessionContextDispatch: true, sessionContextDispatchAt: Date.now() },
        } })
      })
      usageId = id
      onClaim(id)
    },
  }).catch(error => {
    if (signal.aborted && (error === signal.reason || error instanceof DOMException && error.name === 'AbortError')
      || error instanceof DataAccessError && error.code === 'SESSION_COMPACTION_SUPERSEDED') return null
    throw error
  })
  if (!usageId || result?.finishReason !== 'stop' || result.toolCalls.length) return null
  const receipt = await prisma.aiUsageLog.findUnique({ where: { id: usageId, userId },
    select: { billingStatus: true, usageSource: true, reservedCreditMilli: true, requestTokens: true, responseTokens: true } })
  return receipt && isKnownTextRequestBilling(receipt) ? { content: result.content, model } : null
}
