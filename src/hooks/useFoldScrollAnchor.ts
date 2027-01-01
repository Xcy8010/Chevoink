import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { isFoldLayout } from '@/lib/handheld'

/** Keep the top paragraph or message in view when folding changes line wrapping. */
export function useFoldScrollAnchor(
  scrollRef: RefObject<HTMLElement | null>,
  scope: string | null | undefined,
  selector: '[data-message-id]' | '[data-tts-p]',
) {
  const reflowing = useRef(false)
  useLayoutEffect(() => {
    const host = scrollRef.current
    if (!scope || !host || !('ontouchstart' in window || navigator.maxTouchPoints > 0)) return
    let width = host.clientWidth
    let folded = isFoldLayout()
    let frame = 0
    let anchor: { row: HTMLElement; offset: number } | null = null
    let atBottom = false

    const remember = () => {
      // A browser scroll correction can arrive before the resize notification.
      if (width !== host.clientWidth || reflowing.current) return
      atBottom = host.scrollHeight - host.clientHeight - host.scrollTop <= 1
      anchor = null
      if (atBottom || host.scrollTop <= 0) return
      const top = host.getBoundingClientRect().top
      const rows = host.querySelectorAll<HTMLElement>(selector)
      let low = 0
      let high = rows.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (rows[mid].getBoundingClientRect().bottom <= top) low = mid + 1
        else high = mid
      }
      const row = rows[low]
      if (!row) return
      const rect = row.getBoundingClientRect()
      // Positive offset is a gap above the row. Negative is a fraction of its text already read.
      const offset = rect.top - top
      anchor = { row, offset: offset < 0 ? offset / Math.max(1, rect.height) : offset }
    }
    const observer = new ResizeObserver(() => {
      if (!host.clientWidth || width === host.clientWidth) return
      width = host.clientWidth
      const previous = folded
      folded = isFoldLayout()
      if (!previous && !folded) return
      reflowing.current = true
      if (atBottom) host.scrollTop = host.scrollHeight
      else if (anchor && host.contains(anchor.row)) {
        const rect = anchor.row.getBoundingClientRect()
        const offset = anchor.offset < 0 ? anchor.offset * rect.height : anchor.offset
        host.scrollTop += rect.top - host.getBoundingClientRect().top - offset
      }
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        reflowing.current = false
        remember()
      })
    })
    remember()
    host.addEventListener('scroll', remember)
    observer.observe(host)
    return () => {
      observer.disconnect()
      host.removeEventListener('scroll', remember)
      cancelAnimationFrame(frame)
      reflowing.current = false
    }
  }, [scope, scrollRef, selector])

  return useCallback(() => reflowing.current, [])
}
