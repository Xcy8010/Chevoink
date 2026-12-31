// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

const account = vi.hoisted(() => ({ id: 'author' }))
vi.mock('@/store/useShellStore', () => ({ useShellStore: { getState: () => ({ sessionUser: account }) } }))
afterEach(() => {
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  ['reload', 'author', true],
  ['navigate', 'author', false],
  ['reload', 'other', false],
] as const)('a %s by %s gets only its own departing page stop rights', async (type, userId, authorized) => {
  vi.resetModules()
  account.id = 'author'
  const events = new EventTarget()
  vi.spyOn(window, 'addEventListener').mockImplementation(events.addEventListener.bind(events))
  const grant = { token: 'original', pending: true }
  const owner = await import('../../src/features/studio/agent/connection-owner')
  owner.connectionObservation('owned', grant)
  owner.connectionObservation('observed', { observerIndependent: true })
  expect(sessionStorage.length).toBe(0)
  events.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  expect(sessionStorage.length).toBe(0)
  events.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }))
  expect(sessionStorage.length).toBe(1)
  vi.resetModules()
  account.id = userId
  vi.stubGlobal('performance', { getEntriesByType: () => [{ type }], now: () => 0 })
  const next = await import('../../src/features/studio/agent/connection-owner')
  expect(next.connectionObservation('owned')).toEqual(authorized ? grant : undefined)
  expect(next.connectionObservation('observed')).toEqual(authorized ? { observerIndependent: true } : undefined)
  expect(sessionStorage.length).toBe(0)
})
