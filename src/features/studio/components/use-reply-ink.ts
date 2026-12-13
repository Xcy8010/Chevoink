import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export const REPLY_INK_SETTLE_MS = 180

/** Keep settled text as a single node. Only the newest glyphs need animation. */
export function useReplyInkStart(source: string, replyInk: boolean) {
  const previous = useRef('')
  const [inkFrom, setInkFrom] = useState<number | null>(null)
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = source
    if (source === before) return
    if (replyInk && source.startsWith(before) && document.visibilityState !== 'hidden'
      && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setInkFrom(start => start ?? before.length)
    } else {
      setInkFrom(null)
    }
  }, [source, replyInk])
  useEffect(() => {
    if (inkFrom === null) return
    const timer = window.setTimeout(() => setInkFrom(null), REPLY_INK_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [inkFrom, source])
  return inkFrom === null ? null : Math.max(inkFrom, source.length - 64)
}
