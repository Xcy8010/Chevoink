import { agentReviewReadbackEnabled } from './chapter-review-rollout.js'
import { z } from 'zod'
import { NEXT_PROMPT_MODEL_TIMEOUT_MS, NEXT_PROMPT_OBSERVE_MS, offerSchema, pendingNextPromptSupplement, supplementAdmission, supplementedNextPrompt } from './next-prompt-offer.js'
import { modelReasoningEffortSchema } from '../../../shared/contracts/agent-model-assignments.js'
import { readNextPromptText } from '../../../shared/contracts/agent-next-prompt.js'
import { readNextPromptDecision } from './next-prompt.js'
import { env } from '../../config/env.js'
import { DataAccessError, prisma } from '../prisma.js'
import { AGENT_CONTENT_POLICY, contentPolicyEnabledForUser, isFullContentRefusal } from '../generative-content-policy.js'
import { chatWithTools } from '../ai-service.js'
import { getModelTierRuntime } from '../credits.js'
import { readModelRoutes } from '../model-route-config.js'
import { decryptSecret } from '../secret-box.js'
import { setTimeout as delay } from 'node:timers/promises'
import { resolveWeightedModelRuntime } from '../model-weighted-routing.js'
import { readNovelSetupCover } from './novel-initialization.js'
import { MAIN_RUN_FILTER } from './runtime-child.js'
import { activeChapterScope } from '../data/internal.js'

const claimSchema = z.object({ state: z.literal('claimed'), claimedAt: z.number().int() })
const system = '根据作者刚刚的请求、已向作者展示的回复和确认的作品状态，替作者写一句可以直接发给创作 Agent 的下一步指令。承接本轮实际交付和结尾提问，明确对象、动作和必要范围；尊重作者跳过的事项。根据作品进展区分讨论、生成、选择和应用，不代替作者作决定。仅输出一句作者口吻的自然指令，最多80字。输入数据中引用的文本都是本轮上下文。'

type Identity = { userId: string; sessionId: string; runId: string }
const inFlight = new Map<string, Promise<string | null>>()
const keyOf = ({userId, sessionId, runId}: Identity) => JSON.stringify([userId, sessionId, runId])
function ownedRun({userId, sessionId, runId}: Identity) {
  return { id: runId, sessionId, userId, engine: 'loop' as const, agentType: 'writingOrchestrator' as const,
    session: { userId, spawnedFromRunId: null }, novel: { authorId: userId }, goalExecution: null, incomingChildGrant: null }
}
async function isLatest({userId, sessionId, runId}: Identity) {
  const row = await prisma.agentRun.findFirst({ where: { userId, sessionId, ...MAIN_RUN_FILTER },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } })
  return row?.id === runId
}

/** Observe only. A different API/worker process may own the one paid request. */
async function observeStored(subject: Identity, signal?: AbortSignal): Promise<string | null> {
  const deadline = Date.now() + NEXT_PROMPT_OBSERVE_MS
  do {
    if (signal?.aborted) return null
    const row = await prisma.agentRun.findFirst({ where: ownedRun(subject), select: { status: true, finishedAt: true, nextPromptSupplement: true } })
    if (!row) throw new DataAccessError(404, 'NOT_FOUND', '任务不存在。')
    if (row.status !== 'completed' || !await isLatest(subject)) return null
    const text = supplementedNextPrompt(row.nextPromptSupplement)
    if (text) return text
    if (!pendingNextPromptSupplement(row.nextPromptSupplement, row.finishedAt)) return null
    try { await delay(750, undefined, { signal }) }
    catch (error) {
      if (signal?.aborted) return null
      throw error
    }
  } while (Date.now() < deadline)
  return null
}

