import { useSyncExternalStore } from 'react'
import { isNativeAndroidTablet, subscribeStudioViewport } from '@/lib/handheld'
import { isNativeApp } from '@/lib/native-app'

export type PocketPage = 'assistant' | 'editor' | 'ink' | 'tools'
export type PocketSwipeDirection = -1 | 1

// Keep the actual entrance handle. Reading getAnimations() on every tap or
// drag can force a style update of the whole workspace before its first frame.
const entrances = new WeakMap<Element, Animation>()
export function cancelPocketEntrance(host: Element) {
  entrances.get(host)?.cancel()
  entrances.delete(host)
}
export function animatePocketEntrance(node: Element | null, from: Keyframe, to: Keyframe, duration: number) {
  if (!node || matchMedia('(prefers-reduced-motion:reduce)').matches || document.documentElement.dataset.studioReducedMotion === 'true') return
  const host = node.closest('[data-pocket-adjacent]') ?? node
  cancelPocketEntrance(host)
  const effect = node.animate([from, to], { id: 'pocket', duration, easing: 'cubic-bezier(.2,.82,.28,1)' })
  entrances.set(host, effect)
  const clear = () => { if (entrances.get(host) === effect) entrances.delete(host) }
  effect.finished.then(clear, clear)
}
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
