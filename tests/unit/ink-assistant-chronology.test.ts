import { expect, it } from 'vitest'
import { modelReply, ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { address, command, fixture, iso, origin, receipt } from './ink-assistant.fixture.js'
import { discover } from './ink-assistant-native.fixture.js'

const chat = (text: string) => command({ kind: 'chat', text })
const gateway = '1'.repeat(23) + 'x'.repeat(16)

it('times the first queued card independently of acknowledgement and later status refreshes', async () => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'delegate', ...address, text: '核对章节' })
  f.studio.send.mockImplementationOnce(async () => { f.state.now += 100; return 'queued' })
  await f.service.execute('a', input)
  const initial = await f.view()
  expect(initial.turns.at(-1)).toMatchObject({ id: input.id, at: iso(0), replyAt: iso(100) })
  expect(initial.turns.at(-1)?.ackAt).toBeUndefined()
  f.state.now += 2000
  f.state.status = 'running'
  await f.boot().status('a', input.id)
  const updated = await f.view()
  expect(updated.inbox).toEqual(initial.inbox)
  expect(updated.turns.at(-1)).toMatchObject({ replyAt: iso(100), reply: { component: { status: 'running' } } })
  expect(updated.turns.at(-1)?.modelReadAt).toBeUndefined()
})

it('keeps retry and delayed response positions distinct if a later message overtakes the retry', async () => {
  const f = fixture()
  await f.adopt()
  const original = chat('请介绍一下这里')
  const before = chat('新问题')
  const after = chat('再问一个')
  f.model.prepare.mockResolvedValueOnce(null)
  await f.service.execute('a', original)
  await f.service.execute('a', before)
  f.state.now += 10
  const click = { epoch: 0, request: original.id }
  f.post.mockImplementationOnce(async () => {
    await f.boot().retry('a', click)
    await f.boot().execute('a', after)
    f.state.now += 90
    return receipt('迟到的回复')
  })
  await f.service.retry('a', click)
  const page = await f.boot().view('a')
  const tail = page.turns.at(-1)!
  expect(page.turns.slice(1).map(t => t.id)).toEqual([before.id, original.id, after.id, tail.id])
  expect(page.turns[2]).toMatchObject({ at: iso(0), resentAt: iso(10), modelReadAt: iso(100), answeredBy: tail.id })
  expect(tail).toMatchObject({ resultOf: original.id, replyAt: iso(100), reply: { text: '迟到的回复' } })
  expect((await f.boot().view('a', original.id)).turns.at(-1)?.id).toBe(before.id)
  expect(page.latestUserTurnId).toBe(after.id)
  expect(f.store.read().charges).toHaveLength(3)
  expect(f.store.read().entries.get(original.id)?.trace).toMatchObject({ startedAt: origin, firstResponseMs: 100 })
  expect(page.turns[2].ackAt).toBeUndefined()
  expect(await f.boot().retry('a', click)).toEqual(tail.reply)
  expect((await f.view()).turns).toEqual(page.turns)
  expect(f.post).toHaveBeenCalledTimes(3)
})

it('orders ten equal-time messages by server admission and pairwise reverse completion, without replay', async () => {
  const f = fixture()
  await f.adopt()
  const expected: string[] = []
  for (let i = 0; i < 10; i += 2) {
    const first = chat('问题' + i)
    const second = chat('问题' + (i + 1))
    f.post.mockImplementationOnce(async () => {
      await f.boot().execute('a', second)
      return receipt('答复' + i)
    }).mockResolvedValueOnce(receipt('答复' + (i + 1)))
    await f.service.execute('a', first)
    await f.boot().execute('a', first)
    expected.push('问题' + i, '问题' + (i + 1), '答复' + (i + 1), '答复' + i)
    const page = await f.view()
    expect(page.latestUserTurnId).toBe(second.id)
    expect(page.turns.slice(1).flatMap(t => [t.message, t.reply.text].filter(Boolean))).toEqual(expected)
    const tail = page.turns.at(-1)!
    expect(tail).toMatchObject({ at: iso(0), replyAt: iso(0), resultOf: first.id })
    expect(page.turns.at(-3)).toMatchObject({ id: first.id, answeredBy: tail.id, modelReadAt: iso(0) })
  }
  expect(f.store.read().charges).toHaveLength(10)
  expect(f.post).toHaveBeenCalledTimes(10)
  expect((await f.view()).inbox.received).toBe(11)
  await f.say('下一条')
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages).split('答复8')).toHaveLength(2)
})

