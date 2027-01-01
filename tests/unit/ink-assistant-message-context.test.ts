import { describe, expect, it } from 'vitest'
import { buildResponsesToolRequest } from '../../api/lib/ai-responses-tools.js'
import { hasInkEmojiAsset } from '../../api/lib/ink-assistant/emoji-copy.js'
import { assistantMessage } from '../../api/lib/ink-assistant/message-tool.js'
import { compactDirectory, conversationContext, fit, fitCompactChat, minimumChat } from '../../api/lib/ink-assistant/model.js'
import { nativeTools } from '../../api/lib/ink-assistant/tool-loop.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const profile = { name: '小墨', look: 'ink' } as const
const tariff = { id: 'card', model: 'fixture', routeRevision: 'fixed', input: 20, output: 100, read: 2, hourWrite: 40, shortWrite: 25 }
const send = 'assistant_message_send'

// Inspect pre-dispatch requests, never script a model response as evidence
// that the model would choose a tool or a particular turn of phrase.
describe('foreground first-message affordances', () => {
  it.each([
    ['跨书检索', '在两本书里找出都提到了纸鹤的段落。'],
    ['委派', '让妙笔核对这一章的人名，别改正文。'],
    ['提醒', '明晚七点提醒我带校样。'],
    ['编辑整理', '把这两份人物设定按时间顺序排好，原话保留。'],
    ['新画', '帮《纸鸢》新画一张竖版封面。纸鸢用朱红，天上留白。'],
    ['改图', '沿用《纸鸢》刚才那张图，只把右下角的字往上挪一点。'],
    ['换封面', '就把这张设为《纸鸢》的封面，别重新画。'],
    ['仅交付', '给《纸鸢》画封面，只发图，别说过程。'],
    ['分析', '把这三个不同结尾的叙事视角逐层对比一下。'],
    ['统计', '把所有书的篇幅和章数核一下。'],
    ['附件', '对一下附件里两段自述，有没有冲突？'],
    ['改口', '刚才说错了，是第二本。先查资料再考虑构图。'],
    ['结果', '只交付最后的长表，不用报进度。'],
    ['闲聊', '我一个人，哪来的你们呀？'],
  ])('keeps the same optional choice for %s on the actual service draft', async (kind, text) => {
    const f = fixture()
    await f.adopt()
    f.model.prepare.mockResolvedValueOnce(null)
    const document = kind === '附件' ? { name: '比较.txt', text: '昨晚是满月。\n昨晚没有月亮。' } : undefined
    await f.act({ kind: 'chat', text, document })
    expect(f.post).not.toHaveBeenCalled()
    expect(f.model.prepare).toHaveBeenCalledOnce()
    const draft = f.model.prepare.mock.calls[0][0]
    const payload = buildResponsesToolRequest({ model: tariff.model, messages: draft.messages, tools: draft.tools!, maxOutputTokens: draft.maxOutput })
    expect(payload).not.toHaveProperty('tool_choice')
    expect(payload.input).toEqual(expect.arrayContaining([{ role: 'user', content: text }]))
    if (document) expect(JSON.stringify(draft.messages)).toContain(document.name)
    const tool = draft.tools!.find(t => t.function.name === send)!.function
    expect(payload.tools).toContainEqual(expect.objectContaining({ name: send, description: tool.description }))
    for (const part of ['批首', '长分析', '查阅', '统计', '附件', '检索', '委派', '绘图', '改口', '只要结果']) {
      expect(tool.description).toContain(part)
    }
    expect(tool.description).toContain('进展不填 finish')
    expect(tool.description).toContain('新事实')
    expect(tool.description).toContain('先回应需求')
    expect(tool.description).toContain('用户指定')
    const initial = draft.messages[0].content
    for (const detail of ['任何任务', '能立即办完', '给谁做什么', '关键限制', '新画', '改图', '换封面', '不固定', '不预告成功']) {
      expect(initial).toContain(detail)
    }
    expect(initial).not.toContain('可以说“好”')
    expect(initial).toContain('别先解完整题')
    expect(tool.description).toContain('判断')
    expect(initial).not.toContain('墨海灯塔')
    expect(initial).not.toContain('纸鸢')
    expect(draft.messages[0].content).toContain('assistant_message_send 先发')
    expect(draft.messages[0].content).toContain('同批第一个调用')
    expect(draft.messages[0].content).toContain('只要结果')
  })

  it('keeps the author’s no-edit restriction through a pending handoff without claiming a completed action', async () => {
    const f = fixture()
    await f.adopt()
    const text = '把本章交给妙笔核对地名，别动正文。'
    const lead = '我帮你把这章的地名交给妙笔核对，正文原样保留。'
    const req = command({ kind: 'chat', text, novelId: 'book', sessionId: 'thread' })
    const waiting = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
    queueTools(f, [[nativeCall(send, { text: lead })]])
    f.post.mockImplementationOnce(async () => {
      waiting.resolve()
      await resume.promise
      return { ...receipt(''), calls: [nativeCall('studio_delegate', { current: true, instruction: text, mode: 'review' })] }
    })
    f.post.mockResolvedValueOnce(receipt('核对范围只有地名。'))
    const task = f.service.execute('a', req)
    try {
      await Promise.race([waiting.promise, task])
      const turns = (await f.boot().view('a')).turns
      expect(turns.filter(t => t.modelMessageOf === req.id).map(t => t.reply.text)).toEqual([lead])
      expect(turns.find(t => t.id === req.id)?.pending).toBe(true)
      expect(f.model.prepare.mock.calls[1][0].messages).toContainEqual({ role: 'user', content: text })
      expect(f.studio.send).not.toHaveBeenCalled()
    } finally { resume.resolve(); await task }
    expect(f.studio.send).not.toHaveBeenCalled()
    expect((await f.boot().view('a')).turns.some(t => t.reply.component?.kind === 'action')).toBe(true)
    expect((await f.boot().view('a')).turns.filter(t => t.reply.text === lead)).toHaveLength(1)
  })

  it('delivers a direct answer and a results-only lookup without injecting any acknowledgement', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('冬'))
    expect((await f.say('秋天后面是哪个季节？')).text).toBe('冬')
    f.studio.library.mockResolvedValue({ facts: { 作品: { 总数: 5 } }, dependencies: [] })
    queueTools(f, [[nativeCall('account_books_count')]], '5')
    expect((await f.say('查一下我有几部作品，只回数字。')).text).toBe('5')
    expect((await f.boot().view('a')).turns.some(t => t.modelMessageOf)).toBe(false)
    expect(f.studio.library).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(3)
  })

  it('distinguishes three emoji surfaces and names only actual catalogue examples', () => {
    const { description } = assistantMessage.definition.function
    expect(description).toContain('你们')
    expect(description).toContain('表情包')
    expect(description).toContain('行内')
    expect(conversationContext(profile, '嗨', [], [])[0].content).toContain('贴原气泡')
    const full = fit(conversationContext(profile, '嗨', [], []), tariff, 1_000_000, undefined, nativeTools())!
    expect(full.messages[0].content).toContain('同批连发')
    const examples = (description + full.messages[0].content).match(/\p{Emoji_Presentation}/gu) ?? []
    expect(new Set(examples).size).toBeGreaterThan(1)
    expect(examples.every(hasInkEmojiAsset)).toBe(true)
  })

  it('keeps a correction under pressure by shortening guidance before trimming recent turns', () => {
    const messages = conversationContext(profile, '再看这个结尾呢？', [], [])
    messages.splice(2, 0, { role: 'user', content: '我说的是第二本，主人公叫叶嘉。' },
      { role: 'assistant', content: '对，第二本。' })
    const cap = minimumChat + 61500
    const draft = fitCompactChat(messages, tariff, cap)!
    expect(draft.messages.slice(1)).toEqual(messages.slice(1))
    expect(draft.tools?.map(t => t.function.name)).toEqual(['ink_tools', send])
    expect(draft.ceiling).toBeLessThanOrEqual(cap)
  })

  it('keeps a validated message tool below the old short-description threshold', () => {
    const messages = conversationContext(profile, '你好', [], [])
    const cap = minimumChat + 24000
    const draft = fitCompactChat(messages, tariff, cap)!
    expect(draft.tools?.map(t => t.function.name)).toEqual(['ink_tools', send])
    const previousFloor = minimumChat + 21680
    const tight = fitCompactChat(messages, tariff, previousFloor)!
    expect(tight.tools?.map(t => t.function.name)).toEqual(['ink_tools', send])
    expect(tight.tools?.map(t => t.function.parameters)).toEqual(draft.tools?.map(t => t.function.parameters))
    expect(tight.tools?.[1].function.description).toContain('新画')
    expect(tight.tools?.[1].function.description).toContain('限制或细节')
    expect(tight.messages[0].content).toContain('耗时才先说给谁做什么')
    expect(tight.ceiling).toBeLessThanOrEqual(previousFloor)
    expect(draft.tools?.[1].function.description).toContain('批首')
    expect(draft.messages[0].content).toContain('给谁做什么')
    for (const detail of ['新画', '改图', '换封面', '只要结果', '细节']) {
      expect(draft.tools?.[1].function.description).toContain(detail)
    }
    expect(draft.tools?.[1].function.description).toContain('进展不填 finish')
    expect(draft.tools?.[1].function.parameters).toMatchObject({ required: ['text'], additionalProperties: false,
      properties: { finish: { type: 'boolean' }, replyToTurnId: { format: 'uuid' }, quickReplies: { type: 'array' } } })
    expect(assistantMessage.normalize({ text: '先看哪段？', replyToTurnId: 'unknown' })).toBeUndefined()
    expect(draft.ceiling).toBeLessThanOrEqual(cap)
    expect(fitCompactChat(messages, tariff, minimumChat)?.tools).toEqual([compactDirectory])
    const restricted = fit(draft.messages, tariff, 1_000_000, undefined, nativeTools([], true))!
    expect(restricted.tools?.some(t => t.function.name === send)).toBe(false)
    expect(restricted.messages[0].content).not.toContain('给谁做什么')
    expect(fit(draft.messages, tariff, cap)?.messages[0].content).not.toContain('给谁做什么')
  })
})
