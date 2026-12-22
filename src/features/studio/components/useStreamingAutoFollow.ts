import { useCallback, useLayoutEffect, useRef, type MutableRefObject, type RefCallback } from 'react'

/** Layout/content growth is not a request to stop following. Only human scrolling changes that preference. */
export function useStreamingAutoFollow<T extends HTMLElement>(
  active: boolean,
  content: string | undefined,
  scope?: string,
  smooth = false,
  layout?: object,
): { ref: RefCallback<T>; nodeRef: MutableRefObject<T | null>; onScroll: () => void } {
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
  const frame = useRef(0)
  const detach = useRef<(() => void) | null>(null)
  const previous = useRef({ active: false, scope })
  const cancel = useCallback(() => {
    if (frame.current) cancelAnimationFrame(frame.current)
    frame.current = 0
  }, [])
  const schedule = useCallback(() => {
    cancel()
    if (!activeRef.current || !follow.current) return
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
  const onScroll = useCallback(() => {
    const node = nodeRef.current
    if (!node) return
    const moved = node.scrollTop !== observedTop.current
    const down = node.scrollTop > observedTop.current
    observedTop.current = node.scrollTop
    if (!moved || Date.now() > intentUntil.current) return
    // A new line can arrive between the gesture and its scroll event.
    const bottom = node.scrollHeight - node.clientHeight
    const target = down ? Math.min(bottom, intentBottom.current ?? bottom) : bottom
    intentBottom.current = undefined
    follow.current = target - node.scrollTop <= 12
    if (!follow.current) cancel()
    else if (down) schedule()
  }, [cancel, schedule])
  const setRef = useCallback((node: T | null) => {
    if (nodeRef.current === node) return
    detach.current?.()
    cancel()
    nodeRef.current = node
    observedTop.current = node?.scrollTop ?? 0
    follow.current = true
    intentUntil.current = 0
    if (!node) return
    const intent = () => {
      intentUntil.current = Date.now() + 1200
      intentBottom.current = node.scrollHeight - node.clientHeight
    }
    const pointerMove = (event: PointerEvent) => { if (event.buttons) intent() }
    const key = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) intent()
    }
    node.addEventListener('wheel', intent, { passive: true })
    node.addEventListener('touchmove', intent, { passive: true })
    node.addEventListener('pointerdown', intent, { passive: true })
    node.addEventListener('pointermove', pointerMove, { passive: true })
    node.addEventListener('keydown', key)
    const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(schedule)
    observer?.observe(node, { childList: true, characterData: true, subtree: true })
    detach.current = () => {
      node.removeEventListener('wheel', intent)
      node.removeEventListener('touchmove', intent)
      node.removeEventListener('pointerdown', intent)
      node.removeEventListener('pointermove', pointerMove)
      node.removeEventListener('keydown', key)
      observer?.disconnect()
    }
    schedule()
  }, [cancel, schedule])
  useLayoutEffect(() => {
    if (scope !== previous.current.scope || (active && !previous.current.active)) {
      follow.current = true
      intentUntil.current = 0
    }
    previous.current = { active, scope }
    schedule()
    return cancel
  }, [active, content, scope, cancel, schedule, layout])
  useLayoutEffect(() => {
    const node = nodeRef.current
    setRef(null)
    setRef(node)
    return () => { detach.current?.(); cancel() }
  }, [scope, setRef, cancel])
  return { ref: setRef, nodeRef, onScroll }
}
