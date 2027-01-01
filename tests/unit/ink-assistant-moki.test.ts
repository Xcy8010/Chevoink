import { expect, it } from 'vitest'
import { publicModelAnswer } from '../../api/lib/ink-assistant/conversation-copy.js'
import { conflictsWithName } from '../../api/lib/ink-assistant/reply-claims.js'
import { addressedText } from '../../shared/ink-work-intent.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { fixture, receipt } from './ink-assistant.fixture.js'

it.each(['小墨，', 'Moki, ', 'moki！', 'MoKi: ', 'MOKI：', 'mOkI？', 'Nova、'])('recognizes %s before an identity question', prefix => {
  const question = prefix + '你叫什么名字？'
  expect(addressedText(question, 'Nova')).toBe('你叫什么名字？')
  expect(publicModelAnswer(question, '我叫星野。', 'Nova')).toContain('私人助理「Nova」')
})

it('only strips a complete opening address from the analysis copy', () => {
  for (const text of ['Mokita，写得好', 'Moki.txt', '“Moki，回来！”', '把 moki 换成 MoKi']) {
    expect(addressedText(text, 'Nova')).toBe(text)
  }
  expect(addressedText('别，重写', '别')).toBe('别，重写')
  expect(addressedText('如果，发给他', '如果')).toBe('如果，发给他')
  expect(addressedText('Moki Lee, 你好', 'Moki Lee')).toBe('你好')
  expect(addressedText('Moki帮我保留“MoKi，晚安”', 'Nova')).toBe('帮我保留“MoKi，晚安”')
  expect(addressedText('小墨帮我把 Moki 写进故事', 'Nova')).toBe('帮我把 Moki 写进故事')
  expect(addressedText('MoKi，先不要执行', 'Nova')).toBe('先不要执行')
  expect(conflictsWithName('也可以叫我 MoKi。', 'Nova')).toBe(false)
  expect(conflictsWithName('我现在叫 Moki。', 'Nova')).toBe(true)
})

it.each(['Moki', 'moki？', 'MoKi！', '小墨，', 'Moki, 你在吗？'])('keeps %s as ordinary chat after a rename and a look change', async text => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'profile', name: 'Nova', look: 'fish', version: 1 })
  await f.act({ kind: 'remember', label: '称呼', value: '阿夏', scope: { kind: 'personal' }, version: 2 })
  const before = f.store.read().account
  f.post.mockResolvedValueOnce(receipt('我在，阿夏。'))
  expect((await f.say(text)).text).toBe('我在，阿夏。')
  const { messages } = f.model.prepare.mock.calls.at(-1)![0]
  expect(messages[0].content).toContain('小墨和 Moki')
  expect(messages[1].content).toContain('Nova')
  expect(messages.at(-1)).toMatchObject({ role: 'user', content: text })
  expect(f.store.read().account).toMatchObject({ profile: { name: 'Nova', look: 'fish' }, notes: before.notes })
  expect(f.review).not.toHaveBeenCalled()
})

it.each(['小墨！', 'Moki', 'moki?', 'MoKi！', 'Moki，今天聊聊天吧', 'Moki，请复述“换成小墨的形象”'])('does not bind %s as a profile change even on a mistaken tool call', async source => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'profile', name: 'Nova', look: 'fish', version: 1 })
  queueTools(f, [[nativeCall('assistant_look_update', { look: 'ink', source }),
    nativeCall('assistant_profile_update', { name: source.startsWith('小墨') ? '小墨' : source.slice(0, 4), source })]], '我在。')
  await f.say(source)
  expect(f.store.read().account.profile).toEqual({ name: 'Nova', look: 'fish' })
})

it.each(['Moki', 'mOkI', '小墨', '墨滴', '默认形象', '初始形象'])('still accepts a separate explicit choice of the %s appearance', async label => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'profile', name: 'Nova', look: 'fish', version: 1 })
  const source = 'MoKi，形象换成“' + label + '”'
  queueTools(f, [[nativeCall('assistant_look_update', { look: 'ink', source })]], '已经换好了。')
  await f.say(source)
  expect(f.store.read().account.profile).toEqual({ name: 'Nova', look: 'ink' })
})
