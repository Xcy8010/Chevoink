import { isFoldLayout } from '@/lib/handheld'
import { subscribeNativeInsetUpdates } from '@/lib/native-app'

/** Android Back can close the IME without blurring the editor in the shadow
 * tree. In that case the thread's existing focusout handler must reclaim the
 * rail. A rotation or a change of display is not a keyboard dismissal. */
export function watchFoldInkKeyboard(root: ShadowRoot) {
  const viewport = window.visualViewport
  const size = () => [innerWidth, screen.width, screen.height].join('/')
  const editor = () => {
    const el = root.activeElement
    return el instanceof HTMLElement && el.matches('.composeLine :is(textarea,.ink-rich)') ? el : null
  }
  let native = false
  let shown: { field: HTMLElement; display: string } | undefined
  let display = size()
  let height = viewport?.height ?? innerHeight
  let frame = 0

  const dismiss = (field: HTMLElement, previous: string) => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (previous === size() && isFoldLayout() && field === editor()) field.blur()
    })
  }
  const unsubscribe = subscribeNativeInsetUpdates(({ imeVisible }) => {
    if (typeof imeVisible !== 'boolean') return
    native = true
    if (imeVisible) {
      cancelAnimationFrame(frame)
      const field = editor()
      if (!shown && field && isFoldLayout()) shown = { field, display: size() }
    } else if (shown) {
      dismiss(shown.field, shown.display)
      shown = undefined
    }
  })
  // Mobile browsers and earlier shells expose only the visual viewport.
  const resized = () => {
    const next = viewport?.height ?? innerHeight
    const field = editor()
    if (!native && field && next > height + 108 && isFoldLayout()) dismiss(field, display)
    display = size()
    height = next
  }
  viewport?.addEventListener('resize', resized)
  return () => {
    unsubscribe()
    cancelAnimationFrame(frame)
    viewport?.removeEventListener('resize', resized)
  }
}
