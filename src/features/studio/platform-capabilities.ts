import { isNativeApp } from '@/lib/native-app'

export type PlatformCapabilities = {
  native: boolean
  visualViewport: boolean
  safeArea: boolean
  hardwareBack: boolean
  lifecycle: boolean
}

type NativeListener = { remove?: () => Promise<void> | void }
type AppPlugin = {
  addListener?: (event: 'backButton' | 'appStateChange', callback: (payload: { isActive?: boolean }) => void) => Promise<NativeListener> | NativeListener
}

function appPlugin(): AppPlugin | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { Capacitor?: { Plugins?: { App?: AppPlugin } } }).Capacitor?.Plugins?.App
}

export function getPlatformCapabilities(): PlatformCapabilities {
  const native = isNativeApp()
  const app = appPlugin()
  return {
    native,
    visualViewport: typeof window !== 'undefined' && Boolean(window.visualViewport),
    safeArea: typeof CSS !== 'undefined' && CSS.supports('padding-bottom: env(safe-area-inset-bottom)'),
    hardwareBack: native && typeof app?.addListener === 'function',
    lifecycle: native && typeof app?.addListener === 'function',
  }
}

/** Temporary native back ownership for a mandatory top-layer update even away
 * from Studio. The Capacitor listener suppresses its default WebView.goBack;
 * removal restores the existing platform behavior. */
export function subscribeNativeAppBack(onBack: () => void): () => void {
  let disposed = false
  let listener: NativeListener | undefined
  if (isNativeApp()) {
    void (async () => {
      try {
        listener = await appPlugin()?.addListener?.('backButton', () => { if (!disposed) onBack() })
        if (disposed) await listener?.remove?.()
      } catch { /* Older bridges may leave browser modal behavior in charge. */ }
    })()
  }
  return () => {
    disposed = true
    if (listener) void listener.remove?.()
  }
}

export function subscribeNativeAppActivity(onActivity: (active: boolean) => void): () => void {
  let disposed = false
  let listener: NativeListener | undefined
  const plugin = appPlugin()
  async function register() {
    try {
      listener = await plugin?.addListener?.('appStateChange', state => {
        if (!disposed && typeof state.isActive === 'boolean') onActivity(state.isActive)
      })
      if (disposed) await listener?.remove?.()
    } catch { /* WebView visibility remains available without the native bridge. */ }
  }
  void register()
  return () => {
    disposed = true
    if (listener) void listener.remove?.()
  }
}

export function subscribePlatformLifecycle(handlers: { onBack: () => void; onResume: () => void }): () => void {
  const app = appPlugin()
  const listeners: NativeListener[] = []
  let disposed = false
  const add = async (event: 'backButton' | 'appStateChange', callback: (payload: { isActive?: boolean }) => void) => {
    const listener = await app?.addListener?.(event, callback)
    if (!listener) return
    if (disposed) void listener.remove?.()
    else listeners.push(listener)
  }
  void add('backButton', () => {
    // Dismiss a foreground model sheet before navigating away from the draft.
    const dialog = Array.from(document.querySelectorAll('dialog[open][data-native-back-dismiss],.pocket-edit[role=dialog][data-native-back-dismiss]')).at(-1)
    if (dialog) dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    else handlers.onBack()
  })
  // Capacitor and Chromium report the same foreground transition separately.
  // Give the existing workspace a paint before starting the query refresh.
  let resumed = false
  let resumeFrame: number | undefined
  const activity = (active: boolean) => {
    if (disposed) return
    if (!active) {
      resumed = false
      if (resumeFrame !== undefined) window.cancelAnimationFrame(resumeFrame)
      resumeFrame = undefined
      return
    }
    if (resumed || document.visibilityState !== 'visible') return
    resumed = true
    if (!isNativeApp()) {
      handlers.onResume()
      return
    }
    resumeFrame = window.requestAnimationFrame(() => {
      resumeFrame = window.requestAnimationFrame(() => {
        resumeFrame = undefined
        if (document.visibilityState === 'visible') handlers.onResume()
      })
    })
  }
  void add('appStateChange', state => { if (typeof state.isActive === 'boolean') activity(state.isActive) })
  const visibility = () => activity(document.visibilityState === 'visible')
  document.addEventListener('visibilitychange', visibility)
  return () => {
    disposed = true
    if (resumeFrame !== undefined) window.cancelAnimationFrame(resumeFrame)
    document.removeEventListener('visibilitychange', visibility)
    for (const listener of listeners) void listener.remove?.()
  }
}
