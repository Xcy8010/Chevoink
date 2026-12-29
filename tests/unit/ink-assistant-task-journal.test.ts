import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { command, fixture, origin } from './ink-assistant.fixture.js'

it('prioritizes unfinished work over 1000 newer messages, isolates owners, versions and delayed receipts', async () => {
  const f = fixture()
  await f.adopt()
  const row = (phase: RecordEntry['phase'], work?: RecordEntry['work']): RecordEntry => ({
    phase, work, version: 1, epoch: 0, fingerprint: 'local', turn: { id: randomUUID(),
      at: new Date(origin).toISOString(), message: '不能转述的原始请求', reply: { text: '' } },
  })
  const active = row('pending', 'organizing')
  const late = row('unknown', 'checking')
  await f.store.locked('b', tx => tx.save(row('pending', 'reading')))
  await f.store.locked('a', async tx => {
    await tx.save(active)
    await tx.save(late)
    await tx.save({ ...row('pending', 'writing'), hidden: true })
    await tx.save({ ...row('pending', 'comparing'), epoch: 1 })
    for (let n = 0; n < 1000; n++) await tx.save(row('done'))
    expect((await tx.taskRows(origin)).map(e => e.turn.id)).toEqual([active.turn.id, late.turn.id])
  })
  const proposal = command({ kind: 'chat', text: '画一幅江景图' })
  queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'new', shape: 'wide' })]])
  await f.service.execute('a', proposal)
  const query = async () => {
    queueTools(f, [[discover('assistant_tasks')], [nativeCall('assistant_tasks')]])
    await f.say('我刚才交办的事情怎么样了？')
    return f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
  }
  const pending = await query()
  expect(pending).toContain('等待确认')
  expect(pending).toContain('organizing')
  expect(pending).toContain('unknown')
  expect(pending).not.toMatch(/writing|comparing|reading|不能转述|江景图/u)
  await f.store.locked('a', async tx => {
    tx.account.assistantMemoryDisabled = true
    tx.account.version++
    await tx.save({ ...late, phase: 'done', answeredBy: randomUUID() })
  })
  const after = await query()
  expect(after).toContain('organizing')
  expect(after).not.toMatch(/等待确认|unknown|不能转述|江景图/u)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.pictures.draw).not.toHaveBeenCalled()
})

it('finds an older authorized running task in another work then checks its actual current session state, without restarting it', async () => {
  const f = fixture()
  await f.adopt()
  const other = { novelId: 'book-b', sessionId: 'thread-b', novelTitle: '夜航', title: '续章' }
  const inaccessible = { novelId: 'book-c', sessionId: 'thread-c', novelTitle: '不可访问的作品', title: '私有任务' }
  f.studio.readable.mockImplementation(async owner => ({
    books: new Set(owner === 'a' ? ['book', other.novelId] : []),
    sessions: new Map(owner === 'a' ? [['thread', 'book'], [other.sessionId, other.novelId]] : []),
    chapters: new Map(),
  }))
  f.studio.booksNamed.mockImplementation(async (owner, title) => owner === 'a' && title === other.novelTitle ? [other.novelId] : [])
  f.studio.lookup.mockImplementation(async (owner, session, book) =>
    owner === 'a' && session === other.title && book === other.novelId ? [other] : [])
  f.studio.taskState.mockResolvedValue({ target: other, runId: 'live-b', state: 'done' })
  const row = (target: typeof other): RecordEntry => ({
    phase: 'done', version: 1, epoch: 0, scope: target.novelId, fingerprint: 'local',
    turn: { id: randomUUID(), at: new Date(origin - 60_000).toISOString(), message: '原始请求', reply: {
      text: '', component: { kind: 'task', target, by: '小墨', status: 'running' },
    } },
  })
  await f.store.locked('a', async tx => {
    await tx.save(row(other))
    await tx.save(row(inaccessible))
    for (let n = 0; n < 45; n++) await tx.save({
      phase: 'done', epoch: 0, version: 1, fingerprint: 'newer', context: true,
      turn: { id: randomUUID(), at: new Date(origin - n).toISOString(), message: '后续闲聊' + n, reply: { text: '好。' } },
    })
  })
  await f.store.locked('b', tx => tx.save(row({ ...other, novelTitle: '另一个账号的作品' })))
  queueTools(f, [[discover('assistant_tasks', 'studio_task_status')], [nativeCall('assistant_tasks')],
    [nativeCall('studio_task_status', { book: other.novelTitle, session: other.title })]], '任务已经有结果了。')
  await f.act({ kind: 'chat', text: '帮我看看所有任务，再核对夜航中的续章任务现在怎么样了。',
    novelId: 'book', sessionId: 'thread', situation: { page: 'studio', entry: 'chat' } })
  const tools = f.model.prepare.mock.calls.at(-1)![0].messages.filter(message => message.role === 'tool')
  const saved = JSON.parse(tools.at(-2)!.content)
  const current = JSON.parse(tools.at(-1)!.content)
  expect(saved.data).toEqual(expect.arrayContaining([expect.objectContaining({ work: '夜航', session: '续章', status: 'running' })]))
  expect(JSON.stringify(saved)).not.toMatch(/不可访问的作品|另一个账号的作品|原始请求/u)
  expect(current.data).toMatchObject({ target: '《夜航》「续章」', state: 'done' })
  expect(f.studio.taskState).toHaveBeenCalledWith('a', other.novelId, other.sessionId, undefined)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.pictures.draw).not.toHaveBeenCalled()
})
