import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { inkApplied, inkReceived } from '../../shared/contracts/ink-assistant.js'
import { command, fixture, origin, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const rename = (name: string) => nativeCall('assistant_profile_update', { name })
const chat = () => command({ kind: 'chat', text: '你把你名字改成Nova，我以后就叫你Nova了。' })

it('journals distinct model executions, first receipt and verified effects without provider content', async () => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '以后你叫Nova，叫我阿夏，看看第三章。', novelId: 'book' })
  const chapter = () => nativeCall('ink_find', { area: 'chapters', current: 'book', chapter: 3 })
  f.identity({ assistant_name: 'Nova', user_address: '阿夏' })
  f.post.mockImplementationOnce(async () => {
    f.state.now += 47
    return { ...receipt(''), calls: [chapter(), chapter(), rename('Nova'), rename('Nova'),
      nativeCall('user_address_preference_update', { name: '阿夏' })] }
  }).mockImplementationOnce(async () => {
    f.state.now += 153
    return receipt('已核对。')
  })
  await f.service.execute('a', input)
  const { account, charges, entries } = f.store.read()
  const { trace, tools } = entries.get(input.id)!
  expect(account).toMatchObject({ adoptedAt: origin, profile: { name: 'Nova' }, notes: [{ value: '阿夏' }] })
  expect(trace).toMatchObject({ v: 1, startedAt: origin, finishedAt: origin + 200, firstResponseMs: 47,
    memoryWrite: 'ok', memorySync: 'pending', memoryReadMs: expect.any(Number), kind: 'chat' })
  expect(tools?.steps).toMatchObject([
    { subject: 'chapter', source: 'model', readOnly: true, durationMs: expect.any(Number) },
    { subject: 'assistantName', state: 'ok', readOnly: false, commit: 'ok' },
    { subject: 'userAddress', state: 'ok', commit: 'ok' },
  ])
  expect(f.studio.library).toHaveBeenCalledOnce()
  expect(charges.map(c => [c.turnId, c.pool])).toEqual([[input.id, 'paid'], [input.id, 'paid'], [input.id, 'paid']])
  expect(new Set(charges.map(c => c.request)).size).toBe(3)
  expect(JSON.stringify([trace, tools?.steps])).not.toMatch(/Nova|阿夏|已核对|book|第三章/)
  const page = await f.view()
  expect(page.profileTicket).toBe(account.syncReceipt?.profile)
  expect(page.deliveries?.some(item => item.id === input.id)).toBe(true)
  expect((await f.service.memories('a')).memoryTicket).toBe(account.syncReceipt?.memory)
  expect(account.syncReceipt?.profile).not.toBe(account.syncReceipt?.memory)
  expect(JSON.stringify(page)).not.toMatch(/firstResponseMs|traceIndex|memorySync|durationMs|clientTicket/)
  expect((await f.service.view('a', input.id)).deliveries).toBeUndefined()
  f.state.allowed = false
  const masked = await f.view()
  expect(masked.deliveries).toBeUndefined()
  expect(JSON.stringify(masked)).not.toContain(entries.get(input.id)!.clientTicket!)
  f.state.allowed = true
  expect((await f.view()).deliveries).toEqual(page.deliveries)
  f.state.now += 86_400_001
  expect((await f.view()).deliveries).toBeUndefined()
  expect((await f.view()).profileTicket).toBeUndefined()
})

it('records a public nickname preview separately from its confirmed, version-checked update', async () => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '把我账号昵称改成阿夏。' })
  f.studio.account.mockResolvedValueOnce({ facts: {}, profileVersion: 'v1' })
    .mockResolvedValueOnce({ facts: {}, changed: 'profile', undo: { before: { profile: { nickname: '旧名' } },
      after: { profile: { nickname: '阿夏' } } } })
  queueTools(f, [[discover('account_profile_update')], [nativeCall('account_profile_update', { nickname: '阿夏' })]], '请确认。')
  await f.service.execute('a', input)
  const steps = () => f.store.read().entries.get(input.id)?.tools?.steps
  expect(steps()?.at(-1)).toMatchObject({ subject: 'accountName', state: 'pending' })
  expect(steps()?.at(-1)?.commit).toBeUndefined()
  await f.act({ kind: 'actionConfirm', offerId: input.id })
  expect(steps()).toHaveLength(2)
  expect(steps()?.at(-1)?.commit).toBe('ok')
  expect(f.store.read().account.profile?.name).toBe('小墨')
  expect((await f.view()).profileTicket).toBeUndefined()
})

it('does not infer a commit from model claims, a no-op, invalid arguments or attempts to overwrite the verified final value', async () => {
  const f = fixture()
  await f.adopt()
  const input = chat()
  f.identity({ assistant_name: 'Nova' })
  queueTools(f, [[rename('小墨'), rename('Nova'), rename('小墨'),
    nativeCall('assistant_profile_update', { name: 'Nova', owner: 'b' }), nativeCall('private-fake-name')]], '现在叫Nova。')
  await f.service.execute('a', input)
  const steps = f.store.read().entries.get(input.id)?.tools?.steps
  expect(steps?.map(s => s.commit)).toEqual([undefined, 'ok', undefined, undefined, undefined])
  expect(steps?.[2].state).toBe('failed')
  expect(steps?.at(-2)).toMatchObject({ state: 'failed', error: 'invalid' })
  expect(steps?.at(-1)).toMatchObject({ name: 'unavailable', state: 'failed', error: 'unavailable' })
  expect(f.store.read().account.profile?.name).toBe('Nova')
})

it('keeps a rolled-back continuation uncommitted and does not re-execute after ledger recovery', async () => {
  const f = fixture()
  await f.adopt()
  f.store.failures = 1
  const input = chat()
  queueTools(f, [[rename('Nova')]])
  await f.service.execute('a', input)
  const row = () => f.store.read().entries.get(input.id)!
  expect(row().trace?.error).toBe('commit_failed')
  expect(row().tools).toBeUndefined()
  expect(f.store.read().account.syncReceipt).toBeUndefined()
  f.state.now += 121_000
  await f.boot().review('a')
  expect(f.store.read().charges).toHaveLength(1)
  expect(f.store.read().account.profile?.name).toBe('小墨')
  expect(f.post).toHaveBeenCalledOnce()
  expect(row().trace?.error).toBe('commit_failed')
})

it('makes late, repeated and failed diagnostics independent of the original model request', async () => {
  const f = fixture()
  await f.adopt()
  const input = chat()
  const duplicate = vi.fn().mockRejectedValue(new Error('private error'))
  Object.assign(f.store, { duplicate })
  f.post.mockRejectedValueOnce(new Error('private provider error'))
  await f.service.execute('a', input)
  await f.boot().execute('a', input)
  await f.service.status('a', input.id)
  expect(duplicate).toHaveBeenCalledOnce()
  expect(f.post).toHaveBeenCalledOnce()
  const trace = f.store.read().entries.get(input.id)?.trace
  expect(trace?.error).toBe('no_receipt')
  expect(trace?.firstResponseMs).toBeUndefined()
  expect(trace?.finishedAt).toBeUndefined()
  expect(JSON.stringify(trace)).not.toContain('private')
  const item = { id: randomUUID(), ticket: randomUUID() }
  expect(inkReceived.safeParse({ epoch: 0, version: 1, items: Array(17).fill(item) }).success).toBe(false)
  expect(inkApplied.safeParse({ epoch: 0, version: 1, ticket: item.ticket, surface: 'profile', owner: 'b' }).success).toBe(false)
})
