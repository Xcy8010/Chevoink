import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findModel: vi.fn(), create: vi.fn(), charge: vi.fn(), access: vi.fn(), update: vi.fn(), updateMany: vi.fn(), runtime: vi.fn(), imageCharge: vi.fn(), owner: vi.fn(), findUsage: vi.fn() }))
vi.mock('../../api/lib/credits.js', () => ({ assertCreditAccess: mocks.access, consumeTokenCredits: mocks.charge, reserveTokenCredits: vi.fn(), consumeCredits: mocks.imageCharge, getModelTierRuntime: mocks.runtime,
  resolveCustomReasoningEffort: (effort: string, supported: string[]) => supported.includes(effort) ? effort : supported[0] }))
vi.mock('../../api/lib/data-access.js', () => ({ ensureNovelOwner: mocks.owner, createCoverAssetsData: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => ({ DataAccessError: class extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message) } }, prisma: { user: { findUnique: async () => ({ bannedAt: null, accountRestrictions: [] }) }, agentGoalUsage: { findUnique: vi.fn(async () => null) }, agentModelAssignment: { findMany: vi.fn(async () => []) }, aiModelConfig: { findFirst: mocks.findModel }, aiUsageLog: { create: mocks.create, findUnique: mocks.findUsage, findUniqueOrThrow: mocks.findUsage, update: mocks.update, updateMany: mocks.updateMany } } }))
vi.mock('../../api/lib/secret-box.js', () => ({ decryptSecret: (value: string) => value, encryptSecret: (value: string) => value }))
vi.mock('../../api/lib/billing/resolve-token-price.js', async original => ({ ...await original<object>(),
  resolveTokenPrice: async (modelTier: string, multiplierBps: number) => ({ version: 'credits-v1-exact', modelTier, multiplierBps }) }))
import { chatWithTools, generateTextCompletion, generateCoverImageData } from '../../api/lib/ai-service.js'
import { env } from '../../api/config/env.js'
import { TEXT_ACTION_TASKS, withModelAssignmentContext } from '../../api/lib/agent/model-assignment-context.js'
import { selectWeightedModelRuntime } from '../../api/lib/model-weighted-routing.js'
import { generateReviewCompletion } from '../../api/lib/agent/review-completion.js'
import { consumeTextRequestRecovery, createTextRequestTrace, textRequestsFinished, withTextRequestTrace } from '../../api/lib/text-request-trace.js'
import { reserveTokenCredits } from '../../api/lib/credits.js'

beforeEach(() => {
  mocks.findModel.mockReset().mockResolvedValue(null)
  mocks.findUsage.mockReset().mockResolvedValue(null)
  mocks.imageCharge.mockReset()
  mocks.owner.mockReset().mockResolvedValue(undefined)
  mocks.create.mockReset().mockResolvedValue({ id: 'test-usage' })
  mocks.access.mockReset().mockResolvedValue(undefined)
  mocks.update.mockReset().mockResolvedValue({ id: 'test-usage' })
  mocks.updateMany.mockReset().mockResolvedValue({ count: 1 })
  mocks.runtime.mockReset().mockResolvedValue({ tier: 'speed', apiKey: 'fixture-not-a-key', provider: 'openai', reasoningEffort: 'high', multiplierBps: 10000, modelName: 'fixture' })
  mocks.charge.mockReset().mockResolvedValue({ chargedMilli: 0, remainingMilli: 1000, exhausted: false })
})
afterEach(() => vi.unstubAllGlobals())

it.each(['settled', 'pending_settlement', 'pending_usage'] as const)('binds the empty main response recovery to its original %s reservation and uses one output allowance for the body and credit hold', async billingStatus => {
  vi.mocked(reserveTokenCredits).mockClear()
  mocks.findUsage.mockResolvedValue({ usageSource: billingStatus === 'pending_usage' ? 'unknown' : 'reported', billingStatus,
    requestTokens: 12, responseTokens: 8192, reservedCreditMilli: billingStatus === 'settled' ? 0 : 100 })
  const frame = { choices: [{ delta: { reasoning_content: 'Synthetic unfinished reasoning.' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 12, completion_tokens: 8192, total_tokens: 8204 } }
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`))
  vi.stubGlobal('fetch', fetcher)
  const params = { messages: [{ role: 'user' as const, content: 'Read the current chapter.' }], tools: [{ type: 'function' as const,
    function: { name: 'chapter_read', description: 'Read current text.', parameters: { type: 'object', properties: {} } } }],
    providerApiKey: 'fixture-only', providerBaseUrl: 'https://api.deepseek.com/v1', provider: 'deepseek', model: 'deepseek-flash',
    reasoningEffort: 'high' as const, thinkingEnabled: true, toolChoice: 'required' as const, maxOutputTokens: 32768,
    usageLog: { userId: 'test', action: 'agentLoopTurn', modelTier: 'speed' as const, multiplierBps: 10000, targetId: 'run' } }
  const system = JSON.stringify(params.messages), content = JSON.stringify(params.tools), result = await chatWithTools(params)
  const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
  expect(body).toMatchObject({ model: 'deepseek-flash', max_tokens: 32768, thinking: { type: 'enabled' }, reasoning_effort: 'high', tools: params.tools })
  expect(body).not.toHaveProperty('tool_choice')
  expect(vi.mocked(reserveTokenCredits).mock.calls.at(-1)?.[3]).toBe(32768)
  expect(mocks.create.mock.calls[0][0].data.billingSnapshot).toEqual({ version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 })
  expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ usageLogId: 'test-usage', modelTier: 'speed', multiplierBps: 10000,
    requestTokens: 12, responseTokens: 8192 }))
  expect(consumeTextRequestRecovery(result, system, content + 'changed', params.usageLog)).toBe(false)
  expect(consumeTextRequestRecovery(result, system, content, params.usageLog)).toBe(billingStatus === 'settled')
  expect(consumeTextRequestRecovery(result, system, content, params.usageLog)).toBe(false)
  expect(fetcher).toHaveBeenCalledOnce()
})

async function invoke(usages: Array<Record<string, unknown>>) {
  const frames = usages.map(usage => `data: ${JSON.stringify({ usage, choices: [] })}\n\n`).join('')
  vi.stubGlobal('fetch', vi.fn(async () => new Response(`${frames}data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)))
  return chatWithTools({ messages: [{ role: 'user', content: 'test input' }], tools: [], providerApiKey: 'fixture-not-a-key', usageLog: { userId: 'test', action: 'test' } })
}

describe('lightweight route access rejection', () => {
  it.each([
    { scenario: 'current model denied', switches: true },
    { scenario: 'English gateway response', switches: true },
    { scenario: 'all models denied', switches: false },
    { scenario: 'a different model named', switches: true },
    { scenario: 'unverified gateway', switches: true },
    { scenario: 'redirected response', switches: false },
    { scenario: 'billing still pending', switches: false },
    { scenario: 'nonzero upstream usage', switches: false },
    { scenario: 'response also contains output', switches: false },
    { scenario: 'no alternate configured', switches: false },
  ])('$scenario switches only after a proven zero-charge rejection', async ({ scenario, switches }) => {
    const model = 'fixture/primary:free'
    const alternate = 'fixture/alternate:free'
    const provider = 'openrouter_YunShu'
    const baseUrl = scenario === 'unverified gateway' ? 'https://yunshu.chevolink.com.invalid/v1' : 'https://yunshu.chevolink.com/v1'
    const primaryKey = 'fixture-primary-key'
    const alternateRouteId = randomUUID()
    mocks.findModel.mockResolvedValue({ id: `lite-primary-${scenario}`, provider, modelName: model, baseUrl, apiKeyCiphertext: primaryKey,
      metadata: { routes: scenario === 'no alternate configured' ? [] : [{
        id: alternateRouteId, label: '备用', provider, modelName: alternate, baseUrl,
        apiKeyCiphertext: 'fixture-alternate-key', enabled: true,
      }] } })
    // Each physical call has its own reservation. Readback uses the original row.
    const rows = new Map<string, Record<string, unknown>>()
    mocks.create.mockImplementation(async ({ data }) => {
      const row = { id: `lite-${rows.size + 1}`, reservedCreditMilli: 10, creditChargeMilli: 0,
        requestTokens: null, responseTokens: null, ...data }
      rows.set(row.id, row)
      return row
    })
    mocks.updateMany.mockImplementation(async ({ where, data }) => {
      const row = rows.get(where.id)
      if (!row || (typeof where.billingStatus === 'string' && row.billingStatus !== where.billingStatus)
        || (where.billingStatus?.in && !where.billingStatus.in.includes(row.billingStatus))) return { count: 0 }
      if (scenario === 'billing still pending' && data.billingStatus === 'provider_rejected') return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
    })
    mocks.update.mockImplementation(async ({ where, data }) => {
      const row = rows.get(where.id)!
      Object.assign(row, data)
      return row
    })
    mocks.findUsage.mockImplementation(async ({ where }) => rows.get(where.id) ?? null)
    const fetcher = vi.fn(async (url: string, request: RequestInit) => {
      const body = JSON.parse(String(request.body))
      if (fetcher.mock.calls.length > 1 && scenario !== 'all models denied') {
        return new Response('data: {"choices":[{"delta":{"content":"备用回应"},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":4}}\n\ndata: [DONE]\n\n')
      }
      let message = `该令牌无权访问模型 ${body.model}`
      if (scenario === 'all models denied') message = '该令牌无权访问任何模型'
      if (scenario === 'a different model named') message = `该令牌无权访问模型 ${body.model === model ? alternate : model}`
      if (scenario === 'English gateway response') message = `This token has no access to model ${body.model}`
      const rejected = new Response(JSON.stringify({
        error: { type: 'new_api_error', code: '', message: `${message} (request id: 202611132246325709477898268d9d6EcrAiXsd)` },
        ...(scenario === 'nonzero upstream usage' ? { usage: { prompt_tokens: 5, completion_tokens: 0 } } : {}),
        ...(scenario === 'response also contains output' ? { output: [{ type: 'message' }] } : {}),
      }), { status: 403 })
      Object.defineProperties(rejected, { url: { value: url }, redirected: { value: scenario === 'redirected response' } })
      return rejected
    })
    vi.stubGlobal('fetch', fetcher)
    const result = chatWithTools({ messages: [{role: 'user', content: '继续写作'}], tools: [], model, provider, providerBaseUrl: baseUrl,
      providerApiKey: primaryKey, usageLog: { userId: 'fixture-user', action: 'agentLoopTurn', modelTier: 'lite', multiplierBps: 10000 } })
    if (switches) {
      await expect(result).resolves.toMatchObject({ content: '备用回应' })
      expect(fetcher).toHaveBeenCalledTimes(2)
      const attempts = fetcher.mock.calls.map(([, request]) => JSON.parse(String(request.body)))
      expect(attempts.map(body => body.model).sort()).toEqual([alternate, model])
      expect(attempts[1].messages).toEqual(attempts[0].messages)
      expect(rows.get('lite-1')).toMatchObject({ billingStatus: 'provider_rejected', reservedCreditMilli: 0, creditChargeMilli: 0 })
      expect(mocks.charge).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ usageLogId: 'lite-2', modelTier: 'lite' }))
    } else if (scenario === 'all models denied' || scenario === 'no alternate configured') {
      await expect(result).rejects.toMatchObject({ code: 'AI_PROVIDER_ROUTES_EXHAUSTED', message: '模型供应商过于繁忙，请稍后重试' })
      expect(fetcher).toHaveBeenCalledTimes(scenario === 'no alternate configured' ? 1 : 2)
      expect(mocks.charge).not.toHaveBeenCalled()
    } else {
      await expect(result).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' })
      expect(fetcher).toHaveBeenCalledOnce()
    }
  })
})

