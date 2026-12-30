import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import DiscoverIntro from './DiscoverIntro'
import { useNativeAndroidTabletLandscape } from '@/lib/handheld'

const wallQuery = '(min-width: 900px) and (min-height: 520px) and (prefers-reduced-motion: no-preference)'
const unit = (n: number) => Math.max(0, Math.min(1, n))

/** The tablet uses native two-axis scrolling, with the same initial crop as the mouse wall. */
function positionWall(view: HTMLElement, plane: HTMLElement, tablet: boolean) {
  const media = window.matchMedia(tablet ? wallQuery : '(hover: hover) and (pointer: fine) and ' + wallQuery)
  let x = .5, y = .5, targetX = .5, targetY = .5
  let travelX = 0, travelY = 0, frame = 0, previous = 0
  function paint() {
    plane.style.transform = `translate3d(${-x * travelX}px,${-y * travelY}px,0)`
  }
  function tick(time: number) {
    const dt = previous ? Math.min(time - previous, 64) : 16
    previous = time
    const step = 1 - Math.exp(-dt / 136)
    x += (targetX - x) * step
    y += (targetY - y) * step
    if (Math.abs(targetX - x) * travelX + Math.abs(targetY - y) * travelY < .25) {
      x = targetX
      y = targetY
      previous = frame = 0
    } else frame = requestAnimationFrame(tick)
    paint()
  }
  function aim(horizontal: number, vertical: number) {
    if (!media.matches) return
    targetX = unit(horizontal)
    targetY = unit(vertical)
    if (!frame) frame = requestAnimationFrame(tick)
  }
  function measure() {
    view.toggleAttribute('data-pan', media.matches)
    if (!media.matches) {
      cancelAnimationFrame(frame)
      previous = frame = 0
      x = y = targetX = targetY = .5
      plane.style.removeProperty('transform')
      return
    }
    travelX = Math.max(0, plane.offsetWidth - view.clientWidth)
    travelY = Math.max(0, plane.offsetHeight - view.clientHeight)
    if (tablet) {
      const scroller = plane.parentElement!
      scroller.scrollLeft = travelX / 2
      scroller.scrollTop = travelY / 2
    } else paint()
  }
  function move(event: PointerEvent) {
    if (!media.matches || event.pointerType === 'touch') return
    const box = view.getBoundingClientRect()
    aim(((event.clientX - box.left) / box.width - .5) * 1.16 + .5,
        ((event.clientY - box.top) / box.height - .5) * 1.16 + .5)
  }
  function focus(event: FocusEvent) {
    if (!media.matches || !(event.target instanceof HTMLElement) || !event.target.matches(':focus-visible')) return
    const book = event.target.closest('article')
    if (!book) return
    const box = view.getBoundingClientRect()
    const rect = book.getBoundingClientRect()
    aim(x + (rect.left + rect.width / 2 - box.left - box.width / 2) / Math.max(1, travelX),
        y + (rect.top + rect.height / 2 - box.top - box.height / 2) / Math.max(1, travelY))
  }
  const center = () => aim(.5, .5)
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
  observer?.observe(view)
  observer?.observe(plane)
  media.addEventListener('change', measure)
  if (!tablet) {
    view.addEventListener('pointermove', move, { passive: true })
    view.addEventListener('pointerleave', center)
    plane.addEventListener('focusin', focus)
  }
  measure()
  return () => {
    observer?.disconnect()
    cancelAnimationFrame(frame)
    media.removeEventListener('change', measure)
    view.removeEventListener('pointermove', move)
    view.removeEventListener('pointerleave', center)
    plane.removeEventListener('focusin', focus)
    plane.style.removeProperty('transform')
    view.removeAttribute('data-pan')
  }
}

export default function CoverWall({ children, onBrowse, showcase, columns, rows }: {
  children: ReactNode
  onBrowse: () => void
  showcase: boolean
  columns: number
  rows: number
}) {
  const wall = useRef<HTMLElement>(null)
  const books = useRef<HTMLDivElement>(null)
  const tablet = useNativeAndroidTabletLandscape()
  useLayoutEffect(() => {
    if (showcase && wall.current && books.current && typeof window.matchMedia === 'function') return positionWall(wall.current, books.current, tablet)
  }, [showcase, tablet])

  return (
    <section ref={wall} className={showcase ? 'discover-gallery is-showcase' : 'discover-gallery'} aria-label="发现好书">
      {showcase && <DiscoverIntro />}
      <div className={tablet ? 'discover-wall-touch' : 'contents'}>
        <div ref={books} className="discover-gallery-books"
          style={showcase ? { '--columns': columns, '--rows': rows } as CSSProperties : undefined}>
          {children}
        </div>
      </div>
      {showcase && <button className="wall-more" type="button" onClick={onBrowse}>查看全部<ChevronRight size={15} /></button>}
    </section>
  )
}
