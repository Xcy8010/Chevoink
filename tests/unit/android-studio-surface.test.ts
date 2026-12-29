// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAndroidStudioSurface } from '@/features/studio/mobile/use-android-studio-surface'

const registration = vi.hoisted(() => ({ mount: vi.fn(), release: vi.fn(), restore: vi.fn() }))
vi.mock('@/lib/native-app', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/native-app')>(),
  registerNativeSystemSurface: registration.mount,
  restoreNativeSystemBarsToTheme: registration.restore,
}))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  document.body.replaceChildren()
})

it.each(['Android Mobile', 'iPhone ChevoinkApp/1.0.0', 'ChevoinkDesktop/1.0.0'])('keeps %s unchanged', agent => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  renderHook(() => useAndroidStudioSurface('route', 'editor', false, false))
  expect(registration.mount).not.toHaveBeenCalled()
  expect(document.documentElement.hasAttribute('data-studio-android')).toBe(false)
})

it('uses the bottom surface independently of the header, and releases it on exit', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.0')
  registration.mount.mockReturnValue(registration.release)
  const host = document.createElement('main')
  host.dataset.studioRoute = 'true'
  const glass = document.createElement('div')
  host.append(glass)
  host.style.backgroundColor = '#212121'
  document.body.append(host)
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [glass, host] })
  try {
    const ui = renderHook(() => useAndroidStudioSurface('route', 'assistant', false, false))
    const [resolve, edge] = registration.mount.mock.calls[0]
    expect(edge).toBe('bottom')
    expect(resolve()).toEqual({ backgroundColor: '#212121', dark: true, studio: true })
    glass.style.backgroundColor = '#f8f8f8'
    expect(resolve()).toEqual({ backgroundColor: '#f8f8f8', dark: false, studio: true })
    host.remove()
    expect(resolve()).toBeNull()
    ui.unmount()
    expect(registration.release).toHaveBeenCalledOnce()
    expect(document.documentElement.hasAttribute('data-studio-android')).toBe(false)
  } finally { Reflect.deleteProperty(document, 'elementsFromPoint') }
})
