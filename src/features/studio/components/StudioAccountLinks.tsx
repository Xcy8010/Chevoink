import { useId, useRef, useState, type MouseEvent } from 'react'
import { BookOpen, ChevronRight, CircleHelp, ExternalLink, Gift, IdCard, LifeBuoy, LogOut } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { requestJson } from '@/app/api-client'
import { useShellStore } from '@/store/useShellStore'
import { isNativeApp, openExternalUrl } from '@/lib/native-app'
import './studio-account-links.css'

const helpLinks = [
  { href: '/account/docs?doc=changelog', label: '新功能', Icon: Gift },
  { href: '/account/docs', label: '用户指南', Icon: BookOpen },
  { href: '/account/docs?doc=faq', label: '常见问题', Icon: CircleHelp },
]

export default function StudioAccountLinks({ onOpen }: { onOpen?: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [logoutFailed, setLogoutFailed] = useState(false)
  const navigate = useNavigate()
  const trigger = useRef<HTMLButtonElement>(null)
  const links = useRef<HTMLDivElement>(null)
  const id = useId()

  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (isNativeApp()) {
      event.preventDefault()
      openExternalUrl(event.currentTarget.href)
    }
    setExpanded(false)
    onOpen?.()
  }

  async function signOut() {
    setLogoutFailed(false)
    setSigningOut(true)
    try {
      await requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
    } catch {
      setLogoutFailed(true)
      setSigningOut(false)
      return
    }
    onOpen?.()
    useShellStore.getState().setGuest('logout')
    navigate('/studio', { replace: true })
  }

  return <div className="studio-account-links" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false) }}>
    <a href="/account/profile" target="_blank" rel="noopener noreferrer" onClick={follow}>
      <IdCard />创作账号<ExternalLink />
    </a>
    <div className="studio-help-group"
      onPointerEnter={e => { if (e.pointerType === 'mouse') setExpanded(true) }}
      onPointerLeave={e => { if (e.pointerType === 'mouse' && !e.currentTarget.contains(document.activeElement)) setExpanded(false) }}
      onKeyDown={e => {
        if (expanded && (e.key === 'Escape' || e.key === 'ArrowLeft')) {
          e.stopPropagation()
          e.preventDefault()
          setExpanded(false)
          trigger.current?.focus()
        }
      }}>
      <button ref={trigger} type="button" aria-expanded={expanded} aria-controls={id}
        onClick={() => setExpanded(!expanded)} onKeyDown={e => {
          if (e.key === 'ArrowRight') {
            e.preventDefault()
            setExpanded(true)
            requestAnimationFrame(() => links.current?.querySelector('a')?.focus())
          }
        }}><LifeBuoy />帮助<ChevronRight /></button>
      <div ref={links} id={id} hidden={!expanded} className="studio-help-panel">
        <div className="studio-help-items">
          {helpLinks.map(({ href, label, Icon }) => <a key={href} href={href} target="_blank" rel="noopener noreferrer" onClick={follow}>
            <Icon />{label}<ExternalLink />
          </a>)}
        </div>
      </div>
    </div>
    <div className="studio-card-divider" />
    <button type="button" disabled={signingOut} onClick={() => void signOut()}><LogOut />{signingOut ? '正在退出…' : '退出登录'}</button>
    {logoutFailed && <p className="px-2 py-1 text-xs text-[var(--text-secondary)]" role="alert">暂时无法确认退出登录，请稍后重试。</p>}
  </div>
}
