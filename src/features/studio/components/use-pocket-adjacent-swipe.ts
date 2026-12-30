import { useCallback, useEffect, useRef, useSyncExternalStore, type PointerEvent } from 'react'
import { isNativeAndroidTablet, subscribeStudioViewport } from '@/lib/handheld'
import { isNativeApp } from '@/lib/native-app'

export type PocketPage = 'assistant' | 'editor' | 'ink' | 'tools'
export type PocketSwipeDirection = -1 | 1
const EDGE = 21
const ignored = 'input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=slider],pre,code,[data-studio-ignore-swipe],.ink-deck,.ink-glide,.react-flow,.studio-mobile-drawer-search,.ink-search,.photo-room,.rx-scroll,.rx-panel,.rx-tools,.rx-badges,.pop,.drawer,[data-sorting=true]'

/** Keep the new gesture native-only even if a narrow landscape tablet still
 * uses the pocket layout. Device orientation is independent of the IME. */
export function nativePocketSwipe() {
  if (!isNativeApp() || !/Android/i.test(navigator.userAgent)) return false
  if (!isNativeAndroidTablet()) return true
  return window.screen.orientation?.type?.startsWith('portrait') ?? window.screen.height >= window.screen.width
}

function subscribeNativeSwipe(listener: () => void) {
  return isNativeApp() && /Android/i.test(navigator.userAgent) ? subscribeStudioViewport(listener) : () => {}
}
export function useNativePocketSwipe() {
  return useSyncExternalStore(subscribeNativeSwipe, nativePocketSwipe, () => false)
}

export function gesturePath(event: Event) {
  return event.composedPath().filter((element): element is HTMLElement => element instanceof HTMLElement)
}

function visibleOverlay(root: Document | ShadowRoot) {
  return Array.from(root.querySelectorAll<HTMLElement>('dialog[open],[aria-modal=true]')).some(node =>
    !node.closest('[hidden],[aria-hidden=true],[inert]') && node.getClientRects().length > 0)
}

export function inkSwipeBlocked(outlet: HTMLElement) {
  const shadow = outlet.querySelector<HTMLElement>('#ink-dialog-layer')?.shadowRoot
  return !!shadow && (visibleOverlay(shadow) || !!shadow.querySelector('.sheet.split,.thread[data-activity],.pop:not([hidden]),.rx-panel,.photo-room'))
}

export function blockedPocketPath(path: HTMLElement[], surface?: HTMLElement) {
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed) return true
  let focused = document.activeElement
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement
  if (focused?.matches('input,textarea,[contenteditable]:not([contenteditable=false])')) return true
  for (const element of path) {
    if (element.matches(ignored)) return true
    if (element === surface) break
    // Horizontal scrolling must remain with its own element. Only read its
    // overflow style when it actually overflows; never on tracking frames.
    if (element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 2 &&
      /^(auto|scroll)$/.test(getComputedStyle(element).overflowX)) return true
  }
  return false
}

function destination(page: PocketPage, direction: PocketSwipeDirection): PocketPage | null {
  // Agent ↔ writing remains owned by the native pre-mounted two-page router.
  if (page === 'editor') return direction === 1 ? 'ink' : null
  if (page === 'ink') return direction === 1 ? 'tools' : 'editor'
  return page === 'tools' && direction === -1 ? 'ink' : null
}

type Gesture = {
  id: number; page: PocketPage; surface: HTMLElement; target: HTMLElement; x: number; y: number; width: number
  lastX: number; lastAt: number; velocity: number; direction?: PocketSwipeDirection; end?: PocketPage; dx: number
}

/** Adjacent routes use the existing pocket change callback. The outgoing
 * backing plane stays opaque while the lazy destination is entering. No
 * global blocking touchmove listeners or React renders while tracking. */
