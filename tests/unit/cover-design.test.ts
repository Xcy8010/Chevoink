import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalModelTransportError } from '../../api/lib/local-model-broker.js'
import { prisma } from '../../api/lib/prisma.js'
import { DataAccessError } from '../../api/lib/prisma.js'
import { generateCoverPromptData } from '../../api/lib/ai-service.js'
import { COVER_PROMPT_CONTENT_POLICY } from '../../api/lib/generative-content-policy.js'
import { localCreativeStep } from '../../api/lib/agent/local-creative-step.js'
import { coverByline, coverImageBrief, withCoverByline } from '../../api/lib/cover-design.js'
import { normalizeToolInput } from '../../api/lib/agent/tools/input-validation.js'
import { coverApplyTool, coverGenerateTool } from '../../api/lib/agent/tools/cover-tools.js'
import { coverPromptSetTool } from '../../api/lib/agent/tools/novel-tools.js'
import { toOpenAIToolPresentation } from '../../api/lib/agent/tool-schema.js'
import { enforceCoverTitleInPrompt } from '../../api/lib/agent/tools/cover-prompt.js'

vi.mock('node:timers/promises', async original => ({ ...await original<object>(), setTimeout: vi.fn(async () => {}) }))
const mocks = vi.hoisted(() => ({
  tier: vi.fn(), available: vi.fn(), fetch: vi.fn(), novel: vi.fn(), read: vi.fn(), vision: vi.fn(), refusal: vi.fn(),
  assigned: vi.fn(async () => ({ runtime: {
    tier: 'custom', multiplierBps: 0, provider: 'fixture', modelName: 'assigned-cover-writer', baseUrl: 'https://writer.invalid/v1',
    apiKey: 'synthetic', reasoningEffort: 'none', reasoningEfforts: ['none'], visionEnabled: false, contextWindowTokens: 16000,
  } })),
}))

vi.mock('../../api/lib/credits.js', async original => ({ ...await original<object>(),
  getModelTierRuntime: mocks.tier, getDefaultAgentModelTier: mocks.available, assertCreditAccess: vi.fn(),
  reserveTokenCredits: vi.fn(), consumeTokenCredits: vi.fn(async () => ({ chargedMilli: 0 })),
}))
vi.mock('../../api/lib/agent/model-assignment-context.js', async original => ({ ...await original<object>(), assignedTaskModel: mocks.assigned }))
vi.mock('../../api/lib/tool-model-config.js', async original => ({ ...await original<object>(), getToolModelRuntime: vi.fn(async () => ({
  provider: 'fixture', apiKey: 'synthetic', modelName: 'gpt-image-2', baseUrl: 'https://image.invalid/v1/images/generations',
})) }))
vi.mock('../../api/lib/agent-attachment-storage.js', () => ({ readManagedImage: mocks.read }))
vi.mock('../../api/lib/vision-service.js', () => ({ describeImageWithVision: mocks.vision }))
vi.mock('../../api/lib/governance-observation.js', async original => ({ ...await original<object>(), recordRefusalLead: mocks.refusal }))
vi.mock('../../api/lib/prisma.js', async original => ({ ...await original<object>(), prisma: {
  user: { findUnique: async () => ({ bannedAt: null, accountRestrictions: [] }) },
  novel: { findFirst: mocks.novel },
  aiModelConfig: { findFirst: async () => null },
  aiUsageLog: {
    create: vi.fn(async () => ({ id: 'usage' })), findUnique: vi.fn(async () => null),
    update: vi.fn(async () => ({ id: 'usage' })), updateMany: vi.fn(async () => ({ count: 1 })),
  },
} }))

const request = {
  novelId: 'book', novelTitle: '在最后一趟渡船离岸之前，等我', genre: '都市悬疑',
  protagonist: '守夜人', summary: '渡口每天清晨只剩一张湿船票。', stylePreference: '套色木刻，保留纸纹。署名「海 迟」',
}
function reply(content: string) {
  return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 25, completion_tokens: 10 } }),
    { headers: { 'content-type': 'application/json' } })
}

