import { conversationContext } from '../../api/lib/ink-assistant/model.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { expect, it } from 'vitest'
import { address, command, fixture, receipt } from './ink-assistant.fixture.js'
import { contextRevision } from '../../api/lib/ink-assistant/archive.js'

it('changes only the existing partner skin, preserving name, history, memory, context, task and quota', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'profile', name: 'Nova', look: 'ink', version: 1 })
  await f.act({ kind: 'remember', label: '写作偏好', value: '第一人称', scope: { kind: 'work', novelId: 'book' }, version: 2 })
  f.post.mockResolvedValueOnce(receipt('记得这段话。'))
  await f.say('继续讨论', 'book')
  const task = command({ kind: 'delegate', ...address, text: '核对章节' })
  await f.service.execute('a', task)
  const before = f.store.read()
  const version = before.account.version
  const oldTask = before.entries.get(task.id)
  expect(oldTask).toBeDefined()
  for (const [i, look] of (['fish', 'ink'] as const).entries()) {
    await f.act({ kind: 'profile', name: 'Nova', look, version: version + i })
    const current = f.store.read()
    expect(current.account.profile).toEqual({ name: 'Nova', look })
    expect(current.account.epoch).toBe(before.account.epoch)
    expect(contextRevision(current.account)).toBe(contextRevision(before.account))
    expect(current.account.notes).toEqual(before.account.notes)
    expect(current.account.agreements).toEqual(before.account.agreements)
    expect(current.account.budget).toEqual(before.account.budget)
    expect(current.charges).toEqual(before.charges)
    expect(current.entries.get(task.id)).toEqual(oldTask)
    for (const [id, row] of before.entries) expect(current.entries.get(id)).toEqual(row)
  }
})

it('does not expose the selected skin to ordinary conversation or change the partner prompt', () => {
  const input = '帮我讨论下一章'
  const ink = conversationContext({ name: 'Nova', look: 'ink' }, input, [], [])
  const fish = conversationContext({ name: 'Nova', look: 'fish' }, input, [], [])
  expect(ink).toEqual(fish)
  expect(JSON.parse(ink[1].content.slice('参考资料\n'.length))).not.toHaveProperty('形象')
})

it.each(['ink','fish'] as const)('keeps ordinary tool context free of skin, allowing explicit appearance reads (%s)', async look => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'profile', name: 'Nova', look, version: 1 })
  queueTools(f, [[nativeCall('account_books_count')]], '好的。')
  await f.say('查一下作品数量')
  for (const [draft] of f.model.prepare.mock.calls) {
    const facts = draft.messages[1]?.content
    if (facts?.startsWith('参考资料\n')) expect(JSON.parse(facts.slice('参考资料\n'.length))).not.toHaveProperty('形象')
  }
  queueTools(f, [[nativeCall('assistant_profile_get')]], '我的外观设置已经查询。')
  await f.say('你现在是什么形象？')
  const result = f.model.prepare.mock.calls.at(-1)?.[0].messages.find(m => m.role === 'tool')
  expect(result && JSON.parse(result.content).data).toMatchObject({ name: 'Nova', look })
})
