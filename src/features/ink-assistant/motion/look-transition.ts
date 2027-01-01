// Slide only still artwork and text. The live buttons stay in place throughout
// the transition so an immediate second swipe, tap or key reaches the new page.
const motionPreference = () => window.matchMedia('(prefers-reduced-motion: reduce)')

function panel(page: HTMLElement, focused = false) {
  const layer = document.createElement('div')
  layer.className = 'look-strip look-panel'
  for (const card of page.querySelectorAll('button')) {
    const tile = document.createElement('span')
    tile.className = card.classList.contains('im-select') ? 'im-select' : 'look-tile'
    if (card.getAttribute('aria-pressed') === 'true') tile.dataset.chosen = ''
    if (focused && card.matches(':focus-visible')) tile.dataset.focused = ''
    for (const child of card.children) tile.append(child.cloneNode(true))
    tile.querySelector('.ink-look-copy')?.classList.remove('ink-look-copy')
    tile.querySelectorAll('style').forEach(node => node.remove())
    layer.append(tile)
  }
  return layer
}

type Slide = {
  departing: HTMLElement
  trailing?: HTMLElement
  distance: number
  offset: () => number
  stop: () => void
}
const slides = new WeakMap<HTMLElement, Slide>()
export function endLookSlide(page: HTMLElement) {
  slides.get(page)?.stop()
}

// Capture the departing page before the DOM changes, then start the slide as
// soon as the replacement is mounted, without queuing a second render or timer.
export function prepareLookSlide(page: HTMLElement, direction: number) {
  const viewport = page.parentElement
  const motion = motionPreference()
  if (!viewport || !page.animate || !direction || motion.matches) return
  const width = page.clientWidth + 12
  let distance = Math.sign(direction) * width
  const active = slides.get(page)
  let start = 0
  let departing: HTMLElement | undefined
  let trailing: HTMLElement | undefined
  if (active && Math.abs(active.distance) === width) {
    // Retrace from the current position on reversal. Repeated advances can
    // leave a strip of the first page visible until the second is centered.
    const x = active.offset()
    start = x + active.distance
    if (active.distance === distance) {
      if (Math.abs(start) > width / 2) {
        start = x
        departing = active.departing
        trailing = active.trailing
      } else trailing = active.departing
    } else if (active.trailing && Math.abs(start) > width) {
      // Reverse before the last requested page reached the viewport.
      distance = active.distance
      start = x - distance
      departing = active.trailing
    }
  }
  active?.stop()
  const current = departing ?? panel(page)
  return () => {
    const rail = document.createElement('div')
    rail.className = 'look-leaving'
    rail.setAttribute('aria-hidden', 'true')
    rail.inert = true
    const arriving = panel(page, true)
    arriving.style.transform = 'translateX(' + distance + 'px)'
    if (trailing) {
      trailing.style.transform = 'translateX(' + (-distance) + 'px)'
      rail.append(trailing)
    }
    current.style.transform = 'none'
    rail.append(current, arriving)
    viewport.append(rail)
    const duration = Math.max(135, Math.round(320 * Math.sqrt(Math.abs(start + distance) / width)))
    const animation = rail.animate([
      { transform: 'translateX(' + start + 'px)' },
      { transform: 'translateX(' + (-distance) + 'px)' },
    ], { duration, easing: 'cubic-bezier(.26,.72,.25,1)', fill: 'both' })
    const offset = () => start - (start + distance) * (animation.effect?.getComputedTiming().progress ?? 0)
    page.dataset.sliding = ''
    const stop = () => {
      animation.onfinish = animation.oncancel = null
      animation.cancel()
      delete page.dataset.sliding
      rail.remove()
      slides.delete(page)
      motion.removeEventListener?.('change', stop)
    }
    slides.set(page, { departing: current, trailing, distance, offset, stop })
    animation.onfinish = animation.oncancel = stop
    motion.addEventListener?.('change', stop)
  }
}

export function selectLook(card: HTMLElement, preview?: HTMLElement) {
  if (card.parentElement) endLookSlide(card.parentElement)
  if (!card.animate || motionPreference().matches) return
  const art = card.querySelector<HTMLElement>('.ink-look-art,.im-choose')
  art?.animate([
    { transform: 'scale(.94)' },
    { transform: 'translateY(-2px) scale(1.055)', offset: .42 },
    { transform: 'none' },
  ], { duration: 330, easing: 'ease-in-out' })
  preview?.animate([
    { opacity: .36, transform: 'translateY(5px) scale(.925)' },
    { opacity: 1, transform: 'none' },
  ], { duration: 260, easing: 'cubic-bezier(.22,.74,.22,1)' })
}
