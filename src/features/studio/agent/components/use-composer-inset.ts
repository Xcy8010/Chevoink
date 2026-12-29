import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react'

/** Reserve only a scrollable tail, never an opaque footer behind the floating controls. */
export function useComposerInset(
  scrollRef: RefObject<HTMLDivElement>,
  pinned: MutableRefObject<boolean>,
  lastScrollTop: MutableRefObject<number>,
  collapsed: boolean,
  mobileScrollbar = false,
) {
  const footerRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const footer = footerRef.current, scroll = scrollRef.current
    if (!footer || !scroll || collapsed) return
    // Only the desktop native scrollbar track uses the inherited custom
    // property. On mobile the separate thumb measures the actual footer.
    // Updating the two scroll paddings directly avoids invalidating every
    // historical message's inherited style on each animated resize.
    if (mobileScrollbar) scroll.style.removeProperty('--agent-footer-height')
    let measuredHeight: number | undefined
    const measure = () => {
      const height = Math.ceil(footer.getBoundingClientRect().height)
      if (mobileScrollbar && height === measuredHeight) return
      measuredHeight = height
      if (mobileScrollbar) {
        scroll.style.paddingBottom = `${height + 16}px`
        scroll.style.scrollPaddingBottom = `${height + 16}px`
      } else scroll.style.setProperty('--agent-footer-height', `${height}px`)
      if (pinned.current) {
        scroll.scrollTop = scroll.scrollHeight
        lastScrollTop.current = scroll.scrollTop
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(footer)
    return () => {
      observer.disconnect()
      if (mobileScrollbar) {
        scroll.style.removeProperty('padding-bottom')
        scroll.style.removeProperty('scroll-padding-bottom')
      }
    }
  }, [scrollRef, pinned, lastScrollTop, collapsed, mobileScrollbar])
  return footerRef
}
