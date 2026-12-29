import { normalizeTheme, themeOptions } from '@/types/app'
import {
  useCallback,
  createContext,
  useContext,
  Suspense,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { AdminLoading, AdminRouteLoading } from './AdminLoading'
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  BookOpen,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  LayoutDashboard,
  Menu,
  Search,
  Users,
  Workflow,
  Mail,
  Box,
  ArrowUpRight,
  ReceiptText,
  X,
  FileText,
  MessageSquare,
  CreditCard,
  Activity,
  Settings,
  Shield,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react'
import Button from '@/components/ui/Button'
import { useQueryClient } from '@tanstack/react-query'
import { QuickEditor } from './AdminQuickLinks'
import { useShortcuts } from './admin-shortcuts'
import { allowedShortcut, shortcuts } from '../../../shared/contracts/admin-workbench.js'
import TextInput from './components/AdminTextInput'
import { useToast } from '@/components/ui/toast-context'
import { useAutoHideScrollbars } from '@/hooks/useAutoHideScrollbars'
import { cn } from '@/lib/utils'
import { useShellStore } from '@/store/useShellStore'
import type { Pagination } from '../../../shared/contracts/index.js'
import { adminLogout } from './api'
import { useAdminSession } from './admin-shared'
import { adminNavigation, adminCurrentPage, searchAdminPages, sectionFor, sections } from './admin-navigation'
import './admin-workspace.css'
import './admin-fields.css'
import './admin-console.css'
import './workbench.css'
import { useAdminDialog } from './admin-dialog'
import { clearAdminModelHistoryDrafts } from './components/AdminModelDraftRecovery'

let draftSessionOwner: string | null = null
const scrollPositions = new Map<string, number>()
const pageIcons: Record<string, typeof Users> = {
  '/admin/content': FileText,
  '/admin/site-settings': Settings,
  '/admin/app-releases': Workflow,
  '/admin/users': Users,
  '/admin/credits': CreditCard,
  '/admin/novels': BookOpen,
  '/admin/posts': MessageSquare,
  '/admin/comments': MessageSquare,
  '/admin/feedback': MessageSquare,
  '/admin/email': Mail,
  '/admin/messages': MessageSquare,
  '/admin/creation-records': Activity,
  '/admin/ink-runs': Bot,
  '/admin/evals': Activity,
  '/admin/craft': FileText,
  '/admin/models': Workflow,
  '/admin/tokens': Activity,
  '/admin/settings': Settings,
  '/admin/logs': Shield,
}
pageIcons['/admin/governance'] = Shield
pageIcons['/admin/orders'] = ReceiptText

const groupIcons = [Users, Shield, BookOpen, Box]
export default function AdminLayout({ children }: { children?: ReactNode }) {
  const toast = useToast()
  const { admin, isLoading, denied } = useAdminSession()
  const navigate = useNavigate()
  const location = useLocation()
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem('chevoink-admin-sidebar-collapsed') === 'true',
  )
  const [search, setSearch] = useState('')
  const searchBox = useRef<HTMLDivElement>(null)
  const sectionMenu=useRef<HTMLDetailsElement>(null)
  const accountMenu = useRef<HTMLDetailsElement>(null)
  const matches = searchAdminPages(search, admin?.isSuperAdmin ?? false)
  const client = useQueryClient()
  const links = useShortcuts(admin?.id)
  const editing = !!location.state?.adminEditor
  const openPreferences = () =>
    navigate(location.pathname + location.search, { state: { ...location.state, adminEditor: true } })
  const [brokenAvatar, broken] = useState('')
  const [searching, showSearch] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const closeMenu = useCallback(() => {
    setMoreOpen(false)
    if (location.state?.adminMenu) navigate(-1)
  }, [location.state, navigate])
  useEffect(() => {
    setMoreOpen(!!location.state?.adminMenu)
  }, [location.state])
  const refreshLinks = links.refetch
  useEffect(() => {
    if (moreOpen) void refreshLinks()
  }, [moreOpen, refreshLinks])
  const openSearch = () => {
    showSearch(true)
    requestAnimationFrame(() => searchBox.current?.querySelector('input')?.focus())
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"],dialog[open]')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openSearch()
        const input = searchBox.current?.querySelector('input')
        input?.focus()
        input?.select()
      }
      if(event.key==='Escape'&&sectionMenu.current?.open){
        sectionMenu.current.open=false
        sectionMenu.current.querySelector('summary')?.focus()
      }
      if (event.key === 'Escape' && accountMenu.current?.open) {
        accountMenu.current.open = false
        accountMenu.current.querySelector('summary')?.focus()
      }
    }
    const outside = (event: PointerEvent) => {
      if(sectionMenu.current?.open&&!sectionMenu.current.contains(event.target as Node))sectionMenu.current.open=false
      if (accountMenu.current?.open && !accountMenu.current.contains(event.target as Node))
        accountMenu.current.open = false
    }
    document.addEventListener('keydown', shortcut)
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('keydown', shortcut)
      document.removeEventListener('pointerdown', outside)
    }
  }, [])
  useEffect(() => {
    setSearch('')
    showSearch(false)
    if(sectionMenu.current)sectionMenu.current.open=false
    if (accountMenu.current) accountMenu.current.open = false
  }, [location.pathname])

  const mobileDialogRef = useAdminDialog(moreOpen && !editing, closeMenu)
  const mainRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const theme = useShellStore((state) => state.theme)
  const setTheme = useShellStore((state) => state.setTheme)
  useEffect(() => {
    if (denied || (!isLoading && !admin)) {
      clearAdminModelHistoryDrafts()
      draftSessionOwner = null
    } else if (admin) {
      if (draftSessionOwner && draftSessionOwner !== admin.id) clearAdminModelHistoryDrafts()
      draftSessionOwner = admin.id
    }
  }, [admin, denied, isLoading])
  const currentPage = adminCurrentPage(location.pathname)
  const sectionPath = sectionFor(currentPage.to)
  const related = sections[sectionPath]
  const sectionSearch = useRef(new Map<string, string>())
  useEffect(() => {
    sectionSearch.current.set(admin?.id + '|' + location.pathname, location.search)
  }, [admin?.id, location.pathname, location.search])
  function sectionLink(path:string) {
    const saved=sectionSearch.current.get(admin?.id+'|'+path) ?? ''
    if(!['/admin/comments','/admin/posts'].includes(path))return path+saved
    const params=new URLSearchParams(saved)
    const search=new URLSearchParams(location.search).get('search')
    if(search!==params.get('search'))params.delete('page')
    if(search)params.set('search',search)
    else params.delete('search')
    return path+(params.size?'?'+params.toString():'')
  }
  const currentGroup = adminNavigation.find((group) => group.items.some((item) => item.to === sectionPath))?.label
  const [expanded, setExpanded] = useState<string[]>(currentGroup ? [currentGroup] : [])
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const desktop = window.matchMedia('(min-width: 851px)')
    const closeMobileNavigation = () => {
      if (desktop.matches && moreOpen) closeMenu()
    }
    closeMobileNavigation()
    desktop.addEventListener('change', closeMobileNavigation)
    return () => desktop.removeEventListener('change', closeMobileNavigation)
  }, [moreOpen, closeMenu])
  useAutoHideScrollbars()
  useEffect(() => {
    // Admin accessibility must not alter author-side viewport behavior.
    const viewport = document.querySelector('meta[name="viewport"]')
    const original = viewport?.getAttribute('content')
    viewport?.setAttribute(
      'content',
      'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content',
    )
    return () => {
      if (original) viewport?.setAttribute('content', original)
    }
  }, [])
  useLayoutEffect(() => {
    const main = mainRef.current
    const content = contentRef.current
    if (!main || !content) return
    const key = admin?.id + location.pathname + location.search
    const target = scrollPositions.get(key) ?? 0
    let restoring = true
    const restore = () => {
      if (!restoring) return
      main.scrollTop = target
      if (main.scrollTop >= target - 1) restoring = false
    }
    const cancel = () => {
      restoring = false
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(restore)
    observer?.observe(content)
    restore()
    main.addEventListener('wheel', cancel, { passive: true })
    main.addEventListener('touchstart', cancel, { passive: true })
    main.addEventListener('keydown', cancel)
    return () => {
      scrollPositions.set(key, main.scrollTop)
      if (scrollPositions.size > 100) scrollPositions.delete(scrollPositions.keys().next().value!)
      observer?.disconnect()
      main.removeEventListener('wheel', cancel)
      main.removeEventListener('touchstart', cancel)
      main.removeEventListener('keydown', cancel)
    }
  }, [location.pathname, location.search, isLoading, admin?.id])
  useEffect(() => {
    if (currentGroup) setExpanded((value) => (value.includes(currentGroup) ? value : [currentGroup]))
  }, [currentGroup])
  if (denied) return <Navigate to="/admin/login" replace />
  if (isLoading) return <AdminRouteLoading shell collapsed={sidebarCollapsed} />
  if (!admin)
    return (
      <div role="alert" className="p-8">
        暂时无法校验管理员身份，请刷新重试。
      </div>
    )
  if (Object.prototype.hasOwnProperty.call(shortcuts, currentPage.to) && !allowedShortcut(currentPage.to, admin.isSuperAdmin))
    return <Navigate to="/admin" replace />
  const logout = async () => {
    if (isLoggingOut) return
    setIsLoggingOut(true)
    try {
      await adminLogout()
      client.removeQueries({
        predicate: (q) => q.queryKey[0] === 'governance' || String(q.queryKey[0]).startsWith('admin'),
      })
      scrollPositions.clear()
      clearAdminModelHistoryDrafts()
      draftSessionOwner = null
      navigate('/admin/login', { replace: true })
    } catch {
      toast.error('暂时无法确认退出登录，请稍后重试。')
    } finally {
      setIsLoggingOut(false)
    }
  }
  const visible = (p: string) => allowedShortcut(p, admin.isSuperAdmin)
  function pageLink(to: string, label: string, quick = false) {
    const Icon = to === '/admin?category=failure' ? Activity : (pageIcons[to.split('?')[0]] ?? LayoutDashboard)
    const active = quick ? to === location.pathname + location.search : sectionPath === to
    return (
      <Link
        key={to}
        replace={moreOpen}
        to={to}
        aria-current={active ? 'page' : undefined}
        className={cn('admin-nav-link', active && 'active')}
        onClick={() => setMoreOpen(false)}
      >
        <Icon size={17} />
        {label}
      </Link>
    )
  }
  const rail = (mobile: boolean) => (
    <>
      <div className="wb-brand">
        <Link to="/admin" replace={mobile}>
          <img src="/favicon.png" width={29} height={29} alt="" />
          Chevoink
        </Link>
        {mobile && (
          <button onClick={closeMenu} aria-label="关闭导航">
            <X size={19} />
          </button>
        )}
      </div>
      <nav aria-label={mobile ? '手机后台导航' : '后台业务导航'} className="wb-menu">
        {pageLink('/admin', '工作台')}
        {adminNavigation.map((group, i) => {
          const open = expanded.includes(group.label),
            Icon = groupIcons[i]
          return (
            <section key={group.label}>
              <button
                className="wb-group"
                aria-expanded={open}
                data-current={currentGroup === group.label}
                onClick={() => setExpanded(open ? [] : [group.label])}
              >
                <Icon size={18} />
                {group.label}
                <ChevronDown size={15} className={open ? '' : '-rotate-90'} />
              </button>
              <div className="wb-group-fold" aria-hidden={!open} ref={node => { if(node) node.inert = !open }}>
                <div className="wb-sub">
                  {group.items.filter((item) => visible(item.to)).map((item) => pageLink(item.to, item.label))}
                </div>
              </div>
            </section>
          )
        })}
        <div className="wb-quick">快捷访问</div>
        {links.data?.pages.filter(visible).map((p) => pageLink(p, shortcuts[p], true))}
        {links.isError && <button onClick={() => void links.refetch()}>读取失败，重试</button>}
      </nav>
      <div className="wb-account">
        <button className="wb-group" onClick={openPreferences}>
          <Settings size={17} />
          偏好设置
        </button>
        <details ref={mobile || !moreOpen ? accountMenu : undefined}>
          <summary aria-label="管理员账号菜单">
            {admin.avatarUrl && brokenAvatar !== admin.avatarUrl ? (
              <img alt="" src={admin.avatarUrl} onError={() => broken(admin.avatarUrl!)} />
            ) : (
              <span className="wb-initial">{Array.from(admin.nickname || '管')[0]}</span>
            )}
            <span className="truncate">
              {admin.nickname}
              <small>{admin.isSuperAdmin ? '超级管理员' : '管理员'}</small>
            </span>
            <ChevronDown size={15} />
          </summary>
          <div className="wb-pop">
            <Link to="/admin/settings" replace={mobile}>
              账户安全
            </Link>
            <Link to="/">返回主站</Link>
            <button disabled={isLoggingOut} onClick={() => void logout()}>
              退出登录
            </button>
          </div>
        </details>
      </div>
    </>
  )
  return (
    <div className="admin-workspace wb-shell flex h-[100dvh] overflow-hidden bg-[var(--app-bg)] text-[var(--text-primary)]">
      <a href="#admin-main" className="admin-skip-link">
        跳到主要内容
      </a>
      <aside
        ref={(el) => {
          if (el) el.inert = sidebarCollapsed || moreOpen
        }}
        aria-hidden={sidebarCollapsed || moreOpen}
        data-collapsed={sidebarCollapsed}
        className="admin-sidebar wb-desktop"
      >
        {!moreOpen && rail(false)}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="admin-topbar">
          <button
            ref={menuButton}
            className="wb-mobile"
            aria-label="打开导航"
            onClick={() =>
              navigate(location.pathname + location.search, { state: { ...location.state, adminMenu: true } })
            }
          >
            <Menu size={19} />
          </button>
          <button
            className="wb-toggle"
            aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            aria-expanded={!sidebarCollapsed}
            onClick={() => {
              localStorage.setItem('chevoink-admin-sidebar-collapsed', String(!sidebarCollapsed))
              setSidebarCollapsed(!sidebarCollapsed)
            }}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          <div className="wb-context">{related&&location.pathname===currentPage.to?
            <details className="wb-switch" ref={sectionMenu}>
              <summary>{related.find(([path])=>path===location.pathname)?.[1]??currentPage.label}<ChevronDown size={16}/></summary>
              <nav aria-label={adminCurrentPage(sectionPath).label}>{related.map(([path,name])=>
                <NavLink end key={path} to={sectionLink(path)} onClick={()=>{if(sectionMenu.current)sectionMenu.current.open=false}}>{name}</NavLink>)}</nav>
            </details>:currentPage.label}</div>
          <div className="admin-tools">
            <button className="wb-mobile" aria-label="搜索" onClick={openSearch}>
              <Search size={18} />
            </button>
            <div
              ref={searchBox}
              className="admin-page-search"
              data-open={searching}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) {
                  setSearch('')
                  showSearch(false)
                }
              }}
            >
              <TextInput
                aria-label="搜索后台页面及操作"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearch('')
                    showSearch(false)
                  }
                  if (e.key === 'Enter' && search.trim() && !e.nativeEvent.isComposing) {
                    navigate(matches[0]?.to ?? '/admin?q=' + encodeURIComponent(search.trim()))
                    setSearch('')
                  }
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    searchBox.current?.querySelector('a')?.focus()
                  }
                }}
                maxLength={100}
                placeholder="搜索页面或待办"
                aria-keyshortcuts="Control+k Meta+k"
                trailing={!search && <kbd>Ctrl K</kbd>}
                leading={<Search size={16} />}
                className="w-full"
              />
              {search.trim() && (
                <div
                  role="region"
                  aria-label="页面搜索结果"
                  className="wb-results"
                  onKeyDown={(e) => {
                    const el = e.target as HTMLElement
                    if (e.key === 'Escape') {
                      setSearch('')
                      searchBox.current?.querySelector('input')?.focus()
                    }
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault()
                      const next = e.key === 'ArrowDown' ? el.nextElementSibling : el.previousElementSibling
                      if (next instanceof HTMLElement) next.focus()
                      else if (e.key === 'ArrowUp') searchBox.current?.querySelector('input')?.focus()
                    }
                  }}
                >
                  {matches.map((item) => (
                    <Link key={item.to} to={item.to} onClick={() => setSearch('')}>
                      {item.label}
                    </Link>
                  ))}
                  <Link to={'/admin?q=' + encodeURIComponent(search.trim())} onClick={() => setSearch('')}>
                    查找待办「{search.trim()}」
                  </Link>
                </div>
              )}
            </div>
            <Link className="wb-site" to="/">
              访问官网 <ArrowUpRight size={16} />
            </Link>
          </div>
        </header>
        <main id="admin-main" ref={mainRef} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div ref={contentRef} className="admin-content" key={admin.id + ':' + admin.isSuperAdmin}>
            <CurrentTitle.Provider value={currentPage.label}>
              <Suspense fallback={<AdminRouteLoading />}><div className="wb-screen" key={location.pathname}>{children ?? <Outlet />}</div></Suspense>
            </CurrentTitle.Provider>
          </div>
        </main>
      </div>
      {moreOpen && (
        <div
          className="wb-shade"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeMenu()
          }}
        >
          <aside
            ref={mobileDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="全部管理页面"
            tabIndex={-1}
            className="wb-rail"
          >
            {rail(true)}
          </aside>
        </div>
      )}
      {editing && (
        <QuickEditor
          key={admin.id}
          owner={admin.id}
          superAdmin={admin.isSuperAdmin}
          close={() => navigate(-1)}
          themePicker={
            <label>
              主题
              <select aria-label="主题模式" value={theme} onChange={(e) => setTheme(normalizeTheme(e.target.value))}>
                {themeOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          }
        />
      )}
    </div>
  )
}

