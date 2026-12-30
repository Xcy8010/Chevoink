import { useSyncExternalStore } from 'react'
import { isMobileClientPlatform } from './desktop-app'
import { isNativeApp } from './native-app'

const query = '(max-width:767px)'
export const isPhoneViewport = () => typeof window !== 'undefined' && (window.matchMedia?.(query).matches ?? window.innerWidth < 768)
export const isHandheldUI = () => isMobileClientPlatform() || isPhoneViewport()

/** Native Android tablet presentation only; physical screen dimensions remain
 * stable while the IME resizes the viewport. Match the native 600dp tablet
 * boundary without disabling its physical keyboard or affecting web menus. */
export const isNativeAndroidTablet = () => typeof window !== 'undefined' && isNativeApp()
  && /Android/i.test(navigator.userAgent) && Math.min(window.screen.width, window.screen.height) >= 600

export function subscribePhone(listener: () => void) {
  const media = window.matchMedia?.(query)
  media?.addEventListener?.('change', listener)
  return () => media?.removeEventListener?.('change', listener)
}

/** Studio presentation uses real device orientation, not the IME-resized
 * viewport height. Narrow native Android windows retain the pocket shell. */
export function isStudioPocketViewport() {
  if (isPhoneViewport()) return true
  if (typeof window === 'undefined' || !isNativeApp() || !/Android/i.test(navigator.userAgent)) return false
  const portrait = window.screen.orientation?.type?.startsWith('portrait')
    ?? (window.screen.height >= window.screen.width)
  return window.innerWidth < 1024 || portrait
}

export function subscribeStudioViewport(listener: () => void) {
  const unsubscribePhone = subscribePhone(listener)
  window.addEventListener('resize', listener)
  window.addEventListener('orientationchange', listener)
  const screenOrientation = window.screen.orientation
  screenOrientation?.addEventListener?.('change', listener)
  return () => {
    unsubscribePhone()
    window.removeEventListener('resize', listener)
    window.removeEventListener('orientationchange', listener)
    screenOrientation?.removeEventListener?.('change', listener)
  }
}

/** A synchronous layout decision, separate from the asynchronous native
 * status-bar ownership handshake. IME height and transient bars do not
 * determine which rail receives the fold control. */
export function isNativeAndroidTabletLandscape() {
  return isNativeAndroidTablet() && !isStudioPocketViewport()
}

export function useNativeAndroidTabletLandscape() {
  return useSyncExternalStore(subscribeStudioViewport, isNativeAndroidTabletLandscape, () => false)
}

export function usePocketViewport() {
  return useSyncExternalStore(subscribeStudioViewport, isStudioPocketViewport, () => false)
}
