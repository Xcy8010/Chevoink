import { isWindowsDesktopApp } from './desktop-app'
import { isNativeApp } from './native-app'

export function isWebClient() {
  return !isNativeApp() && !isWindowsDesktopApp()
}

export function isWelcomeRelatedPath(pathname: string) {
  return /^\/(?:welcome|features|agent)\/?$/i.test(pathname) || /^\/account(?:\/|$)/i.test(pathname)
}
