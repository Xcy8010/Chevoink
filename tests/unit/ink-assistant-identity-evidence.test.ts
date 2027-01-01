import { expect, it } from 'vitest'
import { publicModelAnswer } from '../../api/lib/ink-assistant/conversation-copy.js'
import { command, fixture, receipt, target } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

it.each(['plain', 'read', 'unsupported', 'other'] as const)('checks a self-description independently of writes (%s)', async mode => {
  const f = fixture()
  await f.adopt()
  const rounds = mode === 'plain' ? [] : [[nativeCall(mode === 'read' ? 'assistant_profile_get' :
    mode === 'unsupported' ? 'unavailable' : 'account_books_count')]]
  queueTools(f, rounds, '我的名字是Nova，我在启创墨域帮你看稿。\n\n要一起看开头吗？')
  const result = await f.say('你现在叫什么，平时能做什么？')
  expect(result.text).not.toContain('Nova')
  const page = await f.view()
  expect(page.turns[0].reply.component).toMatchObject({ kind: 'greeting', name: '小墨' })
  expect(page.turns.map(row => row.reply.text).join('')).not.toContain('Nova')
  expect(f.store.read().account.profile?.name).toBe('小墨')
  expect(f.post).toHaveBeenCalledTimes(rounds.length + 1)
})

it('uses the persisted identity after a real fixture write, including the next provider context and restart', async () => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: '星野' })
  queueTools(f, [[nativeCall('assistant_profile_update', { name: '星野' })]], '我的名字是小墨，我在启创墨域帮你看稿。')
  const input = command({ kind: 'chat', text: '从今天起你就叫星野。' })
  const result = await f.service.execute('a', input)
  expect(result.text).toContain('星野')
  expect(result.text).not.toContain('我的名字是小墨')
  expect(f.store.read().entries.get(input.id)?.tools?.steps[0]).toMatchObject({ commit: 'ok', profileFields: ['name'] })
  expect((await f.boot().view('a')).profile?.name).toBe('星野')
  expect(await f.boot().execute('a', input)).toEqual(result)
  const answer = '我的名字是星野，你也可以叫我小墨。'
  f.post.mockResolvedValueOnce(receipt(answer))
  expect((await f.say('你叫什么名字？')).text).toBe(answer)
  expect(f.model.prepare.mock.calls.at(-1)![0].messages[1].content).toContain('星野')
  expect(f.post).toHaveBeenCalledTimes(3)
})

it('checks only a known identity and never inserts an answer after an empty receipt', () => {
  for (const statement of ['我的名字是阿梨，我在启创墨域帮你看稿。', '我是 Nova，来自启创墨域。']) {
    expect(publicModelAnswer('你是谁？', statement)).toBe(statement)
    expect(publicModelAnswer('你是谁？', statement, '星野')).not.toMatch(/Nova|阿梨/u)
  }
  expect(publicModelAnswer('你是谁？', '', '星野')).toBe('')
})

it.each(['none', 'profile', 'unrelated'] as const)('checks the name offered by the assistant even without an identity write (%s)', async mode => {
  const f = fixture()
  await f.adopt()
  const rounds = mode === 'none' ? [] : [[nativeCall(mode === 'profile' ? 'assistant_profile_get' : 'account_books_count')]]
  queueTools(f, rounds, '你可以叫我火苗。')
  const input = command({ kind: 'chat', text: '现在你叫什么名字？' })
  const response = await f.service.execute('a', input)
  expect(response.text).toContain('小墨')
  expect(response.text).not.toMatch(/火苗|改好|已改|成功/u)
  expect(await f.boot().execute('a', input)).toEqual(response)
  expect(f.store.read().account).toMatchObject({ profile: { name: '小墨' }, version: 1 })
  expect(f.post).toHaveBeenCalledTimes(rounds.length + 1)
  expect(f.review).not.toHaveBeenCalled()
})

it.each(['您也可以直接称呼我为「长风」。', '以后就叫我 Nova 就好。', '我不知道自己的名字。'])(
  'uses the current account name when a generated self-description conflicts (%s)', async answer => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'profile', name: '星野', look: 'ink', version: 1 })
    f.post.mockResolvedValueOnce(receipt(answer))
    const reply = await f.say('我想再认识一下你。')
    expect(reply.text).toContain('星野')
    expect(reply.text).not.toMatch(/长风|Nova|不知道/u)
    expect(f.store.read().account.version).toBe(2)
    expect(f.post).toHaveBeenCalledOnce()
  })

