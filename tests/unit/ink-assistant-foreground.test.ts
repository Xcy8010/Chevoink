import { describe, expect, it } from 'vitest'
import { readableTurns } from '../../api/lib/ink-assistant/history.js'
import { minimumChat } from '../../api/lib/ink-assistant/model.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

describe('foreground work before completion', () => {
  it('does not announce a handoff before the author confirms spending', async () => {
    const f = fixture()
    await f.adopt()
    const text = '请妙笔检查第二章的地名，别动原文。'
    const pending = '确认后才会提交，不改原文。'
    queueTools(f, [[nativeCall('studio_delegate', { current: true, instruction: text, mode: 'review' })]],
      '我已经把任务交给妙笔了。' + pending)
    const reply = await f.act({ kind: 'chat', text, novelId: 'book', sessionId: 'thread' })
    expect(reply.component?.kind).toBe('action')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(reply.text).toBe(pending)
    expect(JSON.stringify((await f.boot().view('a')).turns)).not.toContain('已经把任务交给')
  })

  it('attaches a same-batch review link only to the message that accompanied the order', async () => {
    const f = fixture()
    await f.adopt()
    const text = '交给当前会话复查本章的称呼，不要改字。'
    const lead = '这章我想重点核一下长辈之间怎么称呼，只让写作助手查，不改。'
    queueTools(f, [[nativeCall('assistant_message_send', { text: lead, quickReplies: [] }), nativeCall('studio_delegate', { current: true, mode: 'review' })]])
    await f.act({ kind: 'chat', text, novelId: 'book', sessionId: 'thread' })
    const before = (await f.view()).turns
    const card = before.find(t => t.reply.component?.kind === 'action')!
    const speech = before.find(t => t.reply.text === lead)!
    expect(card.reply.text).toBe('')
    expect(speech.reply.links).toBeUndefined()
    expect(f.post).toHaveBeenCalledOnce()
    const click = command({ kind: 'actionConfirm', offerId: card.id })
    await f.service.execute('a', click)
    const links = async () => (await f.boot().view('a')).turns.flatMap(t =>
      t.reply.links?.filter(l => l.kind === 'session').map(l => [t.id, l]) ?? [])
    const expected = [[speech.id, { kind: 'session', sessionId: 'thread', novelId: 'book', below: true }]]
    expect(await links()).toMatchObject(expected)
    f.post.mockResolvedValueOnce(receipt('夜色正好。'))
    await f.say('窗外是什么颜色？')
    f.state.status = 'done'
    await f.boot().status('a', click.id)
    expect(await links()).toMatchObject(expected)
    f.state.allowed = false
    expect(await links()).toEqual([])
  })

  it('keeps the session link on the approved reply after another chat and a late completion', async () => {
    const f = fixture()
    await f.adopt()
    const text = '把这章的人名交给妙笔核对。'
    const speech = '只核对人名，正文不动。'
    queueTools(f, [[nativeCall('assistant_message_send', { text: '我先对一下会话。' })],
      [nativeCall('studio_delegate', { current: true })]], speech)
    await f.act({ kind: 'chat', text, novelId: 'book', sessionId: 'thread' })
    const offer = (await f.view()).turns.find(t => t.reply.component?.kind === 'action')!
    expect(offer.reply.links).toBeUndefined()
    const confirmation = command({ kind: 'actionConfirm', offerId: offer.id })
    await f.service.execute('a', confirmation)
    const linked = async () => (await f.boot().view('a')).turns.filter(t => t.reply.links?.some(l => l.kind === 'session'))
    const expected = [{ id: offer.id, reply: { text: speech, links: [{ kind: 'session', sessionId: 'thread', novelId: 'book', below: true }] } }]
    expect(await linked()).toMatchObject(expected)
    f.post.mockResolvedValueOnce(receipt('我喜欢雨夜那场。'))
    await f.say('你喜欢哪场戏？')
    f.state.status = 'done'
    await f.boot().status('a', confirmation.id)
    expect(await linked()).toMatchObject(expected)
    expect(f.studio.send).toHaveBeenCalledOnce()
    const page = [f.store.read().entries.get(offer.id)!]
    expect(await readableTurns(f.studio, 'a', page)).toMatchObject(expected)
    f.state.allowed = false
    expect(await linked()).toEqual([])
  })

  it.each([true, false])('publishes the lookup stage before a stalled read, with prefix %s', async prefix => {
    const f = fixture()
    await f.adopt()
    const req = command({ kind: 'chat', text: '数数书架上的作品。' })
    const start = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
    f.studio.library.mockImplementationOnce(async () => {
      start.resolve()
      await finish.promise
      return { facts: { 作品: { 总数: 3 } }, dependencies: [] }
    })
    const text = '我按整个书架来算。'
    const lead = nativeCall('assistant_message_send', { text })
    queueTools(f, [[...(prefix ? [lead] : []), nativeCall('account_books_count')]], '三本。')
    const pending = f.service.execute('a', req)
    await start.promise
    try {
      const other = await f.boot().view('a')
      expect(other.turns.find(t => t.id === req.id)).toMatchObject({
        pending: true, activity: { kind: 'books', state: 'running' },
      })
      expect(other.turns.filter(t => t.modelMessageOf === req.id).map(t => t.reply.text)).toEqual(prefix ? [text] : [])
      expect(other.turns.some(t => t.reply.text.includes('三本'))).toBe(false)
    } finally { finish.resolve(); await pending }
    await f.boot().execute('a', req)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.studio.library).toHaveBeenCalledOnce()
    expect((await f.view()).turns.some(t => t.pending || t.activity?.state === 'running')).toBe(false)
  })

  it('never advertises a denied library read, even between transactions', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.accountAllowed.mockResolvedValue(false)
    const req = command({ kind: 'chat', text: '数一下作品。' })
    const seen: string[] = []
    const lock = f.store.locked.bind(f.store)
    f.store.locked = async (owner, run) => {
      const result = await lock(owner, run)
      const item = f.store.read().entries.get(req.id)
      if (item?.work && !item.tools?.steps.length) seen.push(item.work)
      return result
    }
    queueTools(f, [[nativeCall('account_books_count')]], '暂时没查到。')
    await f.service.execute('a', req)
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(seen).not.toContain('books')
  })

  it('delivers a paid final message batch when the balance cannot fund another answer', async () => {
    const f = fixture()
    await f.adopt()
    f.state.plan = 'free'
    f.policy.trial = minimumChat + 39000
    const req = command({ kind: 'chat', text: '赶上了！' })
    const batch = { ...receipt(''), usage: { ...receipt().usage, input: 2100 }, calls: [
      nativeCall('assistant_message_send', { text: '🎉' }),
      nativeCall('assistant_message_send', { text: '压线过关！', finish: true }),
    ] }
    f.post.mockResolvedValueOnce(batch)
    await f.service.execute('a', req)
    await f.boot().execute('a', req)
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.store.read().charges).toHaveLength(1)
    expect(f.store.read().account.budget.trialUsed).toBeGreaterThan(39000)
    const page = await f.boot().view('a')
    expect(page.turns.filter(t => t.modelMessageOf === req.id).map(t => t.reply.text)).toEqual(['🎉', '压线过关！'])
    expect(page.turns.find(t => t.id === req.id)?.reply.delivery).toBeUndefined()
  })

  it('does not quote a status-only follow-up as the assistant’s earlier words in the next request', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[nativeCall('assistant_message_send', { text: '我可以一起读你的草稿。' })]],
      '我的名字是Nova。')
    await f.say('你现在叫什么，平时能做什么？')
    const latest = (await f.view()).turns.at(-1)!
    const stored = f.store.read().entries.get(latest.id)!
    expect(stored.followUp).toBe(true)
    expect(stored.trace?.replySource).toBeUndefined()
    expect(latest.reply.status).toBe(true)
    expect(latest.reply.text).not.toBe('')
    await f.say('刚才那句呢？')
    const history = f.model.prepare.mock.calls.at(-1)![0].messages
    const line = history.find(m => m.content.includes(latest.reply.text))
    expect(line?.content).toContain('操作状态')
    expect(line?.content).not.toContain('此前已发送的助理消息')
    expect(history.some(m => m.content.includes('此前已发送的助理消息') && m.content.includes('一起读你的草稿'))).toBe(true)
  })

  it('sends one independent thought ahead of a long answer without splitting the final markdown', async () => {
    const f = fixture()
    await f.adopt()
    const req = command({ kind: 'chat', text: '帮我对照两个视角安排长篇结构。' })
    const work = Promise.withResolvers<void>(), done = Promise.withResolvers<ReturnType<typeof receipt>>()
    const text = '我想先把两个视角各自隐瞒的事排到同一条时间线上。'
    queueTools(f, [[nativeCall('assistant_message_send', { text })]])
    f.post.mockImplementationOnce(async () => { work.resolve(); return done.promise })
    const pending = f.service.execute('a', req)
    const answer = '## 第一幕\n\n| 时间 | 人物 |\n| --- | --- |\n| 凌晨 | 船长 |\n\n## 第二幕\n\n1. 扣下电报。\n2. 船靠岸。'
    await work.promise
    try {
      const page = await f.boot().view('a')
      expect(page.turns.at(-1)).toMatchObject({ modelMessageOf: req.id, reply: { text } })
      expect(page.turns.find(t => t.id === req.id)?.pending).toBe(true)
    } finally { done.resolve(receipt(answer)); await pending }
    expect((await f.view()).turns.slice(-2).map(t => t.reply.text)).toEqual([text, answer])
    expect(f.post).toHaveBeenCalledTimes(2)
  })
})
