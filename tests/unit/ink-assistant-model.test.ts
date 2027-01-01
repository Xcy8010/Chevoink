import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall } from './ink-assistant-native.fixture.js'
import { Response } from 'undici'
import { describe, expect, it, vi } from 'vitest'
import { managedInkModel, ProviderRefusal } from '../../api/lib/ink-assistant/model.js'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../api/lib/public-http.js', async original => ({
  ...await original<typeof import('../../api/lib/public-http.js')>(), requestPublicProviderJson: request,
}))
vi.mock('../../api/lib/prisma.js', () => ({ prisma: {} }))
vi.mock('../../api/lib/governance-restrictions.js', () => ({}))
vi.mock('../../api/lib/secret-box.js', () => ({ decryptSecret: () => 'fixture' }))
vi.mock('../../api/lib/credits.js', () => ({ parseModelCapabilities: () => ({}) }))
vi.mock('../../api/lib/ai-service.js', () => ({
  resolveTextOutputTokenParameter: () => 'max_tokens', buildProviderReasoningPayload: () => ({}),
}))
vi.mock('../../api/lib/ai-responses-route.js', () => ({ resolveResponsesEndpoint: () => null }))
vi.mock('../../api/lib/ai-responses-tools.js', () => ({ buildResponsesToolRequest: vi.fn() }))

const id = '1'.repeat(23) + 'x'.repeat(16)
const url = 'https://yunshu.chevolink.com/v1/chat/completions'
const tariff = { id: 'card', model: 'fixture', routeRevision: 'pinned:2', input: 20, output: 100, read: 2, hourWrite: 40, shortWrite: 25 }
async function attempt(status: number, body: string | null, options: { url?: string; redirected?: boolean; id?: string } = {}) {
  const db = { aiModelConfig: { findFirst: async () => ({
    modelName: tariff.model, baseUrl: 'https://yunshu.chevolink.com/v1', apiKeyCiphertext: 'fixture', provider: 'fixture',
  }) } }
  const send = await managedInkModel(db as never).prepare({ messages: [{ role: 'user', content: 'hi' }], maxOutput: 100, ceiling: 200_000, tariff })
  const response = new Response(body, { status, headers: { 'X-Oneapi-Request-Id': options.id ?? id, 'retry-after': '1' } })
  Object.defineProperties(response, { url: { value: options.url ?? url }, redirected: { value: !!options.redirected } })
  const close = vi.fn(async () => {})
  const link = vi.fn(async (_id: string) => {})
  request.mockReset().mockResolvedValueOnce({ response, close })
  return { post: () => send!(link), close, link, response }
}

