import { useAccountTrail } from '@/app/navigation-type'
import { SiteLink } from '@/components/EmbeddedRouteLink'
import WebPageLink from './WebPageLink'
import { SIDEBAR_NAV, SIDEBAR_COLLAPSE_KEY, readAccountSidebarCollapsed, type AccountNavId } from './account-navigation'
import { isWebClient, newTabTarget } from '@/lib/web-client'
import WebMasthead from './WebMasthead'
import WebFooter from './WebFooter'
import './account-web.css'
import './account-center.css'
import { agentMarkUrl } from '@/lib/brand-assets'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ChevronDown, LogOut, PanelLeftClose, PanelLeftOpen, PenLine, Settings2 } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode, type RefObject } from 'react'
import { useNavigate } from 'react-router-dom'

import { requestJson } from '@/app/api-client'
import AppImage from '@/components/ui/AppImage'
import Avatar from '@/features/community/components/Avatar'
import { useToast } from '@/components/ui/toast-context'
import FeedbackDialog from '@/features/feedback/components/FeedbackDialog'
import { cn } from '@/lib/utils'
import { useShellStore } from '@/store/useShellStore'
import type { FeedbackKind } from '../../../shared/contracts'
import { effectiveSiteSettings } from '@/features/site-content/defaults'
import { usePublicSiteContent } from '@/features/site-content/public-api'
import { fetchReferral, fetchCreditSummary } from './credits-api'
import InviteCreditsDialog from './InviteCreditsDialog'

export type { AccountNavId } from './account-navigation'

type Props = {
  active?: AccountNavId
  /** 价格/文档等独立页面不挂账户侧栏 */
  withSidebar?: boolean
  welcomeRef?: RefObject<HTMLDivElement>
  children: ReactNode
}

/** 悬停卡片条目：站内路由 / 外链 / 邀请弹窗 / 反馈弹窗四种落点 */
type NavCardItem = { title: string; desc: string } & (
  | { to: string }
  | { action: 'support' }
  | { action: 'invite' }
  | { action: 'feedback'; kind: FeedbackKind }
)

/** 顶栏悬停卡片：对照参考站导航，把站内入口按意图分组 */
const NAV_CARDS: { id: string; label: string; items: NavCardItem[] }[] = [
  {
    id: 'product',
    label: '产品',
    items: [
      { title: '创作中心', desc: '从灵感整理到章节成稿与 AI 封面', to: '/studio' },
      { title: '阅读与发现', desc: '分类、书单与编辑推荐，找到下一本', to: '/discover' },
      { title: '社区', desc: '创作动态、读后讨论与作品话题', to: '/community' },
      { title: '榜单', desc: '看看大家都在读什么', to: '/rankings' },
    ],
  },
  {
    id: 'partner',
    label: '合作',
    items: [
      { title: '邀请计划', desc: '好友验证手机号并使用平台模型完成首次创作后，双方获得奖励', action: 'invite' },
      { title: '商业合作', desc: '内容授权、品牌联动等商务洽谈入口', action: 'support' },
      { title: '反馈与建议', desc: '把使用感受与产品建议直接告诉我们', action: 'feedback', kind: 'suggestion' },
    ],
  },
  {
    id: 'pricing',
    label: '价格',
    items: [
      { title: 'Free · ¥0 / 月', desc: '注册即可体验墨域写作助手', to: '/account/plan' },
      { title: '查看价格页', desc: '比较套餐与月费', to: '/account/plan' },
    ],
  },
  {
    id: 'help',
    label: '帮助',
    items: [
      { title: '文档', desc: '了解如何使用启创墨域', to: '/account/docs' },
      { title: '常见问题', desc: '获取常见问题的清晰解答', to: '/account/docs?doc=faq' },
      { title: '更新日志', desc: '了解最新功能发布与改进', to: '/account/docs?doc=changelog' },
      { title: '问题反馈', desc: '遇到异常？带上截图直接提交', action: 'feedback', kind: 'bug' },
    ],
  },
]

