// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { isNativeAndroidTabletLandscape, useNativeAndroidTabletLandscape } from '@/lib/handheld'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function device(width: number, height: number, viewport: number, native = true) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(native ? 'Android ChevoinkApp/1.0.21' : 'Android Chrome/130')
  vi.stubGlobal('screen', { width, height })
  vi.stubGlobal('innerWidth', viewport)
}

it('selects the native landscape tablet rail synchronously without waiting for a bridge response', () => {
  device(1280, 800, 1280)
  expect(isNativeAndroidTabletLandscape()).toBe(true)
  const { result } = renderHook(useNativeAndroidTabletLandscape)
  expect(result.current).toBe(true)
  act(() => { vi.stubGlobal('innerHeight', 430); window.dispatchEvent(new Event('resize')) })
  expect(result.current).toBe(true)
  act(() => { vi.stubGlobal('screen', { width: 800, height: 1280 }); vi.stubGlobal('innerWidth', 800); window.dispatchEvent(new Event('orientationchange')) })
  expect(result.current).toBe(false)
  act(() => { vi.stubGlobal('screen', { width: 1280, height: 800 }); vi.stubGlobal('innerWidth', 1280); window.dispatchEvent(new Event('orientationchange')) })
  expect(result.current).toBe(true)
  act(() => { vi.stubGlobal('innerWidth', 900); window.dispatchEvent(new Event('resize')) })
  expect(result.current).toBe(false)
})

it('does not move the ordinary web or physically small landscape phone rail', () => {
  device(1280, 800, 1280, false)
  expect(isNativeAndroidTabletLandscape()).toBe(false)
  device(1280, 411, 1280)
  expect(isNativeAndroidTabletLandscape()).toBe(false)
})