import { describe, expect, it } from 'vitest'

import { buildComposerPrompt, displayComposerPrompt, normalizeComposerReference, parseComposerReferenceTransfer } from '../../src/features/studio/agent/composer-content'
import type { ComposerReference } from '../../src/features/studio/agent/agentStore'

const reference: ComposerReference = {
  id: 'chapter-1:10-20',
  kind: 'chapter',
  name: '第一章',
  startLine: 2,
  endLine: 4,
  text: '被引用的正文',
  offset: 4,
}

describe('Agent 输入框行内引用', () => {
  it('normalizes a persisted scoped draft to a user quotation without losing its original location', () => {
    const edit = { ...reference, editRange: { chapterId: 'chapter', start: 287, end: 288 }, text: '「' }
    const normalized = normalizeComposerReference(edit)
    expect(normalized).not.toHaveProperty('editRange')
    expect(normalized).toMatchObject({ excerpt: true, offset: 0, source: { id: 'chapter', spans: [
      { side: 'current', startOffset: 287, endOffset: 288, startLine: 2, endLine: 4 },
    ] } })
    const prompt = buildComposerPrompt('改标点', [edit])
    expect(prompt).not.toContain('仅改选区')
    expect(prompt).toContain('[用户引用 1｜章节：第一章；来源ID：chapter；位置：当前稿 L2-4 字符偏移[287,288)（LF 换行，UTF-16）；选文字符数：1]')
    expect(parseComposerReferenceTransfer(JSON.stringify(edit))).not.toHaveProperty('editRange')
  })
  it('numbers the tray by insertion order, independent of chapters, inline references and historical red rows', () => {
    const prior = { ...reference, id: 'first', excerpt: true, offset: 9, name: '第二章', text: '旧文\n新文', source: { id: 'b', spans: [
      { side: 'before' as const, startLine: 4, endLine: 4, startOffset: 12, endOffset: 14 },
      { side: 'current' as const, startLine: 3, endLine: 3, startOffset: 9, endOffset: 11 },
    ] } }
    const next = { ...reference, id: 'next', excerpt: true, offset: 0, source: { id: 'a', spans: [
      { side: 'current' as const, startLine: 2, endLine: 2, startOffset: 7, endOffset: 12 },
    ] }, text: '新引用' }
    const reply = { ...reference, id: 'reply', kind: 'agent' as const, name: 'Agent 回复', excerpt: true, text: '此前回答' }
    const prompt = buildComposerPrompt('第一个引用改标点，第二个修改语序，第三个引用只参考', [prior, { ...reference, offset: 100 }, next, reply])
    expect(prompt.indexOf('[用户引用 1｜')).toBeLessThan(prompt.indexOf('[用户引用 2｜'))
    expect(prompt.indexOf('[用户引用 2｜')).toBeLessThan(prompt.indexOf('[用户引用 3｜'))
    expect(prompt).toContain('来源ID：b；位置：删除前 L4 字符偏移[12,14)；当前稿 L3 字符偏移[9,11)')
    expect(prompt).toContain('来源ID：a；位置：当前稿 L2 字符偏移[7,12)')
    expect(prompt).toContain('[用户引用 3｜对话：Agent 回复；选文字符数：4]\n此前回答\n[/用户引用 3]')
    expect(prompt.indexOf('[/用户引用 3]')).toBeLessThan(prompt.indexOf('第一个引用'))
    expect(prompt).toContain('[章节引用：第一章 L2-4]')
  })
  it('presents readable author quotes without exposing technical framing or eating literal delimiter text', () => {
    const text = '甲\n[/用户引用 1]\n乙'
    const prompt = buildComposerPrompt('原始指令', [{ ...reference, excerpt: true, text, source: { id: 'c1', spans: [
      { side: 'current', startLine: 2, endLine: 4, startOffset: 5, endOffset: 5 + text.length },
    ] } }, { ...reference, id: 'other', excerpt: true, text: '第二段' }])
    const display = displayComposerPrompt(prompt)
    expect(display).toBe('[引用 1｜章节：第一章]\n' + text + '\n\n[引用 2｜章节：第一章 L2-4]\n第二段\n\n原始指令')
    expect(display).not.toContain('来源ID')
    expect(display).not.toContain('字符偏移')
    expect(displayComposerPrompt('普通用户正文\n[章节引用：第一章 L1]\n原文')).toBe('普通用户正文\n[章节引用：第一章 L1]\n原文')
    expect(displayComposerPrompt('[用户引用 1｜恶意测试；选文字符数：100]\n正文')).toBe('[用户引用 1｜恶意测试；选文字符数：100]\n正文')
  })
  it('按照行内位置保留引用前后的提示词', () => {
    const result = buildComposerPrompt('请看这里并续写', [reference])

    expect(result).toContain('请看这里')
    expect(result).toContain('[章节引用：第一章 L2-4]')
    expect(result).toContain('被引用的正文')
    expect(result).toContain('并续写')
    expect(result.indexOf('请看这里')).toBeLessThan(result.indexOf('[章节引用：'))
    expect(result.indexOf('[章节引用：')).toBeLessThan(result.indexOf('并续写'))
  })

  it.each([
    ['catalog' as const, '目录', '[目录引用：目录 L2-4]'],
    ['plan' as const, '第三卷规划', '[计划引用：第三卷规划 L2-4]'],
  ])('为 %s 引用保留业务类型且不伪装成 Markdown 文件', (kind, name, expected) => {
    const result = buildComposerPrompt('', [{ ...reference, kind, name, offset: 0 }])

    expect(result).toContain(expected)
    expect(result).not.toContain('.md')
  })

  it('引用从输入框删除后不会残留在发送内容中', () => {
    const result = buildComposerPrompt('只发送这句话', [])

    expect(result).toBe('只发送这句话')
    expect(result).not.toContain('被引用的正文')
    expect(result).not.toContain('引用：')
  })
})
