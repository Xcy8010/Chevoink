import { useCallback, useEffect, useRef } from 'react'

/** One outgoing save, newest navigation intent, fenced by the actual workspace owner. */
export function useWorkspaceNovelTransition<Owner>({ owner, novelId, save, navigate, onError }: {
  owner: Owner; novelId: string; save: () => Promise<void>
  navigate: (novelId: string, sessionId?: string) => void; onError: (error: unknown) => void
}) {
  const latest = useRef({ owner, novelId, save, navigate, onError })
  latest.current = { owner, novelId, save, navigate, onError }
  const intent = useRef(0), saving = useRef<{ owner: Owner; promise: Promise<void> } | null>(null)
  useEffect(() => () => { intent.current++ }, [])
  return useCallback(async (target: string | (() => Promise<string>), sessionId?: string, beforeNavigate?: (novelId: string) => void,
    follow?: () => void) => {
    const revision = ++intent.current, current = latest.current
    // Selecting A while A -> B is saving cancels B, including before any await.
    if (target === current.novelId && !sessionId && !follow) return
    try {
      if (saving.current?.owner !== current.owner) {
        const promise = Promise.resolve().then(() => {
          if (latest.current.owner !== current.owner) throw new Error('作品或任务已经切换。')
          return current.save()
        })
        const flight = { owner: current.owner, promise }
        saving.current = flight
        void promise.finally(() => { if (saving.current === flight) saving.current = null }).catch(() => {})
      }
      await saving.current.promise
      if (revision !== intent.current || latest.current.owner !== current.owner) return
      // Create only after the outgoing draft is safe. A later navigation wins
      // even if creation has already reached the server.
      const destination = typeof target === 'string' ? target : await target()
      if (revision !== intent.current || latest.current.owner !== current.owner) return
      if (typeof target !== 'string') {
        // Edits made while the new work was being created still belong to the old work.
        await latest.current.save()
        if (revision !== intent.current || latest.current.owner !== current.owner) return
      }
      beforeNavigate?.(destination)
      if (follow) follow()
      else latest.current.navigate(destination, sessionId)
    } catch (error) {
      if (revision === intent.current && latest.current.owner === current.owner) latest.current.onError(error)
    }
  }, [])
}
