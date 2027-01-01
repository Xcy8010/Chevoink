// Use the live hit boxes, including safe-area padding and the current
// number of actions. Never put a transparent drag target over the editor.
export function studioPetSlot(menu: DOMRect, actions: DOMRect, bottom: number, rail = false) {
  const gap = Math.floor(actions.left) - Math.ceil(menu.right) - 12
  const size = Math.floor(Math.min(56, menu.height, actions.height, gap))
  const left = Math.ceil(menu.right) + 6
  const right = Math.floor(actions.left) - size - 6
  const top = Math.round(menu.top + (menu.height - size) / 2)
  const stacked = rail && actions.top >= menu.bottom
  if (size < 44 || right < left || top < 0 || top + size > bottom ||
    (!stacked && (actions.top >= menu.bottom || actions.bottom <= menu.top))) return
  return { size, left, right, top }
}

// Both tabs may stay mounted. Read only the current page's controls and
// observe header padding too: new safe insets can move a fixed-size button.
export function studioPetControl(page: Element, rail: boolean) {
  if (page.matches('[data-mobile-page=editor]')) return page.querySelector('.ink-current-book')
  if (rail) return page.querySelector('[data-page=assistant] > .fold-studio-actions')
  return page.querySelector('[data-agent-mobile-header]')
}

export function observePetControl(bounds: ResizeObserver, control: Element) {
  bounds.observe(control)
  const pane = control.closest('[data-page], [data-mobile-page]')
  const header = pane?.querySelector('[data-studio-region=mobile-header]')
    ?? control.closest('[data-mobile-page]')?.querySelector('[data-studio-region=mobile-header]')
  if (header) bounds.observe(header, { box: 'border-box' })
  if (header?.firstElementChild) bounds.observe(header.firstElementChild)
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
      const tab = actions?.closest('.studio-mobile-tab-page:is([data-page=assistant],[data-page=editor])')
      const animations = main?.getAnimations?.() ?? []
      const running = (a: Animation) => a.pending || a.playState === 'running'
      // Android holds a scaled first frame while the rotated viewport settles.
      // Re-read the actual button after the outer transform finishes or cancels.
      const shell = actions?.closest('[data-app-shell]')
      const rotation = shell?.getAnimations?.().find(a => a.id === 'android-layout' && (running(a) || a.playState === 'paused'))
      const next = rotation ?? animations.find(a => a.id === 'pocket' && running(a))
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
      event.target.matches('.studio-mobile-motion-main,.studio-mobile-tab-page:is([data-page=assistant],[data-page=editor])')) change()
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
