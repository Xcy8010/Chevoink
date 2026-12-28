import { it, expect } from 'vitest'
import { address, fixture, target } from './ink-assistant.fixture.js'

it('follows one live Studio run across restarts and reports once, without starting work or calling a model', async () => {
  const f = fixture()
  await f.adopt()
  const action = { kind: 'chat', text: '写完提醒我。', zone: 'Asia/Shanghai', ...address } as const
  const reply = await f.act(action)
  expect(reply.component).toMatchObject({ kind: 'watch' })
  expect((await f.act(action)).component).toEqual(reply.component)
  expect(f.store.read().account.agreements).toHaveLength(1)
  const service = f.boot()
  expect(await service.due()).toEqual([])
  f.state.now += 30001
  expect(await service.due()).toEqual([])
  f.state.status = 'done'
  f.state.now += 31000
  expect(await service.due()).toEqual([])
  f.state.now += 30000
  const fired = await service.due()
  expect(fired).toHaveLength(1)
  const id = fired[0].turnId
  expect(f.store.read().entries.get(id)?.turn.reply.component).toEqual({ kind: 'session', ...address })
  expect(await service.notification('a', id, false, false)).toEqual({ kind: 'result', turnId: id })
  expect(await service.notification('a', id, false, true)).toBeNull()
  expect(await service.due()).toEqual([])
  expect(f.store.read().account.agreements).toHaveLength(0)
  f.state.allowed = false
  expect(await service.notification('a', id, false, false)).toBeNull()
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.post).not.toHaveBeenCalled()
})

it.each([null, { target, runId: 'live', state: 'stopped' }, { target, runId: 'replacement', state: 'done' }] as const)(
  'never reports a closed, inaccessible or different run as completed', async next => {
    const f = fixture()
    await f.adopt()
    await f.say('「灯塔下的信」完成后告诉我')
    expect(f.store.read().account.agreements).toHaveLength(1)
    f.state.now += 30001
    f.studio.taskState.mockResolvedValueOnce(next)
    expect(await f.service.due()).toEqual([])
    expect(f.store.read().account.agreements).toHaveLength(0)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.post).not.toHaveBeenCalled()
  },
)

it('announces each input checkpoint once and revalidates before delivery, even after a restart', async () => {
  const f = fixture()
  await f.adopt()
  await f.say('「灯塔下的信」完成后告诉我')
  const state = { target, runId: 'live', state: 'live' as const }
  f.studio.taskState.mockResolvedValue({ ...state, waiting: { kind: 'question', key: 'one' } })
  f.state.now += 30001
  const service = f.boot()
  const [question] = await service.due()
  const notify = (id: string) => service.notification('a', id, false, false)
  expect(await notify(question.turnId)).toEqual({ kind: 'attention', turnId: question.turnId })
  const first = f.store.read().entries.get(question.turnId)!
  expect(first.turn.reply.component).toEqual({ kind: 'session', ...address })
  expect(first.turn.reply.text).toContain('回答')
  expect(first.turn.reply.text).not.toContain('完成')
  f.state.now += 60001
  expect(await f.boot().due()).toEqual([])
  f.studio.taskState.mockResolvedValue({ ...state, waiting: { kind: 'approval', key: 'two' } })
  expect(await notify(question.turnId)).toBeNull()
  f.state.now += 120001
  const [approval] = await service.due()
  expect(f.store.read().entries.get(approval.turnId)?.turn.reply.text).toContain('确认')
  expect(await notify(approval.turnId)).toMatchObject({ kind: 'attention' })
  f.studio.taskState.mockResolvedValue({ ...state, state: 'done' })
  expect(await notify(approval.turnId)).toBeNull()
  f.state.now += 180001
  const [completion] = await service.due()
  expect(await notify(completion.turnId)).toMatchObject({ kind: 'result' })
  expect(f.store.read().account.agreements).toHaveLength(0)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.post).not.toHaveBeenCalled()
})