describe('novel cover art direction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.fetch.mockReset()
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.novel.mockResolvedValue({ id: request.novelId })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reconnects only an undelivered request with the original reservation', async () => {
    vi.mocked(prisma.aiUsageLog.findUnique).mockResolvedValueOnce({ billingStatus: 'prepared' } as never)
    mocks.fetch.mockRejectedValueOnce(new LocalModelTransportError(false, 'offline', true))
      .mockResolvedValueOnce(reply('合成封面画面'))
    await generateCoverPromptData('owner', request)
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(1)
    expect(mocks.fetch.mock.calls[1][1].body).toEqual(mocks.fetch.mock.calls[0][1].body)
  })

  it('bounds a stalled design without replaying the submitted request', async () => {
    vi.useFakeTimers()
    try {
      mocks.fetch.mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }))
      const result = expect(generateCoverPromptData('owner', request)).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(250_000)
      expect(mocks.fetch.mock.calls[0][1].signal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(20_000)
      await result
      expect(mocks.fetch).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('does not replay a gateway timeout after dispatch', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({}, { status: 504 }))
    await expect(generateCoverPromptData('owner', request)).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' })
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['standard', 'custom'] as const)('uses the active %s composer model without an alternate writer', async modelTier => {
    const modelSelection = { modelTier, ...(modelTier === 'custom' ? { customModelId: 'author-api' } : {}), reasoningEffort: 'none' as const }
    mocks.tier.mockResolvedValueOnce({
      tier: modelTier, ...(modelTier === 'standard' ? { admittedTaskPrice: { version: 'credits-v1-exact', modelTier, multiplierBps: 0 } } : {}),
      multiplierBps: 0, provider: 'fixture', modelName: 'active-writer', baseUrl: 'https://writer.invalid/v1',
      apiKey: 'synthetic', reasoningEffort: 'none', reasoningEfforts: ['none'], visionEnabled: false, contextWindowTokens: 16000,
    })
    mocks.fetch.mockResolvedValueOnce(reply('合成封面画面'))
    await generateCoverPromptData('owner', { ...request, modelSelection })
    expect(mocks.tier).toHaveBeenCalledExactlyOnceWith(modelTier, 'owner', modelSelection.customModelId, 'none', undefined, true)
    expect(mocks.assigned).not.toHaveBeenCalled()
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).model).toBe('active-writer')
  })

  it('never switches a rejected current model to a paid default', async () => {
    mocks.tier.mockRejectedValueOnce(new DataAccessError(403, 'MODEL_PLAN_REQUIRED', '当前套餐无法使用此模型。'))
    await expect(generateCoverPromptData('owner', { ...request, modelSelection: { modelTier: 'standard' } })).rejects.toMatchObject({ code: 'MODEL_PLAN_REQUIRED' })
    expect(mocks.assigned).not.toHaveBeenCalled()
    expect(mocks.tier).toHaveBeenCalledOnce()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('does not charge a guessed tier for a legacy client without a selected model', async () => {
    vi.mocked(mocks.assigned as () => Promise<unknown>).mockResolvedValueOnce(undefined)
    await expect(generateCoverPromptData('owner', request)).rejects.toMatchObject({ code: 'MODEL_SELECTION_REQUIRED' })
    expect(mocks.tier).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('does not replace a restricted author assignment', async () => {
    mocks.assigned.mockRejectedValueOnce(new DataAccessError(403, 'MODEL_PLAN_REQUIRED', '当前套餐无法使用此模型。'))
    await expect(generateCoverPromptData('owner', request)).rejects.toMatchObject({ code: 'MODEL_PLAN_REQUIRED' })
    expect(mocks.available).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('sends a single design brief with the exact title, source material, policy and reference to the selected writer', async () => {
    const referenceImageUrl = '/api/uploads/agent-attachments/owner/reference.webp'
    const image = { buffer: Buffer.from('synthetic'), mime: 'image/webp' }
    const description = '大面积雾白，右侧深蓝留白，窄体字。'
    const answer = '套色木刻，渡口空椅上的湿票，深蓝纸纹，书名「' + request.novelTitle + '」在雾白处断成两行，署名「海 迟」'
    mocks.read.mockResolvedValue(image)
    mocks.vision.mockResolvedValue(description)
    mocks.fetch.mockResolvedValueOnce(reply(answer))
    const result = await generateCoverPromptData('owner', { ...request, referenceImageUrl })
    expect(mocks.novel).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'book', authorId: 'owner' } }))
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(referenceImageUrl, 'owner')
    expect(mocks.vision).toHaveBeenCalledExactlyOnceWith(image, expect.stringContaining('不抄录文字'), expect.objectContaining({ userId: 'owner', novelId: 'book', timeoutMs: 120_000 }))
    expect(mocks.assigned).toHaveBeenCalledExactlyOnceWith('owner', 'book', 'main')
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith('https://writer.invalid/v1/chat/completions', expect.anything())
    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body)
    expect(body.model).toBe('assigned-cover-writer')
    const [system, user] = body.messages
    expect(system.content.startsWith(COVER_PROMPT_CONTENT_POLICY)).toBe(true)
    for (const guidance of [system.content, coverImageBrief(false, request.novelTitle)]) {
      expect(guidance).toContain('淡色的故事场景')
      expect(guidance).toContain('书名成为画面主体')
      expect(guidance).toContain('只在关键处刻画')
      expect(guidance).toContain('突出关键词')
      expect(guidance).not.toMatch(/宫阙|朱红点题/)
    }
    for (const instruction of ['3:4 竖版', '唯一视觉重心', '题材差异', '字形和字重', '长书名按语义分行', '手机书架', '逐字照排', '不照搬原封面', '不另列关键词']) {
      expect(system.content).toContain(instruction)
    }
    for (const field of [request.novelTitle, request.genre, request.summary, request.protagonist, request.stylePreference, description]) {
      expect(user.content).toContain(field)
      expect(system.content).not.toContain(field)
    }
    expect(user.content).not.toContain(referenceImageUrl)
    expect(result.prompt).toBe(answer)
    expect(result.visualKeywords).toContain('套色木刻')
  })

  it('prepares only the requested change without adding a byline, describing the image or restaging the scene', async () => {
    const referenceImageUrl = '/api/uploads/agent-attachments/owner/original.webp'
    const change = '只把左上角的标题改成白色，其他不变。'
    mocks.novel.mockResolvedValueOnce({ author: { nickname: '墨舟' } })
    mocks.read.mockResolvedValueOnce({ buffer: Buffer.from('pixels'), mime: 'image/webp' })
    mocks.fetch.mockResolvedValueOnce(reply(change))
    const result = await generateCoverPromptData('owner', { ...request, referenceImageUrl, editOriginal: true, stylePreference: change })
    expect(result.prompt).toBe(change)
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(referenceImageUrl, 'owner')
    expect(mocks.vision).not.toHaveBeenCalled()
    expect(mocks.fetch).toHaveBeenCalledOnce()
    const [system, user] = JSON.parse(mocks.fetch.mock.calls[0][1].body).messages
    expect(system.content).toContain('以附带的原图为底图')
    expect(system.content).not.toContain('重新构图')
    expect(user.content).toContain(change)
    expect(user.content).not.toContain(referenceImageUrl)
    expect(user.content).not.toContain(request.summary)
  })

  it('preserves the numbered brief without asking vision to interpret each source separately', async () => {
    const referenceImageUrl = '/api/uploads/agent-attachments/owner/one.png'
    const second = '/api/uploads/agent-attachments/owner/two.png'
    const stylePreference = '图一参考构图，图二参考书名字形'
    mocks.read.mockResolvedValue({ buffer: Buffer.from('test'), mime: 'image/png' })
    mocks.fetch.mockResolvedValueOnce(reply('图一参考构图，图二参考书名字形。'))
    await generateCoverPromptData('owner', { ...request, stylePreference, referenceImageUrl, additionalReferenceImageUrls: [second] })
    expect(mocks.read.mock.calls).toEqual([[referenceImageUrl, 'owner'], [second, 'owner']])
    expect(mocks.vision).not.toHaveBeenCalled()
    const [system, user] = JSON.parse(mocks.fetch.mock.calls[0][1].body).messages
    expect(system.content).toContain('共2张图片')
    expect(user.content).toContain(stylePreference)
    expect(user.content).not.toContain('/api/uploads')
  })

  it('supplies the public byline to the writer and repairs its omission without another request', async () => {
    mocks.novel.mockResolvedValueOnce({ author: { nickname: '墨舟' } })
    mocks.fetch.mockResolvedValueOnce(reply('寒衣小吏回望朱门，书名清晰。'))
    const result = await generateCoverPromptData('owner', { ...request, stylePreference: '历史仕途' })
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).messages[1].content).toContain('墨舟 著')
    expect(result.prompt).toContain('墨舟 著')
    expect(mocks.fetch).toHaveBeenCalledOnce()
    expect(coverImageBrief(false, '小吏登朝', '墨舟 著')).toContain('墨舟 著')
    expect(coverByline('hidden@example.invalid')).toBe('')
    expect(coverByline('13900000000')).toBe('')
    expect(withCoverByline('草稿', '墨舟 著', '不署名')).toBe('草稿')
    expect(withCoverByline('草稿', '墨舟 著', '署名 「海迟」')).toBe('草稿')
  })

  it('accepts a single candidate alias without guessing between conflicting targets', () => {
    const parse = (raw: unknown) => coverApplyTool.parameters.safeParse(normalizeToolInput(coverApplyTool, raw))
    expect(parse({ assetId: 'only' })).toMatchObject({ success: true, data: { coverAssetId: 'only' } })
    expect(parse({ assetId: 'only', coverAssetId: 'other' }).success).toBe(false)
    expect(parse({ assetId: 'only', attachmentUrl: 'elsewhere' }).success).toBe(false)
    expect(parse({}).success).toBe(false)
  })

  it('does not treat a policy refusal as design text or ask for another generation', async () => {
    mocks.fetch.mockResolvedValueOnce(reply('COVER_REFUSAL:rights'))
    await expect(generateCoverPromptData('owner', request)).rejects.toMatchObject({ status: 422, code: 'COVER_CONTENT_REFUSED' })
    expect(mocks.refusal).toHaveBeenCalledOnce()
    expect(mocks.fetch).toHaveBeenCalledOnce()
    expect(mocks.vision).not.toHaveBeenCalled()
  })

  it('rejects a foreign novel before reading a reference or requesting any model', async () => {
    mocks.novel.mockResolvedValueOnce(null)
    await expect(generateCoverPromptData('other', { ...request, referenceImageUrl: 'unavailable' })).rejects.toMatchObject({ status: 404 })
    expect(mocks.read).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('retains title enforcement and the same art direction for both tools and reduced local requests', async () => {
    const input = { userId: 'owner', novelId: 'book', sessionId: 'session', runId: 'run', prompt: '生成一张封面' }
    const direct = await localCreativeStep(input, { kind: 'explicit' })
    const offer = '保留一张湿船票，套色木刻。'
    const accepted = await localCreativeStep(input, { kind: 'one', offer })
    expect(accepted?.instruction).toContain(offer)
    expect(direct).toMatchObject({ name: 'cover_generate', fields: ['prompt'] })
    for (const instruction of [direct?.instruction, accepted?.instruction, toOpenAIToolPresentation(coverGenerateTool).description, toOpenAIToolPresentation(coverPromptSetTool).description]) {
      expect(instruction).toContain('主视觉')
      expect(instruction).toContain('主体与留白')
      for (const option of ['作者未指定风格时', '克制留白', '写实摄影', '油画', '水墨']) expect(instruction).toContain(option)
      expect(instruction).toContain('突出关键词')
      expect(instruction).toContain('书名逐字照排')
      expect(instruction).toContain('按语义分行')
      expect(instruction).toContain('书架')
    }
    const prompt = enforceCoverTitleInPrompt('木刻，河岸的无字碑，无文字', '工作名', request.novelTitle)
    expect(prompt).toContain('无字碑')
    expect(prompt).toContain('「' + request.novelTitle + '」')
    expect(prompt).not.toMatch(/工作名|无文字/)
    expect(enforceCoverTitleInPrompt(prompt, '工作名', request.novelTitle)).toBe(prompt)
  })
})
