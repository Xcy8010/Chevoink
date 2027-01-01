import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'

// Links and buttons keep their own click behavior. Capture a slide on its
// starting button so a plain tap keeps its native click target.
const controls = ':scope > button, :scope > a[href]'
type Slide = {
  pointer: number
  start: number
  startX: number
  center: number
  step: number
  count: number
  node: HTMLElement
  lens: HTMLElement | null
  moved: boolean
}

export function useRailSlide(enabled: boolean, select?: (index: number) => void) {
  const slide = useRef<Slide>()
  const suppressClick = useRef(false)

  const clear = useCallback(() => {
    const active = slide.current
    if (!active) return
    active.lens?.style.removeProperty('--rail-drag')
    active.node.removeAttribute('data-sliding')
    slide.current = undefined
  }, [])
  const abort = useCallback(() => {
    if (!slide.current) return
    suppressClick.current = true
    clear()
  }, [clear])
  useLayoutEffect(() => {
    if (!enabled) return
    window.addEventListener('resize', abort)
    return () => {
      window.removeEventListener('resize', abort)
      abort()
    }
  }, [enabled, abort])

  function start(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary) { abort(); return }
    if (event.button !== 0) return
    suppressClick.current = false
    if (!enabled || !(event.target instanceof Element)) return
    const node = event.currentTarget
    const button = event.target.closest<HTMLElement>('button, a[href]')
    if (!button || button.parentElement !== node) return
    const buttons = node.querySelectorAll<HTMLElement>(controls)
    if (buttons.length < 2) return
    const first = buttons[0].getBoundingClientRect()
    const step = buttons[1].getBoundingClientRect().top - first.top
    if (step <= 0) return
    button.setPointerCapture(event.pointerId)
    slide.current = {
      pointer: event.pointerId, start: event.clientY, startX: event.clientX, center: first.top + first.height / 2,
      step, count: buttons.length, node, lens: node.querySelector(':scope > .fold-lens'), moved: false,
    }
  }

  function move(event: PointerEvent<HTMLElement>) {
    const active = slide.current
    if (!active || active.pointer !== event.pointerId) return
    if (!active.moved && Math.abs(event.clientY - active.start) < 6) return
    if (!active.moved) {
      active.moved = true
      active.node.setAttribute('data-sliding', '')
    }
    const index = Math.max(0, Math.min(active.count - 1, (event.clientY - active.center) / active.step))
    // Only the lens moves. Don't invalidate inherited styles on every icon.
    active.lens?.style.setProperty('--rail-drag', String(index))
    return Math.round(index)
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const index = move(event)
    const active = slide.current
    if (!active || active.pointer !== event.pointerId) return
    clear()
    if (index === undefined && Math.abs(event.clientX - active.startX) < 12) return
    suppressClick.current = true
    if (index === undefined) return
    const bounds = active.node.getBoundingClientRect()
    if (event.clientX < bounds.left - 24 || event.clientX > bounds.right + 24 ||
        event.clientY < bounds.top - 24 || event.clientY > bounds.bottom + 24) return
    if (select) select(index)
    else active.node.querySelectorAll<HTMLElement>(controls)[index]?.click()
  }

  function cancel(event: PointerEvent<HTMLElement>) {
    if (slide.current?.pointer === event.pointerId) abort()
  }
  function click(event: MouseEvent<HTMLElement>) {
    // A captured pointer also generates a click on its origin after release.
    // Keyboard activations have detail 0.
    if (!suppressClick.current || !event.detail) return
    suppressClick.current = false
    event.preventDefault()
    event.stopPropagation()
  }

  function key(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(controls))
    if (!(event.target instanceof HTMLElement)) return
    const index = buttons.indexOf(event.target)
    if (index < 0) return
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    buttons[(next + buttons.length) % buttons.length].focus({ preventScroll: true })
  }

  return enabled ? {
    onPointerDown: start, onPointerMove: move, onPointerUp: finish,
    onPointerCancel: cancel, onLostPointerCapture: cancel, onClickCapture: click, onKeyDown: key,
  } : { onPointerDown: start, onClickCapture: click }
}
