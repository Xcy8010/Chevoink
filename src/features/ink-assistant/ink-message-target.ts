import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

type Location = {
  entry: string
  id?: string
  host: RefObject<HTMLDivElement | null>
  ready: boolean
  loading: boolean
  more: boolean
  page: number
  count: number
  next: () => void
}

// Resolve one deliberate navigation against the conversation's normal pages.
// Do not change the active chat or fall back to a different message.
export function useMessageTarget({ entry, id, host, ready, loading, more, page, count, next }: Location) {
  const cursor = useRef<{ key: string; page: number; count: number }>()
  const [result, setResult] = useState<{ key: string; error?: string }>()
  const key = id ? entry + ':' + id : undefined
  const searching = !!key && result?.key !== key
  useLayoutEffect(() => {
    if (!searching || !key || !ready || loading || !host.current) return
    const row = Array.from(host.current.querySelectorAll<HTMLElement>('[data-message-id]'))
      .find(node => node.dataset.messageId === id)
    if (row) {
      row.tabIndex = -1
      row.focus({ preventScroll: true })
      row.scrollIntoView?.({ block: 'center', behavior: 'instant' })
      setResult({ key })
      return
    }
    const prior = cursor.current
    if (!more || prior?.key === key && prior.page < page && prior.count >= count) {
      setResult({ key, error: '这条消息已失效或暂时不可见。' })
      return
    }
    if (prior?.key === key && prior.page === page) return
    cursor.current = { key, page, count }
    next()
  }, [searching, key, id, host, ready, loading, more, page, count, next])
  return {
    searching,
    error: result && result.key === key ? result.error : undefined,
    fail() { if (key) setResult({ key, error: '未能定位这条消息，请稍后重试。' }) },
  }
}
