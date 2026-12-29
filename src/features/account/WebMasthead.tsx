import { useAccountTrail } from '@/app/navigation-type'
import WebPageLink from './WebPageLink'
import { useEffect, useId, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { ArrowLeft, ArrowDownToLine, PanelRight, X } from 'lucide-react'
import { agentMarkUrl } from '@/lib/brand-assets'
import { useShellStore } from '@/store/useShellStore'
import { agentCases } from './agent-intro-content'
import './web-masthead.css'

type MenuKey = 'features' | 'agent' | 'guides' | 'pricing' | 'clients'
type MenuColumn = { title?: string; links: [string, string][] }
const menus: { key: MenuKey; label: string; to: string; columns: MenuColumn[] }[] = [
  { key: 'features', label: '功能', to: '/features', columns: [
    { links: [['功能介绍', '/features'], ['创作工作台', '/studio'], ['墨域社区', '/community']] },
    { links: [['阅读与发现', '/discover'], ['作品榜单', '/rankings']] },
  ] },
  { key: 'agent', label: 'Agent', to: '/agent', columns: [
    { title: '工作模式', links: [
      ['Studio', '/agent#studio'], ['Editor', '/agent#editor'],
    ] },
    { title: '适用于', links: agentCases.map(item => [item.audience, '/agent#' + item.id]) },
    { title: '灵感', links: agentCases.map(item => [item.title, '/agent#' + item.id]) },
  ] },
  { key: 'guides', label: '指南', to: '/account/docs', columns: [
    { title: '开始使用', links: [
      ['全部指南', '/account/docs'], ['快速入门', '/account/docs?doc=quick-start'], ['常见问题', '/account/docs?doc=faq'],
    ] },
    { title: '探索墨域', links: [
      ['写作 Agent', '/account/docs?doc=writing-agent'], ['阅读器', '/account/docs?doc=reader'], ['社区互动', '/account/docs?doc=community'],
    ] },
  ] },
  { key: 'pricing', label: '定价', to: '/account/plan', columns: [
    { links: [['查看套餐', '/account/plan'], ['额度说明', '/account/docs?doc=credits'], ['计费规则', '/account/docs?doc=credits#doc-billing']] },
  ] },
  { key: 'clients', label: '下载', to: '/account/download', columns: [
    { links: [['下载中心', '/account/download'], ['Windows 版', '/account/download#windows'], ['Android 版', '/account/download#android']] },
  ] },
]

function MenuColumns({ columns, close }: { columns: MenuColumn[]; close: () => void }) {
  return columns.map(({ title, links }) => <div key={links[0][0]} className="ink-nav-column">
    {title && <p>{title}</p>}
    {links.map(([label, to]) => <WebPageLink key={to} to={to} onClick={close}>{label}</WebPageLink>)}
  </div>)
}

export default function WebMasthead({ hero = false }: { hero?: boolean }) {
  const { pathname, search, hash } = useLocation()
  const accountTrail = useAccountTrail()
  const user = useShellStore(s => s.sessionUser)
  const [panel, setPanel] = useState<MenuKey | 'mobile' | null>(null)
  const mobileOpen = panel === 'mobile'
  const [mobileSection, setMobileSection] = useState<MenuKey | null>(null)
  const [pinned, setPinned] = useState(false)
  const header = useRef<HTMLElement>(null)
  const marker = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clearHover = () => clearTimeout(hoverTimer.current)
  useEffect(() => clearHover, [])
  const id = useId()
  const android = /Android/i.test(navigator.userAgent)
  const windows = /Windows/i.test(navigator.userAgent)
  const downloadLabel = android ? '下载安卓版' : windows ? '下载 Windows 版' : '客户端下载'
  const accountPath = '/account/profile'
  const accountUrl = user ? accountPath : '/login?' + new URLSearchParams({ redirect: pathname + search + hash })
  useEffect(() => {
    if (!hero || !marker.current) return
    const observer = new IntersectionObserver(([entry]) => setPinned(!entry.isIntersecting))
    observer.observe(marker.current)
    return () => observer.disconnect()
  }, [hero])
  useEffect(() => {
    if (!panel) return
    function outside(event: PointerEvent) {
      if (!header.current?.contains(event.target as Node)) setPanel(null)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { clearHover(); setPanel(null); trigger.current?.focus() }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [panel])
  useEffect(() => {
    const container = header.current?.parentElement
    if (!mobileOpen || !container) return
    const siblings = Array.from(container.children).filter((el): el is HTMLElement =>
      el instanceof HTMLElement && el !== header.current && !el.inert)
    siblings.forEach(el => { el.inert = true })
    const mobile = window.matchMedia('(max-width: 920px)')
    const onResize = () => { if (!mobile.matches) setPanel(null) }
    mobile.addEventListener('change', onResize)
    return () => {
      siblings.forEach(el => { el.inert = false })
      mobile.removeEventListener('change', onResize)
    }
  }, [mobileOpen])
  function toggle(next: NonNullable<typeof panel>, button: HTMLButtonElement) {
    clearHover()
    trigger.current = button
    setPanel(current => current === next ? null : next)
  }
  function hoverMenu(key: MenuKey, control: HTMLElement, pointerType: string) {
    if (pointerType !== 'mouse') return
    clearHover()
    const open = () => { trigger.current = control; setPanel(key) }
    if (panel && panel !== key) hoverTimer.current = setTimeout(open, 110)
    else open()
  }
  const close = () => { clearHover(); setPanel(null) }
  return <>
    {hero && <div className="ink-mast-marker" aria-hidden="true" ref={marker} />}
    <header ref={header} className={'ink-mast' + (hero ? ' ink-mast--hero' : '')}
      data-solid={pinned} data-mobile-open={mobileOpen} onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) close() }}>
      <div className="ink-mast-inner">
        {accountTrail?.account && accountTrail.visit.parent && !mobileOpen
          ? <div className="flex min-w-0 items-center">
              <button type="button" aria-label="返回上一页" className="-ml-2 inline-grid h-11 w-11 shrink-0 place-items-center" onClick={accountTrail.back}>
                <ArrowLeft size={20} aria-hidden="true" />
              </button>
              <WebPageLink to="/" className="ink-wordmark" onClick={close} aria-label="启创墨域首页">启创墨域</WebPageLink>
            </div>
          : <WebPageLink to="/" className="ink-wordmark" onClick={close} aria-label="启创墨域首页"><img src={agentMarkUrl} alt="" width="32" height="32" />启创墨域</WebPageLink>}
        <nav className="ink-mast-nav" aria-label="网站导航">
          <WebPageLink to="/welcome" aria-current={pathname === '/welcome' ? 'page' : undefined} onClick={close}>简介</WebPageLink>
          {menus.map(({ key, label, to, columns }) => <div key={key} className="ink-mast-group ink-nav-group"
            onPointerLeave={e => {
              if (e.pointerType !== 'mouse') return
              clearHover()
              hoverTimer.current = setTimeout(() => setPanel(null), 180)
            }}
            onKeyDown={e => {
              if (e.key !== 'ArrowDown' || e.target !== e.currentTarget.firstElementChild) return
              e.preventDefault()
              clearHover()
              const group = e.currentTarget
              trigger.current = group.firstElementChild as HTMLElement
              setPanel(key)
              requestAnimationFrame(() => group.querySelector<HTMLAnchorElement>('.ink-nav-column a')?.focus())
            }}
            onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setPanel(current => current === key ? null : current) }}>
            <WebPageLink className="ink-nav-trigger" onPointerEnter={e => hoverMenu(key, e.currentTarget, e.pointerType)} to={to} aria-expanded={panel === key}
              aria-controls={id + key} aria-current={pathname === to ? 'page' : undefined} onClick={close}>{label}</WebPageLink>
            <div className="ink-nav-flyout" id={id + key} data-open={panel === key} ref={el => { if (el) el.inert = panel !== key }} aria-hidden={panel !== key}
              onPointerEnter={e => { if (e.pointerType === 'mouse') clearHover() }}>
              <div className="ink-nav-card"><MenuColumns columns={columns} close={close} /></div>
            </div>
          </div>)}
        </nav>
        <div className="ink-mast-actions">
          <div className="ink-mast-group">
            <WebPageLink className="ink-pill ink-download-pill" to="/account/download" onClick={close}>
              <ArrowDownToLine size={15} aria-hidden="true"/><span>{downloadLabel}</span>
            </WebPageLink>
          </div>
          <WebPageLink className="ink-pill ink-session-pill" to={accountUrl} onClick={close}>{user ? '我的账户' : '登录'}</WebPageLink>
          <button type="button" className="ink-menu-toggle" aria-label={mobileOpen ? '关闭导航' : '展开导航'} aria-expanded={mobileOpen} aria-controls={id + '-mobile'} onClick={e => { setMobileSection(null); toggle('mobile', e.currentTarget) }}>
            {mobileOpen ? <X size={19} /> : <PanelRight size={19} />}
          </button>
        </div>
      </div>
      <nav className="ink-mobile-menu" id={id + '-mobile'} aria-label="移动端网站导航" aria-hidden={!mobileOpen}>
        <div className="ink-mobile-links">
          <WebPageLink to="/welcome" onClick={close}>简介</WebPageLink>
          {menus.map(({ key, label, to, columns }) => key !== 'features' ? <WebPageLink key={key} to={to} onClick={close}>{label}</WebPageLink> : <div key={key} className="ink-mobile-section">
            <div className="ink-mobile-feature-row"><WebPageLink to={to} onClick={close}>{label}</WebPageLink>
              <button type="button" aria-label="功能快捷入口" aria-expanded={mobileSection === key} aria-controls={id + '-mobile-' + key}
                onClick={() => setMobileSection(current => current === key ? null : key)}>{mobileSection === key ? '−' : '+'}</button></div>
            <div className="ink-mobile-fold" id={id + '-mobile-' + key} data-open={mobileSection === key}
              ref={el => { if (el) el.inert = mobileSection !== key || !mobileOpen }} aria-hidden={mobileSection !== key || !mobileOpen}>
              <div><div className="ink-mobile-columns"><MenuColumns columns={columns} close={close} /></div></div>
            </div>
          </div>)}
        </div>
        <WebPageLink className="ink-mobile-download" to="/account/download#android" onClick={close}>
          <ArrowDownToLine size={16}/>下载 Android 版
        </WebPageLink>
      </nav>
    </header>
  </>
}
