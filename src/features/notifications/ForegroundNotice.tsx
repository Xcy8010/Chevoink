import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { X } from 'lucide-react'
import { agentMarkUrl } from '@/lib/brand-assets'
import inkNoticeAvatar from './notice-ink.webp'
import qiviNoticeAvatar from './notice-qivi.webp'
import fishNoticeAvatar from './notice-fish.webp'
import whaleNoticeAvatar from './notice-whale.webp'
import dragonGirlNoticeAvatar from './notice-dragonGirl.webp'
import dragonBoyNoticeAvatar from './notice-dragonBoy.webp'
import catGirlNoticeAvatar from './notice-catGirl.webp'
import catBoyNoticeAvatar from './notice-catBoy.webp'
import type { InkLook } from '../../../shared/ink-profile-look'
import type { NoticeKind } from './preferences'
import './foreground-notice.css'

export type ForegroundNoticeItem = {
  id: string
  kind: NoticeKind | 'message' | 'reminder'
  /** Actual profile/project identity selected by the authenticated source. */
  avatar: InkLook | 'agent'
  source: string
  title: string
  body: string
  at: number
  route?: string
}

const avatars = {
  ink: inkNoticeAvatar, qivi: qiviNoticeAvatar, fish: fishNoticeAvatar, whale: whaleNoticeAvatar, agent: agentMarkUrl,
  dragonGirl: dragonGirlNoticeAvatar, dragonBoy: dragonBoyNoticeAvatar, catGirl: catGirlNoticeAvatar, catBoy: catBoyNoticeAvatar,
} satisfies Record<ForegroundNoticeItem['avatar'], string>
const topQuery = '(max-width:767px), (max-width:1023px) and (orientation:portrait), (orientation:portrait) and (pointer:coarse)'
const topNotice = () => window.matchMedia(topQuery).matches
function subscribeTop(listener: () => void) {
  const media = window.matchMedia(topQuery)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}
const leaveDuration = 200

/** Visual surface only: receives a verified event from its owner, never infers
 * delivery from history, sends notifications itself, or changes read state. */
export function ForegroundNotice({ item, onDismiss, onOpen }: {
  item: ForegroundNoticeItem
  onDismiss: (id: string) => void
  onOpen: (item: ForegroundNoticeItem) => void
}) {
  const mobile = useSyncExternalStore(subscribeTop, topNotice, () => false)
  const [leaving, setLeaving] = useState(false)
  const surface = useRef<HTMLElement>(null)
  const gesture = useRef<{ id: number; x: number; y: number; delta: number; moved: boolean }>()
  const suppressClick = useRef(false)
  const closed = useRef(false)
  const callbacks = useRef({ onDismiss, onOpen })
  useEffect(() => { callbacks.current = { onDismiss, onOpen } }, [onDismiss, onOpen])
  const dismiss = useCallback(() => {
    if (closed.current) return
    closed.current = true
    setLeaving(true)
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(dismiss, mobile ? 3500 : 5000)
    return () => window.clearTimeout(timer)
  }, [dismiss, mobile])
  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(() => callbacks.current.onDismiss(item.id), leaveDuration)
    return () => window.clearTimeout(timer)
  }, [leaving, item.id])
  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!mobile || event.button !== 0 || closed.current) return
    suppressClick.current = false
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, delta: 0, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = gesture.current, node = surface.current
    if (!drag || drag.id !== event.pointerId || !node || closed.current) return
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 8) return
    drag.moved = true
    suppressClick.current = true
    drag.delta = Math.min(0, dy)
    node.dataset.gesture = 'drag'
    node.style.setProperty('--notice-drag-y', drag.delta + 'px')
    node.style.setProperty('--notice-drag-opacity', String(Math.max(.4, 1 + drag.delta / 200)))
  }
  function end(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const drag = gesture.current
    if (!drag || drag.id !== event.pointerId) return
    gesture.current = undefined
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (!drag.moved) return
    if (!cancelled && drag.delta <= -44) dismiss()
    else if (surface.current) surface.current.dataset.gesture = 'return'
  }
  return <aside ref={surface} className="foreground-notice" data-notice-kind={item.kind} data-leaving={leaving} aria-label="站内通知"
    onAnimationEnd={event => {
      if (event.animationName !== 'foreground-notice-return' || leaving) return
      event.currentTarget.dataset.gesture = 'idle'
      event.currentTarget.style.removeProperty('--notice-drag-y')
      event.currentTarget.style.removeProperty('--notice-drag-opacity')
    }}>
    <button type="button" className="foreground-notice-open" aria-keyshortcuts="Escape"
      onPointerDown={begin} onPointerMove={move} onPointerUp={event => end(event)} onPointerCancel={event => end(event, true)}
      onKeyDown={event => { if (event.key === 'Escape') dismiss() }} onClick={event => {
      if (closed.current || suppressClick.current && event.detail !== 0) { suppressClick.current = false; return }
      dismiss()
      callbacks.current.onOpen(item)
    }}>
      <span className="foreground-notice-mark" data-avatar={item.avatar} aria-hidden="true">
        <img src={avatars[item.avatar]} alt="" decoding="async" />
      </span>
      <span className="foreground-notice-copy" aria-live="polite">
        <span className="foreground-notice-meta"><span>{item.source}</span><time dateTime={new Date(item.at).toISOString()}>{new Date(item.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</time></span>
        <strong>{item.title}</strong>
        <span className="foreground-notice-body">{item.body}</span>
      </span>
    </button>
    <button type="button" className="foreground-notice-close" aria-label="关闭通知" onClick={dismiss}><X size={17} strokeWidth={1.8} /></button>
  </aside>
}
