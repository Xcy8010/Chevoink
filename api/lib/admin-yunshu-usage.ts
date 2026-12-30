import { createHmac, randomBytes } from 'node:crypto'
import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { StreamIssue, AdminYunshuCall, AdminYunshuModelUsage, AdminYunshuOperations, AdminYunshuOperationsQuery, AdminYunshuUsagePeriod } from '../../shared/contracts/admin-yunshu-usage.js'
import { env } from '../config/env.js'
import { prisma } from './prisma.js'
import { decryptSecret } from './secret-box.js'
import { readModelRoutes } from './model-route-pool.js'
import { readWeightedRoutes } from './model-weighted-config.js'
import { adminModelKind } from './model-lifecycle.js'
import { getToolModelRuntime } from './tool-model-config.js'
import { analyticsWindow } from './data/admin-analytics.js'
import { longStreamRecoveryMs, longStreamTimeoutMs } from './ink-assistant/allowance.js'
import type { ReceiptQuery } from './ink-assistant/model.js'

// Never return upstream free text: it can contain addresses, payloads or credentials.
function streamIssue(stream: Record<string, unknown>): StreamIssue {
  const error = typeof stream.end_error === 'string' ? stream.end_error.toLowerCase() : ''
  if (stream.response_status === 'failed') return 'response_failed'
  if (error.includes('connection reset by peer')) return 'reset'
  if (error.includes('context canceled') || stream.end_reason === 'client_gone' || stream.end_reason === 'client_disconnect') return 'cancelled'
  if (error.includes('deadline exceeded') || error.includes('i/o timeout')) return 'timeout'
  if (stream.end_reason === 'eof' || error === 'unexpected eof') return 'eof'
  return 'other'
}

class GatewayAccessError extends Error {
  constructor(readonly status: 401 | 403, readonly endpoint: string) {
    super('YUNSHU_ACCESS_DENIED')
  }
}

function logReadFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) return '云枢日志读取超时。'
  if (error instanceof z.ZodError || error instanceof SyntaxError) return '云枢日志返回格式无效。'
  if (error instanceof Error) {
    if (error.message === 'YUNSHU_SIZE_LIMIT') return '云枢日志超出单次读取大小限制。'
    if (error.message === 'YUNSHU_INCOMPLETE_REFRESH' || error.message === 'YUNSHU_PAGE_INVALID') return '云枢日志分页不完整或发生变化。'
    if (error.message === 'YUNSHU_SERVER_ERROR') return '云枢日志服务暂不可用。'
  }
  return '云枢日志读取失败。'
}

const ORIGIN = 'https://yunshu.chevolink.com'
const count = z.number().int().nonnegative().safe()
const wireLog = z.object({
  token_id: count, type: count, created_at: count, model_name: z.string().max(160),
  group: z.string().max(100).nullish(), request_id: z.string().max(128).optional(),
  prompt_tokens: count.nullish(), completion_tokens: count.nullish(), other: z.string().max(500000).nullish(),
  content: z.string().max(500000).optional(), quota: z.number().int().safe().optional(),
  use_time: count.optional(), is_stream: z.boolean().optional(),
})
type Source = { identity: string; key: string | null }
type Dependencies = { loadToken: () => Promise<string | null>; loadSources: () => Promise<Source[]>; fetch: typeof fetch; now: () => number }

/** Display conversion only; exact integer quota is retained separately. */
function displayQuota(quota: string | null, unit: { quotaPerUnit: number | null; type: string | null; rate: number | null }): string | null {
  if (quota === null || !unit.type) return null
  if (unit.type === 'TOKENS') return quota
  if (!unit.quotaPerUnit || !unit.rate) return null
  const fraction = (value: number) => {
    const [mantissa, exponent = '0'] = value.toString().split('e')
    const [integer, decimal = ''] = mantissa.split('.')
    const scale = decimal.length - Number(exponent)
    return { coefficient: BigInt(integer + decimal) * (scale < 0 ? 10n ** BigInt(-scale) : 1n), denominator: scale > 0 ? 10n ** BigInt(scale) : 1n }
  }
  const perUnit = fraction(unit.quotaPerUnit), rate = fraction(unit.rate)
  const numerator = BigInt(quota) * rate.coefficient * perUnit.denominator
  const denominator = perUnit.coefficient * rate.denominator
  const rounded = ((numerator < 0n ? -numerator : numerator) * 10n ** 12n + denominator / 2n) / denominator
  if (numerator !== 0n && rounded === 0n) return null
  const digits = rounded.toString().padStart(13, '0')
  const value = `${digits.slice(0, -12)}.${digits.slice(-12)}`.replace(/\.?0+$/, '')
  return numerator < 0n && rounded !== 0n ? `-${value}` : value
}

async function protectedToken(): Promise<string | null> {
  let value = env.yunshuAdminAccessToken.trim()
  if (env.yunshuAdminAccessTokenFile) {
    if (!isAbsolute(env.yunshuAdminAccessTokenFile)) throw new Error('YUNSHU_TOKEN_CONFIG')
    const file = await open(env.yunshuAdminAccessTokenFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 4096 || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) throw new Error('YUNSHU_TOKEN_CONFIG')
      value = (await file.readFile('utf8')).trim()
    } finally { await file.close() }
  }
  if (!value) return null
  if (!/^nap_[A-Za-z0-9_-]{16,200}$/.test(value)) throw new Error('YUNSHU_TOKEN_CONFIG')
  return value
}