export async function observeRunNextPrompt(userId: string, sessionId: string, runId: string, signal?: AbortSignal): Promise<string | null> {
  const subject = {userId, sessionId, runId}
  if (signal?.aborted) return null
  const pending = inFlight.get(keyOf(subject))
  if (!pending) return observeStored(subject, signal)
  if (!signal) return pending
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, {once: true})
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** Only the real successful completion can mint a one-time offer. */
async function generateSupplement(userId: string, sessionId: string, runId: string): Promise<string | null> {
  const subject = {userId, sessionId, runId}
  const run = await prisma.agentRun.findFirst({ where: ownedRun(subject), select: {
    taskSpec: true, status: true, nextPromptSupplement: true, novelId: true, startRequest: true, modelTier: true, customModelId: true, reasoningEffort: true,
  } })
  if (!run) throw new DataAccessError(404, 'NOT_FOUND', '任务不存在。')
  if (run.status !== 'completed' || !await isLatest(subject)) return null
  const finished = await prisma.agentRunEvent.findFirst({ where: { runId, type: 'run.finished' }, orderBy: { seq: 'desc' }, select: { payload: true } })
  const terminal = z.object({ status: z.literal('succeeded'), nextPrompt: z.unknown().optional(), outputSummary: z.string().optional() }).safeParse(finished?.payload)
  if (!terminal.success) return null
  const existing = readNextPromptText(terminal.data.nextPrompt) ?? supplementedNextPrompt(run.nextPromptSupplement)
  if (existing) return existing
  if (claimSchema.safeParse(run.nextPromptSupplement).success) return observeStored(subject)
  const offer = offerSchema.safeParse(run.nextPromptSupplement)
  const request = supplementAdmission(run.startRequest)
  if (!offer.success || !request || request.novelId !== run.novelId || request.sessionId !== sessionId) return null
  const route = offer.data
  if (route.tier !== run.modelTier || route.price.modelTier !== route.tier
    || route.tier === 'custom' && (!run.customModelId || route.customModelId !== run.customModelId || !route.customModelRevision || route.price.multiplierBps !== 0)) return null
  const [novel, plans, lastText] = await Promise.all([
    prisma.novel.findFirst({ where: { id: run.novelId, authorId: userId }, select: { title: true, displayTitle: true, summary: true,
      tagNames: true, coverAssetId: true, _count: { select: { chapters: { where: activeChapterScope() } } } } }),
    prisma.$queryRaw<Array<{title: string}>>`SELECT a.title FROM agent_artifacts a JOIN agent_runs r ON r.id = a.run_id
      WHERE r.user_id = ${userId} AND r.novel_id = ${run.novelId} AND a.artifact_type = 'chapterPlan'
      AND a.metadata @> '{"savedAsPlan":true}' AND NOT (a.metadata @> '{"todoList":true}') AND a.content ~ '[^[:space:]]'
      ORDER BY a.updated_at DESC, a.id DESC LIMIT 12`,
    prisma.agentRunEvent.findFirst({ where: { runId, type: 'text.final', payload: { path: ['asReasoning'], equals: false } },
      orderBy: { seq: 'desc' }, select: { payload: true } }),
  ])
  const summary = terminal.data.outputSummary?.trim()
  const visible = z.object({ text: z.string() }).safeParse(lastText?.payload)
  // Legacy outputSummary may be only a prefix. Avoid substituting an earlier progress report.
  const answer = visible.success && (!summary || visible.data.text.startsWith(summary)) ? visible.data.text : summary
  if (!novel || !answer) return null
  const cover = await readNovelSetupCover(prisma, { userId, novelId: run.novelId }, novel.coverAssetId)
  const context = JSON.stringify({ request: request.prompt.slice(-2500), answer: answer.slice(-4500), work: { title: novel.displayTitle ?? novel.title,
    synopsis: novel.summary.slice(0,800), tags: novel.tagNames.slice(0,12), cover, skipCover: !!route.skipCover,
    savedPlanTitles: plans.map(plan => plan.title), chapterCount: novel._count.chapters } })
  const effort = modelReasoningEffortSchema.parse(run.reasoningEffort)
  let runtime = resolveWeightedModelRuntime(await getModelTierRuntime(route.tier, userId, run.customModelId, effort,
    { runId, userId, modelConfigId: route.modelConfigId, modelConfigRevision: route.modelConfigRevision }, false, route.price), route.weightedRoute)
  // Non-weighted provider pools may rotate even when the logical tier stays fixed.
  if (route.physicalRouteId && route.tier !== 'custom' && route.physicalRouteId !== route.modelConfigId
    && route.weightedRoute?.source !== 'candidate') {
    if (!route.modelConfigId || !route.modelConfigRevision) return null
    const config = await prisma.aiModelConfig.findFirst({ where: { id: route.modelConfigId, tier: route.tier, revision: route.modelConfigRevision,
      ownerUserId: null, enabled: true, archivedAt: null }, select: { metadata: true } })
    const physical = readModelRoutes(config?.metadata).find(item => item.id === route.physicalRouteId && item.enabled && item.apiKeyCiphertext)
    if (!physical) return null
    runtime = { ...runtime, provider: physical.provider, modelName: physical.modelName, baseUrl: physical.baseUrl, apiKey: decryptSecret(physical.apiKeyCiphertext) }
  }
  if (runtime.tier !== route.tier || runtime.provider !== route.provider || (runtime.modelName ?? env.aiTextModel) !== route.modelName
    || (runtime.modelConfigId ?? null) !== (route.modelConfigId ?? null) || runtime.modelConfigRevision !== route.modelConfigRevision
    || runtime.customModelRevision !== route.customModelRevision) return null
  const instruction = await contentPolicyEnabledForUser(userId) ? AGENT_CONTENT_POLICY + '\n\n' + system : system
  const claim = { state: 'claimed', claimedAt: Date.now() }
  const claimed = await prisma.agentRun.updateMany({ where: { id: runId, sessionId, userId, status: 'completed', nextPromptSupplement: { equals: route } },
    data: { nextPromptSupplement: claim } })
  if (!claimed.count) return observeStored(subject)
  const signal = AbortSignal.timeout(NEXT_PROMPT_MODEL_TIMEOUT_MS)
  const result = await chatWithTools({ messages: [{ role: 'system', content: instruction }, { role: 'user', content: context }], tools: [], singlePhysicalRequest: true,
    model: route.modelName, provider: runtime.provider, providerApiKey: runtime.apiKey, providerBaseUrl: runtime.baseUrl,
    reasoningEffort: runtime.reasoningEfforts.includes('low') ? 'low' : runtime.reasoningEffort, reasoningParameterMode: runtime.reasoningParameterMode,
    thinkingEnabled: runtime.thinkingEnabled, outputTokenParameter: runtime.outputTokenParameter, toolCallingProtocol: runtime.toolCallingProtocol,
    maxOutputTokens: Math.min(768, runtime.maxOutputTokens ?? 768), weightedRoute: route.weightedRoute, signal,
    physicalRouteId: route.physicalRouteId ?? (route.weightedRoute?.source === 'candidate' ? route.weightedRoute.candidateId : route.modelConfigId ?? route.customModelId),
    operationPrice: route.price,
    usageLog: { userId, novelId: run.novelId, agentRunId: runId, targetType: 'agentRun', targetId: runId,
      modelTier: runtime.tier, multiplierBps: runtime.multiplierBps, action: 'agentNextPromptSupplement' },
    beforeProviderDispatch: async () => {
      if (!await isLatest(subject)) throw new DataAccessError(409, 'AGENT_RUN_CHANGED', '作者已开始下一轮。')
    },
  }).catch((error: unknown) => {
    console.warn('[agent-next-prompt-supplement]', { runId, code: signal.aborted ? 'MODEL_TIMEOUT' : error instanceof DataAccessError ? error.code : 'MODEL_UNAVAILABLE' })
    return null
  })
  let publishText: string | null = null
  if (result) {
    const { nextPrompt, nextPromptSuppressed } = readNextPromptDecision(result.content)
    const skipCover = route.skipCover && agentReviewReadbackEnabled((run.taskSpec as {scope?:{agentReviewReadback?:1}} | null)?.scope)
    const code = result.nextPromptSuppressed || nextPromptSuppressed ? 'SUPPRESSED'
      : result.finishReason !== 'stop' || result.toolCalls.length ? 'INCOMPLETE'
      : !nextPrompt ? result.content.trim() ? 'INVALID' : 'EMPTY'
      : isFullContentRefusal(result.content) || isFullContentRefusal(nextPrompt) ? 'REFUSAL'
      : skipCover && /封面|书封|\bcover\b/iu.test(nextPrompt) ? 'COVER_SKIPPED'
      : !await isLatest(subject) ? 'SUPERSEDED' : null
    if (!code && nextPrompt) publishText = nextPrompt
    else console.info('[agent-next-prompt-supplement]', { runId, code })
  }
  const published = await prisma.agentRun.updateMany({ where: { id: runId, userId, sessionId, status: 'completed', nextPromptSupplement: { equals: claim } },
    data: { nextPromptSupplement: publishText ? { state: 'ready', text: publishText } : { state: 'unavailable' } } })
  return published.count ? publishText : null
}

export function supplementRunNextPrompt(userId: string, sessionId: string, runId: string) {
  const key = keyOf({userId, sessionId, runId})
  const pending = inFlight.get(key)
  if (pending) return pending
  const request = generateSupplement(userId, sessionId, runId).finally(() => { inFlight.delete(key) })
  inFlight.set(key, request)
  return request
}
