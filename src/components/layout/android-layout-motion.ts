import { isPhoneViewport, isStudioPocketViewport, subscribeStudioViewport } from '@/lib/handheld'
import { isNativeApp } from '@/lib/native-app'

// Android rotates the window itself. Keep the outgoing DOM, editor and scroll
// positions intact while the WebView and the new shell converge on one size.
export function watchAndroidLayoutMotion(shell: HTMLElement, studio: boolean) {
  if (!isNativeApp() || !/Android/i.test(navigator.userAgent) || shell.parentElement?.closest('[data-app-shell]')) return
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const viewport = window.visualViewport
  const layout = () => ({
    width: window.innerWidth, height: window.innerHeight,
    portrait: screen.orientation?.type?.startsWith('portrait') ?? screen.height >= screen.width,
    compact: studio ? isStudioPocketViewport() : isPhoneViewport(),
  })
  let previous = layout()
  let candidate: typeof previous | undefined
  let frame = 0
  let deadline = 0
  let motion: Animation | undefined
  const cancel = () => {
    cancelAnimationFrame(frame)
    frame = deadline = 0
    candidate = undefined
    motion?.cancel()
    motion = undefined
  }
  const schedule = () => {
    if (!frame && !document.hidden) frame = requestAnimationFrame(settle)
  }
  const settle = (now: number) => {
    frame = 0
    const next = layout()
    const rotated = next.portrait !== previous.portrait
    // On the way back to portrait the breakpoint can flip on orientationchange
    // alone, while both viewports still have the outgoing landscape dimensions.
    if (next.width === previous.width || (!rotated && next.compact === previous.compact)) {
      if (candidate) cancel()
      deadline = 0
      return
    }
    if (document.hidden) return
    if (reduced.matches || document.documentElement.dataset.studioReducedMotion === 'true' ||
      document.getElementById('app-loading') || document.documentElement.hasAttribute('data-native-layout-pending')) {
      cancel()
      previous = next
      return
    }
    // Android can commit the CSS viewport, visual viewport and shell height on
    // separate frames. Never permanently downgrade a partial frame to a fade.
    // offset* stays in layout coordinates even while holding the first keyframe.
    let focus = document.activeElement
    while (focus?.shadowRoot?.activeElement) focus = focus.shadowRoot.activeElement
    const editing = focus?.matches('input,textarea,select,[contenteditable=true]')
    const full = shell.offsetHeight === next.height
    const ready = shell.offsetWidth === next.width && (full || editing) &&
      (!viewport || (Math.abs(viewport.width - next.width) < 1 && (editing || Math.abs(viewport.height - next.height) < 1))) &&
      (!shell.hasAttribute('data-studio-route') || document.documentElement.hasAttribute('data-studio-pocket') === next.compact)
    if (!deadline) deadline = now + 600
    if (ready && candidate?.width === next.width && candidate.height === next.height &&
      candidate.portrait === next.portrait && candidate.compact === next.compact) {
      previous = next
      candidate = undefined
      deadline = 0
      motion?.play()
      return
    }
    motion?.cancel()
    motion = undefined
    candidate = undefined
    if (now >= deadline) { deadline = 0; return }
    schedule()
    if (!ready) return
    candidate = next
    const box = shell.getBoundingClientRect()
    // Transforming a non-viewport ancestor changes fixed positioning. Keep
    // active text, focus, selections and dialogs in their original coordinates.
    const stationary = !full || box.left || box.top || editing || document.documentElement.hasAttribute('data-android-lite') ||
      document.querySelector('dialog[open]') || window.getSelection()?.isCollapsed === false
    const entry = stationary ? { opacity: .64 } : {
      opacity: .58,
      transform: next.portrait ? 'translate3d(0,14px,0) scale(.936)' : 'translate3d(14px,0,0) scale(.936)',
    }
    // Give Android's own rotation time to uncover the incoming surface before
    // the main part of the easing curve. Backwards fill avoids a full-size flash.
    motion = shell.animate([entry, stationary ? { opacity: 1 } : { opacity: 1, transform: 'none' }], {
      id: 'android-layout', duration: rotated ? 470 : 340, delay: rotated ? 90 : 0,
      fill: 'backwards', easing: 'cubic-bezier(.26,.08,.18,1)',
    })
    motion.pause()
  }
  const stop = subscribeStudioViewport(schedule)
  const visible = () => { if (document.hidden) cancel(); else schedule() }
  const reset = () => { cancel(); previous = layout() }
  viewport?.addEventListener('resize', schedule)
  document.addEventListener('visibilitychange', visible)
  reduced.addEventListener?.('change', reset)
  return () => {
    stop()
    viewport?.removeEventListener('resize', schedule)
    document.removeEventListener('visibilitychange', visible)
    reduced.removeEventListener?.('change', reset)
    cancel()
  }
}
