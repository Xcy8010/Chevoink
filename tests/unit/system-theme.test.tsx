// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTheme } from '../../src/hooks/useTheme'
import { useShellStore } from '../../src/store/useShellStore'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  useShellStore.setState({ theme: 'system' })
})

it('follows live system changes until a local theme is chosen and resumes on returning to system', () => {
  let dark = true
  const changes = new EventTarget()
  vi.stubGlobal('matchMedia', () => ({
    matches: dark,
    addEventListener: changes.addEventListener.bind(changes),
    removeEventListener: changes.removeEventListener.bind(changes),
  }))
  const changeSystem = (next: boolean) => act(() => {
    dark = next
    changes.dispatchEvent(new Event('change'))
  })
  expect(useShellStore.getState().theme).toBe('system')
  const { result, unmount } = renderHook(() => useTheme())
  expect(result.current).toBe('dark')
  changeSystem(false)
  expect(result.current).toBe('light')
  act(() => useShellStore.getState().setTheme('light'))
  changeSystem(true)
  expect(result.current).toBe('light')
  expect(JSON.parse(localStorage.getItem('chevoink-shell')!).state.themePreference).toBe('light')
  act(() => useShellStore.getState().setTheme('system'))
  expect(result.current).toBe('dark')
  expect(JSON.parse(localStorage.getItem('chevoink-shell')!).state.themePreference).toBe('system')
  unmount()
})

it.each([
  [{ theme: 'light' }, 'system'],
  [{ theme: 'dark' }, 'dark'],
  [{ theme: 'light', themePreference: 'light' }, 'light'],
  [{ themePreference: 'dark' }, 'dark'],
])('hydrates the saved theme preference without changing other shell settings', async (state, expected) => {
  localStorage.setItem('chevoink-shell', JSON.stringify({ version: 0, state: { ...state as object, fullscreenEnabled: true } }))
  await useShellStore.persist.rehydrate()
  expect(useShellStore.getState().theme).toBe(expected)
  expect(useShellStore.getState().fullscreenEnabled).toBe(true)
})