async function platformSources(): Promise<Source[]> {
  const records = await prisma.aiModelConfig.findMany({ where: { ownerUserId: null, archivedAt: null, enabled: true } })
  const result: Source[] = []
  const add = (identity: string, baseUrl: string | null, ciphertext?: string | null, fallback = '') => {
    if (!baseUrl) return
    const url = new URL(baseUrl)
    if (url.origin !== ORIGIN || url.username || url.password) return
    result.push({ identity, key: ciphertext ? decryptSecret(ciphertext) : fallback || null })
  }
  for (const record of records) {
    const text = adminModelKind(record.metadata) === 'text' && Boolean(record.tier) && !record.key.startsWith('tool:') && !record.tier?.startsWith('tool_')
    add(`${record.id}:${record.revision}`, record.baseUrl ?? (text ? env.aiTextBaseUrl : null), record.apiKeyCiphertext, text ? env.aiTextApiKey : '')
    for (const route of readModelRoutes(record.metadata).filter(route => route.enabled)) add(`${record.id}:${record.revision}:${route.id}`, route.baseUrl, route.apiKeyCiphertext)
    for (const route of readWeightedRoutes(record.metadata)?.candidates ?? []) if (route.weight > 0) add(`${record.id}:${record.revision}:${route.id}`, route.baseUrl, route.apiKeyCiphertext)
  }
  if (await prisma.aiModelConfig.count({ where: { ownerUserId: null } }) === 0) add('env:text', env.aiTextBaseUrl, null, env.aiTextApiKey)
  // Tool runtimes retain their environment fallback when no complete platform config exists.
  for (const [key, baseUrl, apiKey] of [
    ['tool:image-generation', env.aiImageBaseUrl, env.aiImageApiKey],
    ['tool:image-vision', env.aiVisionBaseUrl, env.aiVisionApiKey],
  ] as const) {
    const runtime = await getToolModelRuntime(key)
    if (runtime) add(`runtime:${key}:${runtime.modelConfigId ?? ''}:${runtime.modelConfigRevision ?? ''}`, runtime.baseUrl, null, runtime.apiKey)
    else add(`env:${key}`, baseUrl, null, apiKey)
  }
  return result
}

/** Read-only gateway observations. This never reconciles or writes local billing. */
function summarizeHealth(rows: AdminYunshuCall[]): AdminYunshuOperations['health'] {
  const consume = rows.filter(row => row.kind === 'consume')
  const errors = rows.filter(row => row.kind === 'error')
  const streamSuccessCount = consume.filter(row => row.streamOutcome === 'ok').length
  const failures = consume.filter(row => row.streamOutcome === 'error')
  const streamErrorCount = failures.length
  const streamIssues: Partial<Record<StreamIssue,number>> = {}
  for (const row of failures) {
    const key = row.streamIssue ?? 'other'
    streamIssues[key] = (streamIssues[key] ?? 0) + 1
  }
  const calls = [...consume, ...errors]
  const samples = calls.flatMap(row => row.durationMs === null ? [] : [row.durationMs]).sort((a, b) => a - b)
  return {
    observation: errors.length || streamErrorCount ? 'attention' : consume.length ? 'observed' : 'no_samples',
    consumeCount: consume.length, errorCount: errors.length, refundCount: rows.length - calls.length,
    ...(streamErrorCount ? { streamIssues } : {}), streamSuccessCount, streamErrorCount, unknownOutcomeCount: consume.length - streamSuccessCount - streamErrorCount,
    durationSamples: samples.length, p50Ms: samples[Math.ceil(samples.length * .5) - 1] ?? null,
    p95Ms: samples[Math.ceil(samples.length * .95) - 1] ?? null,
    lastSampleAt: calls.reduce<string | null>((last, row) => !last || row.createdAt > last ? row.createdAt : last, null),
  }
}

function modelHealth(rows: AdminYunshuCall[]) {
  const groups = new Map<string, AdminYunshuCall[]>()
  for (const row of rows) {
    const key = JSON.stringify([row.modelName, row.group])
    const bucket = groups.get(key)
    if (bucket) bucket.push(row)
    else groups.set(key, [row])
  }
  return Array.from(groups.values(), calls => ({
    modelName: calls[0].modelName, group: calls[0].group, ...summarizeHealth(calls),
  })).sort((a,b) => (b.errorCount + b.streamErrorCount) - (a.errorCount + a.streamErrorCount))
}

function aggregateModels(records: AdminYunshuCall[]) {
  const models = new Map<string, AdminYunshuModelUsage['models'][number]>()
  for (const row of records) {
    const key = JSON.stringify([row.modelName, row.group])
    let model = models.get(key)
    if (!model) {
      model = { modelName: row.modelName, group: row.group, requestCount: 0, requestTokens: 0, responseTokens: 0, cacheHitTokens: 0, cacheWriteTokens: 0, errorCount: 0, refundCount: 0 }
      models.set(key, model)
    }
    if (row.kind === 'error') { model.errorCount++; continue }
    if (row.kind === 'refund') { model.refundCount++; continue }
    model.requestCount++
    for (const field of ['requestTokens', 'responseTokens', 'cacheHitTokens', 'cacheWriteTokens'] as const) {
      const value = row[field] ?? null, old = model[field]
      model[field] = old !== null && value !== null && Number.isSafeInteger(old + value) ? old + value : null
    }
  }
  return [...models.values()].sort((a, b) => b.requestCount - a.requestCount || a.modelName.localeCompare(b.modelName))
}

