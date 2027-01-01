import { describe, expect, it } from 'vitest'
import { assistantMessage, beginLongAnswer, beginWithDraft, compareMaterials, firstMessage, shortMessage } from '../../api/lib/ink-assistant/message-tool.js'
import { minimumChat } from '../../api/lib/ink-assistant/model.js'
import { foregroundStages } from '../../api/lib/ink-assistant/tool-loop.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const send = (text: string, flags: object = {}) => nativeCall('assistant_message_send', { text, ...flags })

describe('the assistant yields to the author at a question', () => {
  it('advertises the decision on full, compact and long-answer paths', () => {
    for (const tool of [assistantMessage.definition, firstMessage, shortMessage, beginLongAnswer, beginWithDraft, compareMaterials]) {
      expect(tool.function.parameters.properties).toMatchObject({ waitForReply: { type: 'boolean' } })
    }
  })

  it.each(['outline', 'plot', 'text', 'table'])('keeps the %s opening, without buying or publishing the body', async format => {
    const f = fixture()
    await f.adopt()
    const text = '帮我构思一篇故事。'
    const request = command({ kind: 'chat', text })
    const opening = ['我来搭这个故事。', '是先看整体的骨架，还是先把前几段铺出来？']
    const args = { opening, waitForReply: true }
    const call = format === 'table' ? nativeCall('compare_materials', args) : nativeCall('begin_long_answer', { ...args, format })
    queueTools(f, [[call]])
    await f.service.execute('a', request)
    await f.boot().execute('a', request)
    const rows = (await f.view()).turns.filter(turn => turn.modelMessageOf === request.id)
    expect(rows.map(t => t.reply.text)).toEqual(opening)
    expect(f.store.read().entries.get(request.id)).toMatchObject({ phase: 'done', replyQuestionId: rows[1].id, turn: { reply: { text: '' } } })
    expect(f.post).toHaveBeenCalledTimes(1)
    expect(f.store.read().charges).toHaveLength(1)
    f.post.mockResolvedValueOnce(receipt('那我从中间的转折说起。'))
    await f.say('先看整体吧。')
    const history = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(history.some(m => m.role === 'user' && m.content.includes(text))).toBe(true)
    expect(history.some(m => m.role === 'assistant' && m.content.includes(opening[1]))).toBe(true)
    expect(history.at(-1)).toMatchObject({ role: 'user', content: '先看整体吧。' })
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it.each(['choices', 'question', 'opening'])('stops at the first %s before foreground reads, writes, review or later messages', async kind => {
    const f = fixture()
    await f.adopt()
    const request = command({ kind: 'chat', text: '我们聊聊这个称呼吧。' })
    const question = '告诉我你更喜欢哪一个'
    const calls = [
      send('我想听听你的意见。'),
      nativeCall('account_books_count'),
      kind === 'opening' ? nativeCall('begin_long_answer', { opening: ['有两个方向。', question], waitForReply: true }) :
        send(question, kind === 'choices' ? { quickReplies: ['前者', '后者'] } : { waitForReply: true }),
      send('我替你选好啦。', { finish: true }),
      nativeCall('assistant_profile_update', { name: '阿雨' }),
    ]
    queueTools(f, [calls])
    await f.service.execute('a', request)
    const draft = f.model.prepare.mock.calls[0][0]
    if (kind !== 'opening') expect(foregroundStages(draft, calls.slice(0, 4))).toEqual([])
    const rows = (await f.view()).turns.filter(turn => turn.modelMessageOf === request.id)
    expect(rows.map(t => t.reply.text)).toEqual(['我想听听你的意见。', ...(kind === 'opening' ? ['有两个方向。'] : []), question])
    const entry = f.store.read().entries.get(request.id)!
    expect(entry.replyQuestionId).toBe(rows.at(-1)?.id)
    expect(entry.tools?.steps.map(step => step.state)).toEqual(['ok', 'failed', 'ok', 'failed', 'failed'])
    expect(f.store.read().account.profile?.name).toBe('小墨')
    expect(f.review).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(1)
  })

  it('allows a paid question at the compact floor without invoking its sibling', async () => {
    const f = fixture()
    await f.adopt()
    f.state.plan = 'free'
    f.policy.trial = minimumChat + 39000
    const req = command({ kind: 'chat', text: '一起构思吧。' })
    f.post.mockResolvedValueOnce({ ...receipt(''), usage: { ...receipt().usage, input: 2100 },
      calls: [send('从谁的视角开始？', { waitForReply: true }), nativeCall('ink_tools')] })
    await f.service.execute('a', req)
    expect(f.store.read().entries.get(req.id)?.replyQuestionId).toBeTruthy()
    expect(f.store.read().entries.get(req.id)?.tools?.steps.map(step => step.state)).toEqual(['ok', 'failed'])
    expect(f.post).toHaveBeenCalledTimes(1)
  })

  it('can stop on a follow-up after discovery without issuing the proposed writing order', async () => {
    const f = fixture()
    await f.adopt()
    const req = command({ kind: 'chat', text: '帮我构思这本书的结尾。', novelId: 'book', sessionId: 'thread' })
    queueTools(f, [[nativeCall('ink_tools', { names: ['studio_delegate'] })],
      [send('你想用哪种视角？', { waitForReply: true }), nativeCall('studio_delegate', { current: true })]])
    await f.service.execute('a', req)
    const entry = f.store.read().entries.get(req.id)
    expect(entry?.replyQuestionId).toBeTruthy()
    expect(entry?.actionOffer).toBeUndefined()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('does not bind a rejected quote as a question', async () => {
    const f = fixture()
    await f.adopt()
    const request = command({ kind: 'chat', text: '帮我想想。' })
    queueTools(f, [[send('请看这条。', { waitForReply: true, replyToTurnId: crypto.randomUUID() })]], '找不到那条消息。')
    await f.service.execute('a', request)
    expect(f.store.read().entries.get(request.id)?.replyQuestionId).toBeUndefined()
    expect((await f.view()).turns.some(t => t.modelMessageOf === request.id)).toBe(false)
  })

  it.each([{ waitForReply: true }, { quickReplies: ['甲', '乙'] }])('gives waiting precedence over compose %j', async flags => {
    const f = fixture()
    await f.adopt()
    const request = command({ kind: 'chat', text: '谈谈两个方案。' })
    queueTools(f, [[send('挑一个方向吧。', { ...flags, compose: true })]])
    await f.service.execute('a', request)
    expect(f.store.read().entries.get(request.id)?.replyQuestionId).toBeTruthy()
    expect(f.post).toHaveBeenCalledTimes(1)
  })

  it('lets quoted dialogue, rhetorical questions and self-answers continue', async () => {
    const f = fixture()
    await f.adopt()
    const opening = ['“这是谁的鞋？”', '是巧合，还是刻意安排？这得从开头的脚印说起。']
    const body = '鞋底缺了一角，正好对上那枚脚印。'
    queueTools(f, [[nativeCall('begin_long_answer', { opening, format: 'text', waitForReply: false })]], body)
    const request = command({ kind: 'chat', text: '讲讲这个桥段。' })
    await f.service.execute('a', request)
    expect((await f.view()).turns.at(-1)?.reply.text).toBe(body)
    expect(f.store.read().entries.get(request.id)?.replyQuestionId).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(2)
  })
})
