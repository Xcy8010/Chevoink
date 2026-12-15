import { normalizeTheme, themeOptions } from '@/types/app'
import { Suspense, useEffect, useLayoutEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AdminLoading, AdminRouteLoading } from './AdminLoading'
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { BookOpen, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, LayoutDashboard, Menu, Search, Users, Workflow, Mail, Pin, ReceiptText, X, FileText, MessageSquare, CreditCard, Activity, Settings, Shield, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import Button from '@/components/ui/Button'
import AnnouncementBell from '@/features/site-content/AnnouncementBell'
import TextInput from './components/AdminTextInput'
import { useToast } from '@/components/ui/toast-context'
import { useAutoHideScrollbars } from '@/hooks/useAutoHideScrollbars'
import { cn } from '@/lib/utils'
import { useShellStore } from '@/store/useShellStore'
import type { Pagination } from '../../../shared/contracts/index.js'
import { adminLogout } from './api'
import { useAdminSession } from './admin-shared'
import { adminNavigation, adminCurrentPage, searchAdminPages } from './admin-navigation'
import './admin-workspace.css'
import './admin-fields.css'
import './admin-console.css'
import { useAdminDialog } from './admin-dialog'
import { clearAdminModelHistoryDrafts } from './components/AdminModelDraftRecovery'

let draftSessionOwner: string | null = null
const scrollPositions = new Map<string, number>()
const pageIcons: Record<string, typeof Users> = { '/admin/content': FileText, '/admin/site-settings': Settings, '/admin/app-releases': Workflow, '/admin/users': Users, '/admin/credits': CreditCard, '/admin/novels': BookOpen, '/admin/posts': MessageSquare, '/admin/comments': MessageSquare, '/admin/feedback': MessageSquare, '/admin/email': Mail, '/admin/messages': MessageSquare, '/admin/creation-records': Activity, '/admin/evals': Activity, '/admin/craft': FileText, '/admin/models': Workflow, '/admin/tokens': Activity, '/admin/settings': Settings, '/admin/logs': Shield }
pageIcons['/admin/governance'] = Shield
pageIcons['/admin/orders'] = ReceiptText

// Keep each destination searchable and preserve direct links to existing pages.
const relatedPages = [
  { name: '社区管理', paths: ['/admin/posts', '/admin/comments'], tabs: [] },
  { name: '模型与用量', paths: ['/admin/models', '/admin/tokens'], tabs: ['模型配置', '用量与运行'] },
  { name: '站点与公告', paths: ['/admin/content', '/admin/site-settings'], tabs: ['公告与帮助政策', '站点设置'] },
]
function cluster(path: string) {
  return relatedPages.find(group => group.paths.includes(path))
}
const mobileItems = [
  { to: '/admin', label: '总览', icon: LayoutDashboard },
  { to: '/admin/users', label: '用户', icon: Users },
  { to: '/admin/orders', label: '订单', icon: ReceiptText },
  { to: '/admin/models', label: '模型', icon: Workflow },
]
export default function AdminLayout({ children }: { children?: ReactNode }) {
  const toast = useToast()
  const { admin, isLoading, denied } = useAdminSession()
  const navigate = useNavigate()
  const location = useLocation()
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('chevoink-admin-sidebar-collapsed') === 'true')
  const [search, setSearch] = useState('')
  const searchBox = useRef<HTMLDivElement>(null)
  const accountMenu = useRef<HTMLDetailsElement>(null)
  const matches = searchAdminPages(search)
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"],dialog[open]')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        const input = searchBox.current?.querySelector('input')
        input?.focus()
        input?.select()
      }
      if (event.key === 'Escape' && accountMenu.current?.open) {
        accountMenu.current.open = false
        accountMenu.current.querySelector('summary')?.focus()
      }
    }
    const outside = (event: PointerEvent) => {
      if (accountMenu.current?.open && !accountMenu.current.contains(event.target as Node)) accountMenu.current.open = false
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
    if (accountMenu.current) accountMenu.current.open = false
  }, [location.pathname])
  const [pinned, setPinned] = useState(() => localStorage.getItem('chevoink-admin-model-pin') !== 'false')
  const mobileDialogRef = useAdminDialog(moreOpen, () => setMoreOpen(false))
  const mainRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const theme = useShellStore(state => state.theme)
  const setTheme = useShellStore(state => state.setTheme)
  useEffect(() => {
    if (denied || (!isLoading && !admin)) {
      clearAdminModelHistoryDrafts(); draftSessionOwner = null
    } else if (admin) {
      if (draftSessionOwner && draftSessionOwner !== admin.id) clearAdminModelHistoryDrafts()
      draftSessionOwner = admin.id
    }
  }, [admin, denied, isLoading])
  const currentPage = adminCurrentPage(location.pathname)
  const related = cluster(currentPage.to)
  const sectionPath = related?.paths[0] ?? currentPage.to
  const currentGroup = adminNavigation.find(group => group.items.some(item => item.to === sectionPath))?.label
  const [expanded, setExpanded] = useState<string[]>(currentGroup ? [currentGroup] : [])
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const desktop = window.matchMedia('(min-width: 768px)')
    const closeMobileNavigation = () => { if (desktop.matches) setMoreOpen(false) }
    closeMobileNavigation()
    desktop.addEventListener('change', closeMobileNavigation)
    return () => desktop.removeEventListener('change', closeMobileNavigation)
  }, [])
  useAutoHideScrollbars()
  useEffect(() => {
    // Admin accessibility must not alter author-side viewport behavior.
    const viewport = document.querySelector('meta[name="viewport"]')
    const original = viewport?.getAttribute('content')
    viewport?.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content')
    return () => { if (original) viewport?.setAttribute('content', original) }
  }, [])
  useLayoutEffect(() => {
    const main = mainRef.current
    const content = contentRef.current
    if (!main || !content) return
    const key = location.pathname + location.search
    const target = scrollPositions.get(key) ?? 0
    let restoring = true
    const restore = () => { if (!restoring) return; main.scrollTop = target; if (main.scrollTop >= target - 1) restoring = false }
    const cancel = () => { restoring = false }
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
  }, [location.pathname, location.search, isLoading])
  useEffect(() => { if (currentGroup) setExpanded(value => value.includes(currentGroup) ? value : [currentGroup]) }, [currentGroup])
  if (denied) return <Navigate to="/admin/login" replace />
  if (isLoading) return <AdminRouteLoading shell collapsed={sidebarCollapsed}/>
  if (!admin) return <div role="alert" className="p-8">暂时无法校验管理员身份，请刷新重试。</div>
  const logout = async () => {
    if (isLoggingOut) return
    setIsLoggingOut(true)
    try { await adminLogout(); clearAdminModelHistoryDrafts(); draftSessionOwner = null; navigate('/admin/login', { replace: true }) }
    catch { toast.error('暂时无法确认退出登录，请稍后重试。') }
    finally { setIsLoggingOut(false) }
  }
  function pageLink(to: string, label: string) {
    const Icon = pageIcons[to] ?? LayoutDashboard
    const active = sectionPath === to
    return <Link key={to} to={active ? currentPage.to : to} aria-current={active ? 'page' : undefined}
      className={cn('admin-nav-link', active && 'active')} onClick={() => setMoreOpen(false)}>
      <Icon size={17} aria-hidden />{cluster(to)?.name ?? label}
    </Link>
  }
  const navigation = (mobile = false) => <>
    <div className="admin-nav-items">
      {pageLink('/admin', '总览')}
      {pageLink('/admin/users', '用户管理')}
      {pageLink('/admin/orders', '订单管理')}
      {pinned && pageLink('/admin/models', '模型中心')}
    </div>
    {adminNavigation.map(group => {
      const items = group.items.filter(({to}) => to !== '/admin/users' && to !== '/admin/orders' && !(pinned && to === '/admin/models')
        && (!cluster(to) || cluster(to)?.paths[0] === to))
      if (!items.length) return null
      const open = mobile || expanded.includes(group.label)
      return <section key={group.label} className="admin-links-group">
        {mobile ? <h3 className="admin-nav-group">{group.label}</h3> :
          <button type="button" className="admin-nav-group" aria-expanded={open}
            onClick={() => setExpanded(value => open ? value.filter(label => label !== group.label) : [...value, group.label])}>
            {group.label}<ChevronDown size={14} className={open ? '' : '-rotate-90'} />
          </button>}
        {open && <div className="admin-nav-items">{items.map(item => pageLink(item.to, item.label))}</div>}
      </section>
    })}
  </>
  return <div className="admin-workspace flex h-[100dvh] overflow-hidden bg-[var(--app-bg)] text-[var(--text-primary)]">
    <a href="#admin-main" className="admin-skip-link">跳到主要内容</a>
    <aside ref={element => { if (element) element.inert = sidebarCollapsed }} aria-hidden={sidebarCollapsed} data-collapsed={sidebarCollapsed} className={cn(sidebarCollapsed ? 'w-0 overflow-hidden border-r-0' : 'w-[222px]', "admin-sidebar hidden h-full shrink-0 flex-col border-r border-[var(--border-default)] bg-[var(--surface-default)] md:flex")}>
      <Link to="/admin" className="admin-brand"><img src="/favicon.png" alt="" width={32} height={32} />启创墨域</Link>
      <nav aria-label="后台业务导航" className="min-h-0 flex-1 overflow-y-auto px-4 pb-5">{navigation()}</nav>

    </aside>
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="admin-topbar">
        <div className="flex items-center gap-2 text-sm"><button type="button" aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'} aria-expanded={!sidebarCollapsed} onClick={() => setSidebarCollapsed(value => { localStorage.setItem('chevoink-admin-sidebar-collapsed', String(!value)); return !value })} className="hidden h-11 w-11 items-center justify-center rounded-lg hover:bg-[var(--surface-muted)] md:inline-flex">{sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button></div>
        {!related?.tabs.length && <div className="admin-context">{currentGroup ?? '管理后台'}</div>}
        {!!related?.tabs.length && <nav className="admin-related" aria-label={related.name}>
          {related.paths.map((path, index) => <NavLink key={path} to={path}>{related.tabs[index]}</NavLink>)}
        </nav>}
        <div className="admin-tools">
          <div ref={searchBox} className="admin-page-search" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setSearch('')
          }}><TextInput aria-label="搜索后台页面及操作" value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => {
              if (event.key === 'Escape') setSearch('')
              if (search.trim() && matches.length) {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  navigate(matches[0].to)
                  setSearch('')
                }
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  searchBox.current?.querySelector('a')?.focus()
                }
              }
             }} placeholder="搜索页面" aria-keyshortcuts="Control+k Meta+k" trailing={!search && <kbd>Ctrl K</kbd>} leading={<Search size={16} />} className="w-full" />
            {search.trim() ? <div role="region" onKeyDown={event => {
              const item = event.target as HTMLElement
              if (event.key === 'Escape') { setSearch(''); searchBox.current?.querySelector('input')?.focus() }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const next = event.key === 'ArrowDown' ? item.nextElementSibling : item.previousElementSibling
                if (next instanceof HTMLElement) next.focus()
                else if (event.key === 'ArrowUp') searchBox.current?.querySelector('input')?.focus()
              }
            }} aria-label="页面搜索结果" className="absolute left-0 top-full z-50 mt-2 max-h-[65dvh] w-[min(320px,90vw)] overflow-y-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-default)] p-2 shadow-lg">{matches.length ? matches.map(item => <Link key={item.to} to={item.to} onClick={() => setSearch('')} className="flex min-h-11 items-center rounded-lg px-3 text-sm hover:bg-[var(--surface-muted)]">{item.label}</Link>) : <p role="status" className="p-3 text-sm">没有匹配页面</p>}</div> : null}
          </div>
          <Link to="/admin#attention" className="hidden min-h-11 shrink-0 items-center whitespace-nowrap px-3 text-sm sm:flex">待办</Link>
          <AnnouncementBell placement="admin" viewerId={admin.id} />
          <details ref={accountMenu} className="relative shrink-0" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
          }} onKeyDown={event => {
            if (event.key === 'Escape') {
              event.currentTarget.open = false
              event.currentTarget.querySelector('summary')?.focus()
            }
          }}><summary aria-label="管理员账号菜单" className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg border border-[var(--border-default)] px-3 text-sm"><span className="admin-avatar" aria-hidden>{Array.from(admin.nickname || "管")[0]}</span><span className="hidden max-w-24 truncate sm:block">{admin.nickname || '管理员'}</span><ChevronDown size={14} /></summary><div className="absolute right-0 z-50 mt-2 w-44 rounded-xl border border-[var(--border-default)] bg-[var(--surface-default)] p-2 shadow-lg"><p className="px-3 py-2 text-xs">{admin.nickname} · {admin.isSuperAdmin ? '超级管理员' : '管理员'}</p>
            <button className="admin-menu-item gap-2" onClick={() => { setPinned(!pinned); localStorage.setItem('chevoink-admin-model-pin', String(!pinned)) }}><Pin size={14}/>{pinned ? '取消固定模型' : '固定模型'}</button>
            <label className="admin-menu-item">主题<select aria-label="主题模式" value={theme} className="ml-auto bg-transparent" onChange={event => setTheme(normalizeTheme(event.target.value))}>{themeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><Link to="/" className="admin-menu-item">返回主站</Link><button type="button" className="admin-menu-item" disabled={isLoggingOut} onClick={() => void logout()}>{isLoggingOut ? '正在退出…' : '退出登录'}</button></div></details>
        </div>
      </header>
      <main id="admin-main" ref={mainRef} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><div ref={contentRef} className="admin-content">

        <Suspense fallback={<AdminRouteLoading/>}>{children ?? <Outlet />}</Suspense></div></main>
      <nav aria-label="手机后台导航" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-[var(--border-default)] bg-[var(--surface-default)] pb-[var(--bottom-bar-inset)] md:hidden">{mobileItems.map(item => <NavLink key={item.to} to={item.to} end={item.to === '/admin'} className={({ isActive }) => cn('flex min-h-16 flex-col items-center justify-center gap-1 text-xs', (isActive || sectionPath === item.to) ? 'font-semibold text-[var(--color-brand)]' : 'text-[var(--text-secondary)]')}><item.icon size={20} />{item.label}</NavLink>)}<button type="button" aria-expanded={moreOpen} onClick={() => setMoreOpen(true)} className="flex min-h-16 flex-col items-center justify-center gap-1 text-xs"><Menu size={20} />全部</button></nav>
      {moreOpen ? <div ref={mobileDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="全部管理页面" className="fixed inset-0 z-[100] flex flex-col bg-[var(--surface-default)] md:hidden"><div className="flex min-h-16 items-center justify-between border-b border-[var(--border-default)] px-5"><h2 className="text-lg font-semibold">全部管理页面</h2><button type="button" aria-label="关闭全部管理页面" onClick={() => setMoreOpen(false)} className="flex h-11 w-11 items-center justify-center"><X size={20} /></button></div><nav aria-label="全部业务导航" className="overflow-y-auto p-5 pb-[calc(24px+var(--safe-bottom))]">{navigation(true)}</nav></div> : null}
    </div>
  </div>
}

export function AdminToolbar({ children }: { children: ReactNode }) {
  return <div className="admin-toolbar mb-5 flex flex-wrap items-center gap-3 border-b border-[var(--border-default)] pb-4" aria-label="列表搜索与筛选">{children}</div>
}
export function AdminSectionTabs<T extends string>({ tabs, value, onChange, label = '页面分区' }: { tabs: readonly { id: T; label: string }[]; value: T; onChange: (value: T) => void; label?: string }) {
  return <nav aria-label={label} className="admin-section-tabs mb-5 flex max-w-full gap-1 overflow-x-auto border-b border-[var(--border-default)]">{tabs.map(tab => <button key={tab.id} type="button" aria-current={value === tab.id ? 'page' : undefined} onClick={() => onChange(tab.id)} className={cn('min-h-11 shrink-0 border-b-2 px-4 text-sm', value === tab.id ? 'border-[var(--color-brand)] font-semibold text-[var(--color-brand)]' : 'border-transparent text-[var(--text-secondary)]')}>{tab.label}</button>)}</nav>
}

/* ---------------- 页头 ---------------- */

export function AdminPageHeader({ title, description, extra }: { title: string; description?: string; extra?: ReactNode }) {
  return (
    <div className="admin-page-header mb-5 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-lg font-semibold tracking-[-0.01em]">{title}</h1>
        {description ? <p className="mt-1 text-sm text-[var(--text-secondary)]">{description}</p> : null}
      </div>
      {extra}
    </div>
  )
}

/* ---------------- 卡片容器 ---------------- */

export function AdminCard({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section className={cn('admin-section min-w-0', className)}>
      {children}
    </section>
  )
}

/* ---------------- 状态标签 ---------------- */

export function StatusPill({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'success' | 'danger' | 'warning' }) {
  return <span className="admin-status" data-tone={tone}>{children}</span>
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
      <TextInput aria-label={placeholder} value={draft} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} />
      {(value || draft) && <button type="button" aria-label="清空搜索" className="admin-clear" onClick={() => {
        setDraft('')
        if (value) onSearch('')
      }}><X size={16} /></button>}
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
  const dialogRef = useAdminDialog(open, () => { if (!loading) onCancel() })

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
    <div className="admin-portal admin-confirm fixed inset-0 z-[130] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={loading} ref={dialogRef} tabIndex={-1}>
      <div className="w-full max-w-md rounded-xl border border-[var(--border-default)] bg-[var(--surface-default)] p-5">
        <h3 id={titleId} className="text-base font-semibold">{title}</h3>
        <div className="mt-2 text-sm text-[var(--text-secondary)]">{description}</div>

        {confirmText !== undefined ? (
          <div className="mt-4">
            <p className="mb-2 text-xs text-[var(--text-secondary)]">
              请输入 <span className="font-semibold text-[var(--text-primary)]">{confirmText}</span> 以确认操作
            </p>
            <TextInput aria-label="输入确认文本" value={typed} placeholder={confirmText} onChange={(event) => setTyped(event.target.value)} />
          </div>
        ) : null}

        <div className="mt-5 flex justify-end gap-2">
          <Button disabled={loading} onClick={onCancel}>取消</Button>
          <Button
            variant="primary"
            disabled={blocked || loading}
            className={tone === 'danger' ? 'bg-[var(--color-error)] text-white hover:bg-[var(--color-error)]' : undefined}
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

export function AdminPanelState({ state, children, loadingLayout = 'rows' }: { state: 'loading' | 'error' | 'empty' | 'ready'; children?: ReactNode; loadingLayout?: 'rows' | 'profile' }) {
  if (state === 'loading') {
    return <AdminLoading layout={loadingLayout}/>
  }
  if (state === 'error') {
    return <div role="alert" className="py-16 text-center text-sm text-[var(--color-error)]">加载失败，请刷新重试。</div>
  }
  if (state === 'empty') {
    return <div className="py-16 text-center text-sm text-[var(--text-secondary)]">暂无数据</div>
  }
  return <>{children}</>
}
