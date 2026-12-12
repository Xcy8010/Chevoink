import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateCoverPromptData } from '../../api/lib/ai-service.js'
import { COVER_PROMPT_CONTENT_POLICY } from '../../api/lib/generative-content-policy.js'
import { localCreativeStep } from '../../api/lib/agent/local-creative-step.js'
import { coverGenerateTool } from '../../api/lib/agent/tools/cover-tools.js'
import { coverPromptSetTool } from '../../api/lib/agent/tools/novel-tools.js'
import { toOpenAIToolPresentation } from '../../api/lib/agent/tool-schema.js'
import { enforceCoverTitleInPrompt } from '../../api/lib/agent/tools/cover-prompt.js'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), novel: vi.fn(), read: vi.fn(), vision: vi.fn(), refusal: vi.fn(),
  assigned: vi.fn(async () => ({ runtime: {
    tier: 'custom', multiplierBps: 0, provider: 'fixture', modelName: 'assigned-cover-writer', baseUrl: 'https://writer.invalid/v1',
    apiKey: 'synthetic', reasoningEffort: 'none', reasoningEfforts: ['none'], visionEnabled: false, contextWindowTokens: 16000,
  } })),
}))

vi.mock('../../api/lib/agent/model-assignment-context.js', async original => ({ ...await original<object>(), assignedTaskModel: mocks.assigned }))
vi.mock('../../api/lib/agent-attachment-storage.js', () => ({ readManagedImage: mocks.read }))
vi.mock('../../api/lib/vision-service.js', () => ({ describeImageWithVision: mocks.vision }))
vi.mock('../../api/lib/governance-observation.js', async original => ({ ...await original<object>(), recordRefusalLead: mocks.refusal }))
vi.mock('../../api/lib/prisma.js', async original => ({ ...await original<object>(), prisma: {
  user: { findUnique: async () => ({ bannedAt: null, accountRestrictions: [] }) },
  novel: { findFirst: mocks.novel },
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
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.novel.mockResolvedValue({ id: request.novelId })
  })
  afterEach(() => vi.unstubAllGlobals())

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
    expect(mocks.vision).toHaveBeenCalledExactlyOnceWith(image, expect.stringContaining('不抄录文字'), expect.objectContaining({ userId: 'owner', novelId: 'book' }))
    expect(mocks.assigned).toHaveBeenCalledExactlyOnceWith('owner', 'book', 'cover_prompt')
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith('https://writer.invalid/v1/chat/completions', expect.anything())
    const body = JSON.parse(mocks.fetch.mock.calls[0][1].body)
    expect(body.model).toBe('assigned-cover-writer')
    const [system, user] = body.messages
    expect(system.content.startsWith(COVER_PROMPT_CONTENT_POLICY)).toBe(true)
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
