import { isLocalModelProvider } from '../../shared/local-model.js'
import { PROVIDER_ROUTES_EXHAUSTED_MESSAGE } from '../../shared/agent-interruption.js'
import { AGENT_CONTEXT_WINDOW_TOKENS } from '../../shared/agent-context-window.js'
import { createHash, randomUUID } from 'node:crypto'
import { modelRoutesInputSchema, type ModelRouteInput } from '../../shared/contracts/model-routes.js'
import type { WeightedRouteSelection } from '../../shared/contracts/model-weighted-routes.js'
import { encryptSecret, decryptSecret } from './secret-box.js'
import { DataAccessError, prisma } from './prisma.js'
import type { ChatWithToolsParams } from './ai-service.js'
import { env } from '../config/env.js'
import { readModelRoutes } from './model-route-config.js'
import { readWeightedRoutes } from './model-weighted-config.js'

export { readModelRoutes } from './model-route-config.js'
export function presentModelRoutes(metadata: unknown) {
  return readModelRoutes(metadata).map(({ apiKeyCiphertext, ...route }) => ({ ...route, apiKeyConfigured: Boolean(apiKeyCiphertext) }))
}
export function saveModelRoutes(input: ModelRouteInput[], metadata: unknown, efforts: string[], capabilities?: { visionEnabled: boolean }) {
  const previous = new Map(readModelRoutes(metadata).map(route => [route.id, route]))
  const routes = modelRoutesInputSchema.parse(input)
  const ids = routes.flatMap(route => route.id ? [route.id] : [])
  if (new Set(ids).size !== ids.length) throw new DataAccessError(400, 'MODEL_ROUTES_INVALID', '线路编号不能重复。')
  return routes.map(route => {
    if (route.id && !previous.has(route.id)) throw new DataAccessError(409, 'MODEL_ROUTES_INVALID', '线路已变化，请刷新后重试。')
    const deepseek = route.provider.toLowerCase() === 'deepseek' || /deepseek/i.test(route.modelName) || /(^|\.)deepseek\.com$/i.test(new URL(route.baseUrl).hostname)
    if (route.enabled && deepseek && efforts.some(effort => !['low', 'high', 'max'].includes(effort))) throw new DataAccessError(400, 'REASONING_EFFORT_UNSUPPORTED', '线路必须支持此内置模型的全部推理强度。')
    if (route.enabled && ((route.reasoningEfforts && efforts.some(effort => !route.reasoningEfforts!.some(value => value === effort)))
      || capabilities?.visionEnabled && route.visionEnabled === false)) {
      throw new DataAccessError(400, 'MODEL_ROUTE_CAPABILITIES', '启用线路的推理强度及图片能力必须覆盖内置模型声明的能力。')
    }
    const apiKeyCiphertext = route.apiKey ? encryptSecret(route.apiKey) : route.id ? previous.get(route.id)?.apiKeyCiphertext : undefined
    if (!apiKeyCiphertext) throw new DataAccessError(400, 'MODEL_CONFIG_INCOMPLETE', '新增线路必须填写 API Key。')
    const { apiKey: _secret, ...fields } = route
    return { ...fields, ...(capabilities && { contextWindowTokens: AGENT_CONTEXT_WINDOW_TOKENS }), id: route.id ?? randomUUID(), apiKeyCiphertext }
  })
}

export class ModelRouteRejected extends DataAccessError {
  readonly retryAfterMs: number
  readonly cooldownMs: number
  constructor(readonly upstreamStatus: number, retryAfter?: string | null, message = '模型服务暂时不可用。',
    readonly modelAccessDenied = false) {
    super(502, upstreamStatus === 504 ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_ERROR', upstreamStatus === 429
      ? '当前模型过于繁忙，请稍后重试或切换别的模型'
      : message)
    const delay = retryAfter ? /^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now() : 0
    // 没有 Retry-After 时，TPM/RPM 的滑动窗口通常至少要等一分钟；30 秒会在
    // 仍被限流时再次发同一请求。服务端明确给出的更长等待时间必须保留。
    this.retryAfterMs = Number.isFinite(delay) ? Math.ceil(Math.max(0, delay)) : 0
    const minimum = upstreamStatus === 429 ? 60_000 : 30_000
    this.cooldownMs = Math.max(minimum, Math.min(300_000, Number.isFinite(delay) ? delay : 0))
  }
}
const routeRetryableStatus = (status: number, modelAccessDenied = false) =>
  [404, 429, 500, 502, 503, 504].includes(status) || (status === 403 && modelAccessDenied)
