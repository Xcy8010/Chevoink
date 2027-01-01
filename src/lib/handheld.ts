import { useSyncExternalStore } from 'react'
import { isMobileClientPlatform } from './desktop-app'
import { isNativeApp, type ImmersiveInsets } from './native-app'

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

const desktopWidth = 1024
export function isStudioMediumWindow() {
  return typeof window !== 'undefined' && window.innerWidth >= 600 && window.innerWidth < desktopWidth
}

/** Studio presentation uses real device orientation, not the IME-resized
 * viewport height. Narrow native Android windows retain the pocket shell. */
export function isStudioPocketViewport() {
  if (typeof window === 'undefined') return false
  // Studio has just two shells. Keep the global 768px phone breakpoint for
  // other routes, but don't leave a third header between phone and desktop.
  if (window.innerWidth < desktopWidth) return true
  if (!isNativeApp() || !/Android/i.test(navigator.userAgent)) return false
  return window.screen.orientation?.type?.startsWith('portrait')
    ?? (window.screen.height >= window.screen.width)
}

type FoldLayout = NonNullable<ImmersiveInsets['foldLayout']>
let nativeLayout: FoldLayout | undefined
const layoutListeners = new Set<() => void>()

// Insets can settle after resize, or change the window class without a resize.
// An explicit 'none' also covers multi-window mode and narrow outer displays.
export function setNativeFoldLayout(value: FoldLayout | undefined) {
  const next = value === 'regular' || value === 'compact' || value === 'none' ? value : undefined
  if (nativeLayout === next) return
  nativeLayout = next
  for (const listener of layoutListeners) listener()
}

// A wide cover is still a phone-sized screen. Require an actual touch display
// and its stable dimensions, not a keyboard-shortened viewport or desktop pane.
export function foldLayout(): FoldLayout {
  if (typeof window === 'undefined') return 'none'
  const { innerWidth: width, screen } = window
  if (width < 380 || width >= desktopWidth) return 'none'
  if (nativeLayout !== undefined && isNativeApp() && /Android/i.test(navigator.userAgent)) return nativeLayout
  const touch = isMobileClientPlatform() || window.matchMedia?.('(pointer: coarse)').matches
  if (!touch) return 'none'
  // A one-pixel discrepancy is normal on a fractional-density WebView.
  const height = Math.abs(screen.width - width) <= 2 ? screen.height
    : Math.abs(screen.height - width) <= 2 ? screen.width : 0
  if (!height) return 'none'
  const short = Math.min(width, height)
  const long = Math.max(width, height)
  const ratio = long / short
  if (short < 600) {
    const wide = ratio >= 1.25 && (ratio <= 1.65 || (short >= 480 && ratio <= 1.85))
    return wide && short >= 380 && long >= 540 ? 'compact' : 'none'
  }
  // Near-square inner displays work in both rotations. On the tall inner
  // portrait display, keep the phone's horizontal tab bar.
  return width >= 600 && height >= 480 && width / height >= 0.85 ? 'regular' : 'none'
}

export function isFoldLayout() {
  return foldLayout() !== 'none'
}

export function useFoldWindow() {
  return useSyncExternalStore(subscribeStudioViewport, foldLayout, () => 'none' as const)
}

export function useFoldLayout() {
  return useSyncExternalStore(subscribeStudioViewport, isFoldLayout, () => false)
}

export function subscribeStudioViewport(listener: () => void) {
  const unsubscribePhone = subscribePhone(listener)
  layoutListeners.add(listener)
  window.addEventListener('resize', listener)
  window.addEventListener('orientationchange', listener)
  const screenOrientation = window.screen.orientation
  screenOrientation?.addEventListener?.('change', listener)
  return () => {
    unsubscribePhone()
    layoutListeners.delete(listener)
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
