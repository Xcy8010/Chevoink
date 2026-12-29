// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReadNetworkError } from '@/app/read-recovery'
import { ApiClientError, requestJson } from '@/app/api-client'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { selectDevice } from '@/lib/auth-token'

const ok = () => Response.json({ success: true, data: { value: 'kept' } })
const failure = (status: number, code: string) => Response.json({ success: false, error: { code, message: code } }, { status })
const originalOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine')
const setOnline = (value: boolean) => Object.defineProperty(navigator, 'onLine', { configurable: true, value })

beforeEach(() => { vi.useFakeTimers(); setOnline(true); selectDevice(null) })
afterEach(() => {
  getSessionQueryScope().client.clear()
  selectDevice(null)
  if (originalOnline) Object.defineProperty(navigator, 'onLine', originalOnline)
  else Reflect.deleteProperty(navigator, 'onLine')
  vi.useRealTimers(); vi.unstubAllGlobals()
})

it('recovers a failed GET connection and an interrupted response body without repeating a query', async () => {
  const fetch = vi.fn()
    .mockRejectedValueOnce(new TypeError('network disconnected'))
    .mockResolvedValueOnce({ status: 200, ok: true, text: async () => { throw new TypeError('body interrupted') } })
    .mockResolvedValueOnce(ok())
  vi.stubGlobal('fetch', fetch)
  const pending = requestJson<{ value: string }>('/api/example')
  await vi.advanceTimersByTimeAsync(1350)
  await expect(pending).resolves.toEqual({ value: 'kept' })
  expect(fetch).toHaveBeenCalledTimes(3)
})

it.each([
  [502, undefined], [503, 'DATABASE_UNAVAILABLE'], [500, 'INTERNAL_SERVER_ERROR'],
] as const)('recovers transient gateway/server response %s (%s)', async (status, code) => {
  const fetch = vi.fn().mockResolvedValueOnce(code ? failure(status, code) : new Response('<html>proxy</html>', { status })).mockResolvedValueOnce(ok())
  vi.stubGlobal('fetch', fetch)
  const pending = requestJson('/api/example', { method: 'GET' })
  await vi.advanceTimersByTimeAsync(350)
  await expect(pending).resolves.toEqual({ value: 'kept' })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it.each([
  [401, 'AUTH_SESSION_IDLE'], [403, 'AUTH_PHONE_VERIFICATION_REQUIRED'], [429, 'RATE_LIMITED'],
  [500, 'BUSINESS_FAILED'], [502, 'AI_PROVIDER_SERVICE_UNAVAILABLE'], [503, 'AI_PROVIDER_QUOTA_EXCEEDED'],
  [404, 'NOT_FOUND'],
] as const)('does not replay a read with terminal business response %s', async (status, code) => {
  const fetch = vi.fn().mockResolvedValue(failure(status, code))
  vi.stubGlobal('fetch', fetch)
  await expect(requestJson('/api/example')).rejects.toMatchObject({ status, code })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it.each(['POST','PUT','PATCH','DELETE'])('never repeats a write on unknown network result (%s)', async method => {
  const fetch = vi.fn().mockRejectedValue(new TypeError('lost result'))
  vi.stubGlobal('fetch', fetch)
  await expect(requestJson('/api/example', { method, body: JSON.stringify({ requestId: 'same' }) })).rejects.toBeInstanceOf(TypeError)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('leaves a read observer that already owns its recovery with one request', async () => {
  const fetch = vi.fn().mockRejectedValue(new TypeError('lost'))
  vi.stubGlobal('fetch', fetch)
  await expect(requestJson('/api/example', undefined, { retryRead: false })).rejects.toBeInstanceOf(TypeError)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('waits a short offline interval and resumes the original GET on online', async () => {
  setOnline(false)
  const fetch = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(ok())
  vi.stubGlobal('fetch', fetch)
  const pending = requestJson('/api/example')
  await vi.advanceTimersByTimeAsync(1200)
  expect(fetch).toHaveBeenCalledTimes(1)
  setOnline(true);window.dispatchEvent(new Event('online'))
  await expect(pending).resolves.toEqual({ value: 'kept' })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('ends a sustained offline wait rather than running an unbounded retry loop', async () => {
  setOnline(false)
  const fetch = vi.fn().mockRejectedValue(new TypeError('offline'))
  vi.stubGlobal('fetch', fetch)
  const pending = requestJson('/api/example')
  const rejected = expect(pending).rejects.toBeInstanceOf(ReadNetworkError)
  await vi.advanceTimersByTimeAsync(8000)
  await rejected
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('cancels the backoff using the original caller signal', async () => {
  const fetch = vi.fn().mockRejectedValue(new TypeError('network'))
  vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  const pending = requestJson('/api/example', { signal: controller.signal })
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(50)
  controller.abort()
  await rejected
  await vi.advanceTimersByTimeAsync(2000)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('does not deliver a retried request under another selected device/account', async () => {
  selectDevice('device-a', 'user-a')
  const fetch = vi.fn().mockRejectedValue(new TypeError('network'))
  vi.stubGlobal('fetch', fetch)
  const pending = requestJson('/api/example')
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(50)
  selectDevice('device-b', 'user-b')
  await vi.advanceTimersByTimeAsync(350)
  await rejected
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('TanStack retains prior data and does not multiply the underlying read recovery', async () => {
  const client = getSessionQueryScope().client
  const key = ['read-recovery-test']
  client.setQueryData(key, { value: 'old' })
  const fetch = vi.fn().mockRejectedValue(new TypeError('network'))
  vi.stubGlobal('fetch', fetch)
  const pending = client.fetchQuery({ queryKey:key, queryFn:({signal})=>requestJson('/api/example',{signal}), staleTime:0 })
  const rejected = expect(pending).rejects.toBeInstanceOf(ReadNetworkError)
  expect(client.getQueryData(key)).toEqual({ value:'old' })
  await vi.advanceTimersByTimeAsync(1350)
  await rejected
  expect(client.getQueryData(key)).toEqual({ value:'old' })
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('preserves the typed 503 error and Retry-After rather than retrying ahead of its window', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({success:false,error:{code:'DATABASE_UNAVAILABLE',message:'wait'}}),{status:503,headers:{'Retry-After':'60'}}))
  vi.stubGlobal('fetch', fetch)
  await expect(requestJson('/api/example')).rejects.toBeInstanceOf(ApiClientError)
  expect(fetch).toHaveBeenCalledTimes(1)
})