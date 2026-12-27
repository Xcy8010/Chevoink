// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDeviceAgentExecution } from '../../src/features/studio/agent/useDeviceAgentExecution.js'
import { deviceExecutionClientHeaders, notifyDeviceStop, useDeviceHealth, wakeDeviceExecution } from '../../src/features/studio/agent/device-execution-client.js'
import type { createDeviceHost } from '../../src/features/studio/agent/device-execution-host.js'

const mocks = vi.hoisted(() => {
  const state = { userId: 'author', session: 'phone', token: 'one', device: true, cloud: true, android: false, desktop: false }
  const selection = { id: 'phone', userId: 'author' }
  const invoke = vi.fn(async (op: string, _args?: unknown) => op === 'desktop_get_info' ? { deviceAgentBackground: 1 } : null)
  const host = vi.fn((options: Parameters<typeof createDeviceHost>[0]) => {
    options.status('starting')
    return {
      ready: vi.fn(async () => { options.status('ready'); return true }),
      close: vi.fn(), authenticate: vi.fn(), intent: vi.fn(), wake: vi.fn(),
    }
  })
  return { state, selection, host, invoke }
})
vi.mock('@/store/useShellStore', () => ({ useShellStore: { getState: () => ({
  sessionUser: { id: mocks.state.userId }, deviceSessionId: mocks.state.session,
}) } }))
vi.mock('@/app/api-base', () => ({ buildApiUrl: (url: string) => url }))
vi.mock('@/lib/auth-token', () => ({
  SESSION_TOKEN_EVENT: 'credential', SESSION_TOKEN_KEY: 'token', DEVICE_SELECTION_KEY: 'device',
  buildAuthHeader: () => ({ Authorization: 'Bearer ' + mocks.state.token }),
  readDeviceSelection: () => mocks.selection,
}))
vi.mock('@/lib/native-app', () => ({ isNativeApp: () => mocks.state.android }))
vi.mock('@/lib/desktop-app', () => ({ isWindowsDesktopApp: () => mocks.state.desktop }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('../../src/features/app-releases/bootstrap', () => ({
  appReleaseSupports: (flag: string) => flag === 'agentDeviceRuntime' ? mocks.state.device : mocks.state.cloud,
}))
vi.mock('../../src/features/studio/agent/device-execution-host', () => ({ createDeviceHost: mocks.host }))

const mount = () => renderHook(() => useDeviceAgentExecution(mocks.state.userId, mocks.state.session))
const fire = (type: string) => act(() => { window.dispatchEvent(new Event(type)) })
const mode = 'X-Chevoink-Agent-Execution'
const fetcher = vi.fn<typeof fetch>()
const admitted = (alreadyAdmitted: boolean) => Response.json({ success: true, data: { alreadyAdmitted } })
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetcher.mockReset())
  Object.assign(mocks.state, { userId: 'author', session: 'phone', token: 'one', device: true, cloud: true, android: false, desktop: false })
  Object.assign(mocks.selection, { id: 'phone', userId: 'author' })
  document.documentElement.dataset.appRelease = 'release'
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.appRelease
})

it('keeps one scheduler across auth rotation, online, BFCache, intent and page wake events', async () => {
  const page = mount()
  expect(mocks.host).toHaveBeenCalledTimes(1)
  const first = mocks.host.mock.results[0].value
  expect(mocks.host.mock.calls[0][0].headers).toMatchObject({ Authorization: 'Bearer one', 'X-Chevoink-Device': 'phone' })
  expect(await deviceExecutionClientHeaders()).toEqual({ [mode]: '1' })
  mocks.state.token = 'two'
  fire('credential')
  await vi.advanceTimersByTimeAsync(0)
  expect(first.authenticate).toHaveBeenCalledWith({ Authorization: 'Bearer two', 'X-Chevoink-Device': 'phone' })
  fire('online')
  document.dispatchEvent(new Event('resume'))
  wakeDeviceExecution({})
  expect(first.wake).toHaveBeenCalledTimes(3)
  notifyDeviceStop({ state: 'pending', runId: 'run' })
  expect(first.intent).toHaveBeenCalledWith({ state: 'pending', runId: 'run' })
  fire('pagehide')
  expect(first.close).toHaveBeenCalledOnce()
  fire('online')
  wakeDeviceExecution({})
  expect(mocks.host).toHaveBeenCalledOnce()
  fire('pageshow')
  expect(mocks.host).toHaveBeenCalledTimes(2)
  expect(mocks.host.mock.calls[1][0].pending).toEqual(new Set(['run']))
  notifyDeviceStop({ state: 'stopped', runId: 'run' })
  expect(mocks.host.mock.calls[1][0].pending.size).toBe(0)
  page.unmount()
  fire('pageshow')
  expect(mocks.host).toHaveBeenCalledTimes(2)
  expect(await deviceExecutionClientHeaders()).toEqual({ [mode]: '1;device=unavailable' })
})

