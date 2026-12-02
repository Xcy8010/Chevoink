import { useLayoutEffect, useRef } from 'react'

const rowItems = '[data-composer-field], [data-composer-toolbar] > *, .gs-draft-field, .gs-attach, .gs-send'

type Box = { height: number; points: { node: HTMLElement; x: number; y: number }[] }

function measure(surface: HTMLElement, items: HTMLElement[]): Box {
  const outer = surface.getBoundingClientRect()
  return {
    height: outer.height,
    points: items.map(node => {
      const { left, top } = node.getBoundingClientRect()
      return { node, x: left - outer.left, y: top - outer.top }
    }),
  }
}

// The field and tools change grid cells between a single line and multiple lines.
// Interpolate their positions inside the moving surface, including when an edit
// interrupts the transition before its next painted frame.
export function useComposerHeight<T extends HTMLElement>(layout: string) {
  const ref = useRef<T>(null)
  const last = useRef<Box>()
  const target = useRef<{ layout: string; height: number }>()
  const frame = useRef(0)
  useLayoutEffect(() => {
    const surface = ref.current
    if (!surface) return
    const items = Array.from(surface.querySelectorAll<HTMLElement>(rowItems))
    const reset = () => {
      surface.style.height = ''
      for (const item of items) item.style.translate = ''
    }
    const previous = last.current
    reset()
    const end = measure(surface, items)
    const same = target.current?.layout === layout && Math.abs(target.current.height - end.height) < .5
    // React can rerender while the animation is running without changing layout.
    // Continue that motion from the last painted frame.
    const paint = (box: Box) => {
      surface.style.height = box.height + 'px'
      for (const item of items) item.style.translate = ''
      const current = measure(surface, items)
      current.points.forEach((point, index) => {
        const intended = box.points[index]
        if (intended?.node === point.node) point.node.style.translate = (intended.x - point.x) + 'px ' + (intended.y - point.y) + 'px'
      })
      last.current = box
    }
    if (same && previous && frame.current) {
      paint(previous)
      return
    }
    cancelAnimationFrame(frame.current)
    frame.current = 0
    target.current = { layout, height: end.height }
    last.current = end
    if (!previous || same || !end.height || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const from = previous
    const start = performance.now()
    function tick(now: number) {
      const elapsed = Math.max(0, Math.min(1, (now - start) / 250))
      if (elapsed >= 1) {
        reset()
        last.current = end
        frame.current = 0
        return
      }
      const t = 1 - (1 - elapsed) ** 3
      paint({
        height: from.height + (end.height - from.height) * t,
        points: end.points.map((p, i) => {
          const prev = from.points[i]?.node === p.node ? from.points[i] : p
          return { node: p.node, x: prev.x + (p.x - prev.x) * t, y: prev.y + (p.y - prev.y) * t }
        }),
      })
      frame.current = requestAnimationFrame(tick)
    }
    tick(start)
  })
  useLayoutEffect(() => () => cancelAnimationFrame(frame.current), [])
  return ref
}
