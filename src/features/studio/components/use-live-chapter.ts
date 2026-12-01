import { useEffect, useLayoutEffect, useRef } from 'react'
import { buildApiUrl } from '@/app/api-base'
import { getChapterContent, requestData } from '../api'
import type { Chapter } from '../../../../shared/contracts/index.js'

type Options = {
  novelId: string
  chapterId: string | null
  scope?: string
  revision: () => number
  busy: () => boolean
  accept: (chapter: Chapter) => void
}

/** Listen only to the open chapter. Notifications carry a revision, never the manuscript. */
export function useLiveChapter(options: Options) {
  const current = useRef(options)
  useLayoutEffect(() => { current.current = options })
  const { novelId, chapterId, scope } = options
  useEffect(() => {
    if (!scope || !chapterId || chapterId.startsWith('local-')) return
    const path = '/api/novels/' + encodeURIComponent(novelId) + '/chapters/' + encodeURIComponent(chapterId) + '/updates'
    let source: EventSource | undefined
    let poll: number | undefined
    let retry: number | undefined
    let epoch = 0
    let wanted = 0
    let fetching = false
    let readingVersion = false
    const active = (generation: number) => epoch === generation && current.current.scope === scope
      && current.current.novelId === novelId && current.current.chapterId === chapterId && !document.hidden
    function later(delay = 1000) {
      if (retry === undefined) retry = window.setTimeout(() => { retry = undefined; void catchUp() }, delay)
    }
    async function catchUp() {
      const generation = epoch
      if (!active(generation) || fetching || wanted <= current.current.revision()) return
      if (current.current.busy()) { later(); return }
      fetching = true
      let failed = false
      try {
        const chapter = await getChapterContent(novelId, chapterId!)
        if (active(generation) && chapter.novelId === novelId && chapter.id === chapterId
          && chapter.revision > current.current.revision() && !current.current.busy()) current.current.accept(chapter)
      } catch { failed = true }
      finally {
        if (epoch === generation) {
          fetching = false
          if (active(generation) && wanted > current.current.revision()) later(failed ? 5000 : 1000)
        }
      }
    }
    function observe(value: { chapterId?: string; revision?: number }) {
      if (value.chapterId !== chapterId || !Number.isSafeInteger(value.revision)) return
      wanted = Math.max(wanted, value.revision!)
      void catchUp()
    }
    async function probe() {
      const generation = epoch
      if (!active(generation) || readingVersion) return
      readingVersion = true
      try {
        const value = await requestData<{chapterId: string; revision: number}>(path, { headers: { Accept: 'application/json' } })
        if (active(generation)) observe(value)
      } catch { /* Native SSE reconnect or the next metadata poll will recover. */ }
      finally { if (epoch === generation) readingVersion = false }
    }
    function fallback() {
      if (poll !== undefined) return
      void probe()
      poll = window.setInterval(() => void probe(), 5000)
    }
    function start() {
      if (document.hidden || source || poll !== undefined) return
      if (typeof EventSource === 'undefined') { fallback(); return }
      try {
        const connection = new EventSource(buildApiUrl(path), { withCredentials: true })
        source = connection
        connection.addEventListener('chapter.revision', event => {
          if (source !== connection) return
          try { observe(JSON.parse((event as MessageEvent).data)) } catch { /* Ignore malformed hints. */ }
        })
        connection.onopen = () => {
          if (source !== connection) return
          window.clearInterval(poll)
          poll = undefined
        }
        connection.onerror = () => { if (source === connection) fallback() }
      } catch { fallback() }
    }
    function stop() {
      epoch++
      source?.close()
      source = undefined
      window.clearInterval(poll)
      window.clearTimeout(retry)
      poll = retry = undefined
      readingVersion = fetching = false
    }
    const visibility = () => { if (document.hidden) stop(); else start() }
    const online = () => { stop(); start() }
    start()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('online', online)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('online', online)
    }
  }, [novelId, chapterId, scope])
}
