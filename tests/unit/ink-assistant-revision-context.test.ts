import { describe, expect, it } from 'vitest'
import { nativeTools } from '../../api/lib/ink-assistant/tool-loop.js'
import { conversationContext, emptyReason, fit, fitForeground, modelReply, requestMessages } from '../../api/lib/ink-assistant/model.js'
import { command, fixture, receipt, tariff } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'

function draft(index: number) {
  return '我从旧码头出发。' + '船沿着河岸慢慢向前，报亭里有人在听收音机。'.repeat(26) +
    '\n第' + index + '稿中段：蓝搪瓷缸里有一枚铜纽扣。\n' + '汽笛响过，街灯才一盏接一盏亮了起来。'.repeat(19) + '夜里靠岸。'
}

describe('readable text across independent revision turns', () => {
  it.each(['direct', 'compose', 'lookup'])('keeps the exact latest delivered draft through four %s turns and a reopen', async mode => {
    const f = fixture()
    await f.adopt()
    f.studio.library.mockResolvedValue({ facts: { 作品: { 总数: 4 } }, dependencies: [] })
    const seen = []
    for (let n = 1; n <= 4; n++) {
      const start = f.model.prepare.mock.calls.length
      if (mode !== 'direct') {
        const call = mode === 'compose' ? nativeCall('begin_long_answer', { format: 'text', opening: '我再改一遍第' + n + '稿。' }) : nativeCall('account_books_count')
        f.post.mockResolvedValueOnce({ ...receipt(''), calls: [call] })
      }
      const body = draft(n)
      f.post.mockResolvedValueOnce(receipt(body))
      const cmd = command({ kind: 'chat', text: n === 1 ? '请改写这段文章。' + draft(0) : '再改一次，保留上版中间那件物品。' })
      const reply = await f.boot().execute('a', cmd)
      const turns = (await f.boot().view('a')).turns
      expect(turns.some(t => t.reply.text === body)).toBe(true)
      expect(reply.delivery).toBeUndefined()
      const requests = f.model.prepare.mock.calls.slice(start).map(([d]) => requestMessages(d))
      expect(requests).toHaveLength(mode === 'direct' ? 1 : 2)
      if (mode === 'lookup') expect(f.store.read().entries.get(cmd.id)?.tools?.steps.at(-1)).toMatchObject({ state: 'ok' })
      if (n > 1) seen.push(requests.every(messages => messages.filter(m => m.role === 'assistant' && m.content.includes(draft(n - 1))).length === 1))
      await f.boot().execute('a', cmd)
      expect(f.model.prepare.mock.calls.length).toBe(start + requests.length)
      f.state.now += 16000
    }
    expect(f.studio.library).toHaveBeenCalledTimes(mode === 'lookup' ? 4 : 0)
    expect(seen).toEqual([true, true, true])
  })

  it('keeps the selected older draft through a failure, intervening chat and retry', async () => {
    const f = fixture()
    await f.adopt()
    const selected = command({ kind: 'chat', text: '写一篇旅途随笔。' })
    const original = draft(1) + draft(2)
    f.post.mockResolvedValueOnce(receipt(original))
    await f.service.execute('a', selected)
    f.post.mockResolvedValueOnce(receipt(draft(3)))
    await f.say('另写一篇。')
    const cmd = command({ kind: 'chat', text: '只改我引用的那一版。', replyTo: { turnId: selected.id, side: 'ink' } })
    f.model.prepare.mockResolvedValueOnce(null)
    await f.boot().execute('a', cmd)
    const prompt = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(JSON.parse(prompt[1].content.slice('参考资料\n'.length)).quote.text).toBe(original)
    expect(prompt.some(m => m.content.includes(draft(3)))).toBe(false)
    await f.say('这是另一件事。')
    await f.boot().retry('a', { request: cmd.id, attempt: cmd.id, epoch: 0 })
    expect(f.model.prepare.mock.calls.at(-1)![0].messages).toEqual(prompt)
  })

  it('keeps a pasted source when the latest answer was short, without copying it to the new record', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('你希望保留哪个视角？'))
    await f.say(draft(1))
    await f.say('第一人称，重写一次。')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages.filter(m => m.role === 'user' && m.content.includes(draft(1)))).toHaveLength(1)
    expect(JSON.stringify([...f.store.read().entries.values()].at(-1))).not.toContain('铜纽扣')
  })

  it('falls back to the same compact history if expansion would cost an incoming tool or output space', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt(draft(1)))
    await f.say('写篇随笔。')
    await f.say('再写一次。')
    const { messages } = f.model.prepare.mock.calls.at(-1)![0]
    const compact = messages.map(m => m.role === 'assistant' ? { ...m, content: '[回复摘录]原文…' } : m)
    const tools = nativeTools()
    const base = fit(compact, tariff, 7500000, undefined, tools)!
    expect(base.requestStage).toBe('incoming')
    const result = fitForeground(full => full ? messages : compact, tariff, base.ceiling, undefined, tools)
    expect(result).toEqual(base)
  })

  it('does not rebuild an originally readable quote after losing workspace access', async () => {
    const f = fixture()
    await f.adopt()
    const first = command({ kind: 'chat', text: '写一篇轮渡随笔。' })
    f.post.mockResolvedValueOnce(receipt(draft(1)))
    await f.service.execute('a', first)
    const second = command({ kind: 'chat', text: '引用这版重写。', replyTo: { turnId: first.id, side: 'ink' } })
    f.model.prepare.mockResolvedValueOnce(null)
    await f.service.execute('a', second)
    f.studio.access.mockResolvedValue({ text: '需要验证' })
    const calls = f.model.prepare.mock.calls.length
    await f.boot().retry('a', { request: second.id, attempt: second.id, epoch: 0 })
    expect(f.model.prepare.mock.calls.length).toBe(calls)
  })

  it.each(['下一版改成日记口吻，别换掉这个物件和它的刻字，正文就好。', '再改一版，别换掉主角，只给正文。'])(
    'keeps the previous text for an independent format clause in %s', async text => {
      const f = fixture()
      await f.adopt()
      f.post.mockResolvedValueOnce(receipt(draft(1)))
      await f.say('写一篇轮渡随笔。')
      await f.say(text)
      expect(f.model.prepare.mock.calls.at(-1)![0].messages.some(m => m.content.includes(draft(1)))).toBe(true)
    })

  it.each(['别换掉主角，别查正文。', '不要改场景，也不要把正文发给模型。', '别换掉人物，禁止读取历史。', '别换掉并上传正文。', '别换掉也别读，正文就好。'])(
    'keeps a real disclosure limit for %s', async text => {
      const f = fixture()
      await f.adopt()
      f.post.mockResolvedValueOnce(receipt(draft(1)))
      await f.say('写一篇轮渡随笔。')
      await f.say(text)
      expect(JSON.stringify(f.model.prepare.mock.calls.slice(1))).not.toContain('铜纽扣')
    })

  it('delivers a single long finished message once without enlarging business calls', async () => {
    const f = fixture()
    await f.adopt()
    const text = [1, 2, 3, 4, 5].map(draft).join('\n')
    const body = nativeCall('assistant_message_send', { text, finish: true })
    expect(body.function.arguments.length).toBeGreaterThan(4096)
    const envelope = (calls: ReturnType<typeof nativeCall>[]) => ({
      id: crypto.randomUUID(), usage: { prompt_tokens: 12, completion_tokens: 5100 },
      choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: calls } }],
    })
    f.post.mockImplementationOnce(async () => {
      const active = f.model.prepare.mock.calls.at(-1)![0]
      const write = nativeCall('studio_delegate', { text })
      for (const calls of [[write], [body, write], [body, body],
        [nativeCall('assistant_message_send', { text, finish: false })],
        [nativeCall('assistant_message_send', { text, finish: true, book: 'other' })],
        [nativeCall('assistant_message_send', { text: text.repeat(4), finish: true })]]) {
        const rejected = modelReply(envelope(calls), false, undefined, active)
        expect(emptyReason(rejected)).toBe('invalid_call')
        expect(rejected.usage.output).toBe(5100)
      }
      expect(emptyReason(modelReply(envelope([body]), false))).toBe('invalid_call')
      return modelReply(envelope([body]), false, undefined, active)
    })
    const cmd = command({ kind: 'chat', text: '改成长篇随笔，直接给正文。' })
    await f.service.execute('a', cmd)
    await f.boot().execute('a', cmd)
    const rows = (await f.boot().view('a')).turns
    expect(rows.filter(t => t.reply.text === text)).toHaveLength(1)
    expect(f.post).toHaveBeenCalledTimes(1)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.read().charges).toHaveLength(1)
  })

  it('labels a clipped quote and never trades the packet budget for missing text', () => {
    const text = draft(1) + draft(2)
    const build = (verbatim = false) => conversationContext({ name: '小墨', look: 'ink' },
      '改这版。', [], [], undefined, { side: 'ink', text }, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, verbatim)
    const tools = nativeTools()
    const amount = fit(build(), tariff, 7500000, undefined, tools)!.ceiling
    const packet = fitForeground(build, tariff, amount, undefined, tools)!
    const { quote } = JSON.parse(packet.messages[1].content.slice('参考资料\n'.length))
    expect(quote.摘录).toBeTruthy()
    expect(quote.text).toHaveLength(1200)
    expect(packet.ceiling).toBeLessThanOrEqual(amount)
    expect(packet.maxOutput).toBe(8192)
  })
  it('marks a truncated quote even if an exhausted source cannot be expanded', async () => {
    const f = fixture()
    await f.adopt()
    const cmd = command({ kind: 'chat', text: '写长篇渡口随笔。' })
    f.post.mockResolvedValueOnce({ ...receipt(draft(1) + draft(2)), outputLimit: 'length' })
    await f.service.execute('a', cmd)
    await f.act({ kind: 'chat', text: '引用前面这版。', replyTo: { turnId: cmd.id, side: 'ink' } })
    const facts = f.model.prepare.mock.calls.at(-1)![0].messages[1].content
    const { quote } = JSON.parse(facts.slice('参考资料\n'.length))
    expect(quote.摘录).toBeTruthy()
    expect(quote.text).toHaveLength(1200)
  })
})
