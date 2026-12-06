import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { env } from '../../api/config/env.js'
import { originalToolParameterSchemas, toOpenAIToolPresentation } from '../../api/lib/agent/tool-schema.js'
import { chapterAppendTool, chapterCreateTool, chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { normalizeToolInput } from '../../api/lib/agent/tools/input-validation.js'
import { askUserTool } from '../../api/lib/agent/tools/interact-tools.js'
import { sceneTaskBuildTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { planSaveTool } from '../../api/lib/agent/tools/write-tools.js'

const stable = { novelId: 'synthetic-novel' }
const candidate = { ...stable, agentReviewReadback: 1 as const }
const originalEnv = env.appEnv
const properties = (parameters: Record<string, unknown>) => parameters.properties as Record<string, Record<string, unknown>>

describe('author tools follow the original review-readback admission', () => {
  beforeEach(() => { env.appEnv = 'production' })
  afterEach(() => { env.appEnv = originalEnv })

  it('keeps the stable chapter publication and previous valid receipts free of the added heading field', () => {
    for (const tool of [chapterCreateTool, chapterWriteTool, chapterAppendTool]) {
      const before = toOpenAIToolPresentation(tool, stable)
      const after = toOpenAIToolPresentation(tool, candidate)
      expect(properties(before.parameters)).not.toHaveProperty('preserveChapterHeading')
      expect(properties(after.parameters)).toHaveProperty('preserveChapterHeading')
      const unmarked = originalToolParameterSchemas(tool, stable)
      expect(unmarked.every(schema => !('preserveChapterHeading' in properties(schema)))).toBe(true)
      expect(originalToolParameterSchemas(tool, candidate)).toEqual(expect.arrayContaining(unmarked))
      const input = { title: '甲章', content: '# 甲章\n\n合成正文。', preserveChapterHeading: true }
      expect(tool.parameters.parse(normalizeToolInput(tool, input, false))).not.toHaveProperty('preserveChapterHeading')
      expect(tool.parameters.parse(normalizeToolInput(tool, input, true))).toHaveProperty('preserveChapterHeading', true)
    }
  })

  it('keeps stable plan arguments exact and trims only the opted-in enum values', () => {
    const input = { title: '合成大纲', content: '不改变正文。\n第二行。', planKind: ' outline\n', mode: ' replace ' }
    const original = normalizeToolInput(planSaveTool, input, false)
    expect(original).toMatchObject({ planKind: input.planKind, mode: input.mode, content: input.content })
    expect(planSaveTool.parameters.safeParse(original).success).toBe(false)
    expect(planSaveTool.parameters.parse(normalizeToolInput(planSaveTool, input, true))).toMatchObject({
      planKind: 'outline', mode: 'replace', content: input.content,
    })
  })

  it('keeps the stable three-choice presentation and early refusal', async () => {
    for (const agentQuestionProtocol of [undefined, 2] as const) {
      const original = { ...stable, agentQuestionProtocol }
      const qualified = { ...candidate, agentQuestionProtocol }
      const before = toOpenAIToolPresentation(askUserTool, original)
      const after = toOpenAIToolPresentation(askUserTool, qualified)
      expect(properties(before.parameters).options.maxItems).toBe(3)
      expect(properties(after.parameters).options.maxItems).toBe(4)
      expect(originalToolParameterSchemas(askUserTool, qualified)).toContainEqual(before.parameters)
    }
    const result = await askUserTool.execute({
      userId: 'synthetic-author', novelId: stable.novelId, runId: 'synthetic-run', sessionId: 'synthetic-session',
      callId: 'synthetic-question', signal: new AbortController().signal,
      mode: 'build', creativeFreedom: 'balanced', qualityMode: 'balanced', emit: () => {},
      writingScope: stable,
    }, { question: '选哪个方向？', options: ['甲', '乙', '丙', '丁'].map(label => ({ label })) })
    expect(result).toMatchObject({ outcome: 'failed', failureCode: 'TOOL_SCHEMA_INVALID',
      output: '每题请提供 2–3 个候选选项，作者另有自定义回答入口。' })
  })

  it('uses the exact preceding scene guidance on the stable path', () => {
    const before = toOpenAIToolPresentation(sceneTaskBuildTool, stable)
    const after = toOpenAIToolPresentation(sceneTaskBuildTool, candidate)
    expect(before.description).toBe('保存或更新本章场景记录，用于辅助写作；场景数量和使用顺序由Agent按原请求决定。状态字段只填变化，省略未变化字段。cost记录实际后果，不额外强加损失。最小原生参数示例：{"tasks":[{"purpose":"概述本场景作用","goal":"人物当前目标","obstacle":"本场景阻力","choice":"人物本场景选择","cost":"已设定代价或本次实际结果","turn":"本场景状态变化"}]}')
    expect(after.description).toContain('story_compiler_prepare')
    expect(after.parameters).toEqual(before.parameters)
  })
})
