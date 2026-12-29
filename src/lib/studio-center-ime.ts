import { isNativeApp, setNativeStudioCenterImeOverlay, subscribeNativeInsetUpdates, type ImmersiveInsets } from './native-app'

const BODY = '.work-agent-frame [data-agent-body][data-desktop]'
const EDITOR = '[data-agent-composer-editor][contenteditable="true"]'
const EDITABLE = 'input, textarea, select, [contenteditable="true"]'
const MODE = 'data-native-tablet-ime-overlay'
const INSET = '--studio-center-ime-inset'

function viewportEligible() {
  const orientation = window.screen.orientation?.type
  return window.innerWidth >= 1024 && (orientation ? orientation.startsWith('landscape') : window.innerWidth > window.innerHeight)
}

function visibleWorkspaceBody(body: HTMLElement | null): body is HTMLElement {
  return Boolean(body?.isConnected && body.matches(BODY)
    && body.closest('[data-app-shell][data-studio-route="true"]')
    && !body.closest('[inert], [aria-hidden="true"]'))
}

/** Android's measured overlay is opt-in. A plain old APK or mobile browser
 * never acquires this mode based on a guessed keyboard size, UA or CSS width. */
export function setupStudioCenterIme(onChange: () => void) {
  const root = document.documentElement
  if (!isNativeApp() || !/Android/i.test(navigator.userAgent)) return undefined
  let supported = false, nativeActive = false, visible = false, bottom = 0
  let eligible = viewportEligible(), wanted = false, sent = false, busy = false, disposed = false
  let currentBody: HTMLElement | null = null
  let styledBody: HTMLElement | null = null
  let active = false, keyboardVisible = false, frame = 0
  const clearLocal = () => {
    styledBody?.style.removeProperty(INSET)
    styledBody = null
  }
  const apply = () => {
    frame = 0
    const localBody = visibleWorkspaceBody(currentBody)
    // A side input may take focus while the native disable request is in
    // flight. Keep the full viewport contract until Android acknowledges
    // the change; clear the center margin immediately.
    const nextActive = nativeActive && eligible && (localBody || Boolean(document.querySelector('[data-app-shell][data-studio-route="true"]')))
    if (styledBody !== currentBody || !nextActive) clearLocal()
    if (nextActive && localBody && currentBody) {
      const value = Math.round(bottom) + 'px'
      if (currentBody.style.getPropertyValue(INSET) !== value) currentBody.style.setProperty(INSET, value)
      styledBody = currentBody
    }
    const nextVisible = nextActive && (visible || bottom > 0)
    if (active !== nextActive || keyboardVisible !== nextVisible) {
      active = nextActive; keyboardVisible = nextVisible
      if (active) root.setAttribute(MODE, 'true')
      else root.removeAttribute(MODE)
      onChange()
    }
  }
  const schedule = () => {
    // Only the center pane's geometry updates during an IME animation.
    // Publish one layout update per frame; the global flag changes only on
    // actual confirmed mode transitions.
    if (!frame) frame = window.requestAnimationFrame(apply)
  }
  const send = () => {
    if (disposed || !supported || busy || sent === wanted) return
    sent = wanted; busy = true
    void setNativeStudioCenterImeOverlay(sent).then(ok => {
      busy = false
      if (disposed) return
      if (!ok) {
        // Old proxy plugins may expose a callable stub for unimplemented methods.
        // Never keep a CSS overlay mode alive when the native call failed.
        supported = false; nativeActive = false; sent = false
        schedule()
      } else send()
    })
  }
  const reconcile = () => {
    if (disposed) return
    const target = document.activeElement
    const editable = target instanceof HTMLElement && target.matches(EDITABLE)
    const center = target instanceof HTMLElement && target.matches(EDITOR)
      ? target.closest<HTMLElement>(BODY) : null
    const body = visibleWorkspaceBody(center) ? center : null
    // IME dismissal may blur the editor before Android finishes the exit
    // animation. Keep the center pane owner through the remaining inset,
    // unless another input or a different route has acquired focus.
    const hold = !editable && nativeActive && (visible || bottom > 0) && visibleWorkspaceBody(currentBody)
    const nextBody = eligible ? body ?? (hold ? currentBody : null) : null
    if (currentBody !== nextBody) { currentBody = nextBody; schedule() }
    wanted = Boolean(nextBody)
    send()
  }
  const receive = (insets: ImmersiveInsets) => {
    if (typeof insets.studioCenterImeOverlay !== 'boolean' || typeof insets.imeVisible !== 'boolean'
      || typeof insets.imeBottom !== 'number' || !Number.isFinite(insets.imeBottom) || insets.imeBottom < 0) return
    if (!supported) sent = insets.studioCenterImeOverlay
    supported = true
    const modeChanged = nativeActive !== insets.studioCenterImeOverlay || visible !== insets.imeVisible
    nativeActive = insets.studioCenterImeOverlay
    visible = insets.imeVisible
    bottom = nativeActive ? insets.imeBottom : 0
    reconcile()
    if (modeChanged) { if (frame) window.cancelAnimationFrame(frame); apply() }
    else schedule()
  }
  const unsubscribe = subscribeNativeInsetUpdates(receive)
  const focus = () => queueMicrotask(reconcile)
  const resized = () => { eligible = viewportEligible(); reconcile(); schedule() }
  const leave = () => { wanted = false; currentBody = null; send(); schedule() }
  document.addEventListener('focusin', reconcile)
  document.addEventListener('focusout', focus)
  window.addEventListener('resize', resized)
  window.addEventListener('orientationchange', resized)
  window.addEventListener('popstate', focus)
  window.addEventListener('chevoink:studio-center-ime-layout', focus)
  window.addEventListener('pagehide', leave)
  return {
    active: () => active,
    keyboardVisible: () => keyboardVisible,
    dispose: () => {
      disposed = true
      unsubscribe()
      document.removeEventListener('focusin', reconcile)
      document.removeEventListener('focusout', focus)
      window.removeEventListener('resize', resized)
      window.removeEventListener('orientationchange', resized)
      window.removeEventListener('popstate', focus)
      window.removeEventListener('chevoink:studio-center-ime-layout', focus)
      window.removeEventListener('pagehide', leave)
      if (frame) window.cancelAnimationFrame(frame)
      if (sent || nativeActive) void setNativeStudioCenterImeOverlay(false)
      clearLocal(); root.removeAttribute(MODE)
    },
  }
}