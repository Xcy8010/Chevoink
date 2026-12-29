import { expect, it } from 'vitest'
import { command, fixture, origin, receipt, tariff } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { nominate } from './ink-assistant-device.fixture.js'
import { conversationContext, fit, ProviderRefusal, type Draft } from '../../api/lib/ink-assistant/model.js'
import { cloudExecutionClockBytes, executionClockBytes, executionDraft } from '../../api/lib/ink-assistant/execution-clock.js'

const iso = (at: number) => new Date(at).toISOString()
function facts(draft: Draft) {
  return JSON.parse(draft.messages[1].content.slice('参考资料\n'.length)).墨域资料
}
function systemClock(draft: Draft) {
  return JSON.parse(draft.messages[0].content.split('\n服务端运行事实：').at(-1)!)
}

it('uses real server time and the real client zone for each ordinary and continuation provider request', async () => {
  const f = fixture()
  const start = Date.parse('2026-12-18T15:59:59Z')
  f.state.now = start
  await f.adopt()
  f.post.mockImplementationOnce(async () => {
    f.state.now += 2000
    return { ...receipt(''), calls: [nativeCall('account_books_count')] }
  })
  f.post.mockResolvedValueOnce(receipt('已核对。'))
  await f.act({ kind: 'chat', text: '查一下作品数量', surface: 'android', zone: 'Asia/Shanghai' })
  const first = f.model.prepare.mock.calls[0][0], next = f.model.prepare.mock.calls[1][0]
  expect(facts(first)).toMatchObject({ 当前时间: iso(start), 时区: 'Asia/Shanghai', 用户当地时间: '2026-12-18 23:59:59', 客户端: 'android' })
  expect(facts(next)).toMatchObject({ 当前时间: iso(start + 2000), 时区: 'Asia/Shanghai',
    用户当地时间: '2026-12-19 00:00:01', 原请求时间: iso(start), 客户端: 'android' })
  expect(first.messages[0].content).toBe(next.messages[0].content)
  expect(f.store.read().account.profile).toEqual({ name: '小墨', look: 'ink' })
})

it('preserves a failed request facts snapshot and digest while its genuine retry gets the new server instant', async () => {
  const f = fixture()
  await f.adopt()
  const request = command({ kind: 'chat', text: '现在几点？', surface: 'web', zone: 'Asia/Shanghai' })
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  await f.service.execute('a', request)
  const failed = await f.boot().status('a', request.id, request.epoch)
  expect(failed.retryAttempt).toBeTruthy()
  const original = f.store.read().entries.get(request.id)?.chatRetry
  expect(original?.factsAt).toBe(origin)
  expect(original?.factsDigest).toBeTruthy()
  f.state.now += 90_000
  f.post.mockImplementationOnce(async () => {
    expect(f.store.read().entries.get(request.id)?.chatRetry?.factsDigest).toBe(original?.factsDigest)
    return receipt('已经收到。')
  })
  const answer = await f.boot().retry('a', { epoch: request.epoch, request: request.id, attempt: failed.retryAttempt })
  expect(answer.text).toBe('已经收到。')
  const [first, second] = f.model.prepare.mock.calls.map(([draft]) => draft)
  expect(facts(first).当前时间).toBe(iso(origin))
  expect(facts(second)).toMatchObject({ 当前时间: iso(origin + 90_000), 原请求时间: iso(origin),
    时区: 'Asia/Shanghai', 用户当地时间: '2026-12-18 10:31:30' })
  expect(first.messages[0].content).toBe(second.messages[0].content)
  expect(f.store.read().charges).toHaveLength(1)
})

it.each([undefined, 'Invalid/Zone'])('does not invent a local date or zone for an unrecognized client hint (%s)', async zone => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'chat', text: '现在几点？', zone })
  expect(facts(f.model.prepare.mock.calls[0][0])).toMatchObject({
    当前时间: iso(origin), 时区: null, 用户当地时间: null,
  })
})

it('uses the current device callback time, and the same original request time and timezone', async () => {
  const f = fixture()
  await f.adopt()
  const state = { theme: 'system', bodyFont: 'sans', fontSize: 16, lineHeight: 1.8, contentWidth: 880,
    reducedMotion: false, autoFollow: true, fullscreenEnabled: false } as const
  const text = '改成深色模式'
  const input = command({ kind: 'chat', text, deviceCheck: true, device: state, zone: 'Asia/Shanghai', surface: 'web' })
  directReview(f, { name: 'device_settings_apply', args: { patch: { theme: 'dark' } } })
  nominate(f, { patch: { theme: 'dark' } })
  const grant = await f.service.execute('a', input)
  expect(grant.devicePlan?.ticket).toBeTruthy()
  f.state.now += 7000
  await f.boot().execute('a', command({ kind: 'chat', text, deviceReceipt: grant.devicePlan!.ticket,
    device: { ...state, theme: 'dark', modified: true }, zone: 'Asia/Shanghai', surface: 'web' }, 0, input.id))
  expect(facts(f.model.prepare.mock.calls.at(-1)![0])).toMatchObject({
    当前时间: iso(origin + 7000), 原请求时间: iso(origin), 时区: 'Asia/Shanghai', 客户端: 'web',
    用户当地时间: '2026-12-18 10:30:07',
  })
})

it('uses a real cloud provider request time without pretending that a chapter save reveals the users timezone', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'watch', novelId: 'book', text: '旧信' })
  f.state.now += 1000
  f.post.mockResolvedValueOnce(receipt('null'))
  await f.service.observe('a', { reason: 'watched', novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0 })
  const draft = f.model.prepare.mock.calls.at(-1)?.[0]
  expect(draft).toBeTruthy()
  expect(systemClock(draft!)).toMatchObject({ 当前时间: iso(origin + 1000), 时区: null, 用户当地时间: null,
    客户端: 'cloud', 触发事件时间: iso(origin) })
})

it('replaces one clock without changing the stable prompt prefix or exceeding its conservative byte reserve', () => {
  const draft = fit(conversationContext({ name: 'Nova', look: 'ink' }, '你好', [], []), tariff, 2_000_000)!
  const original = JSON.stringify(draft.messages)
  const meta = { requestedAt: origin, zone: 'America/Argentina/ComodRivadavia', surface: 'windows' as const }
  const first = executionDraft(draft, origin + 1234, meta)
  const second = executionDraft(first, origin + 5000, meta)
  expect(first.messages[0].content).toBe(second.messages[0].content)
  expect(first.messages[0].content.startsWith(draft.messages[0].content)).toBe(true)
  expect(facts(second)).toMatchObject({ 当前时间: iso(origin + 5000), 原请求时间: iso(origin), 客户端: 'windows' })
  expect(JSON.stringify(draft.messages)).toBe(original)
  expect(Buffer.byteLength(JSON.stringify(second.messages)) - Buffer.byteLength(original)).toBeLessThanOrEqual(executionClockBytes)
  const narrow = fit([{ role: 'system', content: '核对已确认的资料。' }, { role: 'user', content: '参考资料\n这只是用户原话' }], tariff, 2_000_000)!
  const prepared = executionDraft(narrow, origin + 6000, { surface: 'cloud', eventAt: origin })
  expect(prepared.messages[1]).toEqual(narrow.messages[1])
  expect(systemClock(prepared)).toMatchObject({ 当前时间: iso(origin + 6000), 触发事件时间: iso(origin), 时区: null })
  expect(Buffer.byteLength(JSON.stringify(prepared.messages)) - Buffer.byteLength(JSON.stringify(narrow.messages))).toBeLessThanOrEqual(cloudExecutionClockBytes)
})
