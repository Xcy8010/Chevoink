import { expect, it } from 'vitest'
import { inkLookCatalog, inkLookDescription, inkLookIds, inkLookLabel, inkLookNames } from '../../shared/ink-profile-look.js'
import { command, fixture } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

it('reads every distinct appearance and identifies the active one without changing it', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'profile', name: 'Nova', look: 'dragonBoy', version: 1 })
  const text = '现在是防御龙·龙仔。小启 · Qivi 是信使，哈吉米·米仔有猫耳。'
  queueTools(f, [[nativeCall('assistant_profile_get')]], text)
  expect((await f.say('列出全部形象，介绍现在的形象并比较小启和米仔')).text).toBe(text)
  const tool = f.model.prepare.mock.calls.at(-1)![0].messages.find(m => m.role === 'tool')!
  const { data } = JSON.parse(tool.content)
  expect(data).toMatchObject({ name: 'Nova', look: 'dragonBoy', lookLabel: '防御龙·龙仔',
    lookDescription: inkLookDescription('dragonBoy'), lookCatalog: inkLookCatalog })
  const rows = data.lookCatalog.split('\n')
  expect(rows).toHaveLength(8)
  inkLookIds.forEach((look, i) => {
    expect(rows[i].split(' / ')).toEqual(expect.arrayContaining([look, ...inkLookNames(look), inkLookDescription(look)]))
  })
  expect(f.store.read().account.profile).toEqual({ name: 'Nova', look: 'dragonBoy' })
})

it.each([
  ['根据你自己的性格或者设定选一个角色', '并替换'],
  ['按你自己的性格或设定选一个适合你的角色', '并换上'],
  ['你自己挑一个', '，直接穿上'],
  ['你来决定', '，帮我切换到合适的形象'],
  ['Pick one that suits you', ' and put it on'],
  ['按你的喜好找一个合适的形象', '，现在换上'],
])('applies the delegated choice once and keeps its reason and identity for %s%s', async (choice, apply) => {
  const delegation = { choice, apply: apply.trim() }
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'profile', name: 'Nova', look: 'fish', version: 1 })
  await f.act({ kind: 'remember', label: '称呼', value: '阿夏', scope: { kind: 'personal' }, version: 2 })
  const before = f.store.read().account
  const source = 'Moki，' + choice + apply + '，跟我说说为什么。'
  const answer = '我换上了小启 · Qivi。它的星光信封让我想到陪你收集故事里的线索。'
  queueTools(f, [[nativeCall('assistant_profile_get')], [nativeCall('assistant_look_update', { look: 'qivi', source, delegation })]], answer)
  const req = command({ kind: 'chat', text: source })
  const result = await f.service.execute('a', req)
  expect(result.text).toBe(answer)
  expect(f.review).not.toHaveBeenCalled()
  const state = f.store.read()
  expect(state.account).toMatchObject({ profile: { name: 'Nova', look: 'qivi' }, notes: before.notes, version: before.version + 1 })
  expect(state.entries.get(req.id)?.tools?.steps.at(-1)).toMatchObject({ state: 'ok', commit: 'ok', profileFields: ['look'] })
  expect(await f.boot().execute('a', req)).toEqual(result)
  expect(f.store.read().account.version).toBe(before.version + 1)
})

it.each([
  ['米仔', 'catBoy'], ['女版防御龙', 'dragonGirl'], ['防御龙男版', 'dragonBoy'], ['男版大肥鱼', 'whale'],
  ['大肥鱼男版', 'whale'], ['大肥鱼', 'fish'], ['小鱼', 'fish'], ['女版大肥鱼', 'fish'],
] as const)('binds a direct request for %s to %s', async (label, look) => {
  const f = fixture()
  await f.adopt()
  const source = '换成' + label
  const answer = '我换上了' + inkLookLabel(look) + '。'
  queueTools(f, [[nativeCall('assistant_look_update', { look, source })]], answer)
  expect((await f.say(source)).text).toBe(answer)
  expect(f.store.read().account.profile).toEqual({ name: '小墨', look })
  expect(f.review).not.toHaveBeenCalled()
})

it.each([
  ['只推荐别换', 'fish', undefined],
  ['只推荐别换', 'fish', '只推荐别换'],
  ['选一个角色但别替换', 'fish', '选一个角色但别替换'],
  ['只推荐女版防御龙，别换', 'dragonGirl', undefined],
  ['你觉得自己更适合什么形象？', 'qivi', undefined],
  ['你推荐哪个？', 'qivi', '你推荐哪个？'],
  ['根据你的性格，选一个适合你的形象，说说理由', 'qivi', '根据你的性格，选一个适合你的形象，说说理由'],
  ['你现在有哪些伙伴角色？', 'qivi', '你现在有哪些伙伴角色？'],
  ['米仔好看吗？', 'catBoy', undefined],
  ['米仔好看吗', 'catBoy', undefined],
  ['你会选一个换上吗？', 'qivi', '选一个换上'],
  ['换成防御龙', 'dragonBoy', undefined],
  ['换成哈吉米', 'catGirl', undefined],
  ['换成男版大肥鱼', 'fish', undefined],
  ['换成男版大肥鱼', 'fish', '换成男版大肥鱼'],
  ['换成大肥鱼男版', 'fish', undefined],
  ['换成女版防御龙', 'dragonBoy', undefined],
  ['换成米仔', 'catGirl', undefined],
  ['请介绍形象', 'fish', '自己选一个并换上'],
  ['帮我翻译“自己选一个并换上”', 'fish', '自己选一个并换上'],
  ['介绍 QiviMusic', 'qivi', undefined],
] as const)('rejects an unbound change or misleading success for %s', async (source, look, delegation) => {
  const f = fixture()
  await f.adopt()
  const answer = '我已经换上了' + inkLookLabel(look) + '。'
  queueTools(f, [[nativeCall('assistant_look_update', { source, look, delegation })]], answer)
  const result = await f.say(source)
  expect(result.text).not.toContain('已经换上')
  expect(f.store.read().account.profile).toEqual({ name: '小墨', look: 'ink' })
})

it('rejects a look change receipt when the model only read the catalog', async () => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[nativeCall('assistant_profile_get')]], '我已经换上了小启 · Qivi。')
  expect((await f.say('介绍一下小启')).text).not.toContain('换上')
  expect(f.store.read().account.profile?.look).toBe('ink')
})

it.each([
  ['只推荐别换', { choice: '只推荐', apply: '别换' }],
  ['你会选一个换上吗？', { choice: '选一个', apply: '换上' }],
  ['按你的喜好找个合适的形象', { choice: '按你的喜好', apply: '换上' }],
  ['选一个换上', { choice: '选一个换上', apply: '换上' }],
  ['翻译“选一个换上”', { choice: '选一个', apply: '换上' }],
] as const)('does not accept withheld, quoted or unbound delegation evidence for %s', async (source, delegation) => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[nativeCall('assistant_profile_get')], [nativeCall('assistant_look_update', { source, look: 'qivi', delegation })]], '我已经换上了小启。')
  expect((await f.say(source)).text).not.toContain('已经换上')
  expect(f.store.read().account.profile?.look).toBe('ink')
})