it('invalidates a pending readiness receipt when another tab selects a different user', async () => {
  const page = mount()
  const gate = Promise.withResolvers<boolean>()
  const first = mocks.host.mock.results[0].value
  first.ready.mockImplementationOnce(() => gate.promise)
  const pending = deviceExecutionClientHeaders()
  mocks.selection.userId = 'other'
  window.dispatchEvent(new StorageEvent('storage', { key: 'device' }))
  expect(first.close).toHaveBeenCalledOnce()
  gate.resolve(true)
  await expect(pending).rejects.toThrow('重新登录')
  mocks.state.userId = 'other'
  page.rerender()
  expect(await deviceExecutionClientHeaders()).toEqual({ [mode]: '1' })
  expect(mocks.host).toHaveBeenCalledTimes(2)
  const health = renderHook(() => useDeviceHealth())
  act(() => mocks.host.mock.calls[0][0].status('offline'))
  expect(health.result.current).toBe('ready')
})

it('does not start a disabled runtime on stale probe resolution or admit a new device task for a cloud-only release', async () => {
  mocks.state.device = false
  const response = Promise.withResolvers<Response>()
  fetcher.mockReturnValueOnce(response.promise).mockResolvedValueOnce(admitted(false)).mockResolvedValueOnce(admitted(true))
  mount()
  expect(fetcher.mock.calls[0][0]).toBe('/api/agent/device-runs?resume=1')
  expect(await deviceExecutionClientHeaders()).toEqual({ [mode]: '1;device=unavailable' })
  fire('pagehide')
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
  response.resolve(admitted(true))
  await vi.advanceTimersByTimeAsync(0)
  fire('pageshow')
  await vi.advanceTimersByTimeAsync(0)
  expect(mocks.host).not.toHaveBeenCalled()
  fire('online')
  await vi.advanceTimersByTimeAsync(0)
  expect(mocks.host).toHaveBeenCalledOnce()
  expect(await deviceExecutionClientHeaders()).toEqual({ [mode]: '1;device=unavailable' })
})

it('reconciles a failed resume probe with backoff and leaves no probe after logout', async () => {
  mocks.state.device = false
  mocks.state.cloud = false
  fetcher.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(admitted(true))
  const page = mount()
  await vi.advanceTimersByTimeAsync(29_999)
  expect(fetcher).toHaveBeenCalledOnce()
  expect(await deviceExecutionClientHeaders()).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  expect(mocks.host).toHaveBeenCalledOnce()
  page.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('acknowledges Android ticks without restarting after a native stop', async () => {
  mocks.state.android = true
  const bridge = { postMessage: vi.fn(), onmessage: null as ((e: MessageEvent<string>) => void) | null }
  vi.stubGlobal('ChevoinkDeviceAgent', bridge)
  mount()
  expect(await deviceExecutionClientHeaders()).toEqual({ [mode]: '1' })
  bridge.onmessage?.(new MessageEvent('message', { data: 'tick' }))
  expect(mocks.host.mock.results[0].value.wake).toHaveBeenCalledWith(false)
  bridge.onmessage?.(new MessageEvent('message', { data: 'stop' }))
  fire('pageshow')
  expect(await deviceExecutionClientHeaders(true)).toEqual({ [mode]: '1;device=unavailable' })
  expect(await deviceExecutionClientHeaders()).toEqual({ [mode]: '1;device=unavailable' })
  expect(bridge.onmessage).toBeNull()
  expect(bridge.postMessage.mock.calls.flat()).toEqual(['start', 'ack', 'stop'])
  expect(mocks.host).toHaveBeenCalledOnce()
})

it('removes Windows session ownership at native stop and ignores late ticks', async () => {
  mocks.state.desktop = true
  mount()
  await vi.advanceTimersByTimeAsync(0)
  expect(mocks.invoke).toHaveBeenCalledWith('desktop_set_device_agent_session', { deviceId: 'phone' })
  fire('chevoink:desktop-device-agent-tick')
  const accepting = deviceExecutionClientHeaders()
  fire('chevoink:desktop-device-agent-stop')
  expect(await accepting).toEqual({ [mode]: '1;device=unavailable' })
  expect(await deviceExecutionClientHeaders(true)).toEqual({ [mode]: '1;device=unavailable' })
  await vi.advanceTimersByTimeAsync(0)
  fire('chevoink:desktop-device-agent-tick')
  expect(mocks.invoke).toHaveBeenLastCalledWith('desktop_set_device_agent_session', { deviceId: null })
  expect(mocks.host.mock.results[0].value.wake).toHaveBeenCalledTimes(1)
})
