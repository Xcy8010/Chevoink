// @vitest-environment jsdom
import type { PropsWithChildren } from 'react'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import AppProviders from '../../src/app/AppProviders'
import * as notices from '../../src/features/notifications/use-agent-notifications'
import { inkApi } from '../../src/features/ink-assistant/ink-client'
import { requestJson } from '../../src/app/api-client'
import { DEVICE_SELECTION_KEY, selectDevice, selectedDevice } from '../../src/lib/auth-token'
import { ReadNetworkError } from '../../src/app/read-recovery'
import { useShellStore } from '../../src/store/useShellStore'

vi.mock('../../src/app/api-client', async original => ({ ...await original<typeof import('../../src/app/api-client')>(), requestJson: vi.fn() }))
vi.mock('../../src/components/layout/DeviceProvider', () => ({ DeviceProvider: ({ children }: PropsWithChildren) => children }))
vi.mock('../../src/features/site-content/StartupUpdatePrompt', () => ({ default: () => null }))
vi.mock('../../src/lib/native-app', () => ({ isNativeApp: () => false, restoreNativeSystemBarsToTheme: vi.fn() }))
vi.mock('../../src/features/home/reading-sync', () => ({ hydrateReadingSync: async () => false }))
let client: QueryClient
function CaptureClient() { client = useQueryClient(); return null }
const me = (deviceSessionId: string) => ({ deviceSessionId, user: { id: 'user-' + deviceSessionId } })
function boot() {
  // Both authenticated feeds can start before waitFor observes the verified
  // session. Keep their requests separate from the /me transport counter.
  vi.spyOn(notices, 'useAgentNotifications').mockImplementation(() => {})
  const identity = vi.spyOn(inkApi, 'identity').mockResolvedValue({
    epoch: 0, version: 0, profile: null, inbox: { epoch: 0, received: 0, seen: 0 },
  })
  render(<MemoryRouter><AppProviders><CaptureClient /></AppProviders></MemoryRouter>)
  return identity
}
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  client.clear()
  useShellStore.getState().setGuest()
  selectDevice(null)
  window.history.replaceState(null, '', '/')
  vi.mocked(requestJson).mockReset()
})

it.each(['same', 'changed', 'changed-twice'])('finishes concurrent initial hydration when another tab selects a login (%s)', async mode => {
  const requests: Array<(result: unknown) => void> = []
  vi.mocked(requestJson).mockImplementation(() => new Promise(resolve => requests.push(resolve)))
  const identity = boot()
  await waitFor(() => expect(requests).toHaveLength(1))
  selectDevice('second', 'user-second')
  await act(async () => requests[0](me(mode === 'same' ? 'second' : 'first')))
  if (mode !== 'same') {
    await waitFor(() => expect(requests).toHaveLength(2))
    if (mode === 'changed-twice') selectDevice('third', 'user-third')
    await act(async () => requests[1](me('second')))
  }
  const shell = useShellStore.getState()
  expect(shell.authStatus).toBe(mode === 'changed-twice' ? 'unavailable' : 'authenticated')
  expect(shell.sessionUser?.id).toBe(mode === 'changed-twice' ? undefined : 'user-second')
  expect(client.getQueryData(['community', 'me'])).toEqual(mode === 'changed-twice' ? undefined : me('second'))
  expect(selectedDevice()).toBe(mode === 'changed-twice' ? 'third' : 'second')
  expect(requestJson).toHaveBeenCalledTimes(mode === 'same' ? 1 : 2)
  expect(identity).toHaveBeenCalledTimes(mode === 'changed-twice' ? 0 : 1)
})

it('refreshes an already open guest tab for the latest verified device', async () => {
  window.history.replaceState(null, '', '/welcome')
  const requests: Array<(result: unknown) => void> = []
  vi.mocked(requestJson).mockImplementation(() => new Promise(resolve => requests.push(resolve)))
  const identity = boot()
  await waitFor(() => expect(requests).toHaveLength(1))
  await act(async () => requests[0]({ user: null }))
  expect(useShellStore.getState().authStatus).toBe('guest')
  const guestClient = client
  const signInElsewhere = (id: string) => {
    selectDevice(id, 'user-' + id)
    window.dispatchEvent(new StorageEvent('storage', { key: DEVICE_SELECTION_KEY }))
  }
  act(() => signInElsewhere('first'))
  act(() => signInElsewhere('second'))
  expect(requests).toHaveLength(3)
  await act(async () => requests[1](me('first')))
  expect(useShellStore.getState().authStatus).toBe('guest')
  expect(client).toBe(guestClient)
  expect(selectedDevice()).toBe('second')
  await act(async () => requests[2](me('second')))
  expect(useShellStore.getState().sessionUser?.id).toBe('user-second')
  expect(client).not.toBe(guestClient)
  expect(client.getQueryData(['community', 'me'])).toEqual(me('second'))
  expect(identity).toHaveBeenCalledTimes(1)
})

it('keeps a guest Studio session when a welcome-page login check returns after navigation', async () => {
  window.history.replaceState(null, '', '/account/plan')
  const requests: Array<(result: unknown) => void> = []
  vi.mocked(requestJson).mockImplementation(() => new Promise(resolve => requests.push(resolve)))
  const identity = boot()
  await waitFor(() => expect(requests).toHaveLength(1))
  await act(async () => requests[0]({ user: null }))
  selectDevice('other-tab', 'user-other-tab')
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: DEVICE_SELECTION_KEY })))
  expect(requests).toHaveLength(2)
  window.history.replaceState(null, '', '/studio')
  await act(async () => requests[1](me('other-tab')))
  expect(useShellStore.getState().authStatus).toBe('guest')
  expect(selectedDevice()).toBe('other-tab')
  expect(identity).not.toHaveBeenCalled()
})

it('silently re-verifies the same session when a startup network failure recovers online', async () => {
  vi.mocked(requestJson).mockRejectedValueOnce(new ReadNetworkError(new TypeError('offline')))
    .mockResolvedValueOnce(me('device-recovered'))
  selectDevice('device-recovered', 'user-device-recovered')
  boot()
  await waitFor(() => expect(useShellStore.getState().authStatus).toBe('unavailable'))
  act(() => window.dispatchEvent(new Event('online')))
  await waitFor(() => expect(useShellStore.getState().sessionUser?.id).toBe('user-device-recovered'))
  expect(useShellStore.getState().authStatus).toBe('authenticated')
  expect(requestJson).toHaveBeenCalledTimes(2)
  expect(vi.mocked(requestJson).mock.calls.map(([path]) => path)).toEqual(['/api/users/me', '/api/users/me'])
  expect(notices.useAgentNotifications).toHaveBeenLastCalledWith('user-device-recovered', 'device-recovered')
})