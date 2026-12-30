import { useEffect, useLayoutEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { quietNow } from '../../../shared/ink-quiet'
import { bindNotifications, notify, setInkView } from '@/features/notifications/delivery'
import { audible, readSettings } from '@/features/notifications/preferences'
import type { InkIdentity } from './ink-client'
import type { ForegroundNoticeItem } from '@/features/notifications/ForegroundNotice'

const backgroundCheck = 20_000

export function newInkNotice(previous: InkIdentity | undefined, next: InkIdentity, localNow: number) {
  const delivery = next.lastDelivery
  const at = Date.parse(delivery?.at ?? '')
  // Compare timestamps from one server clock, including when the device clock
  // is wrong. Allow one background poll plus transport time, never a replay.
  const now = next.serverNow === undefined ? localNow : Date.parse(next.serverNow)
  return !!delivery && delivery.sequence === next.inbox.received && Number.isFinite(at) && now >= at && now - at <= backgroundCheck + 5000 && !!previous?.profile && !!next.profile && previous.epoch === next.epoch &&
    next.inbox.received > previous.inbox.received && next.inbox.received > next.inbox.seen &&
    !quietNow(next.silence ?? null, now, false, next.quietOnce)
}

export function useInkNotifications(owner: string | null, identity: InkIdentity | undefined, open: boolean, device?: string | null, foreground?: (item: ForegroundNoticeItem) => void) {
  const client = useQueryClient()
  const last = useRef<InkIdentity>()
  useLayoutEffect(() => {
    last.current = undefined
    if (owner) return bindNotifications(owner, device, foreground)
  }, [owner, device, foreground])
  useLayoutEffect(() => {
    setInkView(open)
    return () => setInkView(false)
  }, [open])
  useEffect(() => {
    if (!owner || !identity) return
    const previous = last.current
    if (previous && (previous.epoch > identity.epoch ||
      previous.epoch === identity.epoch && previous.inbox.received > identity.inbox.received)) return
    if (previous?.epoch === identity.epoch && identity.inbox.received > previous.inbox.received &&
      identity.inbox.received > identity.inbox.seen && identity.lastDelivery?.sequence !== identity.inbox.received) return
    last.current = identity
    if (newInkNotice(previous, identity, Date.now())) {
      const id = 'ink:' + identity.epoch + ':' + identity.inbox.received
      const delivery = identity.lastDelivery!
      notify(owner, { kind: 'ink', id, foreground: {
        id, kind: delivery.kind === 'reminder' ? 'reminder' : 'message', avatar: identity.profile?.look === 'fish' ? 'fish' : 'ink',
        source: identity.profile!.name, title: delivery.kind === 'reminder' ? '提醒' : delivery.kind === 'result' ? '任务进展' : '新消息',
        body: delivery.body ?? '你收到了一条新的消息，点击查看。',
        at: Date.parse(delivery.at), route: '/studio?assistant=ink',
      } })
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
      if (document.hidden || !document.hasFocus()) interval = window.setInterval(check, backgroundCheck)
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
