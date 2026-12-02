import { isWindowsDesktopApp } from './desktop-app'
import { isNativeApp } from './native-app'

export function isWebClient() {
  return !isNativeApp() && !isWindowsDesktopApp()
}
