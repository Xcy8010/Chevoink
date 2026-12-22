import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withHumanAdmission } from '../../api/lib/agent/goal-activation-authority.js'
import { nextPromptOffer, supplementAdmission, supplementedNextPrompt } from '../../api/lib/agent/next-prompt-offer.js'
import { observeRunNextPrompt, supplementRunNextPrompt } from '../../api/lib/agent/next-prompt-supplement.js'

const mocks = vi.hoisted(() => ({
  run: vi.fn(), events: vi.fn(), change: vi.fn(), plans: vi.fn(), novel: vi.fn(), cover: vi.fn(), runtime: vi.fn(), model: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', async original => ({ ...await original<object>(), prisma: {
  agentRun: { findFirst: mocks.run, updateMany: mocks.change }, agentRunEvent: { findFirst: mocks.events },
  novel: { findFirst: mocks.novel }, coverAsset: { findFirst: mocks.cover }, $queryRaw: mocks.plans,
} }))
vi.mock('../../api/lib/credits.js', async original => ({ ...await original<object>(), getModelTierRuntime: mocks.runtime }))
vi.mock('../../api/lib/ai-service.js', () => ({ chatWithTools: mocks.model }))

const source = { sessionId: 's', novelId: 'n', mode: 'build' as const, prompt: '把作品信息保存好。', predictNextPrompt: true as const, supplementNextPrompt: true as const }
const runtime = { tier: 'speed', provider: 'fixture', modelName: 'same-model', modelConfigId: 'original', modelConfigRevision: 3,
  reasoningEfforts: ['low', 'high'], reasoningEffort: 'high', multiplierBps: 10000 }
const offer = nextPromptOffer(runtime)!
const output = '帮我写一版全书大纲。'
const reply = '作品信息已保存。接下来要先写大纲吗？'
const request = () => supplementRunNextPrompt('u', 's', 'r')
let persisted: unknown
let latest: string
let next: string | undefined
let run: { status: string; startRequest: unknown }
let terminalStatus: string
beforeEach(() => {
  vi.resetAllMocks()
  latest = 'r'
  persisted = offer
  next = undefined
  run = { status: 'completed', startRequest: withHumanAdmission(source) }
  terminalStatus = 'succeeded'
  mocks.run.mockImplementation(async ({where, select}) => select.nextPromptSupplement && !select.startRequest
    ? where.userId === 'u' && where.sessionId === 's' ? {nextPromptSupplement: persisted, status: run.status, finishedAt: new Date()} : null : where.id ? where.userId === 'u' && where.sessionId === 's' && where.agentType === 'writingOrchestrator'
    ? { ...run, novelId: 'n', modelTier: 'speed', reasoningEffort: 'high', modelConfigId: 'original', modelConfigRevision: 3,
      modelPriceSnapshot: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 }, nextPromptSupplement: persisted } : null
    : { id: latest })
  mocks.events.mockImplementation(async ({where}) => where.type === 'run.finished'
    ? { payload: { status: terminalStatus, outputSummary: reply.slice(0, 3), nextPrompt: next } } : {payload: { text: reply }})
  mocks.change.mockImplementation(async ({where, data}) => {
    if (JSON.stringify(where.nextPromptSupplement.equals) !== JSON.stringify(persisted)) return {count: 0}
    persisted = data.nextPromptSupplement
    return {count: 1}
  })
  mocks.novel.mockResolvedValue({ title: '测试作品', displayTitle: null, summary: '测试简介', tagNames: ['冒险'], coverAssetId: null, _count: {chapters: 0} })
  mocks.plans.mockResolvedValue([{title: '已保存的计划文件'}])
  mocks.cover.mockResolvedValue({id: 'candidate'})
  mocks.runtime.mockResolvedValue(runtime)
  mocks.model.mockImplementation(async params => { await params.beforeProviderDispatch(); return {finishReason: 'stop', toolCalls: [], content: output} })
})

