import { describe, expect, it } from 'vitest'
import { address, command, fixture, iso, receipt } from './ink-assistant.fixture.js'

describe('private assistant inbox', () => {
  it('does not consume a message by fetching a page, or count duplicate delivery, emoji and status polls', async () => {
    const f = fixture()
    expect(await f.service.inbox('a')).toEqual({ epoch: 0, received: 0, seen: 0 })
    await f.adopt()
    const msg = command({ kind: 'chat', text: '灯塔的窗子像什么？' })
    await f.service.execute('a', msg)
    await f.service.execute('a', msg)
    await f.boot().status('a', msg.id)
    f.post.mockResolvedValueOnce(receipt('👌'))
    expect(await f.say('好')).toEqual({ text: '', reaction: '👌' })
    const snapshot = { epoch: 0, received: 2, seen: 0 }
    expect((await f.view()).inbox).toEqual(snapshot)
    expect((await f.view()).inbox).toEqual(snapshot)
    expect((await f.service.view('a', msg.id)).inbox).toEqual(snapshot)
    expect((await f.boot().inbox('b')).received).toBe(0)
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('projects older unread sequences without acknowledging a fetch or issuing live delivery tickets', async () => {
    const f = fixture()
    await f.adopt()
    const first = await f.view()
    expect(first.unread?.length).toBeGreaterThan(0)
    const next = command({ kind: 'chat', text: '接着聊船长吧。' })
    await f.service.execute('a', next)
    const older = await f.boot().view('a', next.id)
    expect(older.unread).toEqual(first.unread)
    expect(older.deliveries).toBeUndefined()
    expect(older.inbox.seen).toBe(0)
    await f.service.seen('a', { epoch: first.epoch, through: first.inbox.received })
    expect((await f.boot().view('a', next.id)).unread).toBeUndefined()
    expect((await f.view()).unread?.every(u => u.sequence > first.inbox.received)).toBe(true)
  })

  it('acknowledges only the displayed snapshot, monotonically across devices, without invalidating memory edits', async () => {
    const f = fixture()
    await f.adopt()
    const first = await f.view()
    await f.say('第一章还可以怎么改？')
    const seen = (through: number) => f.boot().seen('a', { epoch: first.epoch, through })
    expect(first.inbox).toEqual({ epoch: 0, received: 1, seen: 0 })
    expect(first.unread).toEqual([
      { key: first.turns[0].id + ':ink', sequence: 1 },
    ])
    const expected = { epoch: 0, received: 2, seen: 1 }
    expect(await seen(1)).toEqual(expected)
    expect(await seen(0)).toEqual(expected)
    expect(await seen(4)).toEqual(expected)
    expect(await seen(1)).toEqual(expected)
    await expect(seen(-1)).rejects.toThrow()
    await expect(f.boot().seen('a', { epoch: 0, through: 2, owner: 'b' })).rejects.toThrow()
    expect((await f.view()).version).toBe(first.version)
    await Promise.all([seen(2), seen(1)])
    expect((await f.service.inbox('a')).seen).toBe(2)
    expect(await f.boot().inbox('b')).toEqual({ epoch: 0, received: 0, seen: 0 })
  })

  it('never lets a pre-reset tab acknowledge a reminder in the new conversation', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remind', text: '校对结局', zone: 'Asia/Shanghai', due: iso(5000) })
    await f.act({ kind: 'reset', version: 2, agreements: 'keep', confirm: '确认重置' })
    expect(await f.service.inbox('a')).toEqual({ epoch: 1, received: 0, seen: 0 })
    f.state.now += 6000
    await Promise.all([f.service.due(), f.boot().due()])
    expect(await f.service.seen('a', { epoch: 0, through: 1 })).toEqual({ epoch: 1, received: 1, seen: 0 })
    expect(await f.service.seen('a', { epoch: 1, through: 1 })).toEqual({ epoch: 1, received: 1, seen: 1 })
    expect(f.post).not.toHaveBeenCalled()
  })

  it('counts the actual result without inventing an early assistant message or counting status polls', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command({ kind: 'delegate', ...address, text: '核对开头' })
    await f.service.execute('a', msg)
    expect((await f.service.inbox('a')).received).toBe(1)
    await f.service.seen('a', { epoch: 0, through: 1 })
    for (const state of ['queued', 'running', 'running', 'queued'] as const) {
      f.state.status = state
      await f.service.status('a', msg.id)
    }
    expect(await f.service.inbox('a')).toEqual({ epoch: 0, received: 1, seen: 1 })
    f.state.status = 'done'
    await Promise.all([f.service.status('a', msg.id), f.boot().status('a', msg.id)])
    expect(await f.service.inbox('a')).toEqual({ epoch: 0, received: 2, seen: 1 })
  })

  it('puts a late result after newer pages exactly once, with its original scope and activity', async () => {
    const f = fixture()
    await f.adopt()
    const work = command({ kind: 'delegate', ...address, text: '核对开头' })
    await f.service.execute('a', work)
    for (let i = 0; i < 60; i++) await f.say('我有哪些提醒事项？')
    const read = (await f.view()).inbox
    await f.service.seen('a', { epoch: 0, through: read.received })
    f.state.now += 15000
    f.state.status = 'done'
    await Promise.all([f.service.status('a', work.id), f.boot().status('a', work.id)])
    const page = await f.view()
    expect(page.inbox.received - page.inbox.seen).toBe(1)
    const result = page.turns.at(-1)!
    expect(result).toMatchObject({ at: new Date(f.state.now).toISOString(),
      replyTo: { turnId: work.id, side: 'user' }, reply: { component: { kind: 'task', status: 'done' } } })
    expect(result.activity).toBeUndefined()
    const prior = await f.service.view('a', page.turns[0].id)
    const original = prior.turns.find(t => t.id === work.id)!
    expect(original.activity).toMatchObject({ state: 'done' })
    expect(original.reply).toEqual({ text: '' })
    expect((await f.service.execute('a', work)).component?.kind).toBe('task')
    expect((await f.view()).inbox).toEqual(page.inbox)
    f.state.allowed = false
    expect((await f.view()).turns.at(-1)!.reply.component).toBeUndefined()
  })

  it('keeps a question about an older reaction visible after the reaction is removed', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('帮忙想一个比喻')
    const target = { turnId: (await f.view()).turns.at(-1)!.id, side: 'ink' }
    await f.say('我有哪些提醒事项？')
    await f.service.react('a', { target, epoch: 0, revision: 0, emoji: '👎' })
    f.post.mockResolvedValueOnce(receipt('比喻太直白了点吗？'))
    await f.service.reviewReaction('a', { target, epoch: 0, revision: 1, emoji: '👎' })
    await f.service.react('a', { target, epoch: 0, revision: 1, emoji: null })
    const { turns, inbox } = await f.view()
    expect(turns.at(-1)).toMatchObject({ replyTo: target, reply: { text: expect.stringContaining('？') } })
    expect(inbox.received).toBe(4)
  })

  it('counts a follow-up question only once and ignores reaction-only changes', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('帮忙想一个比喻')
    const target = { turnId: (await f.view()).turns.at(-1)!.id, side: 'ink' }
    await f.service.react('a', { target, epoch: 0, revision: 0, emoji: '👍' })
    expect((await f.service.inbox('a')).received).toBe(2)
    const feedback = { target, epoch: 0, revision: 1, emoji: '👎' }
    await Promise.all([f.service.react('a', feedback), f.boot().react('a', feedback)])
    f.post.mockResolvedValueOnce(receipt('想让我换个更贴近海边的比喻吗？'))
    await f.service.reviewReaction('a', { ...feedback, revision: 2 })
    expect((await f.service.inbox('a')).received).toBe(3)
  })
})
