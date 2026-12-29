// Use the live hit boxes, including safe-area padding and the current
// number of actions. Never put a transparent drag target over the editor.
export function studioPetSlot(menu: DOMRect, actions: DOMRect, bottom: number) {
  const size = Math.floor(Math.min(56, menu.height, actions.height))
  const left = Math.ceil(menu.right) + 6
  const right = Math.floor(actions.left) - size - 6
  const top = Math.round(menu.top + (menu.height - size) / 2)
  if (size < 44 || right < left || top < 0 || top + size > bottom ||
    actions.top >= menu.bottom || actions.bottom <= menu.top) return
  return { size, left, right, top }
}

// usePocketNavigation replaces the main pane's WAAPI animation on each tab
// change. Its scale affects client rects but emits no resize or transitionend.
export function studioHeaderMotion(measure: () => void) {
  let active: Animation | undefined
  function clear() {
    active?.removeEventListener('finish', settled)
    active?.removeEventListener('cancel', settled)
    active = undefined
  }
  function settled() {
    clear()
    measure()
  }
  return {
    moving(actions: Element | null) {
      const main = actions?.closest('.studio-mobile-motion-main')
      const tab = actions?.closest('.studio-mobile-tab-page[data-page=assistant]')
      const animations = main?.getAnimations?.() ?? []
      const running = (a: Animation) => a.pending || a.playState === 'running'
      const next = animations.find(a => a.id === 'pocket' && running(a))
      if (next !== active) {
        clear()
        active = next
        active?.addEventListener('finish', settled)
        active?.addEventListener('cancel', settled)
      }
      const sliding = (a: Animation) => running(a) && 'transitionProperty' in a && a.transitionProperty === 'transform'
      return !!active || animations.some(sliding) || !!tab?.getAnimations?.().some(sliding)
    },
    clear,
  }
}

export function observeStudioPet(frame: HTMLElement, change: () => void) {
  const resize = new ResizeObserver(change)
  resize.observe(frame)
  const insets = new MutationObserver(change)
  insets.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  window.visualViewport?.addEventListener('resize', change)
  // Android can slide the action group into place without resizing the
  // viewport. Recheck the endpoints only, never measure every frame.
  const transition = (event: TransitionEvent) => {
    if (event.propertyName === 'transform' && event.target instanceof Element &&
      event.target.matches('.studio-mobile-motion-main,.studio-mobile-tab-page[data-page=assistant]')) change()
  }
  const phases = ['transitionrun', 'transitionend', 'transitioncancel'] as const
  for (const phase of phases) document.addEventListener(phase, transition, true)
  return () => {
    for (const phase of phases) document.removeEventListener(phase, transition, true)
    resize.disconnect()
    insets.disconnect()
    window.visualViewport?.removeEventListener('resize', change)
  }
}
