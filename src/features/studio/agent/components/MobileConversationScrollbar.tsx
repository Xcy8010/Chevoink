import { useLayoutEffect, useRef, type RefObject } from 'react'

const MIN_THUMB_HEIGHT = 16
const MAX_THUMB_HEIGHT = 52

export default function MobileConversationScrollbar({ scrollRef, contentRef, footerRef }: {
  scrollRef: RefObject<HTMLDivElement>
  contentRef: RefObject<HTMLDivElement>
  footerRef: RefObject<HTMLDivElement>
}) {
  const thumbRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const content = contentRef.current
    const footer = footerRef.current
    const thumb = thumbRef.current
    if (!scroll || !content || !footer || !thumb) return

    // WebView may defer :active until touchend and retain it after Android
    // Back. Cover the interval before focus without capturing the gesture.
    let releaseFrame = 0
    const release = () => {
      if (!thumb.hasAttribute('data-pressed')) return
      cancelAnimationFrame(releaseFrame)
      releaseFrame = requestAnimationFrame(() => thumb.removeAttribute('data-pressed'))
    }
    const press = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)
        || !event.target.closest('[data-pocket-composer]')) return
      cancelAnimationFrame(releaseFrame)
      thumb.setAttribute('data-pressed', '')
    }
    footer.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', release)

    const update = () => {
      const viewport = scroll.clientHeight
      const range = scroll.scrollHeight - viewport
      const track = Math.max(0, viewport - footer.offsetHeight - 16)
      thumb.hidden = range <= 0 || track <= 0
      if (thumb.hidden) return
      const height = Math.min(track, MAX_THUMB_HEIGHT, Math.max(MIN_THUMB_HEIGHT, track * viewport / scroll.scrollHeight))
      const progress = Math.max(0, Math.min(1, scroll.scrollTop / range))
      thumb.style.height = `${height}px`
      thumb.style.transform = `translateY(${progress * (track - height)}px)`
    }

    const resize = new ResizeObserver(update)
    resize.observe(scroll)
    resize.observe(content)
    resize.observe(footer)
    scroll.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      cancelAnimationFrame(releaseFrame)
      footer.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('blur', release)
      resize.disconnect()
      scroll.removeEventListener('scroll', update)
    }
  }, [scrollRef, contentRef, footerRef])

  return <div ref={thumbRef} className="agent-mobile-scroll-thumb" aria-hidden="true" hidden />
}