export function AdminToolbar({ children }: { children: ReactNode }) {
  return (
    <div
      className="admin-toolbar mb-5 flex flex-wrap items-center gap-3 border-b border-[var(--border-default)] pb-4"
      aria-label="列表搜索与筛选"
    >
      {children}
    </div>
  )
}
export function AdminSectionTabs<T extends string>({
  tabs,
  value,
  onChange,
  label = '页面分区',
}: {
  tabs: readonly { id: T; label: string }[]
  value: T
  onChange: (value: T) => void
  label?: string
}) {
  return (
    <nav
      aria-label={label}
      className="admin-section-tabs mb-5 flex max-w-full gap-1 overflow-x-auto border-b border-[var(--border-default)]"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          aria-current={value === tab.id ? 'page' : undefined}
          onClick={() => onChange(tab.id)}
          className={cn(
            'min-h-11 shrink-0 border-b-2 px-4 text-sm',
            value === tab.id
              ? 'border-[var(--color-brand)] font-semibold text-[var(--color-brand)]'
              : 'border-transparent text-[var(--text-secondary)]',
          )}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  )
}

/* ---------------- 页头 ---------------- */

const CurrentTitle = createContext('')
export function AdminPageHeader({
  title,
  description,
  extra,
}: {
  title: string
  description?: string
  extra?: ReactNode
}) {
  const contextTitle=useContext(CurrentTitle)
  const repeated=Boolean(contextTitle)
  return (
    <div
      className={
        repeated && !extra ? 'sr-only' : 'admin-page-header mb-5 flex flex-wrap items-center justify-between gap-3'
      }
    >
      <div className={repeated ? 'sr-only' : undefined}>
        <h1 className="text-lg font-semibold tracking-[-0.01em]">{title}</h1>
        {description ? <p className="sr-only">{description}</p> : null}
      </div>
      {extra}
    </div>
  )
}