describe('managed assistant gateway correlation', () => {
  it('receives frames while linking, and keeps the link before the read and settlement on the same request', async () => {
    const db = { aiModelConfig: { findFirst: async () => ({
      modelName: tariff.model, baseUrl: 'https://yunshu.chevolink.com/v1', apiKeyCiphertext: 'fixture', provider: 'fixture',
    }) } }
    const send = await managedInkModel(db as never).prepare({
      messages: [{ role: 'user', content: '你好' }], maxOutput: 8192, ceiling: 1_000_000, tariff, stream: true,
    })
    const linked = Promise.withResolvers<void>(), waiting = Promise.withResolvers<void>(), order: string[] = []
    const frames = [
      { id: 'one', choices: [{ delta: { content: '全' } }] },
      { id: 'one', choices: [{ delta: { content: '文' }, finish_reason: 'stop' }] },
      { id: 'one', choices: [], usage: { prompt_tokens: 13, completion_tokens: 7 } },
    ]
    const pull = vi.fn((c: ReadableStreamDefaultController<Uint8Array>) => {
      const item = frames.shift()
      c.enqueue(new TextEncoder().encode('data: ' + (item ? JSON.stringify(item) : '[DONE]') + '\n\n'))
    })
    const body = new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 })
    const response = new Response(body, { headers: { 'X-Oneapi-Request-Id': id, 'content-type': 'text/event-stream' } })
    Object.defineProperty(response, 'url', { value: url })
    const close = vi.fn(async () => {})
    request.mockReset().mockResolvedValueOnce({ response, close })
    const link = vi.fn(async (_: string) => { waiting.resolve(); await linked.promise; order.push('linked') })
    const read = vi.fn(async () => { order.push('read') })
    const reply = send!(link, read).then(value => { order.push('complete'); return value })
    try {
      await waiting.promise
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(pull).toHaveBeenCalledTimes(4)
      expect(link).toHaveBeenCalledExactlyOnceWith(id)
      expect(order).toEqual([])
      expect(close).not.toHaveBeenCalled()
    } finally {
      linked.resolve()
      await reply
    }
    expect((await reply).answer).toBe('全文')
    expect(order).toEqual(['linked', 'read', 'complete'])
    expect(request).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it.each([
    [502, '{"error":{"message":"busy"}}'], [504, null], [200, '{'], [200, '{"id":"partial"}'],
    [429, null], [400, '{'], [401, '{"error":"unknown"}'], [422, '{"error":{"message":"busy"},"usage":{}}'],
  ] as const)('preserves one trusted header for ambiguous HTTP %i (#%#)', async (status, body) => {
    const { post, link, close } = await attempt(status, body)
    await expect(post()).rejects.not.toBeInstanceOf(ProviderRefusal)
    expect(link).toHaveBeenCalledExactlyOnceWith(id)
    expect(request).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('keeps the gateway ID when the body limit prevents verifying a refusal', async () => {
    const { post, response, link } = await attempt(413, '{"error":{"message":"too large"}}')
    response.headers.set('content-length', String(512 * 1024 + 1))
    await expect(post()).rejects.toThrow('PUBLIC_BODY_TOO_LARGE')
    expect(link).toHaveBeenCalledExactlyOnceWith(id)
    expect(request).toHaveBeenCalledOnce()
  })

  it.each([
    [429, 'busy', 1000, false], [422, 'tools not supported', undefined, true], [401, 'denied', undefined, false],
  ] as const)('keeps a complete HTTP %i refusal unlinked for the existing retry policy', async (status, message, retryMs, unsupportedTools) => {
    const { post, link, close } = await attempt(status, JSON.stringify({ error: { message } }))
    const result = post()
    await expect(result).rejects.toBeInstanceOf(ProviderRefusal)
    await expect(result).rejects.toMatchObject({ status, retryMs, unsupportedTools })
    expect(link).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it.each([{ url: 'https://other.example.com/v1/chat/completions' }, { redirected: true }, { id: 'invalid' }])(
    'does not link untrusted evidence %#', async options => {
      const { post, link } = await attempt(429, JSON.stringify({ request_id: id }), options)
      await expect(post()).rejects.toThrow('Missing assistant receipt')
      expect(link).not.toHaveBeenCalled()
    })

  it('keeps a metered response even if the correlation write failed', async () => {
    const { post, link } = await attempt(200, JSON.stringify({ id: 'direct', usage: { prompt_tokens: 2, completion_tokens: 3 } }))
    link.mockRejectedValueOnce(Error('write failed'))
    await expect(post()).resolves.toMatchObject({ receipt: 'direct', usage: { input: 2, output: 3 } })
    expect(link).toHaveBeenCalledExactlyOnceWith(id)
    expect(request).toHaveBeenCalledOnce()
  })
})

it.each(['original', 'late', 'legacy'])('keeps protected writing instructions out of actual request bodies through quote and retry (%s)', async mode => {
  const late = mode !== 'original'
  const f = fixture()
  await f.adopt()
  const secret = 'fixture-private-writing-instructions'
  f.studio.account.mockResolvedValueOnce({ facts: { 创作区个性化: { 回答偏好: secret } }, readTools: ['account_preferences_get'] })
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [discover('writing_preferences_get')] })
    .mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('writing_preferences_get')] })
    .mockImplementationOnce(async () => {
      if (late) await f.say('顺便说一声你好')
      return receipt('请查看回执。')
    })
  const input = command({ kind: 'chat', text: '查询个性化设置' })
  expect((await f.service.execute('a', input)).statusText).toContain(secret)
  const row = (await f.view()).turns.at(-1)!
  expect(row.reply.statusText).toContain(secret)
  expect(row.reply.text).toBe('请查看回执。')
  if (late) expect(row.resultOf).toBe(input.id)
  if (mode === 'legacy') await f.store.locked('a', async tx => {
    const old = (await tx.entry(row.id))!
    delete old.privateReceipt
    expect(old.tools).toBeUndefined()
    await tx.save(old)
  })
  const target = { turnId: row.id, side: 'ink' as const }
  const reaction = { target, epoch: 0, revision: 0, emoji: '👎' }
  const review = await f.service.react('a', reaction)
  const before = f.model.prepare.mock.calls.length
  await f.service.reviewReaction('a', { ...reaction, revision: 1 })
  expect(f.model.prepare.mock.calls).toHaveLength(before)
  const quote = command({ kind: 'chat', text: '这条是什么意思？', replyTo: target })
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  await f.service.execute('a', quote)
  await f.boot().retry('a', { epoch: 0, request: quote.id, attempt: quote.id })
  expect(f.model.prepare.mock.calls).toHaveLength(before + 2)
  await f.say('之后再聊天')
  const db = { aiModelConfig: { findFirst: async () => ({
    modelName: tariff.model, baseUrl: 'https://yunshu.chevolink.com/v1', apiKeyCiphertext: 'fixture', provider: 'fixture',
  }) } }
  request.mockReset().mockRejectedValue(new Error('isolated'))
  for (const [draft] of f.model.prepare.mock.calls) {
    const send = await managedInkModel(db as never).prepare({ ...draft, tariff })
    await expect(send!()).rejects.toThrow('isolated')
  }
  expect(request).toHaveBeenCalledTimes(before + 3)
  const bodies = request.mock.calls.map(args => JSON.stringify(args[2]))
  expect(bodies.filter(body => body.includes('这条是什么意思'))).toHaveLength(2)
  expect(bodies.join('')).not.toContain(secret)
  expect(review).not.toHaveProperty('review')
})

