import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canNativeSearch, nativeWebSearch, readNativeSearch } from '../../api/lib/native-web-search.js'
import { env } from '../../api/config/env.js'

const post = vi.hoisted(() => vi.fn())
vi.mock('undici', async original => ({ ...await original<typeof import('undici')>(), fetch: post }))

const route = { model: 'claude-haiku-5-5-0注入', provider: 'YY2IMG_YunShu', providerBaseUrl: 'https://yunshu.chevolink.com/v1', apiKey: 'fixture-key' }
const original = env.webSearchProvider
const testUrl = 'https://weather.example.com/cz'
const use = { type: 'server_tool_use', id: 'tool', name: 'web_search' }
const page = { type: 'web_search_result', title: '常州天气', url: testUrl }
const results = { type: 'web_search_tool_result', tool_use_id: use.id, content: [
  { ...page, url: 'http://127.0.0.1/private' }, { ...page, url: 'https://other.example.com/' }, page, page,
] }
const text = { type: 'text', text: '常州今天晴。[详情](https://unverified.example.com/)', citations: [{ url: testUrl, cited_text: '常州 晴' }] }
const receipt = { id: 'reply', content: [use, results, text], usage: { server_tool_use: { web_search_requests: 1 } } }
beforeEach(() => { env.webSearchProvider = 'auto'; post.mockReset() })
afterEach(() => { env.webSearchProvider = original })

describe('native web result provenance', () => {
  it('requires positive usage, a matching tool-use ID and public search rows', () => {
    expect(() => readNativeSearch({ ...receipt, usage: { server_tool_use: { web_search_requests: 0 } } }, 2)).toThrow()
    for (const content of [[text], [use, { ...results, tool_use_id: 'different' }, text],
      [use, { ...results, content: [results.content[0]] }, text]]) {
      expect(() => readNativeSearch({ ...receipt, content }, 2)).toThrow()
    }
  })
  it('distinguishes a linked empty result from a missing receipt', () => {
    expect(readNativeSearch({ ...receipt, content: [use, { ...results, content: [] }] }, 2)).toEqual({ results: [], answer: '' })
  })
  it('prioritises matched citations and removes duplicate and unverified links', () => {
    const parsed = readNativeSearch(receipt, 8)
    expect(parsed.results).toHaveLength(2)
    expect(parsed.results[0]).toEqual({ title: page.title, url: testUrl, snippet: '常州 晴' })
    expect(parsed.answer).toContain('常州今天晴')
    expect(JSON.stringify(parsed)).not.toMatch(/127\.0\.0\.1|unverified/u)
    expect(readNativeSearch(receipt, 1).results).toEqual(parsed.results.slice(0, 1))
  })
  it('does not pass generated prose off as page text without a source excerpt', () => {
    const parse = (url: string) => readNativeSearch({ ...receipt, content: [use, results, { ...text, citations: [{ url }] }] }, 2)
    expect(parse(testUrl).results[0].snippet).toBe(page.title)
    expect(parse('https://unrelated.example.com/').answer).toBe('')
  })
})

describe('native search transport', () => {
  const run = (signal = new AbortController().signal) => nativeWebSearch(route, '常州天气', 2, signal)
  it('requires a verified route, a key and an enabled switch before dispatch', async () => {
    expect(canNativeSearch({ ...route, provider: 'deepseek_YunShu', providerBaseUrl: route.providerBaseUrl + '/' })).toBe(true)
    for (const patch of [{ provider: 'unverified' }, { model: 'other' }, { providerBaseUrl: route.providerBaseUrl + '/proxy' }, { apiKey: ' ' }]) {
      expect(await nativeWebSearch({ ...route, ...patch }, '天气', 2, new AbortController().signal)).toBeNull()
    }
    env.webSearchProvider = 'disabled'
    expect(await run()).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })
  it('sends one bounded Anthropic search without redirects and preserves usage evidence', async () => {
    post.mockResolvedValueOnce(Response.json(receipt))
    const record = vi.fn()
    const signal = new AbortController().signal
    const result = await nativeWebSearch(route, '常州天气', 2, signal, { receipt: record })
    expect(result?.results[0].url).toBe(testUrl)
    expect(record).toHaveBeenCalledWith(receipt.id, receipt.usage)
    expect(post).toHaveBeenCalledOnce()
    const [endpoint, init] = post.mock.calls[0]
    expect(endpoint).toBe(route.providerBaseUrl + '/messages')
    expect(init).toMatchObject({ method: 'POST', signal, redirect: 'error', headers: { 'x-api-key': route.apiKey, 'anthropic-version': '2023-06-01' } })
    expect(init.headers).not.toHaveProperty('Authorization')
    expect(JSON.parse(init.body)).toMatchObject({ model: route.model, tools: [{ name: 'web_search', max_uses: 1 }],
      messages: [{ role: 'user', content: expect.stringContaining('常州天气') }] })
  })
  it.each([404, 405, 501, 400])('allows one fallback only for a known unsupported response %i', async status => {
    post.mockResolvedValueOnce(Response.json({ error: { code: 'unsupported_tool' } }, { status }))
    expect(await run()).toBeNull()
    expect(post).toHaveBeenCalledOnce()
  })
  it.each([400, 429, 500, 200])('keeps an unverified response %i uncertain without retry', async status => {
    post.mockResolvedValueOnce(Response.json({ error: { code: 'unknown' } }, { status }))
    await expect(run()).rejects.toThrow()
    expect(post).toHaveBeenCalledOnce()
  })
  it('propagates timeout without retry or fallback', async () => {
    post.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'))
    await expect(run()).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(post).toHaveBeenCalledOnce()
  })
})