export function usePocketAdjacentSwipe(enabled: boolean, page: PocketPage, blocked: boolean,
  change: (page: PocketPage, direction: PocketSwipeDirection) => void) {
  const state = useRef({ enabled, page, blocked, change })
  state.current = { enabled, page, blocked, change }
  const gesture = useRef<Gesture>()
  const frame = useRef<number>()
  const reset = useCallback(() => {
    const active = gesture.current
    gesture.current = undefined
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
    if (active?.direction) active.target.style.removeProperty('translate')
  }, [])
  useEffect(() => { reset() }, [enabled, page, blocked, reset])
  useEffect(() => () => { reset() }, [reset])

  function down(event: PointerEvent<HTMLDivElement>) {
    reset()
    const { enabled, page, blocked } = state.current
    if (!enabled || !nativePocketSwipe() || blocked || event.pointerType !== 'touch' || !event.isPrimary || page === 'assistant') return
    const path = gesturePath(event.nativeEvent)
    const surface = path.find(element => page === 'ink' ? element.id === 'ink-studio-outlet' : page === 'tools'
      ? element.matches('.ink-tools[data-mode=tools][data-phase=open]') : element.matches('[data-mobile-page=editor]'))
    if (!surface || blockedPocketPath(path, surface) || visibleOverlay(document)) return
    if (page === 'ink' && inkSwipeBlocked(surface)) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = event.clientX
    // The native/overlay drawer or Android's edge-back always wins the edge.
    if (x - bounds.left <= EDGE || bounds.right - x <= EDGE) return
    const target = page === 'ink' ? surface.querySelector<HTMLElement>('#ink-dialog-layer') ?? surface.firstElementChild
      : page === 'tools' ? surface.querySelector<HTMLElement>('.ink-browser')
        : surface.querySelector<HTMLElement>('.studio-mobile-tab-page[data-page=editor]')
    if (!(target instanceof HTMLElement)) return
    gesture.current = { id: event.pointerId, page, surface, target, x, y: event.clientY, width: bounds.width,
      lastX: x, lastAt: event.timeStamp, velocity: 0, dx: 0 }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active || active.id !== event.pointerId) return
    const current = state.current
    if (!current.enabled || current.blocked || current.page !== active.page || !nativePocketSwipe() ||
      active.page === 'ink' && inkSwipeBlocked(active.surface) || active.surface.querySelector('[data-sorting=true]')) { reset(); return }
    const dx = event.clientX - active.x, dy = event.clientY - active.y
    if (!active.direction) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return
      if (Math.abs(dx) < Math.abs(dy) * 1.4 || window.getSelection()?.isCollapsed === false) { reset(); return }
      const direction: PocketSwipeDirection = dx < 0 ? 1 : -1
      const end = destination(active.page, direction)
      if (!end) { reset(); return }
      active.direction = direction
      active.end = end
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const elapsed = event.timeStamp - active.lastAt
    if (elapsed > 0) { active.velocity = (event.clientX - active.lastX) / elapsed; active.lastX = event.clientX; active.lastAt = event.timeStamp }
    active.dx = dx
    if (event.cancelable) event.preventDefault()
    if (frame.current === undefined && !matchMedia('(prefers-reduced-motion: reduce)').matches && document.documentElement.dataset.studioReducedMotion !== 'true') {
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined
        if (gesture.current !== active) return
        // Only the in-page content moves a short distance; do not reveal an
        // unloaded next page or a second composer during the finger drag.
        const offset = Math.min(60, Math.max(0, -active.dx * active.direction! * .22)) * -active.direction!
        active.target.style.translate = `${offset}px 0`
      })
    }
  }
  function up(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active || active.id !== event.pointerId) return
    reset()
    if (!active.end || !active.direction || !state.current.enabled || state.current.blocked || state.current.page !== active.page || !nativePocketSwipe()) return
    const distance = -(event.clientX - active.x) * active.direction
    const speed = event.timeStamp - active.lastAt < 100 ? -active.velocity * active.direction : 0
    if (distance >= Math.min(124, active.width * .29) || distance >= 30 && speed > .45) state.current.change(active.end, active.direction)
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.id === event.pointerId) reset()
  }
  return { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: cancel,
    onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => { if (event.target === event.currentTarget) cancel(event) },
  }
}