it('projects the first native response during the next step and keeps independent reply, read and send times', async () => {
  const f = fixture()
  await f.adopt()
  const first = await f.view()
  expect(first.latestUserTurnId).toBeNull()
  expect(first.turns[0]).toMatchObject({ replyAt: iso(0) })
  expect(first.turns[0].ackAt).toBeUndefined()
  expect(first.turns[0].modelReadAt).toBeUndefined()
  const input = command({ kind: 'chat', text: '查一下作品', novelId: 'book' })
  f.state.now += 10
  f.post.mockImplementationOnce(async link => {
    await link?.(gateway)
    expect((await f.view()).turns.at(-1)?.modelReadAt).toBeUndefined()
    f.state.now += 33
    return { ...receipt(''), calls: [discover('assistant_profile_get')] }
  }).mockImplementationOnce(async () => {
    const page = await f.boot().view('a')
    expect(page.latestUserTurnId).toBe(input.id)
    expect(page.turns.at(-1)).toMatchObject({ id: input.id, pending: true, modelReadAt: iso(43) })
    expect(page.turns.at(-1)?.replyAt).toBeUndefined()
    expect(page.inbox).toEqual(first.inbox)
    f.state.now += 20
    return receipt('看到了。')
  })
  await f.service.execute('a', input)
  const page = await f.boot().view('a')
  const turn = page.turns.at(-1)!
  expect(turn).toMatchObject({ at: iso(10), modelReadAt: iso(43), replyAt: iso(63) })
  expect(JSON.stringify(page)).not.toMatch(/firstResponseMs|trace|gateway|clientTicket/)
  expect((await f.boot().view('a', input.id)).latestUserTurnId).toBeUndefined()
  f.state.allowed = false
  const masked = await f.view()
  expect(masked.latestUserTurnId).toBeNull()
  expect(masked.turns.at(-1)?.modelReadAt).toBeUndefined()
  const check = await f.service.checkHistory('a', { epoch: 0, items: [{ id: input.id, stamp: turn.stamp }] })
  expect(check.changed).toHaveLength(1)
  expect(check.changed[0].modelReadAt).toBeUndefined()
  f.state.allowed = true
  await f.act({ kind: 'reset', version: page.version, agreements: 'cancel', confirm: '确认重置' })
  expect(await f.boot().view('a')).toMatchObject({ turns: [{ reply: { component: { kind: 'greeting' } } }], latestUserTurnId: null })
})

it.each(['refused', 'unknown', 'refunded', 'meter-only', 'error'] as const)('does not infer read from %s', async kind => {
  const f = fixture()
  await f.adopt()
  const msg = chat('随便聊聊')
  f.post.mockImplementationOnce(async link => {
    if (kind === 'refused') throw new ProviderRefusal(403)
    if (kind === 'error') return modelReply({ id: 'e', error: { code: 'bad' }, usage: { prompt_tokens: 5, completion_tokens: 2 },
      choices: [{ finish_reason: 'stop', message: { content: '无效结果' } }] }, false)
    await link?.(gateway)
    throw Error('missing body')
  })
  await f.service.execute('a', msg)
  f.state.now += 130_000
  if (kind === 'refunded') f.model.recover.mockResolvedValue({ kind, id: gateway, quota: 91 })
  if (kind === 'meter-only') f.model.recover.mockResolvedValue({ kind: 'usage', id: gateway, quota: 91, usage: receipt().usage })
  await f.boot().review('a')
  if (kind === 'unknown') await f.service.retry('a', { request: msg.id, epoch: 0 })
  const page = await f.view()
  expect(page.turns.at(-1)?.id).toBe(msg.id)
  expect(page.turns.at(-1)?.modelReadAt).toBeUndefined()
  expect(page.turns.at(-1)?.resentAt).toBeUndefined()
  expect(JSON.stringify(page)).not.toContain('无效结果')
  expect(f.post).toHaveBeenCalledOnce()
})

it('links late file-only answers to the user attachment, never an absent acknowledgement', async () => {
  const f = fixture()
  await f.adopt()
  const file = command({ kind: 'chat', text: '', document: { name: '提纲.txt', text: '黄昏时穿过小镇' } })
  f.post.mockImplementationOnce(async () => {
    await f.say('再问一个问题')
    f.state.now += 450
    return receipt('读过了。')
  })
  await f.service.execute('a', file)
  const page = await f.view()
  expect(page.turns.at(-1)).toMatchObject({ resultOf: file.id, replyTo: { turnId: file.id, side: 'user' }, replyAt: iso(450) })
  expect(page.turns.at(-3)).toMatchObject({ id: file.id, attachmentNames: ['提纲.txt'], modelReadAt: iso(450) })
  expect(JSON.stringify(page)).not.toContain('黄昏时穿过小镇')
})

it('does not promote an older read bubble when the newest saved row is ineligible', async () => {
  const f = fixture()
  await f.adopt()
  await f.say('较早的发言')
  const current = chat('最新发言')
  await f.service.execute('a', current)
  const saved = f.store.read().entries.get(current.id)!
  expect((await f.view()).latestUserTurnId).toBe(current.id)
  const withdrawn = { kind: 'task' as const, status: 'withdrawn' as const, by: '小墨',
    target: { sessionId: 'session', novelId: 'book', title: '任务', novelTitle: '作品' } }
  for (const override of [
    { outcome: 'cancelled' }, { phase: 'cancel-pending' }, { withdrawing: 'other' }, { phase: 'unknown' },
    { turn: { ...saved.turn, reply: { text: '', delivery: 'not-sent' } } },
    { turn: { ...saved.turn, reply: { text: '', delivery: 'unanswered', component: { kind: 'recheck' } } } },
    { turn: { ...saved.turn, reply: { text: '', component: withdrawn } } },
  ] as const) {
    await f.store.locked('a', async tx => { await tx.save({ ...saved, ...override }) })
    const page = await f.boot().view('a')
    expect(page.turns.at(-1)?.id).toBe(current.id)
    expect(page.latestUserTurnId).toBeNull()
  }
})
