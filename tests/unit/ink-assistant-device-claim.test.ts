// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createElement, type PropsWithChildren } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { inkApi } from '@/features/ink-assistant/ink-client'
import * as context from '@/features/ink-assistant/ink-context'
import { cancelInkSettings, prepareInkSettings } from '@/features/ink-assistant/ink-device-settings'
import { useInkThread } from '@/features/ink-assistant/use-ink-thread'
import { useShellStore } from '@/store/useShellStore'
import type { User } from '../../shared/contracts'
import type { InkView } from '../../shared/contracts/ink-assistant'
import type { DeviceResolution } from '../../shared/ink-device-plan'
import { approval } from './ink-assistant-device.fixture.js'

const shell = useShellStore.getState()
const owner = 'device-claim'
const view: InkView = { profile: { name: '小墨', look: 'ink' }, epoch: 0, version: 1, turns: [],
  inbox: { epoch: 0, received: 0, seen: 0 }, silence: null }
const wrapper = ({ children }: PropsWithChildren) =>
  createElement(QueryClientProvider, { client: getSessionQueryScope().client }, children)

function pending() {
  const ink = { owner, identity: view, binding: { current: null }, refresh: vi.fn(), updated: vi.fn() } as unknown as context.InkSessionState
  const request = crypto.randomUUID()
  const offer = { text: '', deviceOffer: { request, epoch: 0, nonce: crypto.randomUUID() } }
  const make = () => prepareInkSettings(ink, { kind: 'chat', text: '切换到深色主题。' }, '小墨', request)
  const granted: DeviceResolution = { state: 'granted', grant: approval(request, 0, { patch: { theme: 'dark' } }).devicePlan! }
  return { ink, request, offer, make, granted }
}
beforeEach(() => {
  useShellStore.setState({ theme: 'system', authStatus: 'authenticated', sessionUser: { id: owner } as User, deviceSessionId: crypto.randomUUID() })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  getSessionQueryScope().client.removeQueries({ queryKey: ['ink', owner] })
  useShellStore.setState(shell, true)
})

it('claims once across repeated receipts and reads back the actual theme', async () => {
  const f = pending()
  const decision = vi.spyOn(inkApi, 'device').mockResolvedValue(f.granted)
  const { prepare } = f.make()
  const a = prepare!(f.offer)
  const b = prepare!(f.offer)
  expect(await b).toBe(await a)
  expect(await prepare!(f.offer)).toBe(await a)
  expect(await a).toMatchObject({ device: { modified: true, theme: 'dark' } })
  expect(decision).toHaveBeenCalledExactlyOnceWith({ kind: 'claim', ...f.offer.deviceOffer })
  expect(useShellStore.getState().theme).toBe('dark')
})

it.each(['denied', 'lost', 'wrong request', 'login changed', 'stopped during claim'])(
  'never writes or repeats the exchange after %s', async mode => {
    const f = pending()
    const { prepare } = f.make()
    const exchange = vi.spyOn(inkApi, 'device').mockImplementation(async decision => {
      if (decision.kind === 'cancel') return { state: 'delivered' }
      if (mode === 'denied') return { state: 'cancelled' }
      if (mode === 'lost') throw Error('unknown')
      if (mode === 'wrong request') return pending().granted
      if (mode === 'login changed') useShellStore.setState({ deviceSessionId: crypto.randomUUID() })
      return f.granted
    })
    const issued = prepare!(f.offer)
    if (mode === 'stopped during claim') await cancelInkSettings(f.ink, f.request, 0)
    if (mode === 'lost') {
      await expect(issued).rejects.toThrow('unknown')
      await expect(prepare!(f.offer)).rejects.toThrow('unknown')
    } else {
      expect(await issued).toBeUndefined()
      expect(await prepare!(f.offer)).toBeUndefined()
    }
    expect(exchange.mock.calls.filter(([d]) => d.kind === 'claim')).toHaveLength(1)
    expect(useShellStore.getState().theme).toBe('system')
  })

it('offers the cancellation control during delivery, fences the specific request before awaiting the server and leaves other work alone', async () => {
  const f = pending()
  const next = pending()
  const late = f.make()
  const page = { ...view, cancellableDevice: f.request }
  vi.spyOn(context, 'useInk').mockReturnValue(f.ink)
  vi.spyOn(inkApi, 'view').mockResolvedValue(page)
  let finish!: (value: DeviceResolution) => void
  const exchange = vi.spyOn(inkApi, 'device').mockImplementationOnce(() => new Promise<DeviceResolution>(resolve => { finish = resolve }))
    .mockResolvedValue(next.granted)
  const hook = renderHook(() => useInkThread(), { wrapper })
  await waitFor(() => expect(hook.result.current.cancelDevice).toBeDefined())
  act(() => { void hook.result.current.cancelDevice!(); void hook.result.current.cancelDevice!() })
  expect(hook.result.current.deviceBusy).toBe(true)
  expect(await late.prepare!(f.offer)).toBeUndefined()
  expect(await f.make().prepare!(f.offer)).toBeUndefined()
  expect(useShellStore.getState().theme).toBe('system')
  expect(exchange).toHaveBeenCalledExactlyOnceWith({ kind: 'cancel', request: f.request, epoch: 0 })
  await act(async () => { finish({ state: 'cancelled' }) })
  expect(hook.result.current.notice).toContain('已取消')
  await act(async () => { await next.make().prepare!(next.offer) })
  expect(useShellStore.getState().theme).toBe('dark')
})