it.each(['你可以叫我帮忙。', '你可以叫我帮你看稿。', '叫我一声就好。', '你可以直接叫我小墨。', '你可以叫我星野呀。', '你可以叫我星野就好～',
  '如果换个称呼，你可以叫我小雨。', '她说：“你可以叫我小雨。”', '以前你叫我小雨。', '我可以叫你小雨吗？'])(
  'keeps an alias, a request for help or a hypothetical invitation intact (%s)', async answer => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'profile', name: '星野', look: 'ink', version: 1 })
    f.post.mockResolvedValueOnce(receipt(answer))
    expect((await f.say('我们随便聊聊吧。')).text).toBe(answer)
  })

it.each(['如果我叫星野，会好听吗？', '我的名字是星野吗？', '她说：“我的名字是星野。”', '我是你的助手。',
  '我以前叫星野。', '他在小说里叫星野。', '我叫你阿夏，可以吗？'])('keeps non-claims untouched (%s)', async answer => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(answer))
  expect((await f.say('随便聊聊吧。')).text).toBe(answer)
})

it.each(['手机版怎么更换字号？', '手机上帮我把字号调大', '我的手机怎么换主题', '不要改我的手机设置，给我看一眼教程。',
  '请在手机浏览器看教程，顺便说说怎么调整行距。'])('keeps device references on the model path (%s)', async message => {
  const f = fixture()
  await f.adopt()
  await f.say(message)
  expect(f.post).toHaveBeenCalledOnce()
  expect(f.model.prepare.mock.calls[0][0].messages.at(-1)?.content).toContain(message)
})

it.each(['我的绑定手机是什么？', '查下我绑定的手机', '手机字号的教程，另查我的手机尾号', '我的手机号是多少？',
  '显示我的支付记录', '别改手机设置，帮我查身份证号。'])('protects account fields even in a compound request (%s)', async text => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt('账号安全资料请在设置的安全页面查看，我不掌握这些字段。'))
  const reply = await f.say(text)
  expect(reply.text).not.toContain('13800000000')
  expect(f.post).toHaveBeenCalledOnce()
  expect(f.studio.account).not.toHaveBeenCalled()
  await f.say('我们聊点别的。')
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).not.toContain(text)
})

it.each(['教程里的“手机号 １３８ ００００ ００００”', '小说里写的是 138-0000-0000', '不要保存我的手机尾号 9876',
  '手机上看到的邮箱 demo@example.test', '台词“验证码 ９８７６”'])('rejects values before model or history (%s)', async value => {
  const f = fixture()
  await f.adopt()
  expect((await f.say(value)).text).toContain('敏感')
  expect(f.post).not.toHaveBeenCalled()
  await f.say('聊点别的。')
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain(value)
  expect([...f.store.read().entries.values()].some(e => e.turn.message === value)).toBe(false)
})

it('reports direct reviewed tracking separately from approval-only dispatch and chat charges', async () => {
  const f = fixture()
  await f.adopt()
  const name = 'studio_task_manage'
  const args = { action: 'watch', session: target.title }
  directReview(f, { name, args })
  queueTools(f, [[discover(name)], [nativeCall(name, args)]], '完成后我会告诉你。')
  const input = command({ kind: 'chat', text: '「灯塔下的信」完成后告诉我' })
  expect((await f.service.execute('a', input)).component?.kind).toBe('watch')
  const calls = f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool')
  const flags = JSON.parse(calls[0].content).data.loaded[0]
  expect(flags[1]).toEqual({ watch: 'write', pause: 'confirm', resume: 'confirm', supplement: 'confirm' })
  expect(flags[3]).toMatch(/小墨聊天.*确认后可能消耗创作额度/u)
  expect(JSON.parse(calls.at(-1)!.content)).toMatchObject({ status: 'ok',
    data: { tracking: true, created: true, dispatched: false, studioCharge: false } })
  expect(f.store.read().entries.get(input.id)?.tools?.steps.at(-1)).toMatchObject({ name, commit: 'ok' })
  expect(f.store.read().account.agreements).toHaveLength(1)
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.studio.check).not.toHaveBeenCalled()
})