// Preliminary response-shape filter only. Non-durable producers must also
// verify the actual persisted zero-charge billing row before issuing rejection.
export const routeRejectionMayRetry = (status: number, prompt: number | undefined, completion: number | undefined,
  physicalRouteId?: string, modelAccessDenied = false) =>
  routeRetryableStatus(status, modelAccessDenied) && (![403, 404].includes(status) || Boolean(physicalRouteId))
  && (prompt == null && completion == null || prompt === 0 && completion === 0)
const cursors = new Map<string, number>()
const cooldowns = new Map<string, { until: number; status: number }>()
const exactRouteCooldowns = new Map<string, number>()
type Route = { id: string; provider: string; modelName: string; baseUrl: string; apiKey: string; weightedRoute?: WeightedRouteSelection }

function waitForRetry(signal: AbortSignal, delayMs: number): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(finish, delayMs)
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    function onAbort() {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function exactRouteCooldownKey(params: ChatWithToolsParams): string {
  // Share only this owner's exact effective provider/model/account cooldown;
  // credentials never enter the mapping or logs in plaintext.
  const accountFingerprint = createHash('sha256').update(params.providerApiKey ?? env.aiTextApiKey).digest('hex')
  return [params.usageLog.userId, params.provider ?? env.aiTextProvider, params.providerBaseUrl ?? env.aiTextBaseUrl,
    params.model ?? env.aiTextModel, accountFingerprint].join('\u0000')
}

/** Fixed identity only; no configuration reads or alternate routes. Producers
 * must establish zero-charge billing before issuing ModelRouteRejected. */
export async function invokeExactRouteWithRateLimitRetry<T>(params: ChatWithToolsParams, invoke: (params: ChatWithToolsParams) => Promise<T>): Promise<T> {
  if (params.durableExecution) return invoke(params)
  // Review producers enforce header/idle timeouts for each physical request.
  // A healthy stream must not be cut off by route/cooldown wall-clock time.
  const signal = params.boundedReview || (env.appEnv !== 'production' || params.localStudioStream) && isLocalModelProvider(params.provider ?? '') ? params.signal ?? new AbortController().signal
    : AbortSignal.any([...(params.signal ? [params.signal] : []), AbortSignal.timeout(360_000)])
  const key = exactRouteCooldownKey(params)
  if (exactRouteCooldowns.size > 512) exactRouteCooldowns.clear()
  const existingCooldown = exactRouteCooldowns.get(key)
  if (existingCooldown && existingCooldown > Date.now()) await waitForRetry(signal, existingCooldown - Date.now())
  if (existingCooldown && exactRouteCooldowns.get(key) === existingCooldown) exactRouteCooldowns.delete(key)
  signal.throwIfAborted()
  try {
    return await invoke({ ...params, signal })
  } catch (error) {
    if (!(error instanceof ModelRouteRejected) || error.upstreamStatus !== 429 || signal.aborted) throw error
    const retryAt = Date.now() + error.cooldownMs
    exactRouteCooldowns.set(key, retryAt)
    await waitForRetry(signal, error.cooldownMs)
    if (exactRouteCooldowns.get(key) === retryAt) exactRouteCooldowns.delete(key)
    signal.throwIfAborted()
    try {
      return await invoke({ ...params, signal })
    } catch (retryError) {
      if (retryError instanceof ModelRouteRejected && retryError.upstreamStatus === 429) {
        exactRouteCooldowns.set(key, Date.now() + retryError.cooldownMs)
        if (params.usageLog.modelTier === 'lite') throw retryError
        throw new DataAccessError(502, 'AI_PROVIDER_ERROR', '模型服务仍受每分钟请求或 Token 限制。系统已等待后安全重试一次；未执行工具或重复扣费。请约一分钟后继续，或提高该供应商账号的 TPM/RPM 限额。')
      }
      throw retryError
    }
  }
}

/** Only server-configured routes of the exact bound built-in tier are eligible.
 * Unknown network/stream outcomes never replay; BYOK keeps its exact model/account. */
export async function withModelRoutePool<T>(params: ChatWithToolsParams, invoke: (params: ChatWithToolsParams) => Promise<T>): Promise<T> {
  const tier = params.usageLog.modelTier
  if (!tier || params.durableExecution) return invoke(params)
  const lite = tier === 'lite'
  const selectedCandidateId = params.weightedRoute?.source === 'candidate' ? params.weightedRoute.candidateId : undefined
  if (selectedCandidateId && !lite) return invokeExactRouteWithRateLimitRetry(params, invoke)
  // A confirmed no-charge 429 can retry once on the exact same route, including
  // single-route built-ins and explicitly bound auxiliary models/accounts.
  if (tier === 'custom') return invokeExactRouteWithRateLimitRetry(params, invoke)
  const binding = params.modelRouteBinding
  const catalogEntry = await prisma.aiModelConfig.findFirst({ where: { ownerUserId: null, tier, enabled: true,
    ...(binding ? { id: binding.id, archivedAt: null } : {}) } })
  if (!catalogEntry) return invokeExactRouteWithRateLimitRetry(params, invoke)
  const frozen = binding && catalogEntry.revision !== binding.revision
    ? await prisma.aiModelConfigVersion.findUnique({ where: { modelConfigId_revision: {
      modelConfigId: binding.id, revision: binding.revision } } }) : undefined
  if (binding && catalogEntry.revision !== binding.revision && !frozen) return invokeExactRouteWithRateLimitRetry(params, invoke)
  const config = frozen ? { ...catalogEntry, ...frozen } : catalogEntry
  const primary: Route = { id: config.id, provider: config.provider, modelName: config.modelName, baseUrl: config.baseUrl ?? env.aiTextBaseUrl,
    apiKey: config.apiKeyCiphertext ? decryptSecret(config.apiKeyCiphertext) : env.aiTextApiKey,
    weightedRoute: params.weightedRoute ? { source: 'primary' } : undefined }
  const weighted = lite && params.weightedRoute ? readWeightedRoutes(config.metadata) : undefined
  const weightedCandidates = (weighted?.candidates ?? []).filter(route => route.enabled !== false && route.weight > 0)
    .map(({ apiKeyCiphertext, ...route }): Route => ({ ...route, apiKey: decryptSecret(apiKeyCiphertext),
      weightedRoute: { source: 'candidate', candidateId: route.id } }))
  const selected = selectedCandidateId ? weightedCandidates.find(route => route.id === selectedCandidateId) : primary
  // An auxiliary caller with an explicit different model must not be rerouted by its billing label.
  if (!selected || (params.provider ?? env.aiTextProvider) !== selected.provider || (params.model ?? env.aiTextModel) !== selected.modelName
    || (params.providerBaseUrl ?? env.aiTextBaseUrl) !== selected.baseUrl || (params.providerApiKey ?? env.aiTextApiKey) !== selected.apiKey) {
    return invokeExactRouteWithRateLimitRetry(params, invoke)
  }
  const primaryRoutes: Route[] = selectedCandidateId && !weighted?.primaryWeight ? [] : [primary,
    ...readModelRoutes(config.metadata).filter(route => route.enabled).map(({ apiKeyCiphertext, ...route }) =>
      ({ ...route, apiKey: decryptSecret(apiKeyCiphertext), weightedRoute: primary.weightedRoute }))]
  const preferred = selectedCandidateId ? [selected] : primaryRoutes
  const alternates = weightedCandidates.filter(route => route.id !== selectedCandidateId).concat(selectedCandidateId ? primaryRoutes : [])
  if (!lite && preferred.length + alternates.length === 1) return invokeExactRouteWithRateLimitRetry(params, invoke)

  if (cursors.size > 64) cursors.clear()
  for (const [id, cooldown] of cooldowns) if (cooldown.until <= Date.now()) cooldowns.delete(id)
  const cursor = cursors.get(tier) ?? 0
  if (!selectedCandidateId) cursors.set(tier, (cursor + 1) % preferred.length)
  const ordered = preferred.map((_, index) => preferred[(index + cursor) % preferred.length])
  const ready = ordered.filter(route => !cooldowns.has(route.id))
  // An alternate is ready after a confirmed rejection, even for a
  // weighted first choice. Respect cooldowns established on earlier calls.
  const initial = lite || ready.length ? ready : ordered.slice(0, 1)
  const candidates = [...initial, ...alternates.filter(route => !cooldowns.has(route.id))]
  const signal = params.boundedReview ? params.signal ?? new AbortController().signal
    : AbortSignal.any([...(params.signal ? [params.signal] : []), AbortSignal.timeout(360_000)])
  signal.throwIfAborted()
  let failure: ModelRouteRejected | undefined
  for (const [index, route] of candidates.entries()) {
    if (!lite && index >= Math.min(3, initial.length)) break
    signal.throwIfAborted()
    try {
      return await invoke({ ...params, signal, provider: route.provider, model: route.modelName, providerBaseUrl: route.baseUrl,
        providerApiKey: route.apiKey, physicalRouteId: route.id, weightedRoute: route.weightedRoute })
    } catch (error) {
      if (!(error instanceof ModelRouteRejected)
        || !routeRetryableStatus(error.upstreamStatus, lite && error.modelAccessDenied)
        || signal.aborted) throw error
      failure = error
      if (cooldowns.size > 512) cooldowns.clear()
      cooldowns.set(route.id, { until: Date.now() + error.cooldownMs, status: error.upstreamStatus })
    }
  }
  if (lite) throw new DataAccessError(502, 'AI_PROVIDER_ROUTES_EXHAUSTED', PROVIDER_ROUTES_EXHAUSTED_MESSAGE)
  throw failure ?? new ModelRouteRejected(429)
}
