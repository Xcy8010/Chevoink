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
  for (const [i, look] of (['qivi', 'fish', 'whale', 'dragonGirl', 'dragonBoy', 'catGirl', 'catBoy', 'ink'] as const).entries()) {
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

it('provides only a current visual fact without changing the partner identity, system prompt or conversation', () => {
  const input = '帮我讨论下一章'
  const ink = conversationContext({ name: 'Nova', look: 'ink' }, input, [], [])
  const qivi = conversationContext({ name: 'Nova', look: 'qivi' }, input, [], [])
  expect(qivi[0]).toEqual(ink[0])
  expect(qivi.slice(2)).toEqual(ink.slice(2))
  const fish = conversationContext({ name: 'Nova', look: 'fish' }, input, [], [])
  const whale = conversationContext({ name: 'Nova', look: 'whale' }, input, [], [])
  expect(whale[0]).toEqual(ink[0])
  expect(whale.slice(2)).toEqual(ink.slice(2))
  expect(ink[0]).toEqual(fish[0])
  expect(ink.slice(2)).toEqual(fish.slice(2))
  const inkFacts = JSON.parse(ink[1].content.slice('参考资料\n'.length))
  const fishFacts = JSON.parse(fish[1].content.slice('参考资料\n'.length))
  expect(inkFacts).toMatchObject({ 助理昵称: 'Nova', 助理形象: '小墨 · Moki' })
  expect(JSON.parse(qivi[1].content.slice('参考资料\n'.length))).toEqual({ ...inkFacts, 助理形象: '小启 · Qivi' })
  expect(fishFacts).toEqual({ ...inkFacts, 助理形象: '大肥鱼·鱼酱' })
  expect(JSON.parse(whale[1].content.slice('参考资料\n'.length))).toEqual({ ...inkFacts, 助理形象: '大肥鱼·鱼仔' })
  expect(inkFacts).not.toHaveProperty('形象')
})

it.each([
  ['ink', '小墨 · Moki'],
  ['qivi', '小启 · Qivi'],
  ['fish', '大肥鱼·鱼酱'],
  ['whale', '大肥鱼·鱼仔'],
  ['dragonGirl', '防御龙·龙酱'],
  ['dragonBoy', '防御龙·龙仔'],
  ['catGirl', '哈吉米·米酱'],
  ['catBoy', '哈吉米·米仔'],
] as const)('keeps truthful visual facts across ordinary and explicit appearance reads (%s)', async (look, label) => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'profile', name: 'Nova', look, version: 1 })
  queueTools(f, [[nativeCall('account_books_count')]], '好的。')
  await f.say('查一下作品数量')
  for (const [draft] of f.model.prepare.mock.calls) {
    const facts = draft.messages[1]?.content
    if (facts?.startsWith('参考资料\n')) {
      const data = JSON.parse(facts.slice('参考资料\n'.length))
      expect(data).toMatchObject({ 助理昵称: 'Nova', 助理形象: label })
      expect(data).not.toHaveProperty('形象')
    }
  }
  queueTools(f, [[nativeCall('ink_tools', { names: ['assistant_profile_get'] })], [nativeCall('assistant_profile_get')]], '我的外观设置已经查询。')
  await f.say('你现在是什么形象？')
  const results = f.model.prepare.mock.calls.at(-1)?.[0].messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
  expect(results).toContainEqual(expect.objectContaining({ status: 'ok', data: expect.objectContaining({ name: 'Nova', look, lookLabel: label }) }))
})
