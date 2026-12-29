import { useAccountTrail } from '@/app/navigation-type'
import { useId, useRef, useState } from 'react'
import { BookOpen, Bug, ChevronRight, CircleHelp, CircleUserRound, ExternalLink, Gift, IdCard, LifeBuoy, Lightbulb, LogOut } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { requestJson } from '@/app/api-client'
import { useShellStore } from '@/store/useShellStore'
import AccountExternalLink from '@/features/account/AccountExternalLink'
import type { FeedbackKind } from '../../../../shared/contracts'
import './studio-account-links.css'

const helpLinks = [
  { href: '/account/docs?doc=changelog', label: '新功能', Icon: Gift },
  { href: '/account/docs', label: '用户指南', Icon: BookOpen },
  { href: '/account/docs?doc=faq', label: '常见问题', Icon: CircleHelp },
]

export default function StudioAccountLinks({ onOpen, onOpenProfile, onFeedback }: {
  onOpen?: () => void
  onOpenProfile?: () => void
  onFeedback?: (kind: FeedbackKind) => void
}) {
  const restored = useAccountTrail()?.resume
  const [expanded, setExpanded] = useState(!!restored?.cardPending.current && !!restored.helpExpanded)
  const [signingOut, setSigningOut] = useState(false)
  const [logoutFailed, setLogoutFailed] = useState(false)
  const navigate = useNavigate()
  const trigger = useRef<HTMLButtonElement>(null)
  const links = useRef<HTMLDivElement>(null)
  const id = useId()

  function follow() {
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
    <AccountExternalLink href="/account/profile" onClick={follow}>
      <IdCard />创作账号<ExternalLink />
    </AccountExternalLink>
    {onOpenProfile && <button type="button" onClick={() => { follow(); onOpenProfile() }}><CircleUserRound />个人资料</button>}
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
          {helpLinks.map(({ href, label, Icon }) => <AccountExternalLink key={href} href={href} onClick={follow}>
            <Icon />{label}<ExternalLink />
          </AccountExternalLink>)}
          {onFeedback && <>
            <button type="button" aria-haspopup="dialog" onClick={() => { follow(); onFeedback('suggestion') }}><Lightbulb />提交建议</button>
            <button type="button" aria-haspopup="dialog" onClick={() => { follow(); onFeedback('bug') }}><Bug />问题反馈</button>
          </>}
        </div>
      </div>
    </div>
    <div className="studio-card-divider" />
    <button type="button" disabled={signingOut} onClick={() => void signOut()}><LogOut />{signingOut ? '正在退出…' : '退出登录'}</button>
    {logoutFailed && <p className="px-2 py-1 text-xs text-[var(--text-secondary)]" role="alert">暂时无法确认退出登录，请稍后重试。</p>}
  </div>
}
