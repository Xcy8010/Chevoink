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
