import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { sendConversationalMessage } from '../../api/lib/ink-assistant/inbox.js'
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
