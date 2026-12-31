// @vitest-environment jsdom
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useLiveConfiguration } from '@/app/live-configuration'
import { wakeInkConversation } from '@/features/ink-assistant/ink-studio-sync'
import { noticePreference, preferenceChanged } from '@/features/ink-assistant/notice-preference'
import { DEVICE_SELECTION_KEY, selectDevice } from '@/lib/auth-token'
import { useShellStore } from '@/store/useShellStore'

const sources: Stream[] = []
class Stream extends EventTarget {
  static CLOSED = 2
  readyState = 0
  onerror?: () => void
  onopen?: () => void
  close = vi.fn(() => { this.readyState = Stream.CLOSED })
  constructor(readonly url: string) { super(); sources.push(this) }
  fail(state = Stream.CLOSED) { this.readyState = state; this.onerror?.() }
  open() { this.readyState = 1; this.onopen?.() }
}

const wake = vi.fn()
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const online = () => window.dispatchEvent(new Event('online'))
const account = { status: 'authenticated', owner: 'a' }
let client: QueryClient
function mount() {
  return renderHook(({ status, owner }) => useLiveConfiguration(client, status, owner), { initialProps: account })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', Stream)
  vi.stubGlobal('BroadcastChannel', undefined)
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  window.addEventListener('chevoink:ink-updated', wake)
})
afterEach(() => {
  cleanup()
  client.clear()
  window.removeEventListener('chevoink:ink-updated', wake)
  wake.mockClear()
  sources.length = 0
  useShellStore.setState({ deviceSessionId: null })
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('backs off one CLOSED stream, reconciles the missed queue and inbox once, then resets the delay', async () => {
  const queryKey = ['agent-queue', 'session']
  const read = vi.fn(async () => 'updated')
  client.setQueryData(queryKey, 'old')
  const stop = new QueryObserver(client, { queryKey, queryFn: read }).subscribe(() => {})
  mount()
  for (const delay of [5, 10, 20, 40, 60, 60]) {
    const count = sources.length
    const last = sources[count - 1]
    last.fail()
    last.fail()
    last.open()
    last.dispatchEvent(new Event('ink'))
    last.dispatchEvent(new MessageEvent('ink-studio', { data: JSON.stringify({ id: 'late', sessionId: 'session' }) }))
    await tick(delay * 1000 - 1)
    expect(sources).toHaveLength(count)
    await tick(1)
    expect(sources).toHaveLength(count + 1)
  }
  expect(wake).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  sources[6].open()
  sources[6].open()
  await tick(100)
  expect(wake).toHaveBeenCalledOnce()
  expect(wake.mock.calls[0][0]).toMatchObject({ detail: 'reconnect' })
  expect(read).toHaveBeenCalledOnce()
  sources[6].fail()
  await tick(5_000)
  expect(sources).toHaveLength(8)
  stop()
})

it('leaves CONNECTING to the browser and resumes a terminal failure on network return', async () => {
  const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  mount()
  sources[0].open()
  sources[0].fail(0)
  online()
  await tick(65_000)
  expect(sources).toHaveLength(1)
  expect(sources[0].close).not.toHaveBeenCalled()
  sources[0].open()
  expect(wake).toHaveBeenCalledOnce()
  network.mockReturnValue(false)
  sources[0].fail()
  await tick(65_000)
  expect(sources).toHaveLength(1)
  network.mockReturnValue(true)
  online()
  online()
  sources[1].open()
  await tick(65_000)
  expect(sources).toHaveLength(2)
  expect(wake).toHaveBeenCalledTimes(2)
})

it('drops hidden retries unless page notifications are enabled and rechecks permission at retry time', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.stubGlobal('Notification', { permission: 'granted' })
  mount()
  sources[0].fail()
  visibility.mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  online()
  await tick(65_000)
  expect(sources).toHaveLength(1)
  localStorage.setItem(noticePreference('a'), 'page:' + 'a'.repeat(64))
  window.dispatchEvent(new Event(preferenceChanged))
  expect(sources[1].url).toMatch(/updates\?inkBackground=1$/)
  sources[1].open()
  sources[1].fail()
  vi.stubGlobal('Notification', { permission: 'denied' })
  await tick(65_000)
  expect(sources).toHaveLength(2)
  visibility.mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  expect(sources[2].url).toMatch(/updates$/)
})

it('retires stale retries and private events across account, device, guest and unmount transitions', async () => {
  const live = mount()
  sources[0].fail()
  live.rerender({ ...account, owner: 'b' })
  sources[1].fail()
  act(() => useShellStore.setState({ deviceSessionId: 'current' }))
  sources[2].fail()
  selectDevice('other')
  window.dispatchEvent(new StorageEvent('storage', { key: DEVICE_SELECTION_KEY }))
  expect(wakeInkConversation(client, 'session')).toBe(false)
  online()
  await tick(65_000)
  expect(sources).toHaveLength(3)
  live.rerender({ status: 'guest', owner: 'b' })
  for (const stream of sources) stream.dispatchEvent(new Event('ink'))
  expect(wake).not.toHaveBeenCalled()
  sources[3].fail()
  live.unmount()
  online()
  await tick(65_000)
  expect(sources).toHaveLength(4)
})
