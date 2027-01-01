import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { inkLookDescription, inkLookIds, inkLookLabel, type InkLook } from '../../../shared/ink-profile-look'
import { InkPortrait } from './InkPortrait'
import { endLookSlide, prepareLookSlide, selectLook } from './motion/look-transition'

type Props = { selected?: InkLook; busy: boolean; editor?: boolean; choose: (look: InkLook) => void }

export function InkLookPicker({ selected, busy, editor, choose }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const focusCard = useRef(false)
  const slide = useRef<() => void>()
  const swipe = useRef<{ id: number; x: number; y: number }>()
  const suppressClick = useRef(false)
  const [count, setCount] = useState(2)
  // Anchoring on an item keeps the current selection visible across layout changes.
  const current = Math.max(0, inkLookIds.indexOf(selected ?? 'ink'))
  const [anchor, setAnchor] = useState(current)
  useLayoutEffect(() => { setAnchor(current) }, [current])
  useLayoutEffect(() => {
    const node = root.current!
    const measure = () => {
      const width = node.clientWidth
      if (width) setCount(width < (editor ? 330 : 640) ? 1 : 2)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [editor])

  useLayoutEffect(() => {
    const node = page.current!
    // Prevent native horizontal flings from swallowing the next tap.
    function move(event: TouchEvent) {
      const start = swipe.current
      if (!start || !event.cancelable || event.touches.length !== 1) return
      const touch = event.touches[0]
      if (Math.abs(touch.clientX - start.x) > 1.3 * Math.abs(touch.clientY - start.y)) event.preventDefault()
    }
    node.addEventListener('touchmove', move, { passive: false })
    return () => {
      node.removeEventListener('touchmove', move)
      endLookSlide(node)
    }
  }, [])

  useLayoutEffect(() => {
    endLookSlide(page.current!)
  }, [count])

  const index = Math.floor(anchor / count)
  const last = Math.ceil(inkLookIds.length / count) - 1
  const visible = inkLookIds.slice(index * count, (index + 1) * count)
  function browse(next: number, focus = false) {
    if (next === index || next < 0 || next > last || busy) return
    slide.current = prepareLookSlide(page.current!, next - index)
    focusCard.current = focus
    setAnchor(next * count)
  }
  useLayoutEffect(() => {
    if (focusCard.current) page.current?.querySelector('button')?.focus({ preventScroll: true })
    focusCard.current = false
    slide.current?.()
    slide.current = undefined
  }, [index])

  return <div className="ink-look-picker" ref={root} role="group" aria-label="选择形象"
    data-layout={editor ? 'editor' : 'settings'} data-count={count}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
      const next = event.key === 'ArrowLeft' ? index - 1 : event.key === 'ArrowRight' ? index + 1
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : undefined
      if (next === undefined) return
      event.preventDefault()
      browse(next, true)
    }}>
    <button type="button" className="ink-look-arrow" aria-label="上一页形象" disabled={busy || !index}
      onClick={event => browse(index - 1, !event.detail && index === 1)}><ChevronLeft aria-hidden="true"/></button>
    <div className="look-window"><div ref={page} className="ink-look-page look-strip" aria-live="polite" aria-atomic="true"
      onPointerDown={event => {
        suppressClick.current = false
        if (event.pointerType !== 'touch' || !event.isPrimary || busy) { swipe.current = undefined; return }
        swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
      }}
      onPointerCancel={() => { swipe.current = undefined }}
      onPointerUp={event => {
        const start = swipe.current
        if (!start || start.id !== event.pointerId) return
        swipe.current = undefined
        const dx = event.clientX - start.x, dy = event.clientY - start.y
        suppressClick.current = Math.hypot(dx, dy) > 10
        if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.3) browse(index + (dx < 0 ? 1 : -1))
      }}>
      {visible.map(look => <button type="button" className="ink-look-card look-tile" key={look}
        aria-pressed={look === selected} disabled={busy} onClick={event => {
          if (event.detail && suppressClick.current) return
          if (look !== selected) selectLook(event.currentTarget)
          choose(look)
        }}>
        <span className="ink-look-art"><InkPortrait look={look} still/></span>
        <span className="ink-look-copy look-label"><strong>{inkLookLabel(look)}</strong>
          {!editor && <span>{inkLookDescription(look)}</span>}
        </span>
        {!editor && look === selected && <Check className="ink-look-check" size={18} aria-hidden="true"/>}
      </button>)}
    </div></div>
    <button type="button" className="ink-look-arrow" aria-label="下一页形象" disabled={busy || index === last}
      onClick={event => browse(index + 1, !event.detail && index + 1 === last)}><ChevronRight aria-hidden="true"/></button>
  </div>
}
