import { isMobileClientPlatform, isWindowsDesktopApp } from './desktop-app'
import { isNativeApp } from './native-app'

export function isWebClient() {
  return !isNativeApp() && !isWindowsDesktopApp()
}

// Mobile browsers may return a WindowProxy even for a blocked popup.
export function isMobileWebClient() {
  return isWebClient() && isMobileClientPlatform()
}

export function newTabTarget() {
  return isMobileWebClient() ? undefined : '_blank'
}

export function isWelcomePublicPath(pathname: string) {
  return /^\/(?:welcome|features|agent|legal|account\/(?:welcome|docs))\/?$/i.test(pathname)
}

export function isWelcomeRelatedPath(pathname: string) {
  return /^\/(?:welcome|features|agent)\/?$/i.test(pathname) || /^\/account(?:\/|$)/i.test(pathname)
}
