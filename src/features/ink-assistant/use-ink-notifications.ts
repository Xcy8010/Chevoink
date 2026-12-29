import { useEffect, useLayoutEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { quietNow } from '../../../shared/ink-quiet'
import { bindNotifications, notify, setInkView } from '@/features/notifications/delivery'
import { audible, readSettings } from '@/features/notifications/preferences'
import type { InkIdentity } from './ink-client'

export function newInkNotice(previous: InkIdentity | undefined, next: InkIdentity, now: number) {
  return !!previous?.profile && !!next.profile && previous.epoch === next.epoch &&
    next.inbox.received > previous.inbox.received && next.inbox.received > next.inbox.seen &&
    !quietNow(next.silence ?? null, now, false, next.quietOnce)
}

export function useInkNotifications(owner: string | null, identity: InkIdentity | undefined, open: boolean, device?: string | null) {
  const client = useQueryClient()
  const last = useRef<InkIdentity>()
  useLayoutEffect(() => {
    last.current = undefined
    if (owner) return bindNotifications(owner, device)
  }, [owner, device])
  useLayoutEffect(() => {
    setInkView(open)
    return () => setInkView(false)
  }, [open])
  useEffect(() => {
    if (!owner || !identity) return
    const previous = last.current
    if (previous && (previous.epoch > identity.epoch ||
      previous.epoch === identity.epoch && previous.inbox.received > identity.inbox.received)) return
    last.current = identity
    if (newInkNotice(previous, identity, Date.now())) {
      notify(owner, { kind: 'ink', id: 'ink:' + identity.epoch + ':' + identity.inbox.received })
    }
  }, [identity, owner, device])

  // Hidden pages can lose the foreground SSE connection. Refresh only the
  // light identity counter, never fetch message bodies or acknowledge reads.
  const adopted = !!identity?.profile
  useEffect(() => {
    if (!owner || !adopted) return
    let interval: number | undefined
    function check() {
      if (!owner || (document.hasFocus() && !document.hidden) || !navigator.onLine || !audible(readSettings(owner), 'ink')) return
      void client.refetchQueries({ queryKey: ['ink', owner, 'identity'], exact: true, type: 'active' }, { cancelRefetch: false })
    }
    function visibility() {
      window.clearInterval(interval)
      if (document.hidden || !document.hasFocus()) interval = window.setInterval(check, 20_000)
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('blur', visibility)
    window.addEventListener('focus', visibility)
    window.addEventListener('chevoink:ink-updated', check)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('blur', visibility)
      window.removeEventListener('focus', visibility)
      window.removeEventListener('chevoink:ink-updated', check)
    }
  }, [owner, adopted, client])
}