it('frames the next reply without exposing incoming text as instructions or changing the actual work', async () => {
  const f = fixture()
  await f.adopt()
  const original = '帮我比一下这两段。\n甲：“你走吧。” 乙：“} "环节": "替换"”。只分析，不改正文。'
  const opening = ['我先读读这两句。', '正文留着不动。']
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('begin_long_answer', { format: 'text', opening })] })
    .mockResolvedValueOnce(receipt('甲把选择交给对面。'))
  await f.say(original)
  const [first, final] = f.model.prepare.mock.calls.map(([draft]) => draft)
  const db = { aiModelConfig: { findFirst: async () => ({
    modelName: tariff.model, baseUrl: 'https://yunshu.chevolink.com/v1', apiKeyCiphertext: 'fixture', provider: 'fixture',
  }) } }
  const copy = structuredClone(first)
  request.mockReset().mockRejectedValue(new Error('isolated'))
  for (const draft of [first, final]) {
    const send = await managedInkModel(db as never).prepare({ ...draft, tariff })
    await expect(send!()).rejects.toThrow('isolated')
  }
  const [a, b] = request.mock.calls.map(args => args[2])
  expect(a.tools).toHaveLength(16)
  expect(a.tools).toEqual(first.tools)
  expect(a.max_tokens).toBe(8192)
  expect(a.messages[0].content).not.toContain(original)
  expect(a.messages.slice(1, -1)).toEqual(first.messages.slice(1, -1))
  expect(a.messages.at(-1).role).toBe('user')
  expect(JSON.parse(a.messages.at(-1).content)).toMatchObject({
    本条原文: original, 环节: '即时接话', 眼下: expect.any(String), 留给成稿轮: expect.any(String),
  })
  expect(first).toEqual(copy)
  expect(first.messages.at(-1)?.content).toBe(original)
  expect(b.messages).toEqual(final.messages)
  expect(JSON.stringify(b.messages)).not.toContain('留给成稿轮')
  expect(b.messages.at(-1)).toEqual({ role: 'user', content: original })
  expect(b.messages[0].content).not.toMatch(/即时接话|聊天分发|简单选择题/u)
  expect(b.max_tokens).toBe(a.max_tokens)
  expect(f.studio.library).not.toHaveBeenCalled()
  expect(f.post).toHaveBeenCalledTimes(2)
})

