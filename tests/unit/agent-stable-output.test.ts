import { describe, expect, it } from 'vitest'
import { normalizeAgentChapterBody } from '../../api/lib/agent/tools/chapter-heading.js'
import { createAgentAuthorTextStream, projectAgentAuthorText } from '../../shared/agent-author-view.js'
import { isTemplateToolCall } from '../../shared/agent-output.js'
import { planSaveTool } from '../../api/lib/agent/tools/write-tools.js'
import { adaptSingleQuestionToLegacy, askUserTool } from '../../api/lib/agent/tools/interact-tools.js'

describe('Agent author output', () => {
  it('removes a duplicate generated chapter heading while keeping content and intentional formatting', () => {
    const chapter = { title: '地面之上', content: '' }
    const text = '# 第一章 地面之上\r\n\r\n他醒了。\r\n\r\n## 第二节'
    const dialogue = 'Alex 看了眼 GPS，低声说：“Stay here.”'
    expect(normalizeAgentChapterBody('# 第一章 地面之上\n\n' + dialogue, chapter)).toBe(dialogue)
    expect(normalizeAgentChapterBody(text, chapter)).toBe('他醒了。\r\n\r\n## 第二节')
    expect(normalizeAgentChapterBody(text, chapter, true)).toBe(text)
    expect(normalizeAgentChapterBody(text, { ...chapter, content: '# 地面之上\n\n原稿。' })).toBe(text)
    expect(normalizeAgentChapterBody('## 序言\n\n他醒了。', chapter)).toBe('## 序言\n\n他醒了。')
    expect(normalizeAgentChapterBody('# 地面之上\n', chapter)).toBe('# 地面之上\n')
  })

  const report = '全书大纲已经保存。'
  const internal = "I'll output:\n<activity-title>创建全书大纲\n</activity-title>\nThen the function call.\nBut note: the </function> block needs to be after the parameters.\nLet me draft the tool call parameters mentally:\n- planKind: outline\n- title: 末日据点\n\n"
  it('hides tool-format deliberation in both replayed text and streamed chunks', () => {
    expect(projectAgentAuthorText(internal + report).trim()).toBe(report)
    for (let split = 1; split < internal.length; split++) {
      const stream = createAgentAuthorTextStream()
      const shown = stream.push(internal.slice(0, split)) + stream.push(internal.slice(split) + report) + stream.finish()
      expect(shown.trim(), 'split ' + split).toBe(report)
    }
  })

  it('keeps code examples, quotations and literal reserved tokens', () => {
    const example = '示例\n\n' + '~~~xml\n<activity-title>示例</activity-title>\n~~~\n\n> Then the function call.'
    expect(projectAgentAuthorText(example)).toBe(example)
    expect(projectAgentAuthorText('<activity-title>原样展示</activity-title>')).toBe('<activity-title>原样展示</activity-title>')
  })

  it('accepts whitespace around real plan enums without changing body or inventing missing content', () => {
    const input = planSaveTool.coerceArgs!({ planKind: '   outline\n   ', mode: '   replace\n   ', title: '旧城', content: '# 大纲\n\n 合成计划正文。' })
    expect(planSaveTool.parameters.parse(input)).toMatchObject({ planKind: 'outline', mode: 'replace', content: '# 大纲\n\n 合成计划正文。' })
    expect(planSaveTool.parameters.safeParse(planSaveTool.coerceArgs!({ title: '旧城' })).success).toBe(false)
  })

  it('makes a single wrapped question usable on legacy clients and accepts four real choices', () => {
    const prompt = { question: '选定合成故事走向', options: ['方向一', '方向二', '方向三', '方向四'].map(label => ({ label })) }
    const batch = askUserTool.coerceArgs!({ purpose: 'novel_direction', questions: [prompt] })
    expect(askUserTool.parameters.parse(adaptSingleQuestionToLegacy(batch))).toEqual({ purpose: 'novel_direction', ...prompt })
    const twoQuestions = { questions: [prompt, prompt] }
    expect(adaptSingleQuestionToLegacy(twoQuestions)).toBe(twoQuestions)
  })

  it('drops tool example placeholders while preserving real tool calls', () => {
    expect(isTemplateToolCall({ name: '...', arguments: '{}' })).toBe(true)
    expect(isTemplateToolCall({ name: 'function_name', arguments: '' })).toBe(true)
    expect(isTemplateToolCall({ name: 'plan_save', arguments: '{}' })).toBe(false)
    expect(isTemplateToolCall({ name: 'function_name', arguments: '{"chapterId":"real"}' })).toBe(false)
  })

  it('keeps a provider template rehearsal out even when the stream divides its tags', () => {
    const draft = "... but with parameters.\n   I'll output:\n   " + '\u0060<activity-title>创建大纲</activity-title>\u0060'
      + "\n   Then the function call.\n\n   " + '\u0060\u0060\u0060\n   一个模型草案。\n   \u0060\u0060\u0060'
    expect(projectAgentAuthorText(draft)).toBe('')
    for (let split = 1; split < draft.length; split++) {
      const stream = createAgentAuthorTextStream()
      expect(stream.push(draft.slice(0, split)) + stream.push(draft.slice(split)) + stream.finish()).toBe('')
    }
  })
})
