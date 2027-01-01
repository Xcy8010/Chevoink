import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { publish, sendConversationalMessage } from '../../api/lib/ink-assistant/inbox.js'
import { nativeCall } from './ink-assistant-native.fixture.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'

const send = (text: string) => nativeCall('assistant_message_send', { text })
const chat = (text: string) => command({ kind: 'chat', text })
function latch<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

describe('structured assistant conversation delivery', () => {
  it('collapses identical bubbles across calls, rounds and the final reply while keeping every charge and bounding repeats', async () => {
    const f = fixture()
    await f.adopt()
    const req = chat('看看这段开头。')
    const text = '灯塔下那枚纽扣很值得保留。'
    const before = (await f.view()).inbox.received
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [send(text), send(text)] })
      .mockResolvedValueOnce({ ...receipt(''), calls: [send(text)] })
      .mockResolvedValueOnce({ ...receipt(''), calls: [send(text)] })
      .mockResolvedValueOnce(receipt(text))
    const result = await f.service.execute('a', req)
    expect(result).toEqual({ text: '' })
    expect(f.post).toHaveBeenCalledTimes(4)
    expect(f.model.prepare.mock.calls.at(-1)![0].tools).toBeUndefined()
    const receipts = f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
    expect(receipts).toHaveLength(4)
    expect(f.store.read().charges).toHaveLength(4)
    await f.boot().execute('a', req)
    const view = await f.view()
    const bubbles = view.turns.filter(t => t.reply.text === text)
    expect(bubbles).toHaveLength(1)
    expect(bubbles[0].modelMessageOf).toBe(req.id)
    expect(receipts.every(r => r.data.messageId === bubbles[0].id)).toBe(true)
    expect(view.inbox.received).toBe(before + 1)
    expect(view.turns.find(t => t.id === req.id)?.reply.delivery).toBeUndefined()
    expect(f.store.read().entries.get(req.id)?.sentMessageIds).toBeUndefined()
    expect(JSON.stringify(view)).not.toContain('sentMessageIds')
    expect(f.post).toHaveBeenCalledTimes(4)
    f.post.mockResolvedValueOnce(receipt(text))
    await f.say('再说一遍。')
    expect((await f.view()).turns.filter(t => t.reply.text === text)).toHaveLength(2)
  })

  it('includes the exact quoted turn, quick reply order and visible text in the per-turn identity', async () => {
    const f = fixture()
    await f.adopt()
    const req = chat('这段怎么改？')
    const text = '先看哪一部分？'
    // Exercise delivery identity directly. The model loop now yields at
    // the first set of options, before it can send a different question.
    await f.store.control('a', async tx => {
      const origin = { phase: 'done' as const, epoch: 0, version: tx.account.version, fingerprint: req.id,
        turn: { id: req.id, at: new Date(f.state.now).toISOString(), message: '这段怎么改？', reply: { text } } }
      await tx.save(origin)
      const options = (quickReplies: string[]) => sendConversationalMessage(tx, origin, req.id, randomUUID(), { text, quickReplies }, f.state.now)
      const quote = () => sendConversationalMessage(tx, origin, req.id, randomUUID(), { text }, f.state.now, origin)
      await options(['情节', '对话'])
      await quote()
      await options(['对话', '情节'])
      await quote()
      await options(['情节', '对话'])
      await sendConversationalMessage(tx, origin, req.id, randomUUID(), { text: text + '🌙' }, f.state.now)
      await publish(tx, origin, f.state.now)
    })
    const view = await f.boot().view('a')
    const early = view.turns.filter(t => t.modelMessageOf === req.id)
    expect(early.map(t => t.reply)).toEqual([{ text, quickReplies: ['情节', '对话'] }, { text },
      { text, quickReplies: ['对话', '情节'] }, { text: text + '🌙' }])
    expect(early[1].replyTo).toEqual({ turnId: req.id, side: 'user' })
    expect(view.turns.at(-1)).toMatchObject({ resultOf: req.id, reply: { text } })
  })

  it('preserves a card whose text matches an already visible independent message', async () => {
    const f = fixture()
    await f.adopt()
    const req = chat('看看这段。')
    const text = '灯塔。'
    const component = { kind: 'watch' as const, agreementId: randomUUID(), text }
    await f.store.control('a', async tx => {
      const origin = { phase: 'done' as const, epoch: 0, version: tx.account.version, fingerprint: req.id,
        turn: { id: req.id, at: new Date(f.state.now).toISOString(), message: '看看这段。', reply: { text, component } } }
      await tx.save(origin)
      await sendConversationalMessage(tx, origin, randomUUID(), randomUUID(), { text }, f.state.now)
      await publish(tx, origin, f.state.now)
    })
    const replies = [...f.store.read().entries.values()].filter(r => r.turn.resultOf === req.id)
    expect(replies.map(r => r.turn.reply)).toEqual([{ text, component }])
  })
  it('commits an acknowledgement before subsequent provider work; fresh workers see it and concurrency keeps both turns in delivery order', async () => {
    const f = fixture()
    await f.adopt()
    const first = chat('帮我看看灯塔这个构思')
    const second = chat('还有，主人公是退休船长')
    const entered = latch<void>()
    const done = latch<ReturnType<typeof receipt>>()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [send('嗯，我先看看你这个构思。')] })
    f.post.mockImplementationOnce(async () => { entered.resolve(); return done.promise })
    const pending = f.service.execute('a', first)
    await entered.promise
    const early = await f.boot().view('a')
    const message = early.turns.at(-1)!
    expect(message.reply.text).toBe('嗯，我先看看你这个构思。')
    expect(message.modelMessageOf).toBe(first.id)
    expect(message.replyTo).toBeUndefined()
    expect(message.resultOf).toBeUndefined()
    expect(early.turns.find(row => row.id === first.id)?.pending).toBeTruthy()
    expect(early.unread.at(-1)?.key).toBe(message.id + ':ink')
    await f.boot().seen('a', { epoch: early.epoch, through: early.inbox.received })
    expect((await f.view()).inbox.seen).toBe(early.inbox.received)
    expect((await f.boot().view('b')).turns).toEqual([])
    f.post.mockResolvedValueOnce(receipt('退休船长这个设定会更有余味。'))
    await f.boot().execute('a', second)
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).toContain('灯塔这个构思')
    done.resolve(receipt('灯塔可以成为她最后一次远航的标记。'))
    await pending
    const after = await f.boot().view('a')
    expect(after.turns.slice(-3).map(t => t.reply.text)).toEqual([
      message.reply.text, '退休船长这个设定会更有余味。', '灯塔可以成为她最后一次远航的标记。'])
    expect(after.turns.at(-1)?.resultOf).toBe(first.id)
    expect(after.turns.find(row => row.id === first.id)?.answeredBy).toBe(after.turns.at(-1)?.id)
    expect(f.store.read().charges).toHaveLength(3)
  })

  it('can selectively quote real preceding user messages while other independently delivered bubbles remain unquoted', async () => {
    const f = fixture()
    await f.adopt()
    const first = chat('刚在看灯塔的故事')
    const second = chat('今天也终于下雨了')
    const entered = latch<void>()
    const finish = latch<ReturnType<typeof receipt>>()
    f.post.mockImplementationOnce(async () => { entered.resolve(); return finish.promise })
    const pending = f.service.execute('a', first)
    await entered.promise
    try {
      f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
        nativeCall('assistant_message_send', { text: '灯塔的故事听起来不错。', replyToTurnId: first.id }),
        nativeCall('assistant_message_send', { text: '下雨的声音挺适合写作。' }),
        nativeCall('assistant_message_send', { text: '记得带伞。', replyToTurnId: second.id }),
      ] })
      f.post.mockResolvedValueOnce(receipt(''))
      await f.boot().execute('a', second)
      const draft = f.model.prepare.mock.calls[1][0].messages
      const facts = JSON.parse(draft[1].content.split('\n')[1])
      expect(facts.可引用用户消息).toEqual([
        expect.objectContaining({ id: first.id, 状态: '仍在处理', 原话: '刚在看灯塔的故事' }),
        { id: second.id, 当前: true },
      ])
      expect(draft.at(-1)).toEqual({ role: 'user', content: '今天也终于下雨了' })
      const sent = (await f.boot().view('a')).turns.filter(t => t.modelMessageOf === second.id)
      expect(sent.map(t => t.reply.text)).toEqual(['灯塔的故事听起来不错。', '下雨的声音挺适合写作。', '记得带伞。'])
      expect(sent.map(t => t.replyTo)).toEqual([{ turnId: first.id, side: 'user' }, undefined, { turnId: second.id, side: 'user' }])
      expect(sent.every(t => !t.resultOf)).toBe(true)
      const ids = sent.map(t => t.id)
      expect(new Set(ids).size).toBe(3)
      const inbox = (await f.view()).inbox.received
      await f.boot().execute('a', second)
      expect((await f.view()).inbox.received).toBe(inbox)
      expect((await f.view()).turns.filter(t => ids.includes(t.id))).toHaveLength(3)
    } finally {
      finish.resolve(receipt('那就从灯光写起。'))
      await pending
    }
    expect(f.store.read().charges).toHaveLength(3)
  })

  it('does not resolve invented, cross-owner, or unoffered work references', async () => {
    const f = fixture()
    await f.adopt()
    await f.adopt('b')
    const otherOwner = chat('另外的账号')
    await f.service.execute('b', otherOwner)
    const otherWork = command({ kind: 'chat', text: '另一本书', novelId: 'book' })
    await f.service.execute('a', otherWork)
    const current = chat('你好')
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [otherOwner.id, otherWork.id, randomUUID()].map(replyToTurnId =>
      nativeCall('assistant_message_send', { text: '不应发送的引用', replyToTurnId })) })
    f.post.mockResolvedValueOnce(receipt('你好。'))
    await f.service.execute('a', current)
    const tools = f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool')
    expect(tools).toHaveLength(3)
    expect(tools.every(m => JSON.parse(m.content).status === 'failed')).toBe(true)
    expect((await f.view()).turns.some(t => t.reply.text === '不应发送的引用')).toBe(false)
    expect((await f.view('b')).turns.every(t => t.id !== current.id)).toBe(true)
  })

  it('keeps already delivered messages on transport uncertainty and never re-sends on duplicate command', async () => {
    const f = fixture()
    await f.adopt()
    const req = chat('先聊聊海边这个场景')
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [send('先从海边的光线说起吧。')] })
    f.post.mockRejectedValueOnce(Error('connection interrupted'))
    await f.service.execute('a', req)
    await f.boot().execute('a', req)
    const view = await f.boot().view('a')
    expect(view.turns.filter(t => t.reply.text === '先从海边的光线说起吧。')).toHaveLength(1)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(1)
  })

  it('deduplicates the same persisted receipt and tool ID under concurrent owner transactions', async () => {
    const f = fixture()
    await f.adopt()
    const req = chat('你好')
    await f.service.execute('a', req)
    const slot = randomUUID(), tool = randomUUID()
    const before = (await f.view()).inbox.received
    const save = () => f.store.control('a', async tx => {
      const origin = (await tx.entry(req.id))!
      const child = await sendConversationalMessage(tx, origin, slot, tool, { text: '一条真实的消息。' }, f.state.now)
      await tx.save(origin)
      return child
    })
    const ids = await Promise.all([save(), save()])
    expect(ids[0]).toBe(ids[1])
    const afterRestart = await f.store.control('a', async tx => {
      const origin = (await tx.entry(req.id))!
      return sendConversationalMessage(tx, origin, randomUUID(), randomUUID(), { text: '一条真实的消息。' }, f.state.now)
    })
    expect(afterRestart).toBe(ids[0])
    expect((await f.view()).inbox.received).toBe(before + 1)
    expect(f.store.read().charges).toHaveLength(1)
    expect((await f.boot().view('a', ids[0])).inbox.received).toBe(before+1)
  })

  it('does not send an unverified operational success or accept a destination parameter', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
      send('我已经帮你删除了第一章。'),
      nativeCall('assistant_message_send', { text: '跨账号发送', owner: 'b' }),
    ] })
    f.post.mockResolvedValueOnce(receipt('我可以先帮你看看。'))
    await f.say('聊聊第一章')
    const view = await f.view()
    expect(view.turns.some(t => t.reply.text.includes('删除了第一章'))).toBe(false)
    expect(view.turns.some(t => t.reply.text.includes('跨账号发送'))).toBe(false)
    expect((await f.boot().view('b')).turns).toEqual([])
    const tools = f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool')
    expect(tools).toHaveLength(2)
    expect(tools.every(m => JSON.parse(m.content).status === 'failed')).toBe(true)
    expect(f.store.read().charges).toHaveLength(2)
  })
})
