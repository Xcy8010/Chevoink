import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Bot, Ellipsis, PanelLeftClose, Settings, UserRound } from 'lucide-react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { useModelCreditSummary } from '@/features/account/use-model-prices'
import { RailAccount, RailCard } from '@/features/studio/components/RailAccount'
import { DesktopDestinationLinks } from './DesktopNavigation'

type Panel = 'usage' | 'profile' | 'more'
function SiteAccount(props: Omit<React.ComponentProps<typeof RailAccount>, 'credits'>) {
  const credits = useModelCreditSummary()
  return <RailAccount {...props} credits={credits} />
}

export default function SiteRail({ account, children, tabletExpanded, onTabletExpand }: {
  account: ReactNode
  children: ReactNode
  tabletExpanded?: boolean
  onTabletExpand: (expanded: boolean) => void
}) {
  const [siteExpanded, setSiteExpanded] = useState(false)
  const expanded = tabletExpanded ?? siteExpanded
  const setExpanded = tabletExpanded === undefined ? setSiteExpanded : onTabletExpand
  const [panel, setPanel] = useState<Panel | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const id = useId()
  const { pathname } = useLocation()
  const close = () => setPanel(null)
  const toggle = (key: Panel, button: HTMLButtonElement) => {
    trigger.current = button
    setPanel(prev => prev === key ? null : key)
  }
  useEffect(() => { setPanel(null) }, [pathname])
  useEffect(() => {
    if (!panel) return
    const card = document.getElementById(id + '-' + panel)
    const outside = (event: Event) => {
      const target = event.target
      if (target instanceof Node && !trigger.current?.contains(target) && !card?.contains(target)) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      close()
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [id, panel])

  return <aside className="site-rail studio-desktop-rail" data-expanded={expanded} aria-label="站点侧栏"
    onClick={event => { if (event.target instanceof Element && event.target.closest('.studio-rail-card a, .studio-profile-card button')) close() }}>
    <nav className="studio-rail-navigation studio-rail-links" aria-label="桌面工作区导航">
      <button type="button" className="studio-rail-button" aria-expanded={expanded}
        aria-label={expanded ? '收起侧边栏' : '展开侧边栏'} title={expanded ? '收起侧边栏' : '展开侧边栏'}
        onClick={() => setExpanded(!expanded)}>
        <PanelLeftClose /><span className="rail-caption">收起侧边栏</span>
      </button>
      <DesktopDestinationLinks compact />
      <button type="button" className="studio-rail-button" aria-label="更多入口" title="更多入口"
        aria-expanded={panel === 'more'} aria-controls={panel === 'more' ? id + '-more' : undefined}
        onClick={event => toggle('more', event.currentTarget)}>
        <Ellipsis /><span className="rail-caption">更多</span>
      </button>
      <RailCard open={panel === 'more'} alignTop id={id + '-more'} label="更多入口" className="studio-rail-menu">
        <Link to="/studio?panel=operations"><Bot />Agent 与定时</Link>
        {children}
      </RailCard>
      <span aria-hidden="true" className="studio-rail-divider" />
      <DesktopDestinationLinks compact messagesOnly />
      <NavLink to="/settings" className="studio-rail-button" title="设置" aria-label="设置">
        <Settings /><span className="rail-caption">设置</span>
      </NavLink>
    </nav>
    {account ? <SiteAccount cardId={id} panel={panel} toggle={toggle} navigateFromRail={close}>{account}</SiteAccount>
      : <div className="studio-rail-account">
        <button type="button" className="studio-rail-button" aria-label="登录或注册" aria-expanded={panel === 'profile'}
          onClick={event => toggle('profile', event.currentTarget)}><UserRound /><span className="rail-caption">登录或注册</span></button>
        <RailCard open={panel === 'profile'} id={id + '-profile'} label="登录或注册" className="studio-rail-menu">
          <Link to="/login?redirect=%2Fme">登录</Link><Link to="/register?redirect=%2Fme">注册</Link>
        </RailCard>
      </div>}
  </aside>
}
