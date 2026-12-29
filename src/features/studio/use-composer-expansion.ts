import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { revealComposerCaret } from './agent/components/composer-caret'

type Field = HTMLDivElement | HTMLTextAreaElement

// Animate the viewport itself. Its toolbar stays in normal flow, including
// while a focused field reverses direction or has a live native selection.
export function useComposerExpansion(ref: RefObject<Field>, expanded: boolean, change: (next: boolean) => void) {
  const pending = useRef<number>()
  const active = useRef<Animation>()
  function toggle() {
    const field = ref.current
    if (!field) return
    pending.current = field.getBoundingClientRect().height
    active.current?.cancel()
    change(!expanded)
  }
  useLayoutEffect(() => {
    const field = ref.current
    const from = pending.current
    pending.current = undefined
    if (!field || !from || !field.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.dataset.studioReducedMotion === 'true') return
    const to = field.getBoundingClientRect().height
    if (Math.abs(to-from) < 1) return
    const frames = [from,to].map(px => ({height:px+'px',minHeight:px+'px',maxHeight:px+'px'}))
    const animation = field.animate(frames,{duration:260,easing:'cubic-bezier(.23,.8,.25,1)'})
    active.current = animation
    return () => { animation.cancel(); active.current = undefined }
  }, [ref,expanded])
  useEffect(() => {
    const field = ref.current
    if (!field) return
    let frame = 0
    const reveal = () => {
      if (!field.matches(':focus') || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        revealComposerCaret(field)
      })
    }
    document.addEventListener('selectionchange', reveal)
    field.addEventListener('selectionchange', reveal)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal)
    observer?.observe(field)
    return () => {
      document.removeEventListener('selectionchange', reveal)
      field.removeEventListener('selectionchange', reveal)
      observer?.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [ref])
  return toggle
}
