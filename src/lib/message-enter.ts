import { isMobileClientPlatform } from './desktop-app'
import { isNativeApp } from './native-app'

/** The software keyboard follows the device, including wide Android WebViews.
 * A narrow desktop window still uses its saved keyboard shortcut. */
export function messageEnter(modEnter = false) {
  const mobile = isMobileClientPlatform() || isNativeApp()
  return {
    mobile,
    hint: mobile || modEnter ? 'enter' as const : 'send' as const,
    sends: (event: KeyboardEvent) =>
      !mobile && event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 &&
      !event.shiftKey && (!modEnter || event.ctrlKey || event.metaKey),
  }
}
