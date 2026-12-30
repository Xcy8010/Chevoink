import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, expect, it, vi } from 'vitest'
import { createAdminYunshuUsageService } from '../../api/lib/admin-yunshu-usage.js'
import { fixture, receipt, tariff } from './ink-assistant.fixture.js'

const id = '1'.repeat(23) + 'x'.repeat(16)
const dispatchedAt = 1_800_000_000_000
const input = { id, model: tariff.model, routeRevision: tariff.routeRevision, dispatchedAt }
const charge = { request_id: id, model_name: tariff.model, token_id: 27, type: 2, quota: 91, is_stream: false,
  prompt_tokens: 3, completion_tokens: 4, created_at: dispatchedAt / 1000 + 1, content: 'never exposed',
  other: JSON.stringify({ cache_tokens: 0, cache_creation_tokens: 0, text: 'never exposed' }) }
const usage = { input: 3, output: 4, read: 0, shortWrite: 0, hourWrite: 0 }
const refund = { ...charge, type: 6 }

function gateway(items: unknown[], total = items.length) {
  const loadSources = vi.fn(async () => [{ identity: input.routeRevision, key: 'fixture' }])
  const read = vi.fn<typeof fetch>(async url => Response.json({
    success: true, data: String(url).endsWith('/api/log/token') ? [{ token_id: 27 }] : { total, items },
  }))
  const service = createAdminYunshuUsageService({ loadSources, loadToken: async () => 'admin', now: () => dispatchedAt + 150_000, fetch: read })
  return { read, loadSources, get: service.nonStreamingReceipt }
}
describe('recovery is a read of the exact accepted request', () => {
  it('only extends the receipt window for an originally funded long stream', async () => {
    const late = { ...charge, is_stream: true, created_at: dispatchedAt / 1000 + 135 }
    const request = { ...input, stream: true as const }
    const recoverAt = dispatchedAt + 250_000
    expect(await gateway([late]).get({ ...request, recoverAt })).toMatchObject({ id, kind: 'usage', usage })
    expect(await gateway([late]).get(request)).toBeNull()
    expect(await gateway([late]).get({ ...request, recoverAt: recoverAt + 1 })).toBeNull()
    expect(await gateway([{ ...late, is_stream: false }]).get({ ...input, recoverAt })).toBeNull()
    expect(await gateway([{ ...late, request_id: 'other' }]).get({ ...request, recoverAt })).toBeNull()
  })
  it('checks the original platform key, request, model, time and returns only metering', async () => {
    const g = gateway([charge])
    expect(await g.get(input)).toEqual({ id, kind: 'usage', quota: charge.quota, usage })
    expect(g.read).toHaveBeenCalledTimes(2)
    expect(g.read.mock.calls.every(([url, options]) => String(url).startsWith('https://yunshu.chevolink.com/api/log/') &&
      options?.method === 'GET' && options.redirect === 'error' && !options.body)).toBe(true)
    expect(new URL(String(g.read.mock.calls[1][0])).searchParams.get('request_id')).toBe(id)
    expect(await gateway([refund, charge]).get(input)).toEqual({ id, kind: 'refunded', quota: charge.quota })
  })
  it.each([[], [charge, charge], [refund], [charge, { ...refund, quota: 90 }], [{ ...charge, created_at: 1 }],
    [{ ...charge, is_stream: true }], [{ ...charge, token_id: 17 }], [{ ...charge, model_name: 'other' }],
    [{ ...charge, request_id: id + 'z' }], [{ ...charge, completion_tokens: undefined }], [{ ...charge, quota: 0 }],
    [{ ...charge, other: '{}' }], [{ ...charge, other: '{"cache_tokens": 1,"cache_creation_tokens":0}' }],
  ].map(rows => ({ rows })))('does not manufacture proof for ambiguous data %#', async ({ rows }) => {
    expect(await gateway(rows).get(input)).toBeNull()
  })
  it('denies changed sources, hidden pages and forged correlation', async () => {
    const g = gateway([charge])
    expect(await g.get({ ...input, id: 'bad' })).toBeNull()
    expect(await g.get({ ...input, routeRevision: 'other' })).toBeNull()
    expect(g.read).not.toHaveBeenCalled()
    g.loadSources.mockResolvedValueOnce([{ identity: input.routeRevision, key: 'old' }])
    expect(await g.get(input)).toBeNull()
    expect(await gateway([charge], 2).get(input)).toBeNull()
  })
})
async function missing() {
  const f = fixture()
  await f.adopt()
  f.post.mockImplementationOnce(async link => {
    await link?.(id)
    throw Error('lost body')
  })
  await f.say('帮我再读一下')
  return f
}
describe('lost body after receipt headers', () => {
  it('claims once across workers and recovers from the original, pinned cost card', async () => {
    const f = await missing()
    const hold = f.store.read().account.budget.hold!
    await f.boot().review('a')
    expect(f.model.recover).not.toHaveBeenCalled()
    f.state.now += 130_000
    f.model.recover.mockResolvedValue({ kind: 'usage', id, usage, quota: 91 })
    await Promise.all([f.service.review('a'), f.boot().review('a')])
    expect(f.model.recover).toHaveBeenCalledExactlyOnceWith({ ...input, dispatchedAt: hold.dispatchedAt })
    expect(f.store.read().charges).toMatchObject([{ price: 460, request: hold.request, card: tariff, gatewayId: id }])
    expect(f.store.read().account.budget.hold).toBeUndefined()
    expect(f.post).toHaveBeenCalledOnce()
    await f.service.reconcileModel('a', hold.request, receipt())
    expect(f.store.read().charges).toHaveLength(1)
  })
  it.each(['usage', 'refunded'] as const)('reconciles an older %s after the author has moved on', async kind => {
    const f = await missing()
    const hold = f.store.read().account.budget.hold!
    f.identity({ user_address: '阿夏' })
    if (kind === 'refunded') queueTools(f, [[nativeCall('user_address_preference_update', { name: '阿夏' })]])
    const subsequent = await f.say(kind === 'refunded' ? '叫我阿夏' : '除此之外，还有别的方向吗？')
    expect(subsequent.text).toContain('盐痕')
    const before = (await f.view()).inbox
    f.state.now += 130_000
    f.model.recover.mockResolvedValue({ kind, id, usage, quota: 91 })
    await Promise.all([f.service.review('a'), f.boot().review('a')])
    expect(f.model.recover).toHaveBeenCalledExactlyOnceWith({ ...input, dispatchedAt: hold.dispatchedAt })
    expect(f.store.read().charges.at(-1)).toMatchObject({ price: kind === 'usage' ? 460 : 0, request: hold.request, gatewayId: id })
    expect(f.store.read().account.budget.unresolved).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(kind === 'refunded' ? 3 : 2)
    if (kind === 'refunded') expect(f.store.read().account.notes[0].value).toBe('阿夏')
    const { inbox, turns } = await f.view()
    expect(inbox).toEqual(before)
    expect(turns.at(-1)?.reply).toEqual(subsequent)
    expect(turns.find(t => t.id === hold.request)?.reply).toEqual({ text: '', delivery: 'unanswered' })
  })
  it('retains a full refund as a zero-cost audit with no reply replay', async () => {
    const f = await missing()
    f.state.now += 130_000
    f.model.recover.mockResolvedValue({ kind: 'refunded', id, quota: 91 })
    await f.service.review('a')
    expect(f.store.read().account.budget.hold).toBeUndefined()
    expect(f.store.read().charges).toMatchObject([{ price: 0, gatewayId: id, refundedQuota: 91 }])
    expect(f.post).toHaveBeenCalledOnce()
  })
  it.each([0, 90_000_000])('preserves a disputed direct measurement of %i for later verified recovery', async input => {
    const f = fixture()
    await f.adopt()
    f.post.mockImplementationOnce(async link => {
      await link?.(id)
      return { ...receipt(), usage: { input, output: 0, read: 0, hourWrite: 0, shortWrite: 0 } }
    })
    await f.say('能给我一个建议吗')
    const account = f.store.read().account
    expect(account.proof).toBeUndefined()
    expect(account.budget.hold?.disputed?.usage.input).toBe(input)
    f.state.now += 130_000
    f.model.recover.mockResolvedValue({ kind: 'usage', id, usage, quota: 91 })
    await f.boot().review('a')
    expect(f.store.read().charges).toMatchObject([{ price: 460, disputed: { usage: { input } } }])
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('keeps ambiguous results reserved and caps read-only attempts', async () => {
    const f = await missing()
    f.model.recover.mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce({ kind: 'usage', id: 'wrong', usage, quota: 91 })
      .mockResolvedValueOnce({ kind: 'usage', id, usage: { ...usage, input: 100_000_000 }, quota: 91 })
    for (let i = 0; i < 8; i++) {
      f.state.now += 24 * 3_600_000
      await f.boot().review('a')
    }
    expect(f.model.recover).toHaveBeenCalledTimes(3)
    expect(f.store.read().charges).toHaveLength(0)
    expect(f.store.read().account.budget.hold?.phase).toBe('unresolved')
    expect(f.store.read().account.proof).toBeUndefined()
    expect(f.post).toHaveBeenCalledOnce()
  })
})

it('requires exact original transport and never treats a stream lookup as a missing non-stream receipt', async () => {
  const streamed = { ...charge, is_stream: true }
  expect(await gateway([streamed]).get(input)).toBeNull()
  expect(await gateway([charge]).get({ ...input, stream: true })).toBeNull()
  expect(await gateway([streamed]).get({ ...input, stream: true })).toMatchObject({ id, kind: 'usage', usage })
  expect(await gateway([streamed, refund]).get({ ...input, stream: true })).toMatchObject({ id, kind: 'refunded' })
  const f = fixture()
  await f.adopt()
  Object.assign(f.post, { stream: true })
  f.post.mockImplementationOnce(async (link, read) => {
    await link?.(id)
    await read?.()
    throw Error('stream interrupted')
  })
  await f.say('你好')
  const hold = f.store.read().account.budget.hold!
  expect(hold.stream).toBe(true)
  f.state.now += 130_000
  f.model.recover.mockResolvedValue({ kind: 'usage', id, usage, quota: 91 })
  await Promise.all([f.service.review('a'), f.boot().review('a')])
  expect(f.model.recover).toHaveBeenCalledExactlyOnceWith({ ...input, dispatchedAt: hold.dispatchedAt, stream: true })
  expect(f.store.read().charges).toHaveLength(1)
  expect(f.post).toHaveBeenCalledOnce()
})
