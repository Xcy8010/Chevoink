import { describe, expect, it } from 'vitest'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { minimumChat, ProviderRefusal } from '../../api/lib/ink-assistant/model.js'

const rename = () => nativeCall('assistant_profile_update', { name: 'Nova' })
const address = () => nativeCall('user_address_preference_update', { name: 'Nova' })
const report = (changes: object[]) => ({ ...receipt(''), calls: [nativeCall('report_identity_requests', { changes })] })

describe('independent identity extraction with synthetic provider transcripts', () => {
  it.each(['把我账号昵称改成Nova', '小说里角色改成Nova', '把上次的任务会话改名为Nova', '如果你叫Nova会怎么样？',
    '我没让你改名为Nova', '给你起名Nova？先聊聊看', '改成Nova，等等，先别动', '那个也改为Nova吧'])(
    'does not execute a mismatched proposal against the companion or author for %s', async text => {
      const f = fixture()
      await f.adopt()
      f.identity({})
      queueTools(f, [[rename(), address()], [rename()]], '已将您的名字改为Nova。')
      const result = await f.say(text)
      expect(result.text).not.toContain('已将')
      expect(f.review).toHaveBeenCalledOnce()
      expect(f.store.read().account).toMatchObject({ version: 1, profile: { name: '小墨' }, notes: [] })
      expect(f.store.read().charges).toHaveLength(4)
    })

  it.each(['invalid', 'duplicate', 'quote', 'mismatch', 'expired', 'empty', 'refused', 'version'] as const)(
    'rejects %s evidence and keeps verification out of chat', async mode => {
      const f = fixture()
      await f.adopt()
      const text = '请把你自己改名为Nova。'
      const change = { source: text, value: 'Nova', target: 'assistant_name' }
      const call = rename()
      f.review.mockImplementationOnce(async () => {
        if (mode === 'refused') throw new ProviderRefusal(400)
        if (mode === 'expired') f.state.now += 120001
        if (mode === 'version') await f.act({ kind: 'profile', name: '小墨', look: 'fish', version: 1 })
        if (mode === 'empty') return receipt('私密核对内容')
        if (mode === 'duplicate') return report([change, change])
        if (mode === 'invalid') return { ...receipt(''), calls: [call] }
        if (mode === 'quote') return report([{ ...change, source: '另一句话' }])
        if (mode === 'mismatch') return report([{ ...change, target: 'user_address' }])
        return report([change])
      })
      queueTools(f, [[call]], '我已经把我的名字改成了Nova。')
      const input = command({ kind: 'chat', text })
      await f.service.execute('a', input)
      const before = f.store.read()
      await f.boot().execute('a', input)
      expect(f.review).toHaveBeenCalledOnce()
      expect(f.store.read().charges).toEqual(before.charges)
      expect(before.account.profile?.name).toBe('小墨')
      expect(JSON.stringify(before.entries.get(input.id))).not.toMatch(/私密核对内容|report_identity_requests|我已经把我的名字/)
    })

  it('commits only the independently identified target and keeps private material out of the check', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('上轮独有内容')
    await f.act({ kind: 'profile', name: '小墨', look: 'fish', version: 1 })
    f.identity({ assistant_name: 'Nova' })
    const look = nativeCall('assistant_look_update', { look: 'ink' })
    queueTools(f, [[rename(), look, address()]], '已将你的名字改为 Nova，并更新了形象为墨滴。')
    const result = await f.say('以后你的名字就叫Nova。')
    expect(result.text).not.toMatch(/你的名字改为|更新了形象/)
    const check = f.model.prepare.mock.calls.at(-2)![0]
    expect(check.messages).toHaveLength(2)
    expect(JSON.stringify(check)).not.toMatch(/上轮独有内容|assistant_profile_update|user_address_preference_update|assistant_look_update/)
    const outputs = f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool')
    expect(outputs.map(m => JSON.parse(m.content))).toMatchObject([
      { status: 'ok', commit: 'ok', data: { before: '小墨', after: 'Nova', changed: true } },
      { status: 'failed' }, { status: 'failed' },
    ])
    expect(f.store.read().account).toMatchObject({ version: 3, profile: { name: 'Nova', look: 'fish' }, notes: [] })
  })

  it('does not verify a no-op, a mixed patch, or a generic memory bypass', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('assistant_memory_save')], [
      nativeCall('assistant_profile_update', { name: 'Nova', look: 'fish' }),
      nativeCall('assistant_profile_update', { name: '小墨' }),
      nativeCall('assistant_memory_save', { label: '称呼', value: 'Nova' }),
    ]], '已改为小墨。')
    expect((await f.say('那个改为Nova')).text).not.toContain('已改为')
    expect(f.review).not.toHaveBeenCalled()
    expect(f.store.read().account).toMatchObject({ version: 1, notes: [] })
  })
})

