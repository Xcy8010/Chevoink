import { describe, expect, it } from 'vitest'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'
import { assistantMessage } from '../../api/lib/ink-assistant/message-tool.js'

describe('model-authored ordinary reply options', () => {
  it.each([['第3章'], ['第3章', '第4章', '第5章'], Array.from({ length: 8 }, (_, i) => '第' + (i + 1) + '章')].map(labels => ({ labels })))(
    'persists exactly the model-selected visible replies %j, once across replay', async ({ labels }) => {
      const f = fixture()
      await f.adopt()
      const request = command({ kind: 'chat', text: '帮我修改一下其中某一章' })
      const question = '你希望我先修改哪一章？'
      f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_message_send', { text: question, quickReplies: labels })] })
      f.post.mockResolvedValueOnce(receipt(''))
      await f.service.execute('a', request)
      const view = await f.boot().view('a')
      const options = view.turns.filter(t => t.reply.quickReplies)
      expect(options).toHaveLength(1)
      expect(options[0].reply).toMatchObject({ text: question, quickReplies: labels })
      expect(options[0].reply.component).toBeUndefined()
      await f.service.execute('a', request)
      expect((await f.boot().view('a')).turns.filter(t => t.reply.quickReplies)).toEqual(options)
      expect((await f.boot().view('b')).turns).toEqual([])
      expect(f.studio.send).not.toHaveBeenCalled()
      const clicked = command({ kind: 'chat', buttonReply: true, text: labels[0], replyTo: { turnId: options[0].id, side: 'ink' } })
      f.post.mockResolvedValueOnce(receipt('收到。'))
      await f.service.execute('a', clicked)
      expect((await f.boot().view('a')).turns.find(t => t.id === clicked.id)).toMatchObject({ message: labels[0], buttonReply: true })
      expect(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1)).toMatchObject({ role: 'user', content: labels[0] })
      expect(f.studio.send).not.toHaveBeenCalled()
    },
  )

  it.each(['先拆信', '第二个', '我想换成雨夜', '先不选，聊聊人物'])('continues with free text and the visible option order: %s', async text => {
    const f = fixture()
    await f.adopt()
    const quickReplies = ['先拆信', '去码头']
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_message_send', { text: '从哪里开始？', quickReplies })] })
    f.post.mockResolvedValueOnce(receipt(''))
    await f.act({ kind: 'chat', text: '一起构思下一章' })
    f.post.mockResolvedValueOnce(receipt('我有个想法。'))
    await f.act({ kind: 'chat', text })
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages.at(-1)).toMatchObject({ role: 'user', content: text })
    expect(messages.some(m => m.role === 'assistant' && m.content?.includes(JSON.stringify(quickReplies)))).toBe(true)
    expect((await f.view()).turns.find(t => t.message === text)?.buttonReply).toBeUndefined()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each(['不要扣费', '请看第一章，只看标题'])('retains a restricted click without forwarding the quote: %s', async text => {
    const f = fixture()
    await f.adopt()
    const question = '这是私密背景下提过的选项'
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_message_send', { text: question, quickReplies: [text] })] })
    f.post.mockResolvedValueOnce(receipt(''))
    await f.act({ kind: 'chat', text: '给我个选择' })
    const parent = (await f.view()).turns.find(t => t.reply.quickReplies)!
    f.model.prepare.mockClear()
    await f.act({ kind: 'chat', text, buttonReply: true, replyTo: { side: 'ink', turnId: parent.id } })
    const saved = (await f.boot().view('a')).turns.find(t => t.message === text)
    expect(saved?.buttonReply).toBe(true)
    expect(saved?.replyTo).toBeUndefined()
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain(question)
    if (text === '不要扣费') expect(f.model.prepare).not.toHaveBeenCalled()
  })

  it('treats an empty provider list as omitted without adding actions, buying a correction or replaying', async () => {
    const f = fixture()
    await f.adopt()
    const request = command({ kind: 'chat', text: '刚刚那段写完啦。' })
    const payload = { text: '结尾那句我喜欢。', quickReplies: [], finish: true }
    expect(assistantMessage.normalize(payload)).toEqual({ text: payload.text, finish: true })
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_message_send', payload)] })
    await f.service.execute('a', request)
    await f.boot().execute('a', request)
    const delivered = (await f.boot().view('a')).turns.filter(t => t.reply.text === payload.text)
    expect(delivered).toHaveLength(1)
    expect(delivered[0].reply.quickReplies).toBeUndefined()
    expect(delivered[0].reply.component).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(1)
    expect(f.store.read().charges).toHaveLength(1)
  })

  it.each([
    [''], ['  '], ['第3章', ' 第3章 '], ['x'.repeat(81)], Array.from({ length: 9 }, (_, i) => String(i)),
    [{ text: '确认', action: { kind: 'actionConfirm', offerId: 'secret' } }],
  ].map(input => ({ input })))('rejects empty, duplicate, excessive or hidden-action options %j', ({ input }) => {
    expect(assistantMessage.normalize({ text: '选一个', quickReplies: input })).toBeUndefined()
  })
  it('does not leak credentials in reply options', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_message_send', { text: '选一个', quickReplies: ['someone@example.com'] })] })
    f.post.mockResolvedValueOnce(receipt('请提供不含敏感信息的选项。'))
    await f.say('给我几个选项')
    expect((await f.view()).turns.some(t => t.reply.quickReplies)).toBe(false)
  })
  it('allows a message without any options', () => {
    expect(assistantMessage.normalize({ text: '好' })).toEqual({ text: '好' })
  })
})
