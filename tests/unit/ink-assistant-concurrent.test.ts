import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { allowance, emptyBudget, paidCaps, reservations, reserve, settle } from '../../api/lib/ink-assistant/allowance.js'
import { nativeCall } from './ink-assistant-native.fixture.js'
import { modelReply } from '../../api/lib/ink-assistant/model.js'
import { command, fixture, origin, receipt, tariff } from './ink-assistant.fixture.js'

function latch<T>() {
  let resolve!: (answer: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

const chat = (text: string, novelId?: string) => command({ kind: 'chat', text, novelId })
const policy = { trial: 1_000_000, proactive: 200_000 }

describe('independent messages in one assistant conversation', () => {
  it('reserves both live calls, honours each ceiling and releases exactly the completed one', () => {
    const budget = emptyBudget()
    const first = { request: randomUUID(), epoch: 0, version: 1, started: origin, plan: 'plus' as const,
      pool: 'paid' as const, ceiling: paidCaps.plus - 1200, cap: paidCaps.plus, tariff }
    const second = { ...first, request: randomUUID(), ceiling: 1200 }
    expect(reserve(budget, first, policy)).toBe(true)
    expect(allowance(budget, 'plus', policy, origin).free).toBe(1200)
    expect(reserve(budget, { ...second, ceiling: 1201 }, policy)).toBe(false)
    expect(reserve(budget, second, policy)).toBe(true)
    expect(allowance(budget, 'plus', policy, origin)).toMatchObject({ free: 0, awaitingReceipt: true })
    expect(reserve(budget, second, policy)).toBe(false)
    settle(budget, first.request, receipt().usage, origin + 1000)
    expect(allowance(budget, 'plus', policy, origin + 1001).free).toBe(paidCaps.plus - 1200 - 700)
    expect(reserve(budget, second, policy)).toBe(false)
    settle(budget, second.request, receipt().usage, origin + 2000)
    expect(reservations({ budget })).toEqual([])
    expect(allowance(budget, 'plus', policy, origin + 2001).free).toBe(paidCaps.plus - 1400)
  })

  it('receives an uninterrupted follow-up on a different worker while the first reply is in flight', async () => {
    const f = fixture()
    await f.adopt()
    const first = chat('我想写一段关于渡轮的对话')
    const second = chat('女主是个快退休的船长，想先听个名字')
    const sent = latch<void>()
    const done = latch<ReturnType<typeof receipt>>()
    f.post.mockImplementationOnce(async () => { sent.resolve(); return done.promise })
    const original = f.service.execute('a', first)
    await sent.promise
    try {
      f.post.mockResolvedValueOnce(receipt('江澄。她签在航海日志上的名字。'))
      expect((await f.boot().execute('a', second)).text).toContain('江澄')
      const context = f.model.prepare.mock.calls[1][0].messages[1].content
      expect(context).toContain('关于渡轮的对话')
      expect(context).not.toContain('正在核对')
      expect((await f.view()).turns.at(-1)?.id).toBe(second.id)
      expect(f.store.read().charges).toHaveLength(1)
    } finally {
      done.resolve(receipt('“末班船还走吗？”'))
      await original
    }
    const saved = await f.boot().view('a')
    const last = saved.turns.at(-1)!
    expect(last).toMatchObject({ resultOf: first.id, replyTo: { turnId: first.id, side: 'user' }, reply: { text: '“末班船还走吗？”' } })
    expect(saved.turns.find(t => t.id === first.id)?.answeredBy).toBe(last.id)
    await f.service.execute('a', first)
    await f.service.execute('a', second)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges.map(x => x.request)).toEqual([second.id, first.id])
    expect(reservations(f.store.read().account)).toEqual([])
  })

  it('handles the next question with no reference to another work still in flight', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockImplementationOnce(async () => {
      await f.boot().execute('a', chat('帮我想一个笔名'))
      return receipt('放在夜航那一段更好。')
    })
    await f.say('海岛最后一盏灯什么时候亮？', 'book')
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(f.model.prepare.mock.calls[1][0].messages)).not.toContain('最后一盏灯')
  })

  it('publishes autonomous early messages once with distinct ids and one charge per provider receipt', async () => {
    const f = fixture()
    await f.adopt()
    const req = chat('刚到家，今天总算把开头写完啦')
    const parts = ['写完开头啦，真好！🎉', '那封信最后还是没拆吗？', '我还惦记着邮戳呢。']
    const sent = latch<void>()
    const finish = latch<ReturnType<typeof receipt>>()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: parts.map(text => nativeCall('assistant_message_send', { text })) })
    f.post.mockImplementationOnce(async () => { sent.resolve(); return finish.promise })
    const received = (await f.view()).inbox.received
    const pending = f.service.execute('a', req)
    await sent.promise
    const early = await f.boot().view('a')
    expect(early.turns.find(t => t.id === req.id)?.pending).toBeTruthy()
    expect(early.turns.slice(-3).map(turn => turn.reply.text)).toEqual(parts)
    finish.resolve(modelReply({ id: randomUUID(), usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }, choices: [{ message: { content: '' }, finish_reason: 'stop' }] }, false))
    await pending
    await f.boot().execute('a', req)
    const view = await f.view()
    const burst = view.turns.slice(-3)
    expect(burst.map(turn => turn.reply.text)).toEqual(parts)
    expect(new Set(burst.map(turn => turn.id))).toHaveProperty('size', 3)
    expect(burst[0].id).not.toBe(req.id)
    expect(view.inbox.received).toBe(received + 3)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
    await f.say('对，他不敢拆')
    const context = f.model.prepare.mock.calls.at(-1)![0].messages.map(m => m.content)
    expect(context).toEqual(expect.arrayContaining(parts.map(text => expect.stringContaining(text))))
  })

  it.each([
    ['哈喽，你都会些啥？', '哈喽，我是小墨。\n\n我能帮你翻作品、查用量。\n\n对了，上次说看不到作品库是我弄错了。'],
    ['你会啥', '我能查人物关系。\n\n要不要我先看看前两章的时间线？'],
    ['你会啥', '我能查人物关系。要不要我先看看前两章的时间线？'],
    ['举个例子', '示例：\n```txt\n[[下一条]]\n```'],
    ['举个例子', '示例：\n[[下一条]]\n这是普通字符。'],
    ['帮我写一段开头', '灰蓝的海。\n\n一封干燥的信。'],
    ['我刚读到这里', '有人没走。\n\n| 人 | 去向 |\n|---|---|\n| 黎 | 灯塔 |'],
    ['今天做点什么好？', '可以做两件事。\n\n1. 读书\n2. 休息'],
  ])('respects the original paragraphs without an explicit message boundary: %s', async (text, answer) => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt(answer))
    const before = (await f.view()).inbox.received
    expect((await f.say(text)).text).toBe(answer)
    expect((await f.view()).inbox.received).toBe(before + 1)
  })

  it('keeps a lost provider result independent of another reply and never resends it', async () => {
    const f = fixture()
    await f.adopt()
    const first = chat('灯塔为什么总在雨夜亮？')
    const second = chat('另一个问题，帆船靠岸要多久？')
    const gate = latch<void>()
    const sent = latch<void>()
    f.post.mockImplementationOnce(async () => { sent.resolve(); await gate.promise; return receipt('雾越大，越有人盼着那束光。') })
    const pending = f.service.execute('a', first)
    await sent.promise
    f.post.mockRejectedValueOnce(new Error('lost acknowledgement'))
    await f.boot().execute('a', second)
    gate.resolve()
    await pending
    const unknown = reservations(f.store.read().account)
    expect(unknown.map(x => x.hold.request)).toEqual([second.id])
    expect(unknown[0].hold.phase).toBe('unresolved')
    await f.service.execute('a', second)
    const late = receipt('顺风的话，半个小时。')
    await Promise.all([f.service.reconcileModel('a', second.id, late), f.boot().reconcileModel('a', second.id, late)])
    expect(f.store.read().charges).toHaveLength(2)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(reservations(f.store.read().account)).toHaveLength(0)
  })
})