/* ---------------- 卡片容器 ---------------- */

export function AdminCard({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('admin-section min-w-0', className)}>{children}</section>
}

/* ---------------- 状态标签 ---------------- */

export function StatusPill({
  children,
  tone = 'neutral',
}: {
  children: ReactNode
  tone?: 'neutral' | 'success' | 'danger' | 'warning'
}) {
  return (
    <span className="admin-status" data-tone={tone}>
      {children}
    </span>
  )
}

/* ---------------- 分页 ---------------- */

function PagerIconButton({
  disabled,
  label,
  onClick,
  children,
}: {
  disabled: boolean
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:text-[var(--text-secondary)]"
    >
      {children}
    </button>
  )
}

/** 列表分页器：左侧总条数，右侧条/页选择 + 首页/上一页/页码输入/下一页/末页 */
export function AdminPager({
  pagination,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: {
  pagination: Pagination
  page: number
  pageSize: number
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
}) {
  const totalPages = Math.max(Math.ceil(pagination.total / pageSize), 1)
  const [draft, setDraft] = useState(String(page))

  useEffect(() => {
    setDraft(String(page))
  }, [page, totalPages])

  const commitDraft = () => {
    const parsed = Number.parseInt(draft, 10)
    if (Number.isNaN(parsed)) {
      setDraft(String(page))
      return
    }
    const next = Math.min(Math.max(parsed, 1), totalPages)
    setDraft(String(next))
    if (next !== page) {
      onPageChange(next)
    }
  }

  if(totalPages<=1 && pagination.total<=10)return null
  return (
    <div className="admin-pager mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-default)] pt-3">
      <p className="text-xs text-[var(--text-secondary)]">共 {pagination.total} 条</p>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
          <select
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
            className="h-11 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] px-1.5 text-xs text-[var(--text-primary)] outline-none"
          >
            {[10, 20, 50].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
          条 / 页
        </label>
        <div className="flex items-center gap-1">
          <PagerIconButton label="首页" disabled={page <= 1} onClick={() => onPageChange(1)}>
            <ChevronsLeft size={14} />
          </PagerIconButton>
          <PagerIconButton label="上一页" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
            <ChevronLeft size={14} />
          </PagerIconButton>
          <input
            value={draft}
            inputMode="numeric"
            aria-label="页码"
            onChange={(event) => setDraft(event.target.value.replace(/\D/g, ''))}
            onBlur={commitDraft}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setDraft(String(page))
              if (event.key === 'Enter') {
                commitDraft()
              }
            }}
            className="h-11 w-12 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] text-center text-xs text-[var(--text-primary)] outline-none"
          />
          <span className="px-0.5 text-xs text-[var(--text-secondary)]">/ {totalPages} 页</span>
          <PagerIconButton label="下一页" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>
            <ChevronRight size={14} />
          </PagerIconButton>
          <PagerIconButton label="末页" disabled={page >= totalPages} onClick={() => onPageChange(totalPages)}>
            <ChevronsRight size={14} />
          </PagerIconButton>
        </div>
      </div>
    </div>
  )
}