type TextRuntime = NonNullable<Parameters<typeof generateTextCompletion>[2]['modelRuntime']>
function qualityRuntime(overrides: Partial<TextRuntime> = {}): TextRuntime {
  return { tier: 'custom', provider: 'fixture', modelName: 'verified-model', baseUrl: 'https://verified.example/v1',
    apiKey: 'fixture-not-a-key', reasoningEffort: 'high', reasoningEfforts: ['none', 'high'], reasoningParameterMode: 'native',
    thinkingEnabled: false, multiplierBps: 0, visionEnabled: false, contextWindowTokens: 128000, ...overrides }
}
const qualityResponse = (finish = 'stop') => new Response(JSON.stringify({ choices: [{ message: { content: '{"findings":[]}' }, finish_reason: finish }],
  usage: { prompt_tokens: 100, completion_tokens: 20 } }))

describe('review JSON request capability', () => {
  it.each([
    { baseUrl: 'https://api.xiaomimimo.com/v1', modelName: 'mimo-v2.6-flash', supported: true },
    { baseUrl: 'https://api.xiaomimimo.com/v1/', modelName: 'mimo-v2.6-pro', supported: true },
    { baseUrl: 'https://proxy.example/v1', modelName: 'mimo-v2.6-flash', supported: false },
    { baseUrl: 'https://api.xiaomimimo.com/v1', modelName: 'unknown-model', supported: false },
    { baseUrl: 'https://api.xiaomimimo.com/other', modelName: 'mimo-v2.6-flash', supported: false },
    { baseUrl: 'https://api.xiaomimimo.com.evil.example/v1', modelName: 'mimo-v2.6-flash', supported: false },
  ])('only sends JSON mode to a documented endpoint and model: $baseUrl/$modelName', async ({ baseUrl, modelName, supported }) => {
    const fetcher = vi.fn(async () => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    await generateReviewCompletion('Return a JSON object with findings.', 'Synthetic chapter', {
      userId: 'test', action: 'agent3HumanityCritic', modelRuntime: qualityRuntime({ baseUrl, modelName }),
    })
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))
    expect(body.response_format).toEqual(supported ? { type: 'json_object' } : undefined)
    expect(body.model).toBe(modelName)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('does not constrain ordinary creative text on the same MiMo route', async () => {
    const fetcher = vi.fn(async () => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    await generateTextCompletion('Write prose', 'Synthetic outline', { userId: 'test', action: 'chapterAssist',
      modelRuntime: qualityRuntime({ baseUrl: 'https://api.xiaomimimo.com/v1', modelName: 'mimo-v2.6-flash' }) })
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).not.toHaveProperty('response_format')
  })
})

describe('actual failed text request terminal trace', () => {
  it.each(['rejected', 'rejected-receipt-db-failed', 'reported', 'partial', 'empty-usage', 'invalid-usage', 'unsent', 'unsent-db-failed', 'transport', 'timeout', 'abort-after', 'server-error', 'quota-no-counts'] as const)(
    '%s preserves accounting certainty separately from report failure', async scenario => {
      const controller = new AbortController(), trace = createTextRequestTrace()
      const usage = { id: 'test-usage', usageSource: 'prepared', billingStatus: 'prepared', requestTokens: null as number | null,
        responseTokens: null as number | null, reservedCreditMilli: 123 }
      mocks.create.mockImplementation(async () => { if (scenario.startsWith('unsent')) controller.abort(); return { id: usage.id } })
      mocks.updateMany.mockImplementation(async ({ where, data }) => {
        const status = where.billingStatus
        if (status && !(typeof status === 'string' ? status === usage.billingStatus : status.in.includes(usage.billingStatus))) return { count: 0 }
        Object.assign(usage, data)
        return { count: 1 }
      })
      mocks.update.mockImplementation(async ({ data }) => { Object.assign(usage, data); return usage })
      mocks.charge.mockImplementation(async () => {
        Object.assign(usage, { billingStatus: 'settled', reservedCreditMilli: 0 })
        return { chargedMilli: 0, remainingMilli: 1000, exhausted: false }
      })
      mocks.findUsage.mockImplementation(async input => {
        if (scenario.endsWith('db-failed') && input.select) throw new Error('billing read unavailable')
        return usage
      })
      const fetcher = vi.fn(async () => {
        if (scenario === 'transport') throw new TypeError('fetch failed')
        if (scenario === 'timeout') throw new DOMException('timeout', 'TimeoutError')
        if (scenario === 'abort-after') { controller.abort(); throw new DOMException('aborted after dispatch', 'AbortError') }
        return new Response(JSON.stringify({ error: { message: 'synthetic provider rejection', ...(scenario === 'quota-no-counts' ? { code: 'insufficient_quota' } : {}) },
          ...(scenario === 'reported' ? { usage: { prompt_tokens: 12, completion_tokens: 3 } } : scenario === 'partial' ? { usage: { prompt_tokens: 12 } }
            : scenario === 'empty-usage' ? { usage: {} } : scenario === 'invalid-usage' ? { usage: { prompt_tokens: -1, completion_tokens: 3 } } : {}) }),
        { status: scenario === 'server-error' ? 503 : scenario === 'quota-no-counts' ? 429 : 400 })
      })
      vi.stubGlobal('fetch', fetcher)
      await expect(withTextRequestTrace(trace, () => generateTextCompletion('rules', 'synthetic chapter', {
        userId: 'test', action: 'agent3HumanityCritic', signal: controller.signal, explicitModelSelection: true,
        modelRuntime: qualityRuntime({ tier: 'speed', multiplierBps: 10000 }),
      }))).rejects.toBeDefined()
      const known = ['rejected', 'reported', 'unsent'].includes(scenario)
      expect(trace.records).toEqual([{ usageId: usage.id, status: known ? scenario === 'unsent' ? 'not_dispatched' : 'terminal' : 'unknown', billingKnown: known }])
      expect(textRequestsFinished(trace)).toBe(known)
      expect(fetcher).toHaveBeenCalledTimes(scenario.startsWith('unsent') ? 0 : 1)
      if (scenario === 'reported') {
        expect(usage).toMatchObject({ usageSource: 'reported', requestTokens: 12, responseTokens: 3, billingStatus: 'settled', reservedCreditMilli: 0 })
        expect(mocks.charge).toHaveBeenCalledOnce()
      } else {
        expect(mocks.charge).not.toHaveBeenCalled()
        if (scenario === 'partial') expect(usage.requestTokens).toBe(12)
        else expect(usage.requestTokens).toBeNull()
        expect(usage.responseTokens).toBeNull()
        if (!scenario.startsWith('rejected') && !scenario.startsWith('unsent')) expect(usage).toMatchObject({ billingStatus: 'pending_usage', reservedCreditMilli: 123 })
      }
    })
})

describe('review reasoning compatibility after actual model resolution', () => {
  it.each(['agent3HumanityCritic', 'agent3ContinuityCritic'])('%s rejects missing current selection even with a frozen assignment before HTTP or billing', async action => {
    const task = TEXT_ACTION_TASKS[action]
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(withModelAssignmentContext({ userId: 'test', novelId: 'novel', frozen: { version: 1, globalRevision: 1, novelRevision: 0,
      assignments: { [task]: { modelTier: 'ultimate', reasoningEffort: 'high' } } } }, () => generateTextCompletion('规则', '完整正文', {
      userId: 'test', novelId: 'novel', action,
    }))).rejects.toMatchObject({ code: 'RUNTIME_MODEL_ADAPTER_REQUIRED' })
    expect(fetcher).not.toHaveBeenCalled()
    expect(mocks.runtime).not.toHaveBeenCalled()
    expect(mocks.access).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.charge).not.toHaveBeenCalled()
  })
  it.each([
    { label: 'official Ling', runtime: { provider: 'Ant Ling', modelName: 'Ling-3.0-flash', baseUrl: 'https://api.ant-ling.com/v1', reasoningParameterMode: undefined, thinkingEnabled: undefined }, payload: { thinking: { type: 'disabled' } } },
    { label: 'official DeepSeek', runtime: { provider: 'deepseek', modelName: 'deepseek-v4-flash', baseUrl: 'https://api.deepseek.com/v1', reasoningEfforts: ['low', 'high'], reasoningParameterMode: undefined, thinkingEnabled: undefined }, payload: { thinking: { type: 'disabled' } } },
    { label: 'verified Tencent TokenHub DeepSeek', runtime: { provider: 'custom', modelName: 'deepseek/deepseek-flash', baseUrl: 'https://tokenhub.tencentmaas.com/v1', reasoningEfforts: ['low', 'high', 'max'], reasoningParameterMode: 'native', thinkingEnabled: false }, payload: { thinking: { type: 'disabled' } } },
    { label: 'documented TokenHub Flash version', runtime: { modelName: 'deepseek-v4-flash-202605', baseUrl: 'https://tokenhub.tencentmaas.com/v1', reasoningEfforts: ['high'] }, payload: { thinking: { type: 'disabled' } } },
    { label: 'verified YunShu DeepSeek Flash', runtime: { provider: 'deepseek_YunShu', modelName: 'deepseek-flash', baseUrl: 'https://yunshu.chevolink.com/v1', reasoningParameterMode: undefined, thinkingEnabled: undefined, reasoningEfforts: ['low', 'high'] }, payload: { thinking: { type: 'disabled' } } },
    { label: 'verified YunShu MiMo', runtime: { provider: 'Xiaomi_YunShu', modelName: 'mimo-v2.6-flash', baseUrl: 'https://yunshu.chevolink.com/v1', reasoningParameterMode: undefined, thinkingEnabled: undefined, reasoningEfforts: ['low', 'medium', 'high'] }, payload: { thinking: { type: 'disabled' } } },
    { label: 'verified YunShu MiMo trailing slash', runtime: { modelName: 'mimo-v2.6-flash', baseUrl: 'https://yunshu.chevolink.com/v1/', thinkingEnabled: true }, payload: { thinking: { type: 'disabled' } } },
    { label: 'official MiMo', runtime: { provider: 'xiaomi', modelName: 'mimo-v2.6-flash', baseUrl: 'https://api.xiaomimimo.com/v1', reasoningParameterMode: undefined, thinkingEnabled: undefined }, payload: { thinking: { type: 'disabled' } } },
    { label: 'official GLM', runtime: { provider: 'zhipu', modelName: 'glm-4.6', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', reasoningParameterMode: undefined, thinkingEnabled: undefined }, payload: { thinking: { type: 'disabled' } } },
    { label: 'validated native none', runtime: { thinkingEnabled: true }, payload: { reasoning_effort: 'none' } },
    { label: 'official Ling with omit', runtime: { provider: 'Ant Ling', modelName: 'Ling-3.0-flash', baseUrl: 'https://api.ant-ling.com/v1', reasoningParameterMode: 'omit', thinkingEnabled: undefined }, payload: { thinking: { type: 'disabled' } } },
  ] satisfies Array<{ label: string; runtime: Partial<TextRuntime>; payload: Record<string, unknown> }>)('uses $label without changing the configured main-turn default', async ({ runtime, payload }) => {
    const modelRuntime = qualityRuntime(runtime)
    const saved = structuredClone(modelRuntime)
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    await generateTextCompletion('规则', '合成完整正文', { userId: 'test', action: 'agent3HumanityCritic', modelRuntime, reasoningEffort: 'low', boundedReview: false })
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    expect({ ...(body.thinking ? { thinking: body.thinking } : {}), ...(body.reasoning_effort ? { reasoning_effort: body.reasoning_effort } : {}) }).toEqual(payload)
    expect(body.model).toBe(modelRuntime.modelName)
    expect(modelRuntime).toEqual(saved)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.charge).not.toHaveBeenCalled()
  })

  it.each([
    { label: 'unknown native thinking-only', runtime: { reasoningEfforts: ['high'] }, payload: { reasoning_effort: 'high' } },
    { label: 'unknown omit thinking switch', runtime: { reasoningParameterMode: 'omit', thinkingEnabled: true }, payload: { thinking: { type: 'enabled' } } },
    { label: 'omit without non-thinking proof', runtime: { reasoningParameterMode: 'omit', thinkingEnabled: undefined, reasoningEfforts: ['high'] }, payload: {} },
    { label: 'proxy accepting text but defaulting to thinking', runtime: { reasoningParameterMode: 'omit', thinkingEnabled: false, reasoningEffort: 'none', reasoningEfforts: ['none'] }, payload: {} },
    { label: 'only-none without separate switch', runtime: { reasoningParameterMode: undefined, reasoningEffort: 'none', reasoningEfforts: ['none'] }, payload: { reasoning_effort: 'none' } },
    { label: 'official omit rejecting thinking switch', runtime: { provider: 'Ant Ling', modelName: 'Ling-3.0-flash', baseUrl: 'https://api.ant-ling.com/v1', reasoningParameterMode: 'omit', thinkingEnabled: false, reasoningEfforts: ['none'] }, payload: {} },
    { label: 'unknown proxy bearing Ling name', runtime: { provider: 'Ant Ling', modelName: 'Ling-3.0-flash', reasoningParameterMode: undefined, thinkingEnabled: undefined }, payload: { reasoning_effort: 'high' } },
    { label: 'unknown DeepSeek proxy', runtime: { provider: 'deepseek', modelName: 'deepseek-v4-flash', reasoningParameterMode: undefined, thinkingEnabled: undefined }, payload: { thinking: { type: 'enabled' }, reasoning_effort: 'high' } },
    { label: 'TokenHub unsupported model', runtime: { modelName: 'unknown-reasoner', baseUrl: 'https://tokenhub.tencentmaas.com/v1', reasoningEfforts: ['high'] }, payload: { reasoning_effort: 'high' } },
    { label: 'TokenHub undocumented version', runtime: { modelName: 'deepseek-v4-flash-202606', baseUrl: 'https://tokenhub.tencentmaas.com/v1', reasoningEfforts: ['high'] }, payload: { reasoning_effort: 'high' } },
    { label: 'TokenHub lookalike host', runtime: { modelName: 'deepseek/deepseek-flash', baseUrl: 'https://tokenhub.tencentmaas.com.example/v1', reasoningEfforts: ['high'] }, payload: { reasoning_effort: 'high' } },
    { label: 'TokenHub insecure transport', runtime: { modelName: 'deepseek/deepseek-flash', baseUrl: 'http://tokenhub.tencentmaas.com/v1', reasoningEfforts: ['high'] }, payload: { reasoning_effort: 'high' } },
    ...[
      'https://proxy.example/v1', 'http://yunshu.chevolink.com/v1', 'https://yunshu.chevolink.com.example/v1',
      'https://yunshu.chevolink.com:8443/v1', 'https://yunshu.chevolink.com/other',
      'https://yunshu.chevolink.com/v1?route=other', 'https://yunshu.chevolink.com/v1#other',
      'https://fixture@yunshu.chevolink.com/v1',
    ].map(baseUrl => ({ label: `unverified MiMo route ${baseUrl}`, runtime: { provider: 'Xiaomi_YunShu', modelName: 'mimo-v2.6-flash', baseUrl,
      reasoningParameterMode: undefined, thinkingEnabled: undefined, reasoningEfforts: ['high'] as Array<'high'> }, payload: { thinking: { type: 'enabled' } } })),
    { label: 'YunShu GLM thinking-only', runtime: { provider: 'zhipu_YunShu', modelName: 'glm-5.3-flash', baseUrl: 'https://yunshu.chevolink.com/v1', reasoningParameterMode: undefined, thinkingEnabled: undefined, reasoningEfforts: ['low', 'high'] }, payload: { thinking: { type: 'enabled' }, reasoning_effort: 'low' } },
    { label: 'official GLM thinking-only', runtime: { provider: 'zhipu', modelName: 'glm-5.3-flash', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', reasoningParameterMode: undefined, thinkingEnabled: undefined, reasoningEfforts: ['low', 'high'] }, payload: { thinking: { type: 'enabled' }, reasoning_effort: 'low' } },
    { label: 'GLM thinking-only native none metadata', runtime: { provider: 'zhipu', modelName: 'glm-5.3-flash', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', reasoningEffort: 'none', reasoningEfforts: ['none'] }, payload: {} },
    { label: 'YunShu visual thinking-only', runtime: { provider: 'zhipu_YunShu', modelName: 'glm-4.1v-thinking', baseUrl: 'https://yunshu.chevolink.com/v1', reasoningParameterMode: undefined, thinkingEnabled: undefined, reasoningEfforts: ['high'] }, payload: {} },
    { label: 'YunShu R1 thinking-only', runtime: { provider: 'deepseek_YunShu', modelName: 'deepseek-r1', baseUrl: 'https://yunshu.chevolink.com/v1', reasoningParameterMode: undefined, thinkingEnabled: true, reasoningEfforts: ['high'] }, payload: { thinking: { type: 'enabled' }, reasoning_effort: 'high' } },
    { label: 'YunShu reasoner thinking-only', runtime: { provider: 'deepseek', modelName: 'deepseek-reasoner', baseUrl: 'https://yunshu.chevolink.com/v1', reasoningParameterMode: undefined, thinkingEnabled: true, reasoningEfforts: ['high'] }, payload: { thinking: { type: 'enabled' }, reasoning_effort: 'high' } },
    { label: 'YunShu unsupported model', runtime: { modelName: 'synthetic-thinking-only', baseUrl: 'https://yunshu.chevolink.com/v1', reasoningEfforts: ['high'] }, payload: { reasoning_effort: 'high' } },
    { label: 'YunShu explicit switch rejection', runtime: { modelName: 'mimo-v2.6-flash', baseUrl: 'https://yunshu.chevolink.com/v1', reasoningParameterMode: 'omit', thinkingEnabled: false, reasoningEfforts: ['high'] }, payload: {} },
    { label: 'unknown incomplete capabilities', runtime: { reasoningParameterMode: undefined, thinkingEnabled: undefined, reasoningEfforts: [] }, payload: { reasoning_effort: 'high' } },
    { label: 'official thinking-only reasoner', runtime: { provider: 'deepseek', modelName: 'deepseek-reasoner', baseUrl: 'https://api.deepseek.com/v1', reasoningParameterMode: undefined, thinkingEnabled: true, reasoningEfforts: ['high'] }, payload: { thinking: { type: 'enabled' }, reasoning_effort: 'high' } },
    { label: 'verified rejection of thinking switch', runtime: { provider: 'Ant Ling', modelName: 'Ling-3.0-flash', baseUrl: 'https://api.ant-ling.com/v1', reasoningEfforts: ['high'] }, payload: { reasoning_effort: 'high' } },
  ] satisfies Array<{ label: string; runtime: Partial<TextRuntime>; payload: Record<string, unknown> }>)('uses the configured reasoning protocol for $label', async ({ runtime, payload }) => {
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('规则', '合成完整正文', { userId: 'test', action: 'agent3HumanityCritic',
      modelRuntime: qualityRuntime(runtime), reasoningEffort: 'low' })).resolves.toBe('{"findings":[]}')
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    expect({ ...(body.thinking ? { thinking: body.thinking } : {}), ...(body.reasoning_effort ? { reasoning_effort: body.reasoning_effort } : {}) }).toEqual(payload)
    if (payload.reasoning_effort !== 'none') expect(body).not.toHaveProperty('temperature')
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.access).toHaveBeenCalledOnce()
    expect(mocks.charge).not.toHaveBeenCalled()
  })

  it.each(['agent3HumanityCritic', 'agent3ContinuityCritic'].flatMap(action =>
    (['low', 'medium', 'high', 'xhigh', 'max'] as const).map(effort => ({ action, effort }))))('reviews at supported low even when the main thinking-only $action uses $effort', async ({ action, effort }) => {
    const modelRuntime = qualityRuntime({ provider: 'openai', modelName: 'synthetic-thinking-model', tier: 'builtin_0123456789abcdef',
      baseUrl: 'https://gateway.example/v1', reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], reasoningEffort: effort,
      thinkingEnabled: undefined, reasoningParameterMode: undefined, outputTokenParameter: 'max_completion_tokens' })
    const original = structuredClone(modelRuntime)
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('规则', '合成完整正文', { userId: 'test', action, modelRuntime, reasoningEffort: effort,
      boundedReview: true, maxOutputTokens: 1024 })).resolves.toBe('{"findings":[]}')
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    expect(body).toMatchObject({ model: modelRuntime.modelName, reasoning_effort: 'low', max_completion_tokens: 1024 })
    expect(body).not.toHaveProperty('thinking')
    expect(body).not.toHaveProperty('temperature')
    expect(body).not.toHaveProperty('max_tokens')
    expect(modelRuntime).toEqual(original)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.create).toHaveBeenCalledOnce()
  })

  it.each(['agent3HumanityCritic', 'agent3ContinuityCritic'])('keeps a real provider rejection failed after selecting thinking for %s', async action => {
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({ error: { message: 'Synthetic provider rejection' } }), { status: 400 }))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('规则', '合成完整正文', { userId: 'test', action,
      modelRuntime: qualityRuntime({ reasoningEfforts: ['high'] }) })).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' })
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ reasoning_effort: 'high' })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.charge).not.toHaveBeenCalled()
  })

  it.each([true, false])('only recovers a provider ceiling when final original fees are known=%s', async known => {
    const trace = createTextRequestTrace()
    let created = 0
    mocks.create.mockImplementation(async () => ({ id: `request-${++created}` }))
    mocks.findUsage.mockImplementation(async () => known
      ? { usageSource: 'reported', billingStatus: 'exempt', requestTokens: 100, responseTokens: 20, reservedCreditMilli: 0 }
      : { usageSource: 'unknown', billingStatus: 'pending_usage', requestTokens: null, responseTokens: null, reservedCreditMilli: 0 })
    const fetcher = vi.fn().mockImplementationOnce(async () => qualityResponse('length')).mockImplementationOnce(async () => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    const result = withTextRequestTrace(trace, () => generateReviewCompletion('rules', 'complete manuscript', {
      userId: 'test', action: 'agent3HumanityCritic', modelRuntime: qualityRuntime(), explicitModelSelection: true,
    }))
    if (known) await expect(result).resolves.toBe('{"findings":[]}')
    else await expect(result).rejects.toMatchObject({ code: 'AI_PROVIDER_OUTPUT_LIMIT' })
    expect(fetcher).toHaveBeenCalledTimes(known ? 2 : 1)
    expect(trace.records.map(row => row.usageId)).toEqual(known ? ['request-1', 'request-2'] : ['request-1'])
    expect(textRequestsFinished(trace)).toBe(known)
    if (known) expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body)).messages[0].content).toContain('响应恢复')
  })
  it.each(['settled', 'pending_settlement', 'already_settled'] as const)('settles a truncated SSE original by its existing ID: %s', async disposition => {
    const rows = new Map<string, Record<string, unknown>>()
    let sequence = 0
    mocks.create.mockImplementation(async ({ data }) => {
      const row = { ...data, id: `stream-${++sequence}`, reservedCreditMilli: 200 }
      rows.set(row.id, row)
      return row
    })
    mocks.findUsage.mockImplementation(async ({ where }) => rows.get(where.id))
    mocks.update.mockImplementation(async ({ where, data }) => {
      const row = rows.get(where.id)!
      Object.assign(row, data)
      return row
    })
    mocks.updateMany.mockImplementation(async ({ where, data }) => {
      const row = rows.get(where.id)!
      const status = where.billingStatus
      if (status && !(typeof status === 'string' ? row.billingStatus === status : status.in.includes(row.billingStatus))) return { count: 0 }
      Object.assign(row, data)
      if (disposition === 'already_settled' && data.usageSource === 'reported') Object.assign(row, { billingStatus: 'settled', reservedCreditMilli: 0 })
      return { count: 1 }
    })
    mocks.charge.mockImplementation(async ({ usageLogId }) => {
      if (disposition === 'pending_settlement') throw new Error('wallet unavailable')
      Object.assign(rows.get(usageLogId)!, { billingStatus: 'settled', reservedCreditMilli: 0 })
      return { chargedMilli: 200, remainingMilli: 1000, exhausted: false }
    })
    const frames = `data: ${JSON.stringify({ choices: [{ delta: { content: '{"findings":[' }, finish_reason: 'length' }] })}\n\ndata: ${JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 60, prompt_cache_miss_tokens: 40 }, choices: [] })}\n\n`
    const fetcher = vi.fn().mockImplementationOnce(async () => new Response(frames, { headers: { 'content-type': 'text/event-stream' } }))
      .mockImplementationOnce(async () => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    const trace = createTextRequestTrace()
    const request = withTextRequestTrace(trace, () => generateReviewCompletion('rules', 'whole chapter', { userId: 'test', action: 'agent3HumanityCritic',
      explicitModelSelection: true, modelRuntime: qualityRuntime({ tier: 'speed', provider: 'Ant Ling', modelName: 'Ling-3.0-flash',
        baseUrl: 'https://api.ant-ling.com/v1', reasoningParameterMode: undefined, thinkingEnabled: undefined, multiplierBps: 10000 }) }))
    if (disposition === 'pending_settlement') await expect(request).rejects.toMatchObject({ code: 'AI_PROVIDER_OUTPUT_LIMIT' })
    else await expect(request).resolves.toBe('{"findings":[]}')
    expect(fetcher).toHaveBeenCalledTimes(disposition === 'pending_settlement' ? 1 : 2)
    expect(rows.get('stream-1')).toMatchObject({ requestTokens: 100, responseTokens: 20, usageSource: 'reported',
      promptCacheHitTokens: 60, promptCacheMissTokens: 40, billingStatus: disposition === 'pending_settlement' ? 'pending_settlement' : 'settled' })
    const originalCharges = mocks.charge.mock.calls.filter(([input]) => input.usageLogId === 'stream-1')
    expect(originalCharges).toHaveLength(disposition === 'already_settled' ? 0 : 1)
    if (originalCharges.length) expect(originalCharges[0][0]).toMatchObject({ usageLogId: 'stream-1', requestTokens: 100, responseTokens: 20 })
    expect(textRequestsFinished(trace)).toBe(disposition !== 'pending_settlement')
    expect(rows.size).toBe(disposition === 'pending_settlement' ? 1 : 2)
  })
  it('keeps the current quality model and price despite a conflicting assignment through bounded output recovery', async () => {
    mocks.findUsage.mockResolvedValue({ usageSource: 'reported', billingStatus: 'settled', requestTokens: 100, responseTokens: 20, reservedCreditMilli: 0 })
    const selected = qualityRuntime({ tier: 'ultimate', provider: 'Ant Ling', modelName: 'Ling-3.0-flash', baseUrl: 'https://api.ant-ling.com/v1',
      reasoningParameterMode: undefined, thinkingEnabled: undefined, multiplierBps: 25000 })
    mocks.runtime.mockResolvedValue(selected)
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse())
      .mockImplementationOnce(async () => qualityResponse('length'))
    vi.stubGlobal('fetch', fetcher)
    const frozen = { version: 1 as const, globalRevision: 2, novelRevision: 0, assignments: { quality: { modelTier: 'custom' as const, customModelId: 'different-assigned', reasoningEffort: 'low' as const } } }
    const original = structuredClone(frozen)
    await withModelAssignmentContext({ userId: 'test', novelId: 'novel', frozen }, () => generateReviewCompletion('固定审查规则', '合成完整原文首尾', {
      userId: 'test', novelId: 'novel', action: 'agent3HumanityCritic', reasoningEffort: 'low', modelRuntime: selected,
    }))
    expect(fetcher).toHaveBeenCalledTimes(2)
    for (const [index, call] of fetcher.mock.calls.entries()) {
      expect(call[0]).toBe('https://api.ant-ling.com/v1/chat/completions')
      expect(JSON.parse(String(call[1]?.body))).toMatchObject({ model: 'Ling-3.0-flash', thinking: { type: 'disabled' },
        max_tokens: index === 0 ? 16384 : 32768, messages: [{ role: 'system', content: index === 0 ? '固定审查规则' : expect.stringContaining('响应恢复') }, { role: 'user', content: '合成完整原文首尾' }] })
      expect(JSON.parse(String(call[1]?.body))).not.toHaveProperty('reasoning_effort')
    }
    expect(mocks.create.mock.calls.map(([arg]) => arg.data.action)).toEqual(['agent3HumanityCritic', 'agent3HumanityCriticOutputRecovery'])
    for (const [arg] of mocks.create.mock.calls) expect(arg.data).toMatchObject({ modelTier: 'ultimate', multiplierBps: 25000,
      billingSnapshot: { version: 'credits-v1-exact', modelTier: 'ultimate', multiplierBps: 25000 } })
    expect(mocks.charge).toHaveBeenCalledTimes(2)
    for (const [arg] of mocks.charge.mock.calls) expect(arg).toMatchObject({ modelTier: 'ultimate', multiplierBps: 25000,
      requestTokens: 100, responseTokens: 20 })
    expect(mocks.runtime).not.toHaveBeenCalled()
    expect(selected.reasoningEffort).toBe('high')
    expect(frozen).toEqual(original)
  })

  it.each(['standard', 'performance'] as const)('keeps the YunShu %s main default and actual review usage across all review phases', async tier => {
    const modelRuntime = qualityRuntime({ tier, provider: 'Xiaomi_YunShu', modelName: 'mimo-v2.6-flash', baseUrl: 'https://yunshu.chevolink.com/v1',
      reasoningEffort: 'medium', reasoningEfforts: ['low', 'medium', 'high'], reasoningParameterMode: undefined, thinkingEnabled: undefined, multiplierBps: 15000 })
    const original = structuredClone(modelRuntime)
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    const actions = ['agent3HumanityCritic', 'agent3HumanityFormatRecovery', 'agent3HumanityEvidenceCorrection', 'agent3HumanityRevision', 'agent3HumanityRevisionRetry',
      'agent3ContinuityCritic', 'agent3ContinuityCriticSecondPass', 'agent3ContinuityRepair', 'agent3ContinuityRepairRetry']
      .flatMap(action => [action, `${action}OutputRecovery`, `${action}EmptyRecovery`])
    for (const action of ['mainWriting', ...actions, 'mainWriting']) await generateTextCompletion('Synthetic rules', 'Synthetic full chapter', { userId: 'test', action, modelRuntime })
    const bodies = fetcher.mock.calls.map(call => JSON.parse(String(call[1]?.body)))
    expect(bodies[0]).toEqual(bodies.at(-1))
    expect(bodies[0]).toMatchObject({ thinking: { type: 'enabled' }, model: modelRuntime.modelName })
    for (const body of bodies.slice(1, -1)) {
      expect(body).toMatchObject({ thinking: { type: 'disabled' }, model: modelRuntime.modelName })
      expect(body).not.toHaveProperty('reasoning_effort')
    }
    for (const call of fetcher.mock.calls) expect(call[0]).toBe(modelRuntime.baseUrl + '/chat/completions')
    for (const [arg] of mocks.charge.mock.calls) expect(arg).toMatchObject({ modelTier: tier, multiplierBps: 15000, requestTokens: 100, responseTokens: 20 })
    expect(mocks.charge).toHaveBeenCalledTimes(actions.length + 2)
    expect(fetcher).toHaveBeenCalledTimes(actions.length + 2)
    expect(modelRuntime).toEqual(original)
  })

  it('preserves the configured main-writing high payload before and after a quality check', async () => {
    const modelRuntime = qualityRuntime({ tier: 'speed', provider: 'Ant Ling', modelName: 'Ling-3.0-flash', baseUrl: 'https://api.ant-ling.com/v1',
      reasoningParameterMode: undefined, thinkingEnabled: undefined })
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    const reviews = ['agent3HumanityCritic', 'agent3HumanityFormatRecovery', 'agent3HumanityEvidenceCorrection', 'agent3ContinuityCritic', 'agent3ContinuityCriticSecondPass'].flatMap(action => [action, `${action}OutputRecovery`, `${action}EmptyRecovery`])
    for (const action of ['mainWriting', ...reviews, 'mainWriting']) await generateTextCompletion('规则', '合成正文', { userId: 'test', action, modelRuntime })
    const bodies = fetcher.mock.calls.map(call => JSON.parse(String(call[1]?.body)))
    expect(bodies[0]).toEqual(bodies.at(-1))
    expect(bodies[0]).toMatchObject({ thinking: { type: 'enabled' } })
    for (const body of bodies.slice(1, -1)) expect(body).toMatchObject({ thinking: { type: 'disabled' } })
    expect(modelRuntime.reasoningEffort).toBe('high')
    expect(fetcher).toHaveBeenCalledTimes(reviews.length + 2)
  })

  it.each(['standard', 'performance'] as const)('does not switch the current %s check to an alternate route after provider rejection', async tier => {
    const unsupported = tier === 'performance'
    const source = qualityRuntime({ tier, provider: 'fixture', modelName: `primary-${tier}`, baseUrl: `https://primary-${tier}.example/v1` })
    mocks.runtime.mockResolvedValue(source)
    mocks.findModel.mockResolvedValue({ id: `quality-${tier}`, tier, provider: source.provider, modelName: source.modelName, baseUrl: source.baseUrl,
      apiKeyCiphertext: source.apiKey, metadata: { routes: [{ id: tier === 'standard' ? '00000000-0000-4000-8000-000000000041' : '00000000-0000-4000-8000-000000000042',
        label: 'alternate', provider: 'deepseek', modelName: 'deepseek-v4-flash', baseUrl: unsupported ? 'https://unknown-quality-proxy.example/v1' : 'https://api.deepseek.com/v1',
        apiKeyCiphertext: 'fixture-alternate', enabled: true }] } })
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse())
      .mockImplementationOnce(async () => new Response('{"error":{"message":"busy"},"usage":{"prompt_tokens":0,"completion_tokens":0}}', { status: 503 }))
    vi.stubGlobal('fetch', fetcher)
    const result = generateTextCompletion('规则', '合成完整正文', { userId: 'test', action: 'agent3HumanityCritic', modelRuntime: source })
    await expect(result).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][0]).toBe(source.baseUrl + '/chat/completions')
    expect(mocks.findModel).not.toHaveBeenCalled()
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ reasoning_effort: 'none' })
    expect(source.reasoningParameterMode).toBe('native')
    expect(source.reasoningEffort).toBe('high')
  })
})

