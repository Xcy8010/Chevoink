import { useLayoutEffect, useRef } from 'react'

const rowItems = '[data-composer-field], [data-composer-toolbar] > *, .gs-draft-field, .gs-attach, .gs-send'
const duration = 260

type Point = { node: HTMLElement; x: number; y: number; width: number }
type Box = { width: number; height: number; inline: boolean; points: Point[] }
type Reflow = { inline: Box; stacked: Box }

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const mix = (from: number, to: number, progress: number) => from + (to - from) * progress
const ease = (t: number) => t * t * (3 - 2 * t)

function measure(surface: HTMLElement, items: HTMLElement[]): Box {
  const outer = surface.getBoundingClientRect()
  return {
    width: outer.width,
    height: outer.height,
    inline: surface.hasAttribute('data-composer-inline-layout'),
    points: items.map(node => {
      const { left, top, width } = node.getBoundingClientRect()
      return { node, x: left - outer.left, y: top - outer.top, width }
    }),
  }
}

export function useComposerHeight<T extends HTMLElement>(layout: string) {
  const ref = useRef<T>(null)
  const update = useRef<(layout: string) => void>()

  useLayoutEffect(() => {
    const surface = ref.current
    if (!surface) return

    let items: HTMLElement[] = []
    let field: HTMLElement | undefined
    let target: { layout: string; box: Box } | undefined
    let painted: Box | undefined
    let animation: { from: Box; start: number; reflow?: Reflow } | undefined
    let frame = 0
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')

    function reset() {
      if (!surface) return
      surface.style.height = ''
      if (field) {
        field.style.width = ''
        field.removeAttribute('data-composer-reflow')
      }
      for (const item of items) item.style.translate = ''
    }

    function paint(now: number) {
      if (!surface || !target || !animation) return
      const end = target.box
      const { from, start, reflow } = animation
      const elapsed = clamp((now - start) / duration)
      if (elapsed === 1) {
        reset()
        painted = end
        animation = undefined
        return
      }

      const t = reflow ? ease(elapsed) : 1 - (1 - elapsed) ** 3
      const height = mix(from.height, end.height, t)
      surface.style.height = height + 'px'
      for (const item of items) item.style.translate = ''
      let fieldX: number | undefined
      if (field && reflow) {
        const inline = end.inline ? end : reflow.inline
        const stacked = end.inline ? reflow.stacked : end
        const inlineField = inline.points.find(point => point.node === field)
        const stackedField = stacked.points.find(point => point.node === field)
        if (inlineField && stackedField) {
          // Leave space for the tools beside the text until they clear its row.
          const stackedProgress = clamp((height - inline.height) / Math.max(1, stacked.height - inline.height))
          const spread = ease(clamp((stackedProgress - .56) / .44))
          fieldX = mix(inlineField.x, stackedField.x, spread)
          const rightInset = mix(inline.width - inlineField.x - inlineField.width, stacked.width - stackedField.x - stackedField.width, spread)
          field.style.width = `max(0px, 100cqw - ${fieldX + rightInset}px)`
          field.setAttribute('data-composer-reflow', '')
        }
      }

      const current = measure(surface, items)
      current.points = current.points.map((point, index) => {
        const to = end.points[index]?.node === point.node ? end.points[index] : point
        const origin = from.points.find(p => p.node === point.node) ?? to
        // Both groups stay anchored to their edge while the pane width changes.
        const x = reflow
          ? point.node === field ? fieldX ?? point.x : point.x
          : mix(origin.x, to.x, t)
        const boundedX = Math.max(0, Math.min(x, current.width - point.width))
        const y = mix(origin.y, to.y, t)
        point.node.style.translate = (boundedX - point.x) + 'px ' + (y - point.y) + 'px'
        return { ...point, x: boundedX, y }
      })
      painted = current
    }

    function tick(now: number) {
      paint(now)
      frame = animation ? requestAnimationFrame(tick) : 0
    }

    function sync(nextLayout: string) {
      if (!surface) return
      const previous = target
      reset()
      // Commit the layout and its first animated height together when the container query changes.
      const inline = surface.hasAttribute('data-composer-inline') &&
        getComputedStyle(surface).getPropertyValue('--agent-composer-inline-layout').trim() === '1'
      surface.toggleAttribute('data-composer-inline-layout', inline)
      items = Array.from(surface.querySelectorAll<HTMLElement>(rowItems))
      field = items.find(item => item.hasAttribute('data-composer-field'))
      const end = measure(surface, items)
      target = { layout: nextLayout, box: end }

      const changed = previous && (previous.layout !== nextLayout || previous.box.inline !== end.inline || Math.abs(previous.box.height - end.height) >= .5)
      if (!motion?.matches && animation && !changed) {
        paint(performance.now())
        return
      }

      cancelAnimationFrame(frame)
      frame = 0
      const continuingReflow = animation?.reflow
      animation = undefined
      const from = painted
      painted = end
      if (!previous || !from?.height || !end.height || !changed || motion?.matches) return
      // Explicit expand/collapse is animated by the editable viewport itself.
      if (previous.layout === 'expanded' || nextLayout === 'expanded') return
      // An editing field grows in whole lines immediately. Animating the outer
      // box to a smaller intermediate height lets live text and the caret
      // escape the surface or collide with the toolbar. Use natural layout
      // while editing; retain the existing reflow motion when unfocused.
      const active = document.activeElement
      if (active instanceof HTMLElement && surface.contains(active) &&
        active.matches('[data-agent-composer-editor], .gs-draft-field textarea')) return

      const resized = Math.abs(previous.box.width - end.width) >= .5
      let reflow = continuingReflow
      if ((resized || continuingReflow) && previous.box.inline !== end.inline) {
        reflow = end.inline ? { inline: end, stacked: previous.box } : { inline: previous.box, stacked: end }
      }
      if (resized && !reflow) return

      animation = { from, start: performance.now(), reflow }
      tick(animation.start)
    }

    update.current = sync
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(([entry]) => {
      if (target && Math.abs((entry.borderBoxSize?.[0]?.inlineSize ?? surface.getBoundingClientRect().width) - target.box.width) >= .5) {
        sync(target.layout)
      }
    })
    observer?.observe(surface, { box: 'border-box' })
    const onMotionChange = () => { if (target) sync(target.layout) }
    motion?.addEventListener?.('change', onMotionChange)
    return () => {
      observer?.disconnect()
      motion?.removeEventListener?.('change', onMotionChange)
      cancelAnimationFrame(frame)
      reset()
    }
  }, [])

  useLayoutEffect(() => update.current?.(layout))
  return ref
}