/* ---------------- 搜索栏 ---------------- */

export function AdminSearchBar({
  value,
  placeholder,
  onSearch,
}: {
  value: string
  placeholder: string
  onSearch: (keyword: string) => void
}) {
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    setDraft(value)
  }, [value])

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    onSearch(draft.trim())
  }

  return (
    <form onSubmit={handleSubmit} className="flex w-full max-w-md gap-2">
      <TextInput
        aria-label={placeholder}
        value={draft}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
      />
      {(value || draft) && (
        <button
          type="button"
          aria-label="清空搜索"
          className="admin-clear"
          onClick={() => {
            setDraft('')
            if (value) onSearch('')
          }}
        >
          <X size={16} />
        </button>
      )}
      <Button type="submit" variant="primary">
        搜索
      </Button>
    </form>
  )
}

/* ---------------- 确认弹窗（危险操作二次确认，支持输入确认文本） ---------------- */

export function AdminConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  confirmText,
  tone = 'danger',
  loading,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel?: string
  /** 需要用户逐字输入该文本才能确认（如删除作品需输入书名） */
  confirmText?: string
  /** danger 红色确认钮；primary 常规确认钮（信息展示类弹窗） */
  tone?: 'danger' | 'primary'
  loading?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const [typed, setTyped] = useState('')
  const titleId = useId()
  const dialogRef = useAdminDialog(open, () => {
    if (!loading) onCancel()
  })

  useEffect(() => {
    if (open) {
      setTyped('')
    }
  }, [open])

  if (!open) {
    return null
  }

  const blocked = confirmText !== undefined && typed.trim() !== confirmText

  return (
    <div
      className="admin-portal admin-confirm fixed inset-0 z-[130] flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-busy={loading}
      ref={dialogRef}
      tabIndex={-1}
    >
      <div className="w-full max-w-md rounded-xl border border-[var(--border-default)] bg-[var(--surface-default)] p-5">
        <h3 id={titleId} className="text-base font-semibold">
          {title}
        </h3>
        <div className="mt-2 text-sm text-[var(--text-secondary)]">{description}</div>

        {confirmText !== undefined ? (
          <div className="mt-4">
            <p className="mb-2 text-xs text-[var(--text-secondary)]">
              请输入 <span className="font-semibold text-[var(--text-primary)]">{confirmText}</span> 以确认操作
            </p>
            <TextInput
              aria-label="输入确认文本"
              value={typed}
              placeholder={confirmText}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        ) : null}

        <div className="mt-5 flex justify-end gap-2">
          <Button disabled={loading} onClick={onCancel}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={blocked || loading}
            className={
              tone === 'danger' ? 'bg-[var(--color-error)] text-white hover:bg-[var(--color-error)]' : undefined
            }
            onClick={onConfirm}
          >
            {loading ? '处理中…' : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}

/* ---------------- 加载与空态 ---------------- */

export function AdminPanelState({
  state,
  children,
  loadingLayout = 'rows',
}: {
  state: 'loading' | 'error' | 'empty' | 'ready'
  children?: ReactNode
  loadingLayout?: 'rows' | 'profile'
}) {
  if (state === 'loading') {
    return <AdminLoading layout={loadingLayout} />
  }
  if (state === 'error') {
    return (
      <div role="alert" className="py-16 text-center text-sm text-[var(--color-error)]">
        加载失败，请刷新重试。
      </div>
    )
  }
  if (state === 'empty') {
    return <div className="py-16 text-center text-sm text-[var(--text-secondary)]">暂无数据</div>
  }
  return <>{children}</>
}