describe('explicit zero provider usage is not missing usage', () => {
  it.each(['none', 'high'] as const)('uses the configured Ling %s default for an auxiliary call without changing usage or the route', async reasoningEffort => {
    const modelRuntime = { tier: 'speed' as const, provider: 'Ant Ling', modelName: 'Ling-3.0-flash',
      baseUrl: 'https://api.ant-ling.com/v1', apiKey: 'fixture-not-a-key', reasoningEffort,
      reasoningEfforts: ['none', 'high'] as Array<'none' | 'high'>, multiplierBps: 0, visionEnabled: false, contextWindowTokens: 128000 }
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      choices: [{ message: { content: '合成结果' }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 8 },
    })))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('system', '合成输入', { userId: 'test', action: 'test', modelRuntime })).resolves.toBe('合成结果')
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][0]).toBe('https://api.ant-ling.com/v1/chat/completions')
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    expect(body).toMatchObject({ model: 'Ling-3.0-flash', thinking: { type: reasoningEffort === 'none' ? 'disabled' : 'enabled' } })
    expect(body).not.toHaveProperty('reasoning_effort')
    expect(modelRuntime.reasoningEffort).toBe(reasoningEffort)
    expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ requestTokens: 20, responseTokens: 8 }))
  })

  it.each(Object.entries(TEXT_ACTION_TASKS).filter(([, task]) => task !== 'quality' && task !== 'continuity' && task !== 'creative_critique'))('routes ordinary auxiliary %s body through frozen purpose %s and honors effort', async (action, task) => {
    mocks.runtime.mockImplementation(async (tier, _user, _custom, effort) => ({ tier, provider: 'openai', modelName: 'selected-model',
      baseUrl: 'https://selected.example/v1', apiKey: 'fixture-not-a-key', reasoningEffort: effort ?? 'high', reasoningEfforts: ['none', 'low', 'medium', 'high'],
      reasoningParameterMode: 'native', thinkingEnabled: false,
      multiplierBps: tier === 'custom' ? 0 : 25000, visionEnabled: true, contextWindowTokens: 128000 }))
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({ choices: [{ message: { content: '完整结果' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } })))
    vi.stubGlobal('fetch', fetcher)
    await withModelAssignmentContext({ userId: 'test', novelId: 'novel', frozen: { version: 1, globalRevision: 1, novelRevision: 0,
      assignments: { [task]: { modelTier: 'ultimate', reasoningEffort: 'high' } } } }, () => generateTextCompletion('isolated-system', '完整正文及上下文', {
      userId: 'test', novelId: 'novel', action, boundedReview: true, multiplierBps: 0,
      modelRuntime: { tier: 'custom', provider: 'openai', modelName: 'old-main', apiKey: 'fixture-not-a-key', baseUrl: 'https://old.example/v1',
        reasoningEffort: 'low', reasoningEfforts: ['low'], multiplierBps: 0, visionEnabled: false, contextWindowTokens: 128000 },
    }))
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][0]).toBe('https://selected.example/v1/chat/completions')
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ model: 'selected-model', reasoning_effort: 'high',
      messages: [{ role: 'system', content: 'isolated-system' }, { role: 'user', content: '完整正文及上下文' }] })
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ modelTier: 'ultimate', multiplierBps: 25000,
      billingSnapshot: { version: 'credits-v1-exact', modelTier: 'ultimate', multiplierBps: 25000 } }) }))
  })
  it.each(Object.entries(TEXT_ACTION_TASKS).filter(([, task]) => task === 'quality' || task === 'continuity' || task === 'creative_critique')
    .flatMap(([action, task]) => ([
      { tier: 'speed', multiplierBps: 10000 }, { tier: 'builtin_1234567890abcdef', multiplierBps: 17500 }, { tier: 'custom', multiplierBps: 0 },
    ] as const).map(selected => ({ action, task, ...selected }))))(
    '$action uses current $tier and multiplier $multiplierBps instead of its $task assignment', async ({ action, task, tier, multiplierBps }) => {
    const selected = qualityRuntime({ tier, multiplierBps })
    const frozen = { version: 1 as const, globalRevision: 1, novelRevision: 0,
      assignments: { [task]: { modelTier: 'ultimate' as const, reasoningEffort: 'high' as const } } }
    const original = structuredClone(frozen)
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse())
    vi.stubGlobal('fetch', fetcher)
    await withModelAssignmentContext({ userId: 'test', novelId: 'novel', frozen }, () => generateTextCompletion('检查规则', '完整正文及上下文', {
      userId: 'test', novelId: 'novel', action, modelRuntime: selected, multiplierBps: 0,
    }))
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][0]).toBe(selected.baseUrl + '/chat/completions')
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ model: selected.modelName, reasoning_effort: 'none',
      messages: [{ role: 'system', content: '检查规则' }, { role: 'user', content: '完整正文及上下文' }] })
    expect(mocks.runtime).not.toHaveBeenCalled()
    expect(mocks.findModel).not.toHaveBeenCalled()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ modelTier: tier, multiplierBps,
      billingSnapshot: tier === 'custom' ? { version: 'byok-exempt' } : { version: 'credits-v1-exact', modelTier: tier, multiplierBps } })
    if (tier === 'custom') expect(mocks.charge).not.toHaveBeenCalled()
    else {
      expect(mocks.charge).toHaveBeenCalledOnce()
      expect(mocks.charge.mock.calls[0][0]).toMatchObject({ modelTier: tier, multiplierBps, requestTokens: 100, responseTokens: 20 })
      expect(mocks.imageCharge).not.toHaveBeenCalled()
    }
    expect(frozen).toEqual(original)
    expect(selected.multiplierBps).toBe(multiplierBps)
  })
  it.each(['speed', 'custom'] as const)('sends non-thinking critic requests for %s without changing the selected model or main-turn effort', async tier => {
    const runtime = { tier, provider: 'deepseek', modelName: 'deepseek-flash', apiKey: 'fixture-not-a-key', baseUrl: 'https://api.deepseek.com/v1',
      reasoningEffort: 'high' as const, reasoningEfforts: ['low', 'high'] as const, thinkingEnabled: true, reasoningParameterMode: 'native' as const,
      multiplierBps: 0, visionEnabled: false, contextWindowTokens: 128000 }
    const fetcher = vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"{\\"findings\\":[]}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":8}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetcher)
    await generateTextCompletion('system', '完整正文', { userId: 'test', action: 'agent3ContinuityCritic', boundedReview: true, maxOutputTokens: 16384,
      modelRuntime: { ...runtime, reasoningEfforts: [...runtime.reasoningEfforts] } })
    await chatWithTools({ messages: [{ role: 'user', content: '完整正文' }], tools: [], ...runtime, model: runtime.modelName,
      providerApiKey: runtime.apiKey, providerBaseUrl: runtime.baseUrl, boundedReview: true, usageLog: { userId: 'test', action: 'continuity_critic', modelTier: tier, multiplierBps: 0 } })
    for (const call of vi.mocked(fetch).mock.calls) {
      const body = JSON.parse(String(call[1]?.body))
      expect(body).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'disabled' } })
      expect(body.reasoning_effort).toBeUndefined()
    }
    expect(runtime.reasoningEffort).toBe('high')
  })
  it.each([
    { label: 'custom with validated low', tier: 'custom' as const, mode: 'native' as const, efforts: ['low', 'max'] as const, expected: 'low' },
    { label: 'built-in without low', tier: 'builtin_1234567890abcdef' as const, mode: 'native' as const, efforts: ['max'] as const, expected: 'max' },
    { label: 'custom without an effort parameter', tier: 'custom' as const, mode: 'omit' as const, efforts: ['max'] as const, expected: undefined },
  ])('GLM 5.3 Flash $label keeps the selected route and applies only supported review controls', async ({ tier, mode, efforts, expected }) => {
    const modelRuntime = { tier, provider: 'glm', modelName: 'GLM-5.3-Flash', apiKey: 'fixture-only', baseUrl: 'https://glm-fixture.invalid/v1',
      reasoningEffort: 'max' as const, reasoningEfforts: [...efforts], thinkingEnabled: true, reasoningParameterMode: mode,
      multiplierBps: tier === 'custom' ? 0 : 10000, visionEnabled: false, contextWindowTokens: 128000 }
    const report = JSON.stringify({ findings: [{ signal: 'object', severity: 'error', explanation: '账本金额不相符。', suggestion: '按十分之一更正。', evidence: [{ sourceId: 'q123456789abc' }] }] })
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: report }, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 70 } })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('连续性规则', '原文证据', { userId: 'test', action: 'agent3ContinuityCritic',
      modelRuntime, maxOutputTokens: 16384, boundedReview: true })).resolves.toBe(report)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][0]).toBe(modelRuntime.baseUrl + '/chat/completions')
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    expect(body).toMatchObject({ model: modelRuntime.modelName, thinking: { type: 'enabled' } })
    expect(body.reasoning_effort).toBe(expected)
    expect(modelRuntime.reasoningEffort).toBe('max')
  })
  it.each([
    { action: 'continuity_critic', provider: 'fixture', model: 'selected', efforts: ['none', 'high'] as const, expected: 'none' },
    { action: 'continuity_reassessment', provider: 'fixture', model: 'selected', efforts: ['none', 'high'] as const, expected: 'none' },
    { action: 'continuity_critic', provider: 'glm', model: 'GLM-5.3-Flash', efforts: ['low', 'high'] as const, expected: 'low' },
  ] as const)('freezes $action on $model with the bounded reasoning and selected route', async ({ action, provider: identifier, model, efforts, expected }) => {
    const provider = await import('../../api/lib/agent/runtime-provider.js')
    const heartbeatModule = await import('../../api/lib/agent/runtime-heartbeat.js')
    // This unit observes request construction before admission. Actual lease,
    // price and send guards are exercised by the durable PostgreSQL suite.
    const heartbeat = vi.spyOn(heartbeatModule, 'withLeaseHeartbeat').mockImplementation(async (_lease, signal, work) => work(signal ?? new AbortController().signal))
    const capture = vi.spyOn(provider, 'beginDurableChat').mockRejectedValueOnce(new Error('captured admission before HTTP'))
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const price = { version: 'credits-v2-itemized' as const, modelTier: 'speed' as const, multiplierBps: 10000,
      rateCardId: 'fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } }
    try {
      await expect(chatWithTools({ messages: [{ role: 'system', content: 'review rules' }, { role: 'user', content: 'full current input' }], tools: [],
        provider: identifier, model, providerBaseUrl: 'https://selected.invalid/v1', providerApiKey: 'fixture-only',
        reasoningEffort: 'high', reasoningEfforts: [...efforts], reasoningParameterMode: 'native', boundedReview: false,
        durableExecution: { lease: { userId: 'test', runId: 'run', taskRootId: 'root', ownerId: 'worker', claimId: 'claim', epoch: 1n },
          parentOperationId: 'tool', operationKey: `aux:tool:${action}`, auxiliaryStep: action, attemptKey: '1', price },
        usageLog: { userId: 'test', action, modelTier: 'speed', multiplierBps: 10000 },
      })).rejects.toThrow('captured admission before HTTP')
      expect(capture.mock.calls[0][0]).toMatchObject({ provider: identifier, model, price,
        request: { endpoint: 'https://selected.invalid/v1/chat/completions', body: { model, reasoning_effort: expected } } })
      expect(fetcher).not.toHaveBeenCalled()
    } finally { capture.mockRestore(); heartbeat.mockRestore() }
  })
  it('blocks a frozen legacy balance only at admission without rewriting the prepared request', async () => {
    const provider = await import('../../api/lib/agent/runtime-provider.js')
    const heartbeatModule = await import('../../api/lib/agent/runtime-heartbeat.js')
    const heartbeat = vi.spyOn(heartbeatModule, 'withLeaseHeartbeat').mockImplementation(async (_lease, signal, work) => work(signal ?? new AbortController().signal))
    const capture = vi.spyOn(provider, 'beginDurableChat').mockImplementationOnce(async input => {
      await input.admit()
      throw Error('unexpected dispatch')
    })
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const price = { version: 'credits-v2-itemized' as const, modelTier: 'speed' as const, multiplierBps: 10000,
      rateCardId: 'fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } }
    const preparedAuxiliaryRequest = { endpoint: 'https://selected.invalid/v1/chat/completions', body: {
      model: 'selected', stream: true, messages: [
        { role: 'assistant', tool_calls: [{ type: 'function', id: 'one', function: { name: 'account_credits', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'one', content: '<tool_output tool="account_credits">\n{"dailyRemaining":999}\n</tool_output>' },
      ],
    } }
    const original = structuredClone(preparedAuxiliaryRequest)
    try {
      await expect(chatWithTools({ messages: [{ role: 'user', content: 'check' }], tools: [], preparedAuxiliaryRequest,
        provider: 'fixture', model: 'selected', providerBaseUrl: 'https://selected.invalid/v1', providerApiKey: 'fixture-only',
        durableExecution: { lease: { userId: 'test', runId: 'run', taskRootId: 'root', ownerId: 'worker', claimId: 'claim', epoch: 1n },
          parentOperationId: 'tool', operationKey: 'aux:tool:continuity_critic', auxiliaryStep: 'continuity_critic', attemptKey: '1', price },
        usageLog: { userId: 'test', action: 'continuity_critic', modelTier: 'speed', multiplierBps: 10000 },
      })).rejects.toMatchObject({ code: 'RUNTIME_ACCOUNT_CONTEXT_STALE' })
      expect(capture).toHaveBeenCalledOnce()
      expect(capture.mock.calls[0][0].request).toMatchObject(original)
      expect(preparedAuxiliaryRequest).toEqual(original)
      expect(fetcher).not.toHaveBeenCalled()
    } finally { capture.mockRestore(); heartbeat.mockRestore() }
  })
  it.each([429, 500, 503])('routes a rejected HTTP %s request to another configured account', async status => {
    const ledger = new Map<string, Record<string, unknown>>()
    mocks.create.mockImplementation(async ({ data }) => {
      const row = { id: `route-usage-${ledger.size + 1}`, creditChargeMilli: 0, reservedCreditMilli: 123, ...data }
      ledger.set(row.id, row); return { ...row }
    })
    mocks.update.mockImplementation(async ({ where, data }) => {
      const row = ledger.get(where.id)!; Object.assign(row, data); return { ...row }
    })
    mocks.findUsage.mockImplementation(async ({ where }) => ledger.get(where.id) ?? null)
    mocks.charge.mockImplementation(async ({ usageLogId, requestTokens, responseTokens }) => {
      const chargedMilli = requestTokens === 0 && responseTokens === 0 ? 0 : 10
      Object.assign(ledger.get(usageLogId)!, { billingStatus: 'settled', reservedCreditMilli: 0, creditChargeMilli: chargedMilli })
      return { chargedMilli, remainingMilli: 1000, exhausted: false }
    })
    const primary = { id: `primary-${status}`, tier: 'speed', provider: 'openai', modelName: 'fixture', baseUrl: 'https://primary.test/v1', apiKeyCiphertext: 'fixture-not-a-key', metadata: { routes: [{ id: `00000000-0000-4000-8000-000000000${status}`, label: 'backup', provider: 'openai', modelName: 'backup', baseUrl: 'https://backup.test/v1', apiKeyCiphertext: 'other-fixture-key', enabled: true }] } }
    mocks.findModel.mockResolvedValue(primary)
    mocks.runtime.mockResolvedValue({ tier: 'speed', apiKey: 'fixture-not-a-key', baseUrl: primary.baseUrl, provider: 'openai', reasoningEffort: 'high', multiplierBps: 10000, modelName: 'fixture' })
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'busy' }, usage: { prompt_tokens: 0, completion_tokens: 0 } }), { status }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '完整结果' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).resolves.toBe('完整结果')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[0][1].headers.Authorization).not.toBe(fetcher.mock.calls[1][1].headers.Authorization)
  })
  it.each(['agent3HumanityCritic', 'agent3ContinuityCritic'].flatMap(action => [429, 500, 503].map(status => ({ action, status }))))(
    '$action rejects HTTP $status after one current-model dispatch without alternate routing', async ({ action, status }) => {
    const selected = qualityRuntime({ tier: 'standard', multiplierBps: 15000 })
    mocks.findModel.mockResolvedValue({ id: 'primary-check', tier: 'standard', provider: selected.provider, modelName: selected.modelName,
      baseUrl: selected.baseUrl, apiKeyCiphertext: selected.apiKey, metadata: { routes: [{ id: '00000000-0000-4000-8000-000000000041',
        label: 'backup', provider: 'openai', modelName: 'backup', baseUrl: 'https://backup.test/v1', apiKeyCiphertext: 'other-fixture-key', enabled: true }] } })
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({ error: { message: 'busy' },
      usage: { prompt_tokens: 0, completion_tokens: 0 } }), { status }))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('规则', '完整正文', { userId: 'test', action, modelRuntime: selected })).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][0]).toBe(selected.baseUrl + '/chat/completions')
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.findModel).not.toHaveBeenCalled()
    expect(mocks.runtime).not.toHaveBeenCalled()
  })
  it('does not treat a valid-looking truncated JSON gateway report as complete', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: '{"findings":[]}' }, finish_reason: 'length' }], usage: { prompt_tokens: 20, completion_tokens: 8192 } })))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('system', 'chapter', { userId: 'test', action: 'quality', maxOutputTokens: 8192 })).rejects.toMatchObject({ code: 'AI_PROVIDER_OUTPUT_LIMIT' })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ responseTokens: 8192 }))
  })
  it('preserves reported continuity usage even when the provider emits reasoning contrary to the requested non-thinking policy', async () => {
    const fetcher = vi.fn(async () => new Response('data: {"choices":[{"delta":{"reasoning_content":"检查过程"}}]}\n\ndata: {"choices":[{"delta":{"content":"{\\"findings\\":[]}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":9000}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('system', '完整正文', { userId: 'test', action: 'agent3ContinuityCritic', maxOutputTokens: 16_384, reasoningEffort: 'low', modelRuntime: qualityRuntime({ tier: 'speed', multiplierBps: 10000 }) })).resolves.toBe('{"findings":[]}')
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))
    expect(body).toMatchObject({ max_tokens: 16_384, reasoning_effort: 'none' })
    expect(body.messages[1].content).toBe('完整正文')
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ responseTokens: 9000 }))
  })
  it('sends MiMo the thinking switch and an enforceable max_completion_tokens budget instead of the ignored max_tokens', async () => {
    const fetcher = vi.fn(async () => new Response('data: {"choices":[{"delta":{"reasoning_content":"核对过程"}}]}\n\ndata: {"choices":[{"delta":{"content":"{\\"findings\\":[]}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":9000,"completion_tokens_details":{"reasoning_tokens":6000}}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetcher)
    mocks.runtime.mockResolvedValue({ tier: 'standard', apiKey: 'fixture-not-a-key', provider: 'xiaomi', baseUrl: 'https://api.xiaomimimo.com/v1', reasoningEffort: 'low', multiplierBps: 0, modelName: 'mimo-v2.6-flash' })
    await expect(generateTextCompletion('system', '完整正文', { userId: 'test', action: 'agent3ContinuityCritic', modelTier: 'standard', maxOutputTokens: 16_384, reasoningEffort: 'low' })).resolves.toBe('{"findings":[]}')
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))
    expect(body.max_completion_tokens).toBe(16_384)
    expect(body).not.toHaveProperty('max_tokens')
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body).not.toHaveProperty('reasoning_effort')
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ responseTokens: 9000 }))
  })
  it('aborts a silent MiMo stream after the idle window instead of waiting for the whole call deadline', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"思考"}}]}\n\n'))
        // 之后保持静默，模拟网关挂死
      } }), { headers: { 'content-type': 'text/event-stream' } }))
      vi.stubGlobal('fetch', fetcher)
      mocks.runtime.mockResolvedValue({ tier: 'standard', apiKey: 'fixture-not-a-key', provider: 'xiaomi', baseUrl: 'https://api.xiaomimimo.com/v1', reasoningEffort: 'low', multiplierBps: 0, modelName: 'mimo-v2.6-flash' })
      const result = generateTextCompletion('system', '完整正文', { userId: 'test', action: 'agent3ContinuityCritic', modelTier: 'standard', maxOutputTokens: 16_384, reasoningEffort: 'low' })
      const assertion = expect(result).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(env.aiTextStreamIdleMs)
      await assertion
      expect(fetcher).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })
  it('keeps an active review stream beyond the former total deadline and saves its actual final usage', async () => {
    vi.useFakeTimers()
    try {
      const encoder = new TextEncoder(), cadence = env.aiTextStreamIdleMs / 2
      const duration = Math.max(360_000, env.aiTextTimeoutMs) + cadence
      let interval: ReturnType<typeof setInterval>, completion: ReturnType<typeof setTimeout>
      const fetcher = vi.fn(async (_url: unknown, input?: RequestInit) => new Response(new ReadableStream({ start(controller) {
        input!.signal!.addEventListener('abort', () => controller.error(input!.signal!.reason), { once: true })
        const push = (frame: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}

`))
        interval = setInterval(() => push({ choices: [{ delta: { reasoning_content: '核对' } }] }), cadence)
        completion = setTimeout(() => {
          clearInterval(interval)
          push({ choices: [{ delta: { content: '{"findings":[]}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 9000 } })
          controller.close()
        }, duration)
      }, cancel() { clearInterval(interval); clearTimeout(completion) } }), { headers: { 'content-type': 'text/event-stream' } }))
      vi.stubGlobal('fetch', fetcher)
      const author = new AbortController()
      const result = generateReviewCompletion('system', '完整正文', { userId: 'test', action: 'agent3HumanityCritic', signal: author.signal, modelRuntime: qualityRuntime({ tier: 'speed', multiplierBps: 10000 }) })
      await vi.advanceTimersByTimeAsync(duration)
      await expect(result).resolves.toBe('{"findings":[]}')
      expect(fetcher).toHaveBeenCalledOnce()
      expect(author.signal.aborted).toBe(false)
      expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ requestTokens: 100, responseTokens: 9000 }))
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it('bounds the first HTTP response and preserves an unknown request without retrying', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn((_url: unknown, input?: RequestInit) => new Promise<Response>((_resolve, reject) =>
        input!.signal!.addEventListener('abort', () => reject(input!.signal!.reason), { once: true })))
      vi.stubGlobal('fetch', fetcher)
      const result = generateReviewCompletion('system', 'chapter', { userId: 'test', action: 'agent3HumanityCritic', modelRuntime: qualityRuntime() })
      const assertion = expect(result).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(env.aiTextTimeoutMs)
      await assertion
      expect(fetcher).toHaveBeenCalledOnce()
      expect(mocks.charge).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it.each(['headers', 'sse', 'json'] as const)('honors author cancellation during %s without relabeling it or retrying', async phase => {
    vi.useFakeTimers()
    try {
      const author = new AbortController(), cancellation = new Error('author stopped review')
      const fetcher = vi.fn((_url: unknown, input?: RequestInit) => {
        if (phase === 'headers') return new Promise<Response>((_resolve, reject) => input!.signal!.addEventListener('abort', () => reject(input!.signal!.reason), { once: true }))
        return Promise.resolve(new Response(new ReadableStream({ start(controller) {
          input!.signal!.addEventListener('abort', () => controller.error(input!.signal!.reason), { once: true })
          controller.enqueue(new TextEncoder().encode(phase === 'sse' ? 'data: {"choices":[]}\n\n' : '{"choices":['))
        } }), { headers: { 'content-type': phase === 'sse' ? 'text/event-stream' : 'application/json' } }))
      })
      vi.stubGlobal('fetch', fetcher)
      const result = generateReviewCompletion('system', 'chapter', { userId: 'test', action: 'agent3HumanityCritic', signal: author.signal, modelRuntime: qualityRuntime() })
      const assertion = expect(result).rejects.toBe(cancellation)
      await vi.advanceTimersByTimeAsync(0)
      author.abort(cancellation)
      await assertion
      expect(fetcher).toHaveBeenCalledOnce()
      expect(mocks.charge).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it('applies the idle watchdog to a stalled JSON gateway body', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('{"choices":['))
      } }), { headers: { 'content-type': 'application/json' } }))
      vi.stubGlobal('fetch', fetcher)
      const result = generateReviewCompletion('system', 'chapter', { userId: 'test', action: 'agent3HumanityCritic', modelRuntime: qualityRuntime() })
      const assertion = expect(result).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(env.aiTextStreamIdleMs)
      await assertion
      expect(fetcher).toHaveBeenCalledOnce()
      expect(mocks.charge).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it('classifies gateway HTML timeouts without reporting a malformed quality report or redispatching', async () => {
    const fetcher = vi.fn(async () => new Response('<html>Gateway Timeout</html>', { status: 504 }))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('system', 'chapter', { userId: 'test', action: 'quality' })).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.charge).not.toHaveBeenCalled()
    const body = JSON.parse((fetcher.mock.calls as unknown as Array<[string, RequestInit]>)[0][1].body as string)
    expect(body).toMatchObject({ stream: true, stream_options: { include_usage: true } })
    expect(body.max_tokens).toBeGreaterThan(0) // Explicit output budget matches admission instead of the provider's smaller default.
  })
  it('preserves a committed estimate while saving a delayed report without recharging or redispatching', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '完整报告' } }],
      usage: { prompt_tokens: 73623, completion_tokens: 5136 } })))
    vi.stubGlobal('fetch', fetcher)
    mocks.update.mockRejectedValueOnce(Object.assign(new Error('no longer pending'), { code: 'P2025' }))
    mocks.findUsage.mockResolvedValue({ id: 'test-usage', billingStatus: 'settled', creditChargeMilli: 19217, usageSource: 'reported' })
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).resolves.toBe('完整报告')
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ billingStatus: { not: 'settled' } }) }))
    const late = mocks.updateMany.mock.calls.find(([arg]) => arg.where.billingStatus === 'settled')?.[0]
    expect(late).toMatchObject({ where: { id: 'test-usage', userId: 'test', usageSource: { not: 'reported' } },
      data: { requestTokens: 73623, responseTokens: 5136, usageSource: 'reported' } })
    expect(late.data).not.toHaveProperty('billingStatus')
    expect(late.data).not.toHaveProperty('creditChargeMilli')
    expect(mocks.charge).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it.each([true, false])('retains late usage on an interrupted settled stream, complete=%s', async complete => {
    const totals = { prompt_tokens: 100, ...(complete ? { completion_tokens: 20 } : {}) }
    const frames = 'data: {"choices":[{"delta":{"content":"片段"}}]}\n\ndata: ' + JSON.stringify({ usage: totals, choices: [] }) + '\n\n'
    const fetcher = vi.fn(async () => new Response(frames, { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetcher)
    mocks.updateMany.mockImplementation(async ({ where }) => ({ count: where.billingStatus === 'settled' ? 1 : 0 }))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).rejects.toMatchObject({ code: 'AI_PROVIDER_INCOMPLETE' })
    const writes = mocks.updateMany.mock.calls.map(([arg]) => arg)
    expect(writes.some(arg => arg.data.billingRetryAt instanceof Date && arg.data.billingEvidence?.responseObserved)).toBe(true)
    const late = writes.find(arg => arg.where.billingStatus === 'settled')
    expect(late.where).toMatchObject({ id: 'test-usage', userId: 'test', usageSource: { not: 'reported' } })
    expect(late.data.requestTokens).toBe(100)
    expect(late.data.responseTokens).toBe(complete ? 20 : undefined)
    expect(late.data.usageSource).toBe(complete ? 'reported' : undefined)
    expect(late.data).not.toHaveProperty('billingStatus')
    expect(late.data).not.toHaveProperty('creditChargeMilli')
    expect(mocks.charge).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('keeps estimated evidence separate from absent provider usage on successful output', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '完整报告' } }] }))))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).resolves.toBe('完整报告')
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ requestTokens: null, responseTokens: null, usageSource: 'estimated' }) }))
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ billingEvidence: expect.objectContaining({ responseObserved: true, outputEstimate: 4 }) }) }))
    expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ requestTokens: 0, responseTokens: 0 })) // Settlement reads the saved evidence, not fabricated provider totals.
  })
  it('preserves partial auxiliary output counts on a broken SSE stream without returning a completed report', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"已收到的片段"}}]}\n\n', { headers: { 'content-type': 'text/event-stream' } })))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).rejects.toThrow('连接提前结束')
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ billingEvidence: expect.objectContaining({ responseObserved: true, outputEstimate: 6 }) }) }))
    expect(mocks.charge).not.toHaveBeenCalled()
  })
  it('settles a complete SSE auxiliary response using reported usage', async () => {
    const frames = 'data: {"choices":[{"delta":{"content":"完整报告"}}]}\n\ndata: {"usage":{"prompt_tokens":100,"completion_tokens":20},"choices":[]}\n\ndata: [DONE]\n\n'
    vi.stubGlobal('fetch', vi.fn(async () => new Response(frames, { headers: { 'content-type': 'text/event-stream' } })))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).resolves.toBe('完整报告')
    expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ requestTokens: 100, responseTokens: 20 }))
  })
  it.each([false, true])('journals the actual usage ID before provider send; rejected=%s', async rejected => {
    const usage: Record<string, unknown> = { id: 'test-usage', usageSource: 'prepared', billingStatus: 'prepared',
      requestTokens: null, responseTokens: null, reservedCreditMilli: 200 }
    mocks.updateMany.mockImplementation(async ({ data }) => { Object.assign(usage, data); return { count: 1 } })
    mocks.update.mockImplementation(async ({ data }) => { Object.assign(usage, data); return usage })
    mocks.findUsage.mockResolvedValue(usage)
    let journaled = false
    const fetcher = vi.fn(async () => { expect(journaled).toBe(true); return qualityResponse() })
    vi.stubGlobal('fetch', fetcher)
    const trace = createTextRequestTrace(), failure = new Error('ownership journal rejected')
    const journal = vi.fn(async (usageId: string) => {
      expect(usageId).toBe('test-usage'); expect(fetcher).not.toHaveBeenCalled()
      if (rejected) throw failure
      journaled = true
    })
    const request = withTextRequestTrace(trace, () => generateTextCompletion('system', 'user', { userId: 'test', action: 'test', beforeProviderDispatch: journal }))
    if (rejected) {
      await expect(request).rejects.toBe(failure)
      expect(fetcher).not.toHaveBeenCalled(); expect(mocks.charge).not.toHaveBeenCalled()
      expect(usage).toMatchObject({ billingStatus: 'not_dispatched', reservedCreditMilli: 0, requestTokens: null, responseTokens: null })
      expect(trace.records).toEqual([{ usageId: 'test-usage', status: 'not_dispatched', billingKnown: true }])
    } else { await expect(request).resolves.toBe('{"findings":[]}'); expect(fetcher).toHaveBeenCalledOnce() }
    expect(journal).toHaveBeenCalledOnce()
  })
  it.each(['stop', 'length', 'incomplete', 'malformed-after-stop'] as const)('observes %s SSE once and preserves real usage even when its observer throws', async finish => {
    for (const observerThrows of [false, true]) {
      const usage: Record<string, unknown> = { id: 'test-usage', usageSource: 'prepared', billingStatus: 'prepared',
        requestTokens: null, responseTokens: null, reservedCreditMilli: 200 }
      mocks.updateMany.mockImplementation(async ({ where, data }) => {
        const status = where.billingStatus
        if (status && !(typeof status === 'string' ? usage.billingStatus === status : status.in.includes(usage.billingStatus))) return { count: 0 }
        Object.assign(usage, data)
        return { count: 1 }
      })
      mocks.update.mockImplementation(async ({ data }) => { Object.assign(usage, data); return usage })
      mocks.findUsage.mockResolvedValue(usage)
      mocks.charge.mockImplementation(async () => {
        Object.assign(usage, { billingStatus: 'settled', reservedCreditMilli: 0 })
        return { chargedMilli: 200, remainingMilli: 1000, exhausted: false }
      })
      const content = ' actual received payload '
      const finishReason = finish === 'incomplete' ? null : finish === 'malformed-after-stop' ? 'stop' : finish
      const frames = `data: ${JSON.stringify({ choices: [{ delta: { content }, ...(finishReason ? { finish_reason: finishReason } : {}) }] })}\n\ndata: ${JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 20 }, choices: [] })}\n\n${finish === 'malformed-after-stop' ? 'data: malformed final frame\n\n' : ''}`
      const fetcher = vi.fn(async () => new Response(frames, { headers: { 'content-type': 'text/event-stream' } }))
      vi.stubGlobal('fetch', fetcher)
      const observerFailure = new Error('observation unavailable')
      const observe = vi.fn(() => { if (observerThrows) throw observerFailure })
      const trace = createTextRequestTrace()
      const request = withTextRequestTrace(trace, () => generateTextCompletion('system', 'user', {
        userId: 'test', action: 'test', onObservedCompletion: observe,
      }))
      if (finish !== 'stop') await expect(request).rejects.toMatchObject({ code: finish === 'length' ? 'AI_PROVIDER_OUTPUT_LIMIT' : finish === 'incomplete' ? 'AI_PROVIDER_INCOMPLETE' : 'AI_PROVIDER_INVALID_RESPONSE' })
      else if (observerThrows) await expect(request).rejects.toBe(observerFailure)
      else await expect(request).resolves.toBe(content.trim())
      expect(observe).toHaveBeenCalledExactlyOnceWith({ usageId: 'test-usage', content, finishReason, toolCalls: [], ...(finish !== 'stop' ? { transportComplete: false } : {}) })
      expect(fetcher).toHaveBeenCalledOnce()
      expect(usage).toMatchObject({ usageSource: 'reported', requestTokens: 100, responseTokens: 20,
        billingStatus: 'settled', reservedCreditMilli: 0, billingEvidence: { responseObserved: true } })
      expect(mocks.charge).toHaveBeenLastCalledWith(expect.objectContaining({ usageLogId: 'test-usage', requestTokens: 100, responseTokens: 20 }))
      expect(textRequestsFinished(trace)).toBe(true)
    }
  })
  it('accepts a provider-confirmed stop without a DONE marker, but keeps missing usage separate', async () => {
    const frames = 'data: {"choices":[{"delta":{"content":"完整报告"},"finish_reason":"stop"}]}\n\n'
    vi.stubGlobal('fetch', vi.fn(async () => new Response(frames, { headers: { 'content-type': 'text/event-stream' } })))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).resolves.toBe('完整报告')
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ requestTokens: null, responseTokens: null }) }))
  })
  it('releases a provider-rejected auxiliary request rather than holding the account', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"message":"rate limited"}}', { status: 429 })))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR', message: '模型服务暂时不可用。' })
    expect(fetch).toHaveBeenCalledOnce() // No readable terminal ledger proof in this fixture.
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { billingStatus: 'provider_rejected', reservedCreditMilli: 0, reservationExpiresAt: null } }))
    expect(mocks.charge).not.toHaveBeenCalled()
  })
  it('routes an internal BYOK completion to its own provider and never charges platform credits', async () => {
    const modelRuntime = { tier: 'custom' as const, apiKey: 'fixture-custom', provider: 'openai',
      baseUrl: 'https://custom.example/v1', modelName: 'custom-model', multiplierBps: 0,
      reasoningEffort: 'high' as const, reasoningEfforts: ['high' as const], visionEnabled: false, contextWindowTokens: null }
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ choices: [{ message: { content: '自定义质量报告' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } })))
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('system', 'chapter', { userId: 'owner', action: 'quality', modelRuntime, reasoningEffort: 'low' })).resolves.toBe('自定义质量报告')
    expect(mocks.runtime).not.toHaveBeenCalled()
    expect(mocks.access).toHaveBeenCalledWith('owner', 'custom', false)
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://custom.example/v1/chat/completions')
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ modelTier: 'custom', multiplierBps: 0, billingSnapshot: { version: 'byok-exempt' } }) }))
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ billingStatus: 'exempt' }) }))
    expect(mocks.charge).not.toHaveBeenCalled()
  })
  it('aborts auxiliary requests immediately without dispatching a retry or billing unknown usage as zero', async () => {
    const controller = new AbortController()
    const fetching = vi.fn(async (_url: unknown, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal)
      controller.abort()
      expect(init.signal!.aborted).toBe(true)
      init.signal!.throwIfAborted()
      return new Response('{}')
    })
    vi.stubGlobal('fetch', fetching)
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetching).toHaveBeenCalledOnce()
    expect(mocks.charge).not.toHaveBeenCalled()
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetching).toHaveBeenCalledOnce()
  })
  it('returns generated output while retaining a failed settlement for recovery', async () => {
    mocks.charge.mockRejectedValueOnce(new Error('wallet unavailable'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '已保存用量的完整结果' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } }))))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).resolves.toBe('已保存用量的完整结果')
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ billingStatus: 'pending_settlement' }) }))
  })
  it('requires the original price snapshot to persist before any provider dispatch', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    mocks.create.mockRejectedValueOnce(new Error('snapshot unavailable'))
    await expect(chatWithTools({ messages: [], tools: [], providerApiKey: 'fixture', usageLog: { userId: 'test', action: 'test' } })).rejects.toThrow('snapshot unavailable')
    expect(fetcher).not.toHaveBeenCalled()
    expect(mocks.charge).not.toHaveBeenCalled()
  })
  it.each([0, -1, 5, 1.5, NaN, Infinity])('rejects invalid shared-service image count %s before charging', async count => {
    await expect(generateCoverImageData('test', { prompt: '封面测试', size: '768x1024', count })).rejects.toThrow()
    expect(mocks.imageCharge).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it('checks image novel ownership before any charge or provider dispatch', async () => {
    mocks.owner.mockRejectedValue(new Error('not owned'))
    await expect(generateCoverImageData('test', { prompt: '封面测试', size: '768x1024', count: 1, novelId: 'other-novel' })).rejects.toThrow('not owned')
    expect(mocks.owner).toHaveBeenCalledWith('test', 'other-novel')
    expect(mocks.imageCharge).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it.each(['empty', 'http-error', 'missing-usage'] as const)('30 CR02: non-streaming %s preserves only reported usage', async scenario => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '' } }],
      ...(scenario === 'missing-usage' ? {} : { usage: { prompt_tokens: 12, completion_tokens: 0 } }) }), { status: scenario === 'http-error' ? 502 : 200 })))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).rejects.toThrow()
    if (scenario === 'missing-usage') {
      expect(mocks.create).toHaveBeenCalledOnce()
      expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ usageSource: 'prepared' }) }))
      expect(mocks.update).not.toHaveBeenCalled()
      expect(mocks.charge).not.toHaveBeenCalled()
    } else {
      expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ requestTokens: 12, responseTokens: 0 }) }))
      expect(mocks.charge).toHaveBeenCalledOnce()
    }
  })

  it('30 CR01: non-streaming paid output also survives exact exhaustion', async () => {
    mocks.charge.mockResolvedValue({ chargedMilli: 10, remainingMilli: 0, exhausted: true })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '完整结果' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } }))))
    await expect(generateTextCompletion('system', 'user', { userId: 'test', action: 'test' })).resolves.toBe('完整结果')
  })

  it.each(['bad-frame', 'provider-error', 'early-eof', 'read-error', 'abort'] as const)('30 CR02: preserves observed usage on %s without returning partial tools', async failure => {
    const controller = new AbortController()
    const first = `data: ${JSON.stringify({ usage: { prompt_tokens: 12, completion_tokens: 0, total_tokens: 12 },
      choices: [{ delta: { content: '尚未完成' } }] })}\n\n`
    const tail = failure === 'bad-frame' ? 'data: {broken\n\n' : failure === 'provider-error' ? 'data: {"error":{"message":"failed"}}\n\n' : ''
    const reader = { read: vi.fn().mockResolvedValueOnce({ done: false, value: new TextEncoder().encode(first + tail) }), cancel: vi.fn().mockResolvedValue(undefined), releaseLock: vi.fn() }
    if (failure === 'read-error') reader.read.mockRejectedValueOnce(new Error('connection failed'))
    else reader.read.mockResolvedValue({ done: true })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body: { getReader: () => reader } })))
    await expect(chatWithTools({ messages: [{ role: 'user', content: 'test' }], tools: [], providerApiKey: 'fixture-not-a-key', signal: controller.signal,
      usageLog: { userId: 'test', action: 'test' }, onChunk: () => {
        if (failure === 'abort') { controller.abort(); throw new DOMException('stopped', 'AbortError') }
      } })).rejects.toThrow()
    expect(mocks.create).toHaveBeenCalledOnce()
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ requestTokens: 12, responseTokens: 0 }) }))
    expect(mocks.charge).toHaveBeenCalledOnce()
    expect(reader.cancel).toHaveBeenCalledOnce()
    expect(reader.releaseLock).toHaveBeenCalledOnce()
  })

  it('30 CR02: missing output usage stays unknown rather than an estimate of partial output', async () => {
    const onUsage = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('data: {"usage":{"prompt_tokens":12},"choices":[]}\n\ndata: {broken\n\n')))
    await expect(chatWithTools({ messages: [{ role: 'user', content: 'test' }], tools: [], providerApiKey: 'fixture-not-a-key',
      usageLog: { userId: 'test', action: 'test' }, onUsage })).rejects.toThrow()
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ requestTokens: 12, responseTokens: null }) }))
    expect(onUsage).toHaveBeenCalledOnce()
    expect(onUsage).toHaveBeenCalledWith({ promptTokens: 12, completionTokens: null, totalTokens: null })
  })

  it('30 CR06: a later invalid usage frame cannot replace earlier trusted usage', async () => {
    await expect(invoke([{ prompt_tokens: 12, completion_tokens: 3 }, { prompt_tokens: -1, completion_tokens: 3 }])).rejects.toThrow()
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ requestTokens: 12, responseTokens: 3 }) }))
    expect(mocks.charge).toHaveBeenCalledOnce()
  })

  it('30 CR01: delivers paid tool arguments at zero balance and blocks the next provider request', async () => {
    mocks.charge.mockResolvedValue({ chargedMilli: 10, remainingMilli: 0, exhausted: true })
    const args = JSON.stringify({ tasks: [{ title: '已付费的场景参数' }] })
    const frame = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'scene', type: 'function', function: { name: 'scene_task_build', arguments: args } }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 } }
    const fetcher = vi.fn(async () => new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`))
    vi.stubGlobal('fetch', fetcher)
    const params = { messages: [{ role: 'user' as const, content: '建立场景' }], tools: [], providerApiKey: 'fixture-not-a-key', usageLog: { userId: 'test', action: 'test' } }
    const result = await chatWithTools(params)
    expect(result.toolCalls).toContainEqual(expect.objectContaining({ id: 'scene', name: 'scene_task_build', arguments: args }))
    expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ usageLogId: 'test-usage', requestTokens: 20, responseTokens: 30 }))
    expect(mocks.update).toHaveBeenCalledOnce() // Observation updates the prepared record; no separate charge display write.
    expect(mocks.update.mock.calls[0][0].data).not.toHaveProperty('creditChargeMilli')
    mocks.access.mockRejectedValueOnce(new Error('credits unavailable'))
    await expect(chatWithTools(params)).rejects.toThrow('credits unavailable')
    expect(fetcher).toHaveBeenCalledOnce()
    expect(mocks.charge).toHaveBeenCalledOnce()
  })

  it.each([[1, 0], [0, 1], [0, 0]])('preserves P=%i O=%i in the result, usage log and charge input', async (p, o) => {
    const result = await invoke([{ prompt_tokens: p, completion_tokens: o, total_tokens: p + o }])
    expect(result.usage).toMatchObject({ promptTokens: p, completionTokens: o, totalTokens: p + o })
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ requestTokens: p, responseTokens: o }) }))
    expect(mocks.charge).toHaveBeenCalledWith(expect.objectContaining({ requestTokens: p, responseTokens: o }))
  })

  it('keeps earlier explicit zero when later frames omit the field', async () => {
    const result = await invoke([{ prompt_tokens: 1, completion_tokens: 0 }, { prompt_cache_hit_tokens: 0, prompt_tokens: 1 }])
    expect(result.usage).toMatchObject({ promptTokens: 1, completionTokens: 0 })
  })

  it('preserves the legacy missing-usage estimate until durable measurement provenance is connected', async () => {
    const result = await invoke([{}])
    expect(result.usage.promptTokens).toBeGreaterThan(0)
    expect(mocks.create).toHaveBeenCalledOnce()
  })
})
it('keeps a review and its paid output recovery on the admitted weighted supplier and tier price', async () => {
  const draw = vi.spyOn(Math, 'random').mockReturnValue(0.75)
  try {
    mocks.findUsage.mockResolvedValue({ usageSource: 'reported', billingStatus: 'settled', requestTokens: 100, responseTokens: 20, reservedCreditMilli: 0 })
    const selected = qualityRuntime({ tier: 'ultimate', provider: 'primary', modelName: 'main', baseUrl: 'https://primary.invalid/v1', multiplierBps: 25000,
      weightedRoutes: { primaryWeight: 70, candidates: [{ id: 'weighted-review', label: 'review relay', weight: 30, provider: 'free-relay',
        modelName: 'unlisted-review-alias', baseUrl: 'https://review.invalid/v1', apiKeyCiphertext: 'synthetic-weighted-key' }] } })
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => qualityResponse()).mockImplementationOnce(async () => qualityResponse('length'))
    vi.stubGlobal('fetch', fetcher)
    const admitted = selectWeightedModelRuntime(selected)
    draw.mockClear()
    await expect(generateReviewCompletion('rules', 'complete manuscript', { userId: 'test', action: 'agent3HumanityCritic', modelRuntime: admitted }))
      .resolves.toBe('{"findings":[]}')
    expect(draw).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledTimes(2)
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).toBe('https://review.invalid/v1/chat/completions')
      expect(JSON.parse(String(init?.body)).model).toBe('unlisted-review-alias')
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer synthetic-weighted-key')
    }
    for (const [{ data }] of mocks.create.mock.calls) expect(data).toMatchObject({ modelTier: 'ultimate', multiplierBps: 25000,
      providerName: 'free-relay', modelName: 'unlisted-review-alias', billingSnapshot: { modelTier: 'ultimate', multiplierBps: 25000 },
      billingEvidence: { weightedRoute: { source: 'candidate', candidateId: 'weighted-review', provider: 'free-relay', model: 'unlisted-review-alias' } } })
    for (const [{ data }] of mocks.updateMany.mock.calls.filter(([arg]) => arg.data.billingEvidence)) {
      expect(data.billingEvidence).toMatchObject({ weightedRoute: { candidateId: 'weighted-review' } })
      expect(JSON.stringify(data.billingEvidence)).not.toContain('synthetic-weighted-key')
    }
    expect(mocks.charge).toHaveBeenCalledTimes(2)
    for (const [charge] of mocks.charge.mock.calls) expect(charge).toMatchObject({ modelTier: 'ultimate', multiplierBps: 25000, requestTokens: 100, responseTokens: 20 })
  } finally { draw.mockRestore() }
})
it('does not redraw or replay a weighted connection after an unknown network outcome', async () => {
  const draw = vi.spyOn(Math, 'random').mockReturnValue(0.9)
  try {
    const selected = qualityRuntime({ tier: 'speed', multiplierBps: 10000, weightedRoutes: { primaryWeight: 0, candidates: [{ id: 'only', label: 'only', weight: 100,
      provider: 'relay', modelName: 'free-alias', baseUrl: 'https://single.invalid/v1', apiKeyCiphertext: 'fixture-only-key' }] } })
    const fetcher = vi.fn(async () => { throw new TypeError('fetch failed') })
    vi.stubGlobal('fetch', fetcher)
    await expect(generateTextCompletion('system', 'content', { userId: 'test', action: 'test', modelRuntime: selected })).rejects.toThrow()
    expect(draw).toHaveBeenCalledOnce(); expect(fetcher).toHaveBeenCalledOnce(); expect(mocks.charge).not.toHaveBeenCalled()
    expect(mocks.create.mock.calls[0][0].data.billingEvidence.weightedRoute.candidateId).toBe('only')
  } finally { draw.mockRestore() }
})
it('cleans the original review deadline when fresh runtime resolution fails before dispatch', async () => {
  vi.useFakeTimers()
  try {
    mocks.runtime.mockRejectedValue(new Error('synthetic configuration failure'))
    await expect(generateReviewCompletion('rules', 'content', { userId: 'test', action: 'agent3HumanityCritic', modelTier: 'speed' })).rejects.toThrow('synthetic configuration failure')
    expect(vi.getTimerCount()).toBe(0)
    expect(mocks.create).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})