it.each(['已经调整了字号和行距。', '已撤销之前的设置。', '已为您准备好封面预览功能。', '我正在帮你查找信息。请稍等，我将继续搜索。'])(
  'does not treat discovery as execution for %s', async answer => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('device_settings_apply')]], answer)
    const result = await f.say('看看能做什么。')
    expect(result.text).not.toContain(answer)
    expect(f.store.read().account.version).toBe(1)
  })

it('filters a structured echo of an actual tool message without blocking ordinary JSON', async () => {
  const f = fixture()
  await f.adopt()
  const echo = '{"status":"failed","data":{"提示":"请用具体的词查找之前的对话。"}}'
  queueTools(f, [[nativeCall('ink_find', { area: 'history' })]], echo)
  expect((await f.say('看看上次的对话')).text).not.toContain(echo)
  f.post.mockResolvedValueOnce(receipt(echo))
  expect((await f.say('给个JSON例子')).text).toContain(echo)
})

const lookupHint = '请用具体的词查找之前的对话。'
const oldLookup = { status: 'failed', data: { 提示: lookupHint } }
const newLookup = { status: 'failed', data: { error: 'invalid_arguments', 提示: lookupHint } }

it.each([oldLookup, newLookup, { data: { 提示: lookupHint, error: 'invalid_arguments' }, status: 'failed' }])(
  'surfaces the server clarification on a matching lookup echo without another request %#', async echo => {
    const f = fixture()
    await f.adopt()
    const call = nativeCall('ink_find', { area: 'history' })
    const input = command({ kind: 'chat', text: '帮我查上次聊的内容。' })
    queueTools(f, [[call]], JSON.stringify(echo))
    const reply = await f.service.execute('a', input)
    const sent = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!
    expect(sent.tool_call_id).toBe(call.id)
    expect(JSON.parse(sent.content)).toStrictEqual(newLookup)
    expect(reply.text).toBe(lookupHint)
    expect(reply.delivery).toBeUndefined()
    const stored = f.store.read().entries.get(input.id)
    expect(stored?.trace?.replySource).toBe('tool_receipt')
    expect(stored?.turn.reply).toEqual({ text: lookupHint, status: true })
    expect(stored?.tools?.steps).toMatchObject([
      { name: 'ink_find', state: 'failed', readOnly: true, error: 'invalid' },
    ])
    expect(await f.boot().execute('a', input)).toEqual(reply)
    expect(f.store.read().charges).toHaveLength(2)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.review).not.toHaveBeenCalled()
  })

it.each([
  JSON.stringify({ ...oldLookup, status: 'unknown' }),
  JSON.stringify({ ...oldLookup, data: { 提示: lookupHint + '请加上时间。' } }),
  JSON.stringify({ ...oldLookup, data: { ...oldLookup.data, error: 'access_denied' } }),
  JSON.stringify({ ...oldLookup, data: { ...oldLookup.data, example: true } }),
  JSON.stringify({ ...oldLookup, example: true }),
  JSON.stringify({ status: 'failed', 提示: lookupHint }),
  JSON.stringify({ data: oldLookup.data }),
  JSON.stringify([newLookup]),
  '示例是 ' + JSON.stringify(newLookup),
  lookupHint + '还记得一个词吗？',
])('retains prose, code and JSON that are not exactly the same receipt %#', async answer => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[nativeCall('ink_find', { area: 'history' })]], answer)
  expect((await f.say('看看上次的对话')).text).toBe(answer)
  expect(f.post).toHaveBeenCalledTimes(2)
})

