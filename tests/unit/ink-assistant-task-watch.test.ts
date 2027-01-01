import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { it, expect } from 'vitest'
import { address, command, fixture, target } from './ink-assistant.fixture.js'

function watch(f: ReturnType<typeof fixture>, answer = '请查看任务。') {
  queueTools(f, [[discover('studio_task_manage')], [nativeCall('studio_task_manage', { session: target.title, action: 'watch' })]], answer)
}
async function subscribe(f: ReturnType<typeof fixture>) {
  directReview(f, { name: 'studio_task_manage', args: { action: 'watch', session: '灯塔下的信' } })
  watch(f)
  return f.say('「灯塔下的信」完成后告诉我')
}

it('follows one live Studio run across restarts and reports once, without starting work or calling a model while polling', async () => {
  const f = fixture()
  await f.adopt()
  const action = { kind: 'chat', text: '写完提醒我。', zone: 'Asia/Shanghai', ...address } as const
  directReview(f, { name: 'studio_task_manage', args: { action: 'watch', session: '灯塔下的信' } })
  watch(f)
  const reply = await f.act(action)
  directReview(f, { name: 'studio_task_manage', args: { action: 'watch', session: '灯塔下的信' } })
  watch(f)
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
  expect(f.store.read().entries.get(id)?.turn.reply.status).toBe(true)
  expect(f.store.read().entries.get(id)?.turn.reply.component).toEqual({ kind: 'session', ...address })
  expect(await service.notification('a', id, false, false)).toEqual({ kind: 'result', turnId: id })
  expect(await service.notification('a', id, false, true)).toBeNull()
  expect(await service.due()).toEqual([])
  expect(f.store.read().account.agreements).toHaveLength(0)
  f.state.allowed = false
  expect(await service.notification('a', id, false, false)).toBeNull()
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.post).toHaveBeenCalledTimes(6)
})

it.each([null, { target, runId: 'live', state: 'stopped' }, { target, runId: 'replacement', state: 'done' }] as const)(
  'never reports a closed, inaccessible or different run as completed', async next => {
    const f = fixture()
    await f.adopt()
    await subscribe(f)
    expect(f.store.read().account.agreements).toHaveLength(1)
    f.state.now += 30001
    f.studio.taskState.mockResolvedValueOnce(next)
    expect(await f.service.due()).toEqual([])
    expect(f.store.read().account.agreements).toHaveLength(0)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(3)
  },
)

it('announces each input checkpoint once and revalidates before delivery, even after a restart', async () => {
  const f = fixture()
  await f.adopt()
  await subscribe(f)
  const state = { target, runId: 'live', state: 'live' as const }
  f.studio.taskState.mockResolvedValue({ ...state, waiting: { kind: 'question', key: 'one' } })
  f.state.now += 30001
  const service = f.boot()
  const [question] = await service.due()
  const notify = (id: string) => service.notification('a', id, false, false)
  expect(await notify(question.turnId)).toEqual({ kind: 'attention', turnId: question.turnId })
  const first = f.store.read().entries.get(question.turnId)!
  expect(first.turn.reply.component).toEqual({ kind: 'session', ...address })
  expect(first.turn.reply.status).toBe(true)
  expect(first.turn.reply.text).toContain('回答')
  expect(first.turn.reply.text).not.toContain('完成')
  f.state.now += 60001
  expect(await f.boot().due()).toEqual([])
  f.studio.taskState.mockResolvedValue({ ...state, waiting: { kind: 'approval', key: 'two' } })
  expect(await notify(question.turnId)).toBeNull()
  f.state.now += 120001
  const [approval] = await service.due()
  expect(f.store.read().entries.get(approval.turnId)?.turn.reply.status).toBe(true)
  expect(f.store.read().entries.get(approval.turnId)?.turn.reply.text).toContain('确认')
  expect(await notify(approval.turnId)).toMatchObject({ kind: 'attention' })
  f.studio.taskState.mockResolvedValue({ ...state, state: 'done' })
  expect(await notify(approval.turnId)).toBeNull()
  f.state.now += 180001
  const [completion] = await service.due()
  expect(await notify(completion.turnId)).toMatchObject({ kind: 'result' })
  expect(f.store.read().account.agreements).toHaveLength(0)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.post).toHaveBeenCalledTimes(3)
})