const menuItemClass =
  'flex items-center justify-between gap-3 rounded-[10px] px-3 py-2 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[#f4f4f2] hover:text-[var(--text-primary)] dark:hover:bg-[var(--surface-muted)]'

export default function AccountLayout({ active, withSidebar = true, welcomeRef, children }: Props) {
  const toast = useToast()
  const siteContent = usePublicSiteContent()
  const supportUrl = effectiveSiteSettings(siteContent.data?.settings).contact.url
  const user = useShellStore((state) => state.sessionUser)
  const summary = useQuery({queryKey:['credits','summary',user?.id],queryFn:fetchCreditSummary, enabled:!!user && !isWebClient(), staleTime:20_000})
  const planLabel = summary.data?.planLabel ?? '—'
  const navCards = NAV_CARDS
  const setGuest = useShellStore((state) => state.setGuest)
  const navigate = useNavigate()
  const accountTrail = useAccountTrail()
  const accountBack = accountTrail?.account && <button type="button" className="account-center-back"
    aria-label={accountTrail.visit.parent ? '返回上一页' : '返回个人中心'} onClick={accountTrail.back}>
    <ArrowLeft size={19} aria-hidden="true" />
  </button>
  const web = isWebClient()

  const [collapsed, setCollapsed] = useState(readAccountSidebarCollapsed)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind | null>(null)
  const referralQuery = useQuery({ queryKey: ['credits', 'referral'], queryFn: fetchReferral, enabled: !!user?.id, staleTime: 60_000 })

  useEffect(() => { if (!inviteOpen) setCopied(false) }, [inviteOpen])
  const copyInviteLink = useCallback(async () => {
    const url = referralQuery.data?.inviteUrl
    if (!url || !navigator.clipboard) return
    await navigator.clipboard.writeText(url)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }, [referralQuery.data?.inviteUrl])
  const openInvite = useCallback(() => {
    setInviteOpen(true)
    if (referralQuery.data?.inviteUrl && navigator.clipboard) void navigator.clipboard.writeText(referralQuery.data.inviteUrl).then(() => setCopied(true)).catch(() => undefined)
  }, [referralQuery.data?.inviteUrl])

  function toggleCollapsed() {
    setCollapsed((current) => {
      localStorage.setItem(SIDEBAR_COLLAPSE_KEY, current ? '0' : '1')
      return !current
    })
  }

  async function handleLogout() {
    try {
      await requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
    } catch {
      toast.error('暂时无法确认退出登录，请稍后重试。')
      return
    }
    setGuest('logout')
    navigate('/login', { replace: true })
  }

  function renderCardItem(item: NavCardItem) {
    const body = (
      <>
        <span className="block text-sm font-medium">{item.title}</span>
        <span className="mt-0.5 block text-xs leading-5 text-[var(--text-tertiary)]">{item.desc}</span>
      </>
    )
    const itemClass = 'block w-full rounded-[10px] px-3 py-2.5 text-left transition-colors hover:bg-[#f4f4f2] dark:hover:bg-[var(--surface-muted)]'
    if ('to' in item) return <SiteLink key={item.title} to={item.to} className={itemClass}>{body}</SiteLink>
    if (item.action === 'support') {
      return supportUrl && (
        <a key={item.title} href={supportUrl} target={newTabTarget()} rel="noopener noreferrer" className={itemClass}>
          {body}
        </a>
      )
    }
    if (item.action === 'invite') {
      return <button key={item.title} type="button" onClick={() => openInvite()} className={itemClass}>{body}</button>
    }
    return <button key={item.title} type="button" onClick={() => setFeedbackKind(item.kind)} className={itemClass}>{body}</button>
  }

  const dialogs = <>
      <InviteCreditsDialog
        open={inviteOpen}
        referral={referralQuery.data ?? null}
        copied={copied}
        onCopy={() => void copyInviteLink()}
        onClose={() => setInviteOpen(false)}
      />
      <FeedbackDialog open={feedbackKind !== null} kind={feedbackKind ?? 'suggestion'} source="account" onClose={() => setFeedbackKind(null)} />
  </>

  const accountMenu = (user || !web) && <details className="aw-menu" onKeyDown={event => {
    if (event.key === 'Escape' && event.currentTarget.open) {
      event.stopPropagation()
      event.currentTarget.open = false
      event.currentTarget.querySelector('summary')?.focus()
    }
  }}>
    <summary role="button" aria-label="账户菜单"><Avatar name={user?.nickname ?? '创作者'} src={user?.avatarUrl} size="sm" />
      <span>{user?.nickname ?? '创作者'}</span><ChevronDown size={14} aria-hidden="true" /></summary>
    <div className="aw-menu-panel">
      <p>{user?.email ?? user?.phone ?? user?.nickname ?? '启创墨域账户'}</p>
      {!web && <p>{planLabel}</p>}
      <WebPageLink to="/account/profile">个人设置</WebPageLink>
      {withSidebar && <SiteLink to="/settings">应用设置</SiteLink>}
      <WebPageLink to="/account/plan">套餐定价</WebPageLink>
      <WebPageLink to="/">返回首页</WebPageLink>
      {!web && withSidebar && navCards.filter(card => card.id !== 'pricing').flatMap(card => card.items.map(renderCardItem))}
      <button type="button" onClick={() => void handleLogout()}>退出登录</button>
    </div>
  </details>
  const footerLogin = welcomeRef ? '/login?redirect=%2Fwelcome%23footer' : undefined
  const footer = <WebFooter accountMenu={!withSidebar && accountMenu}>
    {user ? <button type="button" onClick={openInvite}>邀请好友</button> : <WebPageLink to={footerLogin ?? '/login?redirect=%2Faccount%2Fusage'}>登录后邀请好友</WebPageLink>}
    {supportUrl && <a href={supportUrl} target={newTabTarget()} rel="noopener noreferrer">商业合作</a>}
    {user ? <>
      <button type="button" onClick={() => setFeedbackKind('suggestion')}>反馈建议</button>
      <button type="button" onClick={() => setFeedbackKind('bug')}>报告问题</button>
    </> : <WebPageLink to={footerLogin ?? '/login?redirect=%2Faccount%2Fprofile'}>登录后反馈</WebPageLink>}
  </WebFooter>

  if (withSidebar) {
    const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose
    return <div data-page={active} className={cn('account-center', web ? 'account-web' : 'account-native')}>
      <header className="account-center-header">
        {accountBack || <SiteLink to="/me" className="account-center-back" aria-label="返回个人中心">
          <ArrowLeft size={19} aria-hidden="true" />
        </SiteLink>}
        <span>账户中心</span>
        {accountMenu}
      </header>
      <div className="account-center-frame" data-collapsed={collapsed || undefined}>
        <aside className="account-center-sidebar">
          <button type="button" className="account-center-collapse" onClick={toggleCollapsed}
            aria-expanded={!collapsed} aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
            title={collapsed ? '展开侧栏' : '折叠侧栏'}>
            <CollapseIcon size={18} aria-hidden="true" />
          </button>
          <nav className="account-center-nav" aria-label="账号页面">
            {SIDEBAR_NAV.map(({ id, label, href, icon: Icon }) => <WebPageLink key={id} to={href}
              aria-current={active === id ? 'page' : undefined} aria-label={label} title={label}>
              <Icon size={18} aria-hidden="true" /><span>{label}</span>
            </WebPageLink>)}
          </nav>
        </aside>
        <main className="account-center-main">{children}</main>
      </div>
      {web ? footer : null}
      {dialogs}
    </div>
  }

  if (web) {
    return <div ref={welcomeRef} data-page={active} className={welcomeRef ? 'welcome-page' : 'account-web h-full min-h-0 overflow-y-auto overscroll-contain'}>
      <WebMasthead hero={Boolean(welcomeRef)} />
      <main>{children}</main>
      {footer}
      {dialogs}
    </div>
  }

  return (
    <div className="account-native h-full min-h-0 overflow-y-auto overscroll-contain bg-[#f6f6f4] text-[var(--text-primary)] dark:bg-[var(--app-bg)]">
      {/* 注意：Tailwind v3 不支持 var() 颜色加 alpha 修饰符（类不生成），深色顶栏必须用实底变量 */}
      <header className="sticky top-0 z-40 border-b border-[#e8e8e5] bg-[#f6f6f4]/95 backdrop-blur-xl dark:border-[var(--border-subtle)] dark:bg-[var(--app-bg)]">
        <div className="flex h-16 items-center gap-1 px-4 sm:px-6">
          {accountTrail?.visit.parent && accountBack}
          <SiteLink to="/" className="flex items-center gap-2.5 pr-3">
            <AppImage src={agentMarkUrl} alt="" className="h-8 w-8 rounded-[9px]" />
            <span className="text-base font-semibold tracking-tight">Chevoink</span>
          </SiteLink>
          <nav className="hidden items-center md:flex">
            {navCards.map((card) => (
              <div key={card.id} className="group relative">
                <button
                  type="button"
                  className="flex h-16 items-center gap-1 px-3 text-[15px] text-[var(--text-secondary)] transition-colors group-hover:text-[var(--text-primary)]"
                >
                  {card.label}
                  <ChevronDown className="h-3.5 w-3.5 transition-transform duration-200 group-hover:rotate-180" />
                </button>
                <div className="pointer-events-none absolute left-0 top-full z-50 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100">
                  <div className="w-[300px] rounded-[14px] border border-[#e7e7e4] bg-white p-1.5 shadow-[0_16px_40px_rgba(23,27,36,0.12)] dark:border-[var(--border-strong)] dark:bg-[var(--surface-elevated)] dark:shadow-[0_16px_40px_rgba(0,0,0,0.55)]">
                    {card.items.map((item) => renderCardItem(item))}
                  </div>
                </div>
              </div>
            ))}
          </nav>
          <div className="group relative ml-auto">
            <button type="button" className="flex h-16 items-center px-1" aria-label="账户菜单">
              <Avatar name={user?.nickname ?? '创作者'} src={user?.avatarUrl} size="sm" className="h-8 w-8" />
            </button>
            <div className="pointer-events-none absolute right-0 top-full z-50 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100">
              <div className="w-[252px] rounded-[14px] border border-[#e7e7e4] bg-white p-1.5 shadow-[0_16px_40px_rgba(23,27,36,0.12)] dark:border-[var(--border-strong)] dark:bg-[var(--surface-elevated)] dark:shadow-[0_16px_40px_rgba(0,0,0,0.55)]">
                <div className="rounded-[10px] bg-[#f4f4f2] px-3 py-2.5 dark:bg-[var(--surface-muted)]">
                  <p className="flex items-center gap-2 text-sm font-semibold">
                    <span className="truncate">{user?.nickname ?? '创作者'}</span>
                    <span className="shrink-0 rounded-full bg-emerald-600/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">{planLabel}</span>
                  </p>
                  <p className="mt-0.5 truncate text-xs text-[var(--text-tertiary)]">{user?.email ?? user?.phone ?? '启创墨域账户'}</p>
                </div>
                <div className="my-1 h-px bg-[#ececea] dark:bg-[var(--border-subtle)]" />
                <SiteLink to="/" className={menuItemClass}>
                  Chevoink 网页版
                  <PenLine className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" />
                </SiteLink>
                <SiteLink to="/account/profile" className={menuItemClass}>
                  个人设置
                  <Settings2 className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" />
                </SiteLink>
                <div className="my-1 h-px bg-[#ececea] dark:bg-[var(--border-subtle)]" />
                <button type="button" onClick={() => void handleLogout()} className={cn(menuItemClass, 'w-full hover:text-[var(--color-error)]')}>
                  退出
                  <LogOut className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </header>
      <main>{children}</main>
      {dialogs}
    </div>
  )
}