it('does not use a different tool or an earlier turn to reject a JSON example', async () => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[nativeCall('ink_find', { area: 'history' })]], '可以给我个线索吗？')
  await f.say('上次聊到哪里了？')
  const example = JSON.stringify(newLookup)
  queueTools(f, [[nativeCall('assistant_profile_get')]], example)
  expect((await f.say('给我举个 JSON 例子。')).text).toBe(example)
  f.post.mockResolvedValueOnce(receipt(example))
  expect((await f.say('再举一次。')).text).toBe(example)
})

it('does not promote an earlier failed lookup to the current clarification after another read', async () => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[nativeCall('ink_find', { area: 'history' })], [nativeCall('assistant_profile_get')]], JSON.stringify(oldLookup))
  const reply = await f.say('看看之前的对话，再核对一下你的名字。')
  expect(reply.text).not.toContain(lookupHint)
  expect(reply.text).not.toContain('failed')
  expect(f.post).toHaveBeenCalledTimes(3)
})

it('never projects lookup argument diagnostics as a clarification', async () => {
  const f = fixture()
  await f.adopt()
  const call = nativeCall('ink_find', { area: 'history', book: '新作', current: true })
  queueTools(f, [[call]])
  f.post.mockImplementationOnce(async () => receipt(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content))
  const reply = await f.say('核对之前的对话。')
  const actual = JSON.parse(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content)
  expect(actual.data).toMatchObject({ error: 'invalid_arguments', 提示: expect.stringContaining('current') })
  expect(reply.text).not.toMatch(/current|invalid_arguments|failed/u)
  expect(f.post).toHaveBeenCalledTimes(2)
})

it('stops identical unproductive rounds while allowing a different query after a recheck', async () => {
  const f = fixture()
  await f.adopt()
  const invalid = () => nativeCall('ink_find', { area: 'sessions', view: 'messages' })
  queueTools(f, [[invalid()], [invalid()], [nativeCall('ink_find', { area: 'books' })]], '查过了。')
  await f.say('查我的作品。')
  expect(f.studio.library).toHaveBeenCalledOnce()
  queueTools(f, [[invalid()], [invalid()], [invalid()]], '没有查到。')
  await f.say('查历史。')
  expect(f.model.prepare.mock.calls.at(-1)![0].tools).toBeUndefined()
  expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('重复请求')
})

it('never reserves an extra identity review when the remaining allowance is exhausted', async () => {
  const f = fixture()
  await f.adopt()
  f.state.plan = 'free'
  f.post.mockImplementationOnce(async () => {
    f.policy.trial = minimumChat - 1
    return { ...receipt(''), calls: [rename()] }
  })
  await f.say('给你改名为Nova。')
  expect(f.review).not.toHaveBeenCalled()
  expect(f.store.read().charges).toHaveLength(1)
  expect(f.store.read().account.profile?.name).toBe('小墨')
})

it('never offers public profile previews or workspace totals in restricted mode', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.access.mockResolvedValue({ text: '创作区不可用' })
  queueTools(f, [[nativeCall('account_profile_update', { nickname: 'Nova' }), nativeCall('account_books_count')]])
  await f.say('我的公开昵称改为Nova。')
  const first = f.model.prepare.mock.calls[0][0].tools!.map(t => t.function.name)
  expect(first).not.toContain('account_profile_update')
  expect(first).not.toContain('account_books_count')
  expect(f.studio.library).not.toHaveBeenCalled()
  expect(f.studio.account).not.toHaveBeenCalled()
  expect(f.review).not.toHaveBeenCalled()
})

it('returns only the authorized account total across books without following the current editor', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 总数: 2, 本页: [{ 书名: '无需传给模型' }] } }, dependencies: [] })
  queueTools(f, [[nativeCall('account_books_count')]])
  await f.say('我有多少作品', 'book')
  expect(f.studio.library).toHaveBeenCalledExactlyOnceWith('a', { books: true, titleOnly: true, page: 1 })
  const output = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!
  expect(JSON.parse(output.content)).toEqual({ status: 'ok', data: { 全库作品总数: 2 } })
  f.studio.accountAllowed.mockResolvedValue(false)
  queueTools(f, [[nativeCall('account_books_count')]])
  await f.say('再查查')
  expect(f.studio.library).toHaveBeenCalledOnce()
})