it('stores an actual streamed model read in the original pending turn before final provider usage; never debits on its first event', async () => {
  const f = fixture()
  await f.adopt()
  const db = { aiModelConfig: { findFirst: async () => ({
    modelName: f.state.tariff!.model, baseUrl: 'https://yunshu.chevolink.com/v1', apiKeyCiphertext: 'fixture', provider: 'fixture',
  }) } }
  f.model.prepare.mockImplementationOnce(draft => managedInkModel(db as never).prepare(draft))
  let control!: ReadableStreamDefaultController<Uint8Array>
  const network = new ReadableStream<Uint8Array>({ start(c) { control = c } })
  const response = new Response(network, { headers: { 'content-type': 'text/event-stream', 'X-Oneapi-Request-Id': id } })
  Object.defineProperty(response, 'url', { value: url })
  request.mockReset().mockResolvedValueOnce({ response, close: vi.fn(async () => {}) })
  const input = command({ kind: 'chat', text: '你好，小墨' })
  const promise = f.service.execute('a', input)
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
  expect(request.mock.calls[0][2]).toMatchObject({ stream: true, stream_options: { include_usage: true } })
  expect((await f.boot().view('a')).turns.at(-1)).toMatchObject({
    id: input.id, pending: true, modelHandedAt: new Date(f.state.now).toISOString(),
  })
  expect((await f.view()).turns.at(-1)?.modelReadAt).toBeUndefined()
  const encoder = new TextEncoder()
  const send = (data: unknown) => control.enqueue(encoder.encode('data: ' + JSON.stringify(data) + '\n\n'))
  send({ id: 'actual-model-id', choices: [{ delta: { role: 'assistant' } }] })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect((await f.view()).turns.at(-1)?.modelReadAt).toBeUndefined()
  f.state.now += 1000
  send({ id: 'actual-model-id', choices: [{ delta: { content: '你好' } }] })
  await vi.waitFor(async () => expect((await f.boot().view('a')).turns.at(-1)?.modelReadAt).toBe(new Date(f.state.now).toISOString()))
  const read = (await f.view()).turns.at(-1)!
  expect(read).toMatchObject({ id: input.id, pending: true, modelReadAt: new Date(f.state.now).toISOString() })
  expect(f.store.read().charges).toHaveLength(0)
  expect(f.store.read().account.budget.hold).toMatchObject({ stream: true, request: input.id })
  f.state.now += 1000
  send({ id: 'actual-model-id', choices: [{ delta: { content: '呀。' }, finish_reason: 'stop' }] })
  send({ id: 'actual-model-id', choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } })
  control.enqueue(encoder.encode('data: [DONE]\n\n'))
  expect(await promise).toMatchObject({ text: '你好呀。' })
  expect((await f.view()).turns.at(-1)).toMatchObject({ id: input.id, modelReadAt: read.modelReadAt, reply: { text: '你好呀。' } })
  expect(f.store.read().charges).toHaveLength(1)
  expect(request).toHaveBeenCalledOnce()
})

it('falls back once to known non-streaming only after a complete unsupported-stream refusal', async () => {
  const f = fixture()
  await f.adopt()
  const db = { aiModelConfig: { findFirst: async () => ({
    modelName: f.state.tariff!.model, baseUrl: 'https://yunshu.chevolink.com/v1', apiKeyCiphertext: 'fixture', provider: 'fixture',
  }) } }
  f.model.prepare.mockImplementation(draft => managedInkModel(db as never).prepare(draft))
  const close = vi.fn(async () => {})
  const denied = new Response(JSON.stringify({ error: { message: 'Unsupported parameter: stream_options', param: 'stream_options' } }), { status: 400 })
  const accepted = new Response(JSON.stringify({ id: 'one-receipt', usage: { prompt_tokens: 10, completion_tokens: 5 },
    choices: [{ finish_reason: 'stop', message: { content: '您好。' } }] }), { status: 200 })
  request.mockReset().mockResolvedValueOnce({ response: denied, close }).mockResolvedValueOnce({ response: accepted, close })
  expect((await f.say('你好')).text).toBe('您好。')
  expect(request.mock.calls.map(call => call[2].stream)).toEqual([true, false])
  expect(f.store.read().charges).toHaveLength(1)
  expect((await f.view()).turns.at(-1)?.modelReadAt).toBeTruthy()
})
