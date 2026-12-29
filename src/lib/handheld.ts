import { useSyncExternalStore } from 'react'
import { isMobileClientPlatform } from './desktop-app'
import { isNativeApp } from './native-app'

const query = '(max-width:767px)'
export const isPhoneViewport = () => typeof window !== 'undefined' && (window.matchMedia?.(query).matches ?? window.innerWidth < 768)
export const isHandheldUI = () => isMobileClientPlatform() || isPhoneViewport()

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

export function usePocketViewport() {
  return useSyncExternalStore(subscribeStudioViewport, isStudioPocketViewport, () => false)
}
