import { useCallback, useRef, useState } from 'react'
import type { ForegroundNoticeItem } from './ForegroundNotice'

/** One current card; another genuine event replaces it, never piles up cards. */
export function useForegroundNotice(owner?: string | null) {
  const [current, setNotice] = useState<{ owner?: string | null; item: ForegroundNoticeItem }>()
  const seen = useRef<{ owner?: string | null; ids: Set<string> }>({ owner, ids: new Set() })
  if (seen.current.owner !== owner) seen.current = { owner, ids: new Set() }
  const publish = useCallback((next: ForegroundNoticeItem) => {
    if (seen.current.ids.has(next.id)) return
    seen.current.ids.add(next.id)
    if (seen.current.ids.size > 64) seen.current.ids.delete(seen.current.ids.values().next().value!)
    setNotice({ owner, item: next })
  }, [owner])
  const dismiss = useCallback((id: string) => setNotice(current => current && current.owner === owner && current.item.id === id ? undefined : current), [owner])
  return { notice: current?.owner === owner ? current?.item : undefined, publish, dismiss }
}