export function createAdminYunshuUsageService(overrides: Partial<Dependencies> = {}) {
  const deps: Dependencies = { loadToken: protectedToken, loadSources: platformSources, fetch: (...args) => fetch(...args), now: Date.now, ...overrides }
  const salt = randomBytes(32)
  const fingerprint = (value: unknown) => createHmac('sha256', salt).update(JSON.stringify(value)).digest('hex')
  const cache = new Map<AdminYunshuUsagePeriod, { identity: string; mappingId: string; baseline: number; at: number; value: AdminYunshuModelUsage; records: AdminYunshuCall[] }>()
  const active = new Map<AdminYunshuUsagePeriod, { identity: string; windowFrom: string; promise: Promise<AdminYunshuModelUsage> }>()
  type Display = AdminYunshuOperations['cost']['display']
  type Balance = AdminYunshuOperations['balance']
  const emptyDisplay: Display = { state: 'not_requested', observedAt: null, message: '尚未读取云枢状态接口。', quotaPerUnit: null, type: null, rate: null, symbol: null, deduction: null, refund: null, net: null }
  const emptyBalance: Balance = { scope: 'management_account', state: 'not_requested', observedAt: null, message: '尚未读取云枢管理账号余额。', remainingQuota: null, usedQuota: null, displayRemaining: null, displayUsed: null }
  const auxCache = new Map<'display' | 'balance', { identity: string; at: number; value: Display | Balance }>()
  const auxActive = new Map<'display' | 'balance', { identity: string; promise: Promise<Display | Balance> }>()
  type Mapping = { allowed: Set<number>; status: AdminYunshuModelUsage['sources'] }
  let mappingCache: { identity: string; expiresAt: number; value: Mapping } | undefined
  let mappingActive: { identity: string; promise: Promise<Mapping> } | undefined
  let retryAt = 0
  const rateLimitMessage = () => `云枢查询触发频率限制，请在 ${new Date(retryAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（UTC+8）后刷新；等待期间不再请求云枢。`
  async function get(path: '/api/log/' | '/api/log/token' | '/api/status' | '/api/user/self', credential: string | null, signal: AbortSignal, query?: URLSearchParams, onBytes?: (size: number) => void): Promise<unknown> {
    signal.throwIfAborted()
    if (retryAt > deps.now()) throw new Error('YUNSHU_RATE_LIMITED')
    const response = await deps.fetch(`${ORIGIN}${path}${query ? `?${query}` : ''}`, { method: 'GET', headers: credential ? { Authorization: `Bearer ${credential}` } : {}, redirect: 'error', signal })
    if (response.status === 429) {
      const header = response.headers.get('Retry-After') ?? ''
      const seconds = /^\d+$/.test(header) ? Number(header)
        : header.endsWith('GMT') ? Math.ceil((Date.parse(header) - deps.now()) / 1000) : NaN
      const wait = Number.isSafeInteger(seconds) && seconds > 0 && Number.isSafeInteger(deps.now() + seconds * 1000) && Number.isFinite(new Date(deps.now() + seconds * 1000).getTime()) ? seconds : 1200
      retryAt = Math.max(retryAt, deps.now() + wait * 1000)
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 401 || response.status === 403) throw new GatewayAccessError(response.status, path)
      if (response.status >= 500) throw new Error('YUNSHU_SERVER_ERROR')
      throw new Error('YUNSHU_READ_FAILED')
    }
    const reader = response.body.getReader()
    let size = 0
    const chunks: Uint8Array[] = []
    try {
      while (true) {
        signal.throwIfAborted()
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.length
        if (size > 4 * 1024 * 1024) throw new Error('YUNSHU_SIZE_LIMIT')
        onBytes?.(chunk.value.length)
        chunks.push(chunk.value)
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  }
  let scopeIdentity = ''
  const read = async (period: AdminYunshuUsagePeriod, callerSignal?: AbortSignal): Promise<AdminYunshuModelUsage> => {
    callerSignal?.throwIfAborted()
    const attemptedAt = deps.now()
    const window = analyticsWindow(period === 'today' ? 'day' : period, new Date(attemptedAt))
    const empty: AdminYunshuModelUsage = { source: 'yunshu_admin_logs', scope: 'configured_platform_tokens', period,
      window: { from: window.from.toISOString(), to: window.to.toISOString() }, observedAt: null, state: 'unconfigured', coverage: 'partial',
      paginationComplete: false, message: '未配置云枢管理员只读凭据。', lastAttemptAt: null, sources: { configured: 0, verified: 0, unresolved: 0 }, models: [] }
    let token: string | null
    let sources: Source[]
    try {
      token = await deps.loadToken()
      if (!token) { scopeIdentity = ''; cache.clear(); auxCache.clear(); mappingCache = undefined; mappingActive = undefined; return empty }
      sources = await deps.loadSources()
    } catch {
      scopeIdentity = ''; cache.clear(); auxCache.clear(); mappingCache = undefined; mappingActive = undefined
      return { ...empty, state: 'error', lastAttemptAt: new Date(attemptedAt).toISOString(), message: '管理员只读凭据或平台来源配置不可用，未显示旧范围数据。' }
    }
    const identity = fingerprint([token, sources])
    callerSignal?.throwIfAborted()
    if (identity !== scopeIdentity) { cache.clear(); auxCache.clear(); mappingCache = undefined; mappingActive = undefined; scopeIdentity = identity }
    const previous = cache.get(period)
    if (retryAt > deps.now()) {
      empty.retryAt = new Date(retryAt).toISOString()
      if (previous?.identity === identity && previous.value.window.from === empty.window.from) return { ...structuredClone(previous.value), state: 'stale', retryAt: empty.retryAt, lastAttemptAt: new Date(attemptedAt).toISOString(), message: rateLimitMessage() }
      return { ...empty, state: 'error', lastAttemptAt: new Date(attemptedAt).toISOString(), message: rateLimitMessage() }
    }
    if (previous?.identity === identity && attemptedAt - previous.at < 60000 && previous.value.window.from === empty.window.from) return structuredClone(previous.value)
    // Serialize different periods so the next reader can use the completed interval.
    const other = [...active.entries()].find(([key, entry]) => key !== period && entry.identity === identity)
    if (other) {
      await waitForRead(other[1].promise, callerSignal)
      return read(period, callerSignal)
    }
    const inFlight = active.get(period)
    let operation = inFlight?.identity === identity && inFlight.windowFrom === empty.window.from ? inFlight.promise : undefined
    if (!operation) {
      operation = (async () => {
        const signal = AbortSignal.timeout(20000)
        let totalBytes = 0
        const accountBytes = (size: number) => {
          totalBytes += size
          if (totalBytes > 32 * 1024 * 1024) throw new Error('YUNSHU_SIZE_LIMIT')
        }
        const unique = new Map<string, Source>()
        for (const source of sources) unique.set(source.key ? fingerprint(source.key) : source.identity, source)
        const status = { configured: unique.size, verified: 0, unresolved: 0 }
        try {
          let mapping = mappingCache?.identity === identity && mappingCache.expiresAt > deps.now() ? mappingCache.value : undefined
          if (!mapping) {
            let pending = mappingActive?.identity === identity ? mappingActive.promise : undefined
            if (!pending) {
              pending = (async () => {
                const result: Mapping = { allowed: new Set(), status: { configured: unique.size, verified: 0, unresolved: 0 } }
                for (const source of unique.values()) {
                  if (!source.key?.trim()) { result.status.unresolved++; continue }
                  const response = z.object({ success: z.literal(true), data: z.array(z.object({ token_id: count.positive() })).max(1000) }).parse(await get('/api/log/token', source.key, signal, undefined, accountBytes))
                  const ids = new Set(response.data.map(row => row.token_id))
                  if (ids.size !== 1) { result.status.unresolved++; continue }
                  result.allowed.add(response.data[0].token_id); result.status.verified++
                }
                const currentIdentity = fingerprint([await deps.loadToken(), await deps.loadSources()])
                if (scopeIdentity !== identity || currentIdentity !== identity) throw new Error('YUNSHU_SCOPE_CHANGED')
                mappingCache = { identity, expiresAt: deps.now() + 30 * 60000, value: result }
                return result
              })()
              const entry = { identity, promise: pending }
              mappingActive = entry
              void pending.finally(() => { if (mappingActive === entry) mappingActive = undefined }).catch(() => {})
            }
            mapping = await pending
          }
          const allowed = mapping.allowed
          Object.assign(status, mapping.status)
          empty.sources = status
          const mappingId = fingerprint([...allowed].sort((a,b) => a-b))
          for (const [key, item] of cache) if (item.mappingId !== mappingId) cache.delete(key)
          if (!allowed.size) return { ...empty, state: 'partial' as const, lastAttemptAt: new Date(attemptedAt).toISOString(), message: status.configured ? '平台令牌暂无可验证记录，来源未知；未查询全部网关数据。' : '没有可查询的云枢平台模型配置。' }
          const from = window.from.getTime()
          const to = window.to.getTime()
          // Reuse only verified complete ranges. Replace the overlap wholesale:
          // identical calls in the same second and separate refunds must survive.
          const candidates = [...cache.values()].filter(item => item.identity === identity &&
            item.mappingId === mappingId && item.value.paginationComplete &&
            attemptedAt - item.baseline < 6 * 3600000 && Date.parse(item.value.window.to) > from &&
            Date.parse(item.value.window.to) <= to)
          const base = candidates.sort((a,b) => Math.max(from, Date.parse(a.value.window.from)) - Math.max(from, Date.parse(b.value.window.from)) || b.at - a.at)[0]
          const left = base ? Math.max(from, Date.parse(base.value.window.from)) : from
          // A refreshed day may already contain the tail of an older monthly view.
          const tail = base && candidates.find(item => item.at > base.at && attemptedAt - item.at < 60000 &&
            Date.parse(item.value.window.from) <= Date.parse(base.value.window.to) - 300000)
          const fresh = base && (tail || attemptedAt - base.at < 60000)
          const right = base ? fresh ? Date.parse(base.value.window.to)
            : Math.max(left, Math.floor(Date.parse(base.value.window.to) / 1000) * 1000 - 300000) : from
          const join = tail ? Math.max(left, Date.parse(tail.value.window.from)) : right
          const records = base ? base.records.filter(row => Date.parse(row.createdAt) >= left && Date.parse(row.createdAt) < join) : []
          if (tail) {
            for (const row of tail.records) if (Date.parse(row.createdAt) >= join) records.push(row)
          }
          const ranges = fresh ? [[from, left]] : [[right, to], [from, left]]
          const seen = new Map<string, number>()
          let uncertain = false
          let complete = true
          let pages = 0
          for (const [start, end] of ranges) {
            if (start >= end) continue
            let expectedTotal: number | null = null
            let received = 0
            let finished = false
            for (let page = 1; ++pages <= 100; page++) {
              const query = new URLSearchParams({ p: String(page), page_size: '100', start_timestamp: String(Math.floor(start / 1000)), end_timestamp: String(Math.ceil(end / 1000) - 1) })
              const response = z.object({ success: z.literal(true), data: z.object({ page: count.positive(), page_size: count.positive().max(100), total: count, items: z.array(wireLog).max(100) }) }).parse(await get('/api/log/', token!, signal, query, accountBytes))
              const data = response.data
              if (data.page !== page || data.page_size !== 100) throw new Error('YUNSHU_PAGE_INVALID')
              if (expectedTotal !== null && expectedTotal !== data.total) uncertain = true
              expectedTotal ??= data.total
              received += data.items.length
              const pageOccurrences = new Map<string, number>()
              for (const row of data.items) {
                if (!allowed.has(row.token_id) || row.created_at * 1000 < start || row.created_at * 1000 >= end) continue
                if (![2, 5, 6].includes(row.type)) continue
                const dedupe = fingerprint(row)
                const occurrence = (pageOccurrences.get(dedupe) ?? 0) + 1
                pageOccurrences.set(dedupe, occurrence)
                // Preserve same-page multiplicity; across offset pages only the
                // maximum observed multiplicity is safe to count as new evidence.
                if (occurrence <= (seen.get(dedupe) ?? 0)) { uncertain = true; continue }
                const requestId = row.request_id && /^[A-Za-z0-9_.:-]{1,128}$/.test(row.request_id) ? row.request_id : null
                if (!requestId) uncertain = true
                let other: Record<string, unknown> = {}
                try { const value: unknown = JSON.parse(row.other ?? '{}'); if (value && typeof value === 'object' && !Array.isArray(value)) other = value as Record<string, unknown> } catch { uncertain = true }
                const stream = other.stream_status && typeof other.stream_status === 'object' && !Array.isArray(other.stream_status) ? other.stream_status as Record<string, unknown> : null
                const duration = row.use_time !== undefined && row.use_time > 0 && Number.isSafeInteger(row.use_time * 1000) ? row.use_time * 1000 : null
                const tokenCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
                const writes = tokenCount(other.cache_creation_tokens)
                const short = tokenCount(other.cache_creation_tokens_5m), long = tokenCount(other.cache_creation_tokens_1h)
                const values = { requestTokens: row.prompt_tokens ?? null, responseTokens: row.completion_tokens ?? null, cacheHitTokens: tokenCount(other.cache_tokens), cacheWriteTokens: writes ?? (short !== null || long !== null ? (short ?? 0) + (long ?? 0) : null) }
                records.push({ id: `${dedupe}:${occurrence}`, createdAt: new Date(row.created_at * 1000).toISOString(), modelName: row.model_name || '未知模型', group: row.group ?? null,
                  kind: row.type === 2 ? 'consume' : row.type === 5 ? 'error' : 'refund', requestId,
                  requestTokens: row.type === 2 ? row.prompt_tokens ?? null : null, responseTokens: row.type === 2 ? row.completion_tokens ?? null : null,
                  ...(row.is_stream && stream?.status === 'error' ? { streamIssue: streamIssue(stream) } : {}),
                  durationMs: duration, streamOutcome: row.is_stream && (stream?.status === 'ok' || stream?.status === 'error') ? stream.status : 'unknown',
                  ...(row.type === 2 ? { cacheHitTokens: values.cacheHitTokens, cacheWriteTokens: values.cacheWriteTokens } : {}),
                  quota: row.quota !== undefined && row.quota >= 0 ? String(row.quota) : null })
              }
              for (const [row, occurrences] of pageOccurrences) seen.set(row, Math.max(seen.get(row) ?? 0, occurrences))
              if (received >= data.total || data.items.length < 100) { finished = received === data.total; break }
            }
            complete &&= finished
          }
          records.sort((a,b) => b.createdAt.localeCompare(a.createdAt))
          if (records.length > 10000) { records.length = 10000; complete = false }
          if ((!complete || uncertain) && previous?.value.paginationComplete && cache.get(period) === previous &&
            previous.value.window.from === empty.window.from) throw new Error('YUNSHU_INCOMPLETE_REFRESH')
          if (fresh) empty.window.to = (tail ?? base).value.window.to
          const value: AdminYunshuModelUsage = { ...empty, state: 'partial', observedAt: fresh ? (tail ?? base).value.observedAt : new Date(deps.now()).toISOString(), lastAttemptAt: new Date(attemptedAt).toISOString(), sources: status,
            paginationComplete: complete && !uncertain, models: aggregateModels(records),
            message: '来源为当前平台配置令牌的云枢实际日志；令牌可能共享，历史更换、日志保留及迟到退款覆盖未核实，不代表完整对账。' + (!complete || uncertain ? ' 本次分页或记录标识存在不完整情况。' : '') + (status.unresolved ? ' 部分配置来源未识别。' : '') }
          const currentIdentity = fingerprint([await deps.loadToken(), await deps.loadSources()])
          if (scopeIdentity !== identity || currentIdentity !== identity) throw new Error('YUNSHU_SCOPE_CHANGED')
          // A request started just before a UTC+8 boundary may finish after
          // the new period. Never overwrite a newer window or its subwindows.
          if (analyticsWindow(period === 'today' ? 'day' : period, new Date(deps.now())).from > window.from) {
            return { ...empty, state: 'error', message: '统计期间已切换，请重新读取当前期间。' }
          }
          const entry = { identity, mappingId, baseline: base?.baseline ?? attemptedAt, at: fresh ? (tail ?? base).at : attemptedAt, value, records }
          cache.set(period, entry)
          // Keep covered subwindows usable even if the next gateway call is throttled.
          if (value.paginationComplete) for (const key of ['today','week','month'] as const) {
            const boundary = analyticsWindow(key === 'today' ? 'day' : key, new Date(attemptedAt)).from
            if (key === period || boundary < window.from || boundary.toISOString() >= value.window.to) continue
            const subset = records.filter(row => row.createdAt >= boundary.toISOString())
            cache.set(key, { ...entry, records: subset, value: { ...value, period: key,
              window: { from: boundary.toISOString(), to: value.window.to }, models: aggregateModels(subset) } })
          }
          return value
        } catch (error) {
          if (retryAt > deps.now()) empty.retryAt = new Date(retryAt).toISOString()
          let currentIdentity: string | null = null
          try { currentIdentity = fingerprint([await deps.loadToken(), await deps.loadSources()]) } catch { /* Configuration failure invalidates prior scope. */ }
          if (currentIdentity !== identity || scopeIdentity !== identity) {
            for (const [cachedPeriod, snapshot] of cache) if (snapshot.identity === identity) cache.delete(cachedPeriod)
            if (scopeIdentity === identity) scopeIdentity = ''
            if (mappingCache?.identity === identity) mappingCache = undefined
            if (mappingActive?.identity === identity) mappingActive = undefined
            return { ...empty, state: 'error' as const, lastAttemptAt: new Date(attemptedAt).toISOString(), message: '管理员凭据或平台来源配置已变化或不可用，未显示旧范围数据。' }
          }
          if (error instanceof GatewayAccessError) {
            // Access was rejected. Do not present a previously authorized snapshot as current.
            cache.clear()
            auxCache.delete('balance')
            const reason = error.status === 401 ? '认证失败（401）' : '权限不足（403）'
            const source = error.endpoint === '/api/log/token' ? '平台令牌识别' : '管理日志'
            return { ...empty, state: 'error' as const, sources: status, lastAttemptAt: new Date(attemptedAt).toISOString(),
              accessFailure: error.status, message: '云枢' + source + reason + '，请核对' +
                (source === '管理日志' ? '服务端只读凭据及 log:read 权限。' : '平台模型的令牌配置。') }
          }
          const reason = logReadFailure(error, signal)
          if (scopeIdentity === identity && cache.get(period) === previous && previous?.identity === identity && previous.value.window.from === empty.window.from) return { ...structuredClone(previous.value), state: 'stale' as const, retryAt: empty.retryAt, lastAttemptAt: new Date(attemptedAt).toISOString(), message: retryAt > deps.now() ? rateLimitMessage() : reason + '保留上次成功快照，未重试。' }
          return { ...empty, sources: status, state: 'error' as const, lastAttemptAt: new Date(attemptedAt).toISOString(), message: retryAt > deps.now() ? rateLimitMessage() : reason + '未显示估算值，未重试。' }
        }
      })()
      const entry = { identity, windowFrom: empty.window.from, promise: operation }
      active.set(period, entry)
      void operation.finally(() => { if (active.get(period) === entry) active.delete(period) })
    }
    return waitForRead(operation, callerSignal)
  }
  async function waitForRead(operation: Promise<AdminYunshuModelUsage>, callerSignal?: AbortSignal) {
    if (!callerSignal) return structuredClone(await operation)
    callerSignal.throwIfAborted()
    let abort: () => void = () => {}
    try {
      return structuredClone(await Promise.race([operation, new Promise<never>((_, reject) => { abort = () => reject(new Error('YUNSHU_CALLER_ABORTED')); callerSignal.addEventListener('abort', abort, { once: true }) })]))
    } finally { callerSignal.removeEventListener('abort', abort) }
  }
  const readAux = async (kind: 'display' | 'balance', identity: string): Promise<Display | Balance> => {
    const empty = kind === 'display' ? emptyDisplay : emptyBalance
    if (!identity) return { ...empty, state: 'unconfigured', message: '云枢保护凭据或平台来源未配置。' }
    const previous = auxCache.get(kind)
    if (retryAt > deps.now()) return previous?.identity === identity && previous.value.observedAt
      ? { ...structuredClone(previous.value), state: 'stale', message: rateLimitMessage() }
      : { ...empty, state: 'error', message: rateLimitMessage() }
    if (previous?.identity === identity && deps.now() - previous.at < 60000) return structuredClone(previous.value)
    const current = auxActive.get(kind)
    if (current?.identity === identity) return structuredClone(await current.promise)
    const operation = (async (): Promise<Display | Balance> => {
      try {
        const token = await deps.loadToken()
        if (!token || fingerprint([token, await deps.loadSources()]) !== identity || scopeIdentity !== identity) throw new Error('YUNSHU_SCOPE_CHANGED')
        const response = await get(kind === 'display' ? '/api/status' : '/api/user/self', kind === 'display' ? null : token, AbortSignal.timeout(10000))
        let value: Display | Balance
        if (kind === 'display') {
          const positive = z.number().finite().positive()
          const { data } = z.object({ success: z.literal(true), data: z.object({ quota_per_unit: positive, quota_display_type: z.enum(['USD', 'CNY', 'CUSTOM', 'TOKENS']), usd_exchange_rate: positive.optional(), custom_currency_symbol: z.string().min(1).max(20).optional(), custom_currency_exchange_rate: positive.optional() }) }).parse(response)
          const rate = data.quota_display_type === 'CNY' ? data.usd_exchange_rate : data.quota_display_type === 'CUSTOM' ? data.custom_currency_exchange_rate : 1
          const symbol = data.quota_display_type === 'CNY' ? '¥' : data.quota_display_type === 'CUSTOM' ? data.custom_currency_symbol : data.quota_display_type === 'TOKENS' ? '网关额度单位' : '$'
          if (!rate || !symbol) throw new Error('YUNSHU_UNIT_UNKNOWN')
          value = { ...emptyDisplay, state: 'ready', observedAt: new Date(deps.now()).toISOString(), message: '云枢状态接口可连接；按当前展示配置换算，最多12位小数，低于显示精度时保留原始额度。此状态不代表所有模型可用。', quotaPerUnit: data.quota_per_unit, type: data.quota_display_type, rate, symbol }
        } else {
          const { data } = z.object({ success: z.literal(true), data: z.object({ quota: z.number().int().safe(), used_quota: count }) }).parse(response)
          value = { ...emptyBalance, state: 'ready', observedAt: new Date(deps.now()).toISOString(), message: '当前云枢管理账号余额，可能由其他应用共享；不是墨域专属余额或供应商余额。', remainingQuota: String(data.quota), usedQuota: String(data.used_quota) }
        }
        if (scopeIdentity !== identity || fingerprint([await deps.loadToken(), await deps.loadSources()]) !== identity) throw new Error('YUNSHU_SCOPE_CHANGED')
        auxCache.set(kind, { identity, at: deps.now(), value })
        return value
      } catch (error) {
        let verified = false
        try { verified = scopeIdentity === identity && fingerprint([await deps.loadToken(), await deps.loadSources()]) === identity } catch { /* Never return a prior scope after configuration failure. */ }
        if (!verified) {
          if (auxCache.get(kind)?.identity === identity) auxCache.delete(kind)
          return { ...empty, state: 'error', message: '凭据或平台来源已变化或不可用，未显示旧范围数据。' }
        }
        const message = retryAt > deps.now() ? rateLimitMessage() : error instanceof GatewayAccessError && error.status === 401
          ? kind === 'balance' ? '云枢余额认证失败（401），请核对管理凭据。' : '云枢状态接口认证失败（401）。'
          : error instanceof GatewayAccessError
          ? kind === 'balance' ? '云枢管理账号余额读取被拒绝；现有凭据需要 profile:read。' : '云枢状态接口拒绝读取；单位换算未知。'
          : kind === 'balance' ? '云枢管理账号余额读取失败；未用令牌额度或本地 Credits 替代。' : '云枢状态或单位配置读取失败；保留原始网关额度，换算未知。'
        const value: Display | Balance = !(error instanceof GatewayAccessError) && previous?.identity === identity && previous.value.observedAt ? { ...structuredClone(previous.value), state: 'stale', message } : { ...empty, state: 'error', message }
        if (retryAt <= deps.now()) auxCache.set(kind, { identity, at: deps.now(), value })
        return value
      }
    })()
    const entry = { identity, promise: operation }
    auxActive.set(kind, entry)
    try { return structuredClone(await operation) }
    finally { if (auxActive.get(kind) === entry) auxActive.delete(kind) }
  }
  const operations = async (query: AdminYunshuOperationsQuery, signal?: AbortSignal, requestIds?: ReadonlySet<string>): Promise<AdminYunshuOperations> => {
    const usage = await read(query.period, signal)
    const operationIdentity = scopeIdentity
    const snapshot = cache.get(query.period)
    const matched = snapshot?.identity === operationIdentity && snapshot.value.observedAt === usage.observedAt &&
      snapshot.value.window.from === usage.window.from && snapshot.value.window.to === usage.window.to
    if (usage.observedAt && !matched) {
      usage.state = 'error'
      usage.message = '日志快照已变化，请重新读取。'
      usage.observedAt = null
      usage.paginationComplete = false
    }
    const rows = matched ? snapshot.records : []
    const consumptionCounts = new Map<string, number>()
    for (const row of rows) {
      if (row.kind === 'consume' && row.requestId) consumptionCounts.set(row.requestId, (consumptionCounts.get(row.requestId) ?? 0) + 1)
    }
    const filtered = rows.filter(row => (query.kind === 'all' || [query.kind].flat().includes(row.kind)) && (!requestIds || (row.requestId && requestIds.has(row.requestId))))
    const totalPages = Math.max(1, Math.ceil(filtered.length / query.pageSize))
    const page = Math.min(query.page, totalPages)
    const consume = rows.filter(row => row.kind === 'consume'), refunds = rows.filter(row => row.kind === 'refund')
    const unknownDeductionCount = consume.filter(row => row.quota === null).length, unknownRefundCount = refunds.filter(row => row.quota === null).length
    const available = usage.observedAt !== null && usage.paginationComplete
    const deduction = available && !unknownDeductionCount ? consume.reduce((sum, row) => sum + BigInt(row.quota!), 0n).toString() : null
    const refund = available && !unknownRefundCount ? refunds.reduce((sum, row) => sum + BigInt(row.quota!), 0n).toString() : null
    const net = deduction !== null && refund !== null ? (BigInt(deduction) - BigInt(refund)).toString() : null
    let display: Display = { ...emptyDisplay }, balance: Balance = { ...emptyBalance }
    if (query.view !== 'records') {
      signal?.throwIfAborted()
      display = await readAux('display', scopeIdentity) as Display
    }
    if (query.view === 'cost') {
      signal?.throwIfAborted()
      balance = await readAux('balance', scopeIdentity) as Balance
    }
    signal?.throwIfAborted()
    const { models: _models, ...meta } = usage
    if (query.view !== 'records' && operationIdentity) {
      let verified = false
      try { verified = scopeIdentity === operationIdentity && fingerprint([await deps.loadToken(), await deps.loadSources()]) === operationIdentity } catch { /* A business error replaces client caches after scope loss. */ }
      if (!verified) {
        for (const [period, item] of cache) if (item.identity === operationIdentity) cache.delete(period)
        for (const [kind, item] of auxCache) if (item.identity === operationIdentity) auxCache.delete(kind)
        if (mappingCache?.identity === operationIdentity) mappingCache = undefined
        if (mappingActive?.identity === operationIdentity) mappingActive = undefined
        if (scopeIdentity === operationIdentity) scopeIdentity = ''
        const message = '云枢凭据或平台来源已变化或不可用，已清除旧范围数据，请刷新后重新读取。'
        return { ...meta, state: 'error', observedAt: null, lastAttemptAt: new Date(deps.now()).toISOString(), paginationComplete: false, message, sources: { configured: 0, verified: 0, unresolved: 0 },
          records: { items: [], page: 1, pageSize: query.pageSize, total: 0, totalPages: 1, hasMore: false, totalObserved: 0, kind: query.kind },
          health: { observation: 'no_samples', consumeCount: 0, errorCount: 0, refundCount: 0, streamSuccessCount: 0, streamErrorCount: 0, unknownOutcomeCount: 0, durationSamples: 0, p50Ms: null, p95Ms: null, lastSampleAt: null },
          cost: { deductionQuota: null, refundQuota: null, netQuota: null, unknownDeductionCount: 0, unknownRefundCount: 0, display: { ...emptyDisplay, state: 'error', message } },
          balance: { ...emptyBalance, state: 'error', message } }
      }
    }
    // A failed refresh may retain old raw metadata, but never uses stale currency rates for conversion.
    const liveUnit = display.state === 'ready' ? display : { quotaPerUnit: null, type: null, rate: null }
    display = { ...display, deduction: displayQuota(deduction, liveUnit), refund: displayQuota(refund, liveUnit), net: displayQuota(net, liveUnit) }
    balance = { ...balance, displayRemaining: displayQuota(balance.remainingQuota, liveUnit), displayUsed: displayQuota(balance.usedQuota, liveUnit) }
    return structuredClone({ ...meta,
      ...(retryAt > deps.now() ? { retryAt: new Date(retryAt).toISOString() } : {}),
      records: { items: filtered.slice((page - 1) * query.pageSize, page * query.pageSize).map(row => row.requestId && (consumptionCounts.get(row.requestId) ?? 0) > 1 ? { ...row, ambiguousConsumption: true } : row), page, pageSize: query.pageSize, total: filtered.length, totalPages, hasMore: page < totalPages, totalObserved: rows.length, kind: query.kind },
      health: summarizeHealth(rows),
      ...(query.view === 'health' ? { modelHealth: modelHealth(rows) } : {}),
      cost: { deductionQuota: deduction, refundQuota: refund, netQuota: net, unknownDeductionCount, unknownRefundCount, display }, balance })
  }
  // One bounded lookup by the gateway's own request id. Never trust upstream
  // free text as a positive signal or translate a missing row into zero usage.
  async function confirmedStreamFailure(id: string, dispatched: number, ended: number, signal: AbortSignal) {
    if (!/^[0-9]{23}[0-9A-Za-z]{16}$/.test(id) || retryAt > deps.now()) return false
    try {
      const token = await deps.loadToken()
      if (!token) return false
      const query = new URLSearchParams({ p: '1', page_size: '10', request_id: id,
        start_timestamp: String(Math.floor(dispatched / 1000) - 2), end_timestamp: String(Math.ceil(ended / 1000) + 2) })
      const result = z.object({ success: z.literal(true), data: z.object({ total: count, items: z.array(wireLog).max(10) }) })
        .parse(await get('/api/log/', token, AbortSignal.any([signal, AbortSignal.timeout(4000)]), query))
      const rows = result.data.items.filter(row => row.request_id === id && row.type === 2)
      if (result.data.total !== result.data.items.length || rows.length !== 1) return false
      const refunds = result.data.items.filter(row => row.request_id === id && row.type === 6)
      const cost = rows[0].quota
      if (cost == null || cost < 0 || refunds.length > 1
        || (refunds.length ? refunds[0].quota !== cost || refunds[0].token_id !== rows[0].token_id : cost !== 0)) return false
      const stream = JSON.parse(rows[0].other ?? '{}')?.stream_status
      return stream?.response_status === 'failed' && stream.end_reason === 'handler_stop'
        && /(?:you can retry|please retry|server.error|temporar(?:y|ily)|overload|try again|timed? ?out|unavailable)/i.test(JSON.stringify(stream))
        && !/quota|balance|insufficient|billing|credit|context.length|invalid.request|authentication|permission|policy|rate.limit|limit.exceeded|额度|余额|欠费/i.test(JSON.stringify(stream))
    } catch { return false }
  }
  // Server-only lookup for an original Ink call. Never send
  // author text, infer identity from model/time, or modify a gateway account.
  async function nonStreamingReceipt(input: ReceiptQuery) {
    const { id, model, routeRevision, dispatchedAt, stream } = input
    if (!/^[0-9]{23}[0-9A-Za-z]{16}$/.test(id) || !model || !routeRevision ||
      !Number.isSafeInteger(dispatchedAt) || dispatchedAt < 1 || retryAt > deps.now()) return null
    try {
      const token = await deps.loadToken()
      if (!token) return null
      const source = async () => (await deps.loadSources()).filter(item => item.identity === routeRevision)
      const sources = await source()
      const key = sources[0]?.key
      if (sources.length !== 1 || !key) return null
      const signal = AbortSignal.timeout(6000)
      const proof = z.object({ success: z.literal(true), data: z.array(z.object({ token_id: count.positive() })).min(1).max(1000) })
        .parse(await get('/api/log/token', key, signal))
      const ids = new Set(proof.data.map(row => row.token_id))
      if (ids.size !== 1) return null
      const query = new URLSearchParams({ p: '1', page_size: '10', request_id: id,
        start_timestamp: String(Math.floor(dispatchedAt / 1000) - 2), end_timestamp: String(Math.ceil(deps.now() / 1000) + 2) })
      const { data } = z.object({ success: z.literal(true), data: z.object({ total: count, items: z.array(wireLog).min(1).max(2) }) })
        .parse(await get('/api/log/', token, signal, query))
      if (data.total !== data.items.length || data.items.some(row => row.request_id !== id ||
        !ids.has(row.token_id) || row.model_name !== model || ![2, 6].includes(row.type))) return null
      const charges = data.items.filter(row => row.type === 2)
      const charge = charges[0]
      const extended = stream && input.recoverAt === dispatchedAt + longStreamRecoveryMs
      const latest = dispatchedAt + (extended ? longStreamTimeoutMs : 60_000) + 5000
      if (charges.length !== 1 || charge.is_stream !== (stream === true) || charge.quota == null || charge.quota < 0 ||
        charge.created_at * 1000 < dispatchedAt - 3000 || charge.created_at * 1000 > latest ||
        charge.created_at * 1000 > deps.now() + 2000) return null
      const refund = data.items.find(row => row.type === 6)
      if (refund && (refund.quota !== charge.quota || refund.created_at < charge.created_at ||
        refund.created_at * 1000 > deps.now() + 2000)) return null
      const verified = await source()
      if (verified.length !== 1 || verified[0].key !== key || await deps.loadToken() !== token) return null
      // Never forward a log's text, headers or arbitrary metadata.
      if (refund && charge.quota > 0) return { kind: 'refunded' as const, id, quota: charge.quota }
      if (!charge.quota || charge.prompt_tokens == null || charge.completion_tokens == null) return null
      const other = z.object({
        cache_tokens: count, cache_creation_tokens: count,
        cache_creation_tokens_5m: count.optional(), cache_creation_tokens_1h: count.optional(),
      }).parse(JSON.parse(charge.other ?? '{}'))
      // Logs from different API formats disagree on whether cached tokens
      // are included in prompt_tokens. Only accept an unambiguous split.
      if (other.cache_tokens || other.cache_creation_tokens || other.cache_creation_tokens_1h || other.cache_creation_tokens_5m ||
        (!charge.prompt_tokens && !charge.completion_tokens)) return null
      return { kind: 'usage' as const, id, quota: charge.quota,
        usage: { input: charge.prompt_tokens, output: charge.completion_tokens, read: 0, shortWrite: 0, hourWrite: 0 } }
    } catch { return null }
  }
  return { read, operations, confirmedStreamFailure, nonStreamingReceipt }
}
const service = createAdminYunshuUsageService()
export const readNonStreamingReceipt = service.nonStreamingReceipt
export const confirmedStreamFailure = service.confirmedStreamFailure
export const getAdminYunshuModelUsage = service.read
export const getAdminYunshuOperations = service.operations
