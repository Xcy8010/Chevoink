import type { InkLook } from '../../../../shared/ink-profile-look'
import { skinIds } from './skins'
import { player } from './player.js'
import poses from './player.css?inline'

type Page = 'pet' | 'mini' | 'full'
export const maxPetSize = 154
type Step = (phase: number, back?: boolean) => void
type Stop = { page: Page; target: HTMLElement; step?: Step; sheet?: HTMLElement; destination?: DOMRect }
export type PortraitScope = {
  owner: string | null; epoch?: number; look: InkLook; present: boolean
  current?: ReturnType<typeof createJourney>
}

function bounds(node: HTMLElement, destination?: DOMRect) {
  if (!node.isConnected) return
  const rect = destination ?? node.getBoundingClientRect()
  // A disappearing shadow stylesheet can expose the media's intrinsic size.
  if (rect.width > 0 && rect.height > 0 && Math.max(rect.width, rect.height) <= maxPetSize) return rect
}

function path(from: DOMRect, to: DOMRect) {
  const dx = from.x - to.x + (from.width - to.width) / 2
  const dy = from.y - to.y + (from.height - to.height) / 2
  const scale = from.width / to.width
  const arc = Math.min(62, Math.abs(dx) * .18 + Math.abs(dy) * .05)
  return [
    { transform: `translate(${dx}px,${dy}px) scale(${scale})` },
    { transform: `translate(${dx * .45}px,${dy * .45 - arc}px) rotate(${dx < 0 ? -7 : 7}deg) scale(${1 + (scale - 1) * .53})`, offset: .43 },
    { transform: 'translate(0,2px) rotate(-1deg) scale(.97)', offset: .86 },
    { transform: 'none' },
  ]
}

// Only the live paint surface leaves its host. Neither a sheet nor any of its
// contents are cloned. Keep dimensions explicit even while a lazy route loads.
function createJourney(look: InkLook) {
  const paint = document.createElement('span')
  paint.className = 'paint'
  paint.setAttribute('aria-hidden', 'true')
  const layer = document.createElement('div')
  layer.setAttribute('aria-hidden', 'true')
  layer.style.cssText = 'position:fixed;z-index:86;pointer-events:none;width:0;height:0'
  const style = document.createElement('style')
  style.textContent = poses
  const carrier = document.createElement('span')
  carrier.className = 'carrier'
  carrier.style.cssText = 'position:absolute;inset:0;pointer-events:none'
  layer.attachShadow({ mode: 'open' }).append(style, carrier)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let stop: Stop | undefined
  let flight: Animation | undefined
  let reveal: Animation | undefined
  const actor = player(paint, undefined, (phase, back) => stop?.step?.(phase, back), skinIds[look])
  function move(target: HTMLElement) {
    if (paint.parentNode === target) return
    if (paint.isConnected && 'moveBefore' in target && typeof target.moveBefore === 'function') {
      target.moveBefore(paint, null)
    } else {
      target.append(paint)
      actor.resume()
    }
  }
  function float(box: DOMRect) {
    Object.assign(layer.style, { left: box.x + 'px', top: box.y + 'px', width: box.width + 'px', height: box.height + 'px' })
    if (!layer.isConnected) document.body.append(layer)
    move(carrier)
  }
  function cancelFlight() {
    // Invalidate before cancel(), including when a new stop reverses the trip.
    const previous = flight
    flight = undefined
    previous?.cancel()
    reveal?.cancel()
    reveal = undefined
  }
  function settle() {
    cancelFlight()
    if (stop?.target.isConnected) {
      move(stop.target)
      layer.remove()
    }
  }
  function visibility() {
    if (document.hidden || reduced.matches) settle()
    actor.pause(document.hidden || reduced.matches)
  }
  document.addEventListener('visibilitychange', visibility)
  reduced.addEventListener('change', visibility)
  window.addEventListener('resize', settle)

  function visit(destinationStop: Stop) {
    const next = { ...destinationStop }
    const previous = stop
    const { target, page, sheet } = next
    stop = next
    if (previous?.target !== target) {
      // Read the current on-screen pose before cancelling a reversed flight.
      const from = bounds(paint)
      cancelFlight()
      const to = bounds(target, next.destination)
      if (from && to && !reduced.matches && !document.hidden) {
        float(to)
        const opening = previous?.page === 'pet'
        const duration = opening ? 530 : page === 'pet' ? 420 : 405
        const motion = flight = carrier.animate(path(from, to), { duration, easing: 'cubic-bezier(.22,.7,.26,1)' })
        const land = () => { if (motion === flight) settle() }
        motion.onfinish = land
        motion.oncancel = land
        if (sheet && opening) {
          reveal = sheet.animate([{ opacity: 0, transform: 'translateY(18px) scale(.968)' }, { opacity: 1, transform: 'none' }],
            { duration: 320, delay: 40, easing: 'cubic-bezier(.2,.68,.22,1)', fill: 'backwards' })
        } else if (sheet && previous?.page !== page) {
          reveal = sheet.animate([{ clipPath: 'inset(2.5% 4% round 24px)', opacity: .84 }, { clipPath: 'inset(0 round 0)', opacity: 1 }],
            { duration: 260, easing: 'ease-out' })
        }
      } else settle()
    } else if (!flight || flight.playState === 'idle' || flight.playState === 'finished') settle()
    visibility()
    // A grab takes ownership of positioning immediately, even during landing.
    const handle = sheet ?? target
    function drag() {
      if (flight && (handle.dataset.contact === 'drag' || handle.matches('.moving,.sizing'))) settle()
    }
    handle.addEventListener('pointermove', drag)
    return () => {
      handle.removeEventListener('pointermove', drag)
      if (stop !== next) return
      const rect = bounds(paint)
      if (rect && !layer.isConnected) float(rect)
      next.step = undefined
      paint.style.transform = ''
    }
  }
  function dispose() {
    stop = undefined
    settle()
    document.removeEventListener('visibilitychange', visibility)
    reduced.removeEventListener('change', visibility)
    window.removeEventListener('resize', settle)
    actor.dispose()
    paint.remove()
    layer.remove()
  }
  return { actor, paint, visit, dispose }
}

export function portraitJourney(scope: PortraitScope) {
  return scope.current ??= createJourney(scope.look)
}

export function dismissSheet(sheet: HTMLElement, closed: () => void) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  if (reduce.matches || document.hidden) { closed(); return }
  sheet.inert = true
  const { opacity, transform } = getComputedStyle(sheet)
  const exit = sheet.animate([{ opacity, transform }, { opacity: 0, transform: 'translateY(12px) scale(.98)' }],
    { duration: 196, fill: 'forwards' })
  exit.onfinish = closed
  reduce.addEventListener('change', closed)
  return () => {
    reduce.removeEventListener('change', closed)
    exit.onfinish = null
    exit.cancel()
    sheet.inert = false
  }
}
