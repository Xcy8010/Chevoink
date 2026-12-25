import { useCallback, useLayoutEffect, useRef, type MutableRefObject, type RefCallback } from 'react'

/** Layout/content growth is not a request to stop following. Only human scrolling changes that preference. */
export function useStreamingAutoFollow<T extends HTMLElement>(
  active: boolean,
  content: string | undefined,
  scope?: string,
  smooth = false,
  layout?: object,
): { ref: RefCallback<T>; nodeRef: MutableRefObject<T | null>; onScroll: () => void; following: () => boolean; seed: (following: boolean, place: (node: T) => void) => void } {
  const nodeRef = useRef<T | null>(null)
  const activeRef = useRef(active)
  activeRef.current = active
  // A snapshot settling into live text changes the easing, not the reader's
  // scroll intent. Keep the callback ref attached across those transitions.
  const smoothRef = useRef(smooth)
  smoothRef.current = smooth
  const follow = useRef(true)
  const intentUntil = useRef(0)
  const observedTop = useRef(0)
  const intentBottom = useRef<number>()
  const intentDirection = useRef(0)
  const frame = useRef(0)
  const detach = useRef<(() => void) | null>(null)
  const previous = useRef({ active: false, scope })
  const cancel = useCallback(() => {
    if (frame.current) cancelAnimationFrame(frame.current)
    frame.current = 0
  }, [])
  const schedule = useCallback(() => {
    if (!activeRef.current || !follow.current) { cancel(); return }
    // Content commits and MutationObserver notifications share this frame.
    // Repeated cancellation can starve the follower on a busy writing page.
    if (frame.current) return
    const followBottom = () => {
      frame.current = 0
      const node = nodeRef.current
      if (!node || !activeRef.current || !follow.current) return
      const distance = node.scrollHeight - node.clientHeight - node.scrollTop
      if (distance <= 0) return
      // Ease a line wrap, but jump directly to the end of a pre-existing chapter.
      if (smoothRef.current && distance > 1 && distance < node.clientHeight) {
        const before = node.scrollTop
        node.scrollTop += Math.max(1, distance * 0.35)
        if (node.scrollTop > before) frame.current = requestAnimationFrame(followBottom)
      } else node.scrollTop = node.scrollHeight
      observedTop.current = node.scrollTop
    }
    frame.current = requestAnimationFrame(followBottom)
  }, [cancel])
  const following = useCallback(() => follow.current, [])
  const seed = useCallback((next: boolean, place: (node: T) => void) => {
    cancel()
    follow.current = next
    intentUntil.current = 0
    intentBottom.current = undefined
    intentDirection.current = 0
    const node = nodeRef.current
    if (!node) return
    place(node)
    observedTop.current = node.scrollTop
    if (next) schedule()
  }, [cancel, schedule])
  const onScroll = useCallback(() => {
    const node = nodeRef.current
    if (!node) return
    const moved = node.scrollTop !== observedTop.current
    const down = node.scrollTop > observedTop.current
    observedTop.current = node.scrollTop
    if (Date.now() > intentUntil.current || !moved) return
    // Continue a real momentum/scrollbar gesture between native events.
    intentUntil.current = Date.now() + 1200
    if (!down) { follow.current = false; cancel(); return }
    // Never treat an actual downward scroll as a request to stop following.
    // A paused reader can reach the earlier tail while more lines arrive.
    const bottom = node.scrollHeight - node.clientHeight
    const target = Math.min(bottom, intentBottom.current ?? bottom)
    if (follow.current || target - node.scrollTop <= 12) {
      follow.current = true; intentBottom.current = undefined; schedule()
    }
  }, [cancel, schedule])
  const setRef = useCallback((node: T | null) => {
    if (nodeRef.current === node) return
    detach.current?.()
    cancel()
    nodeRef.current = node
    observedTop.current = node?.scrollTop ?? 0
    follow.current = true
    intentUntil.current = 0
    intentBottom.current = undefined
    intentDirection.current = 0
    if (!node) return
    const intent = (direction = 0, distance = 0) => {
      const now = Date.now(), bottom = node.scrollHeight - node.clientHeight
      const continuingDown = now <= intentUntil.current && intentDirection.current > 0 && direction >= 0
      intentUntil.current = now + 1200
      if (!continuingDown || intentBottom.current === undefined) intentBottom.current = bottom
      if (direction) intentDirection.current = direction
      if (!activeRef.current) return
      // Pause before the browser scrolls up, rather than competing with the
      // next animation frame. An explicit downward gesture at the tail can
      // resume even if the browser has no further scroll event to dispatch.
      if (direction < 0 && bottom > 0) { follow.current = false; cancel() }
      else if (direction > 0 && Math.min(bottom, intentBottom.current ?? bottom) - node.scrollTop <= Math.max(12, distance)) {
        follow.current = true; schedule()
      }
    }
    const wheel = (event: WheelEvent) => intent(Math.sign(event.deltaY), event.deltaMode === 0 ? Math.max(0, event.deltaY) : 0)
    let touchY: number | undefined
    const touchStart = (event: TouchEvent) => { touchY = event.touches.length === 1 ? event.touches[0].clientY : undefined }
    const touchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return
      const y = event.touches[0].clientY
      intent(touchY === undefined ? 0 : Math.sign(touchY - y), touchY === undefined ? 0 : Math.max(0, touchY - y)); touchY = y
    }
    const touchEnd = () => { touchY = undefined }
    const pointerDown = () => intent()
    const pointerMove = (event: PointerEvent) => { if (event.buttons) intent() }
    const key = (event: KeyboardEvent) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || event.key === ' ' && event.shiftKey) intent(-1)
      else if (event.key === 'End') intent(1, node.scrollHeight)
      else if (['ArrowDown', 'PageDown', ' '].includes(event.key)) intent(1)
    }
    node.addEventListener('wheel', wheel, { passive: true })
    node.addEventListener('touchstart', touchStart, { passive: true })
    node.addEventListener('touchmove', touchMove, { passive: true })
    node.addEventListener('touchend', touchEnd, { passive: true })
    node.addEventListener('touchcancel', touchEnd, { passive: true })
    node.addEventListener('pointerdown', pointerDown, { passive: true })
    node.addEventListener('pointermove', pointerMove, { passive: true })
    node.addEventListener('keydown', key)
    const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(schedule)
    observer?.observe(node, { childList: true, characterData: true, subtree: true })
    detach.current = () => {
      node.removeEventListener('wheel', wheel)
      node.removeEventListener('touchstart', touchStart)
      node.removeEventListener('touchmove', touchMove)
      node.removeEventListener('touchend', touchEnd)
      node.removeEventListener('touchcancel', touchEnd)
      node.removeEventListener('pointerdown', pointerDown)
      node.removeEventListener('pointermove', pointerMove)
      node.removeEventListener('keydown', key)
      observer?.disconnect()
    }
    schedule()
  }, [cancel, schedule])
  useLayoutEffect(() => {
    if (scope !== previous.current.scope || (active && !previous.current.active)) {
      cancel()
      follow.current = true
      intentUntil.current = 0
      intentBottom.current = undefined
      intentDirection.current = 0
    }
    previous.current = { active, scope }
    schedule()
  }, [active, content, scope, cancel, schedule, layout])
  useLayoutEffect(() => {
    const node = nodeRef.current
    setRef(null)
    setRef(node)
    return () => { detach.current?.(); cancel() }
  }, [scope, setRef, cancel])
  return { ref: setRef, nodeRef, onScroll, following, seed }
}