it('surfaces a pending question at subscription time without sending a second alert', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.taskState.mockResolvedValue({ target, runId: 'live', state: 'live', waiting: { kind: 'question', key: 'one' } })
  const answer = await subscribe(f)
  expect(answer.component).toEqual({ kind: 'session', ...address })
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1))).toContain('question')
  f.state.now += 30001
  expect(await f.service.due()).toEqual([])
  expect(f.store.read().account.agreements).toHaveLength(1)
})

it('respects disabled task metadata on subscription, listing, replay and push', async () => {
  const f = fixture()
  await f.adopt()
  await subscribe(f)
  f.studio.taskState.mockResolvedValue({ target, runId: 'live', state: 'live', waiting: { kind: 'question', key: 'one' } })
  f.state.now += 30001
  const [question] = await f.service.due()
  f.studio.accountAllowed.mockImplementation(async (_owner, tools) => !tools.includes('task_context_list'))
  expect(await f.service.notification('a', question.turnId, false, false)).toBeNull()
  expect((await f.view()).agreements).toHaveLength(0)
  expect((await f.view()).turns.map(t => t.reply.text).join('')).not.toContain(target.title)
  f.studio.lookup.mockClear()
  const reply = await subscribe(f)
  expect(reply.component).toBeUndefined()
  expect(f.studio.lookup).not.toHaveBeenCalled()
  expect(f.post).toHaveBeenCalledTimes(6)
})

it('pins a supplement to its Studio run even when there is no original Ink dispatch', async () => {
  const f = fixture()
  await f.adopt()
  f.state.status = 'running'
  queueTools(f, [[discover('studio_task_manage')], [nativeCall('studio_task_manage', { action: 'supplement', current: true })]], '请确认。')
  const input = command({ kind: 'chat', text: '现在补一句：陈伯已经退休了。', ...address })
  await f.service.execute('a', input)
  await f.act({ kind: 'actionConfirm', offerId: input.id })
  directReview(f, { name: 'studio_task_manage', args: { action: 'watch', session: '灯塔下的信' } })
  watch(f)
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
  directReview(f, { name: 'studio_task_manage', args: { action: 'watch', session: '灯塔下的信' } })
  watch(f)
  await f.act({ kind: 'chat', text: '写完提醒我', ...address })
  expect(f.store.read().account.agreements).toHaveLength(0)
  expect(f.studio.send).toHaveBeenCalledOnce()
})

it('removes an archived session from appointment listings and quotes of an older listing', async () => {
  const f = fixture()
  await f.adopt()
  await subscribe(f)
  const list = () => queueTools(f, [[discover('assistant_agreements')], [nativeCall('assistant_agreements')]], '请查看。')
  list()
  await f.say('提醒事项', 'book')
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1))).toContain('灯塔下的信')
  f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map(), chapters: new Map() })
  f.studio.target.mockResolvedValue(null)
  list()
  await f.say('提醒事项', 'book')
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)).not.toContain('灯塔下的信')
  const replies = (await f.view()).turns.map(t => t.reply.text)
  expect(JSON.stringify(replies)).not.toContain('灯塔下的信')
})

it('clarifies ambiguity, supports cancellation and rechecks session membership', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.taskState.mockResolvedValueOnce('ambiguous')
  directReview(f, { name: 'studio_task_manage', args: { action: 'watch', session: '灯塔下的信' } })
  watch(f)
  await f.say('任务结束时提醒我')
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1))).toContain('多个任务')
  expect(f.store.read().account.agreements).toHaveLength(0)
  await subscribe(f)
  const [agreement] = f.store.read().account.agreements
  f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map(), chapters: new Map() })
  expect((await f.view()).agreements).toHaveLength(0)
  await f.act({ kind: 'cancel', agreementId: agreement.id, version: f.store.read().account.version })
  f.state.status = 'done'
  f.state.now += 30001
  expect(await f.service.due()).toEqual([])
  expect(f.store.read().account.agreements).toHaveLength(0)
  expect(f.post).toHaveBeenCalledTimes(6)
})