it('surfaces a pending question at subscription time without sending a second alert', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.taskState.mockResolvedValue({ target, runId: 'live', state: 'live', waiting: { kind: 'question', key: 'one' } })
  const answer = await f.say('「灯塔下的信」完成后告诉我')
  expect(answer.component).toEqual({ kind: 'session', ...address })
  expect(answer.text).toContain('回答')
  f.state.now += 30001
  expect(await f.service.due()).toEqual([])
  expect(f.store.read().account.agreements).toHaveLength(1)
})

it('respects disabled task metadata on subscription, listing, replay and push', async () => {
  const f = fixture()
  await f.adopt()
  await f.say('「灯塔下的信」完成后告诉我')
  f.studio.taskState.mockResolvedValue({ target, runId: 'live', state: 'live', waiting: { kind: 'question', key: 'one' } })
  f.state.now += 30001
  const [question] = await f.service.due()
  f.studio.accountAllowed.mockImplementation(async (_owner, tools) => !tools.includes('task_context_list'))
  expect(await f.service.notification('a', question.turnId, false, false)).toBeNull()
  expect((await f.view()).agreements).toHaveLength(0)
  expect((await f.view()).turns.map(t => t.reply.text).join('')).not.toContain(target.title)
  f.studio.lookup.mockClear()
  const reply = await f.say('「灯塔下的信」完成后告诉我')
  expect(reply.links).toEqual([{ kind: 'settings', page: 'permissions' }])
  expect(f.studio.lookup).not.toHaveBeenCalled()
  expect(f.post).not.toHaveBeenCalled()
})

it('pins a supplement to its Studio run even when there is no original Ink dispatch', async () => {
  const f = fixture()
  await f.adopt()
  f.state.status = 'running'
  await f.act({ kind: 'chat', text: '现在补一句：陈伯已经退休了。', ...address })
  await f.say('写完提醒我')
  expect(f.studio.taskState).toHaveBeenCalledWith('a', target.novelId, target.sessionId, 'live')
  expect(f.store.read().account.agreements).toHaveLength(1)
  f.state.status = 'done'
  f.state.now += 31000
  expect(await f.service.due()).toHaveLength(1)
})

it('does not create an extra follow for a delegated run after intervening chat', async () => {
  const f = fixture()
  await f.adopt()
  f.state.status = 'running'
  await f.act({ kind: 'delegate', text: '改一下第四章', ...address })
  const queueId = f.studio.send.mock.calls[0][1].queueId
  await f.say('别的事情明天再说')
  f.studio.taskState.mockResolvedValue({ state: 'live', runId: 'only', queueId, target })
  await f.act({ kind: 'chat', text: '写完提醒我', ...address })
  expect(f.store.read().account.agreements).toHaveLength(0)
  expect(f.studio.send).toHaveBeenCalledOnce()
})

it('removes an archived session from appointment listings and quotes of an older listing', async () => {
  const f = fixture()
  await f.adopt()
  await f.say('「灯塔下的信」完成后告诉我')
  expect((await f.say('提醒事项', 'book')).text).toContain('灯塔下的信')
  f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map(), chapters: new Map() })
  expect((await f.say('提醒事项', 'book')).text).not.toContain('灯塔下的信')
  const replies = (await f.view()).turns.map(t => t.reply.text)
  expect(JSON.stringify(replies)).not.toContain('灯塔下的信')
})

it('clarifies ambiguity, supports cancellation and rechecks session membership', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.taskState.mockResolvedValueOnce('ambiguous')
  expect((await f.say('任务结束时提醒我')).text).toMatch(/哪个会话/)
  expect(f.store.read().account.agreements).toHaveLength(0)
  await f.say('「灯塔下的信」完成后告诉我')
  const [watch] = f.store.read().account.agreements
  f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map(), chapters: new Map() })
  expect((await f.view()).agreements).toHaveLength(0)
  await f.act({ kind: 'cancel', agreementId: watch.id, version: f.store.read().account.version })
  f.state.status = 'done'
  f.state.now += 30001
  expect(await f.service.due()).toEqual([])
  expect(f.store.read().account.agreements).toHaveLength(0)
  expect(f.post).not.toHaveBeenCalled()
})