describe('model-only next-prompt supplement', () => {
  it.each(['```text\n' + output + '\n```', JSON.stringify({ text: output, cover: 'general' })])('recovers one complete model suggestion with a known wrapper', async content => {
    mocks.model.mockResolvedValueOnce({finishReason: 'stop', toolCalls: [], content})
    expect(await request()).toBe(output)
    expect(await request()).toBe(output)
    expect(mocks.model).toHaveBeenCalledTimes(1)
  })
  it('diagnoses malformed output without recording work, suggestions or causing another dispatch', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    try {
      mocks.model.mockResolvedValueOnce({ finishReason: 'stop', toolCalls: [], content: '第一条\n第二条' })
      expect(await request()).toBeNull()
      expect(await request()).toBeNull()
      expect(mocks.model).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledWith('[agent-next-prompt-supplement]', { runId: 'r', code: 'INVALID' })
    } finally { log.mockRestore() }
  })
  it('prefers the original model suggestion and reuses saved suggestions without loading work or calling a model', async () => {
    persisted = {state: 'ready', text: '先整理人物。'}
    next = output
    expect(await request()).toBe(output)
    next = undefined
    expect(await request()).toBe('先整理人物。')
    expect(mocks.novel).not.toHaveBeenCalled()
    expect(mocks.model).not.toHaveBeenCalled()
  })
  it('uses the real final reply and current work, with one durable claim and one tool-free call across concurrent readers', async () => {
    const first = request()
    expect(request()).toBe(first)
    expect(await first).toBe(output)
    expect(await request()).toBe(output)
    expect(mocks.model).toHaveBeenCalledTimes(1)
    const params = mocks.model.mock.calls[0][0]
    expect(params).toMatchObject({ tools: [], model: 'same-model', singlePhysicalRequest: true, reasoningEffort: 'low',
      operationPrice: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 },
      usageLog: { userId: 'u', agentRunId: 'r' } })
    expect(JSON.parse(params.messages[1].content)).toMatchObject({ request: source.prompt, answer: reply,
      work: { title: '测试作品', cover: 'candidate', savedPlanTitles: ['已保存的计划文件'], chapterCount: 0 } })
    expect(supplementedNextPrompt(persisted)).toBe(output)
  })
  it('ignores stale, failed, mismatched-owner and historically unauthorized requests', async () => {
    await expect(supplementRunNextPrompt('other', 's', 'r')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    run.startRequest = withHumanAdmission({ ...source, supplementNextPrompt: undefined })
    expect(await request()).toBeNull()
    run.startRequest = withHumanAdmission(source)
    run.status = 'paused'
    expect(await request()).toBeNull()
    run.status = 'completed'
    terminalStatus = 'cancelled'
    expect(await request()).toBeNull()
    terminalStatus = 'succeeded'
    latest = 'newer'
    expect(await request()).toBeNull()
    latest = 'r'
    persisted = null
    expect(await request()).toBeNull()
    expect(mocks.model).not.toHaveBeenCalled()
  })
  it('preserves signed input, explicit opt-outs, strict-output requests and author budgets', () => {
    expect(supplementAdmission({...withHumanAdmission(source), prompt: 'tampered'})).toBeUndefined()
    expect(supplementAdmission({...withHumanAdmission(source), tokenBudget: 300})).toBeUndefined()
    for (const prompt of ['写大纲，不要提供后续建议。', '只回复标题']) expect(supplementAdmission(withHumanAdmission({...source, prompt}))).toBeUndefined()
  })
  it('observes another worker’s claimed result without dispatching, and abandons an expired unknown claim', async () => {
    persisted = {state: 'claimed', claimedAt: Date.now() - 60_000}
    expect(await request()).toBeNull()
    persisted = {state: 'claimed', claimedAt: Date.now()}
    const timer = setTimeout(() => { persisted = {state: 'ready', text: output} }, 15)
    try { expect(await request()).toBe(output) } finally { clearTimeout(timer) }
    expect(mocks.model).not.toHaveBeenCalled()
  })
  it('observes a pending offer without buying a request; cancellation releases observation while the author can continue', async () => {
    const controller = new AbortController()
    const read = observeRunNextPrompt('u', 's', 'r', controller.signal)
    controller.abort()
    expect(await read).toBeNull()
    expect(mocks.model).not.toHaveBeenCalled()
    expect(mocks.change).not.toHaveBeenCalled()
    await expect(observeRunNextPrompt('other', 's', 'r')).rejects.toMatchObject({code: 'NOT_FOUND'})
    persisted = {state: 'ready', text: output}
    expect(await observeRunNextPrompt('u', 's', 'r')).toBe(output)
    latest = 'newer'
    expect(await observeRunNextPrompt('u', 's', 'r')).toBeNull()
  })
  it('uses the completed turn price and identity after a model change, including a zero-priced custom account', () => {
    const changed = nextPromptOffer({...runtime, tokenPrice: {version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 0}})
    expect(changed?.price.multiplierBps).toBe(0)
    const custom = { tier: 'custom', provider: 'fixture', modelName: 'byok', customModelId: 'author-model', customModelRevision: 5, multiplierBps: 0 }
    expect(nextPromptOffer(custom)).toMatchObject({customModelId: 'author-model', price: {modelTier: 'custom', multiplierBps: 0}})
    expect(nextPromptOffer({...custom, tokenPrice: {version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000}})).toBeUndefined()
  })
  it('requires the original model revision and keeps superseded output out of the composer', async () => {
    mocks.runtime.mockResolvedValueOnce({...runtime, modelConfigRevision: 4})
    expect(await request()).toBeNull()
    expect(mocks.model).not.toHaveBeenCalled()
    mocks.model.mockImplementationOnce(async () => { latest = 'newer'; return {finishReason: 'stop', toolCalls: [], content: output} })
    expect(await request()).toBeNull()
    expect(supplementedNextPrompt(persisted)).toBeUndefined()
  })
  it.each(['invalid', 'unknown', 'truncated', 'refusal'] as const)('keeps the once-only claim after %s output', async failure => {
    if (failure === 'unknown') mocks.model.mockRejectedValueOnce(new Error('fixture unavailable'))
    else mocks.model.mockResolvedValueOnce({finishReason: failure === 'truncated' ? 'length' : 'stop',
      nextPromptSuppressed: failure === 'refusal', toolCalls: [], content: failure === 'invalid' ? '{"text":"raw envelope"}' : output})
    expect(await request()).toBeNull()
    expect(await request()).toBeNull()
    expect(mocks.model).toHaveBeenCalledTimes(1)
    expect(persisted).toEqual({state: 'unavailable'})
  })
})
