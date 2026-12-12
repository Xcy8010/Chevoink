import { OffersSkeleton } from './CommerceSkeleton'
import { isWebClient } from '@/lib/web-client'
import { ArrowLeft, PanelLeftClose } from 'lucide-react'
import { AccountUsageSkeleton } from './AccountUsageSkeleton'
import { SIDEBAR_NAV, readAccountSidebarCollapsed, type AccountNavId } from './account-navigation'
import './account-web.css'
import './account-center.css'
import { useEffect, useState } from 'react'
import { Skeleton } from '@/components/ui/Skeleton'
import './account-loading.css'

export type AccountLoadingPage = 'profile' | 'usage' | 'posts' | 'billing' | 'plan' | 'docs' | 'download'

const titles = {
  profile: '个人信息', usage: '用量明细', posts: '我的发布', billing: '我的账单',
  plan: '套餐定价', docs: '使用指南', download: '下载启创墨域',
}

function CenterContent({ page }: { page: AccountNavId }) {
  if (page === 'profile') return (
    <div className="aw-page aw-profile">
      <div className="aw-identity">
        <div className="aw-avatar"><Skeleton className="size-full rounded-full" /></div>
        <div className="aw-author-copy">
          <div className="flex h-[clamp(36px,3.125vw,51px)] items-center"><Skeleton className="h-4 w-24" /></div>
          <div className="mt-2 flex h-6 items-center"><Skeleton className="h-2.5 w-2/3" /></div>
          <div className="mt-2 flex h-5 items-center"><Skeleton className="h-2 w-28" /></div>
        </div>
      </div>
      {['联系方式与订阅', '登录与安全'].map(label => (
        <section className="aw-settings-section" key={label}>
          <h2>{label}</h2>
          <div className="space-y-5">
            <Skeleton className="h-2.5 w-16" />
            <Skeleton className="h-3 w-2/5" />
            <Skeleton className="h-2.5 w-1/3" />
            <Skeleton className="h-2 w-1/4" />
          </div>
        </section>
      ))}
    </div>
  )
  if (page === 'usage') return (
    <div className="aw-page">
      <div className="mx-auto max-w-[840px]">
        <header className="aw-page-head"><h1>使用情况</h1></header>
        <div className="membership-usage">
          <p className="usage-intro">跟踪创作活动，查看套餐限额。</p>
          <div className="membership-usage-switch">
            {['概览', '分析'].map(label => <span className="membership-usage-action" key={label}>{label}</span>)}
          </div>
          <AccountUsageSkeleton />
        </div>
      </div>
    </div>
  )
  if (page === 'billing') return (
    <section className="commerce billing">
      <h1>我的账单</h1>
      <p>查看你的订阅和付款详情</p>
      <h2>当前套餐</h2>
      <div className="bill-pair bill-plan">
        <div className="space-y-3 py-2"><Skeleton className="h-3 w-24" /><Skeleton className="h-2 w-14" /></div>
        <Skeleton className="h-3 w-16" />
      </div>
      <h2>付款记录</h2>
      <div className="aw-loading-rows">{[0, 1].map(row => <div key={row}><Skeleton className="h-3 w-1/3" /><Skeleton className="h-2.5 w-1/5" /></div>)}</div>
    </section>
  )
  return (
    <div className="aw-page aw-posts">
      <header className="aw-page-head"><h1>我的发布</h1><span className="aw-outline-action"><span className="skeleton-shimmer inline-block h-2.5 w-14 rounded-full" /></span></header>
      <div className="aw-post-tabs mt-6">
        {['讨论', '作品', '技能'].map(label => <span key={label} className="flex min-h-11 flex-1 items-center justify-center text-sm text-[var(--text-secondary)] min-[761px]:flex-none min-[761px]:px-3">{label}</span>)}
      </div>
      <div className="divide-y divide-[var(--border-subtle)]">
        {[0, 1, 2].map(row => <div className="space-y-4 py-7" key={row}>
          <Skeleton className="h-3 w-2/3" /><Skeleton className="h-2 w-1/3" />
        </div>)}
      </div>
    </div>
  )
}

function CenterLoading({ page }: { page: AccountNavId }) {
  const [collapsed] = useState(readAccountSidebarCollapsed)
  return (
    <div className="account-center account-web" data-page={page} data-route-loading data-account-center role="status" aria-busy="true" aria-label={titles[page] + '加载中'}>
      <header className="account-center-header" aria-hidden>
        <span className="account-center-back"><ArrowLeft size={19} /></span>账户中心
        <Skeleton className="ml-auto size-7 rounded-full" />
      </header>
      <div className="account-center-frame" data-collapsed={collapsed || undefined} aria-hidden>
        <aside className="account-center-sidebar">
          <div className="account-center-collapse"><PanelLeftClose size={18} /></div>
          <div className="account-center-nav">
            {SIDEBAR_NAV.map(({ id, label, icon: Icon }) => (
              <a key={id} aria-current={page === id ? 'page' : undefined}><Icon size={18} /><span>{label}</span></a>
            ))}
          </div>
        </aside>
        <div className="account-center-main"><CenterContent page={page} /></div>
      </div>
    </div>
  )
}

export default function AccountLoading({ page, placement = 'route' }: {
  page: AccountLoadingPage
  placement?: 'route' | 'content' | 'list'
}) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 180)
    return () => window.clearTimeout(timer)
  }, [])
  if (!visible) return placement === 'route' ? <span hidden data-route-loading /> : null
  if (placement === 'route' && isWebClient() && page !== 'plan' && page !== 'docs' && page !== 'download') {
    return <CenterLoading page={page} />
  }
  const nativePlan = page === 'plan' && !isWebClient()
  const publicPage = page === 'plan' || page === 'download' || page === 'docs'
  const centerRoute = placement === 'route' && !publicPage
  return <div className={'aw-loading aw-loading--' + placement} data-account-center={centerRoute || undefined} data-view={page} data-route-loading={placement === 'route' || undefined} role="status" aria-busy="true" aria-label={titles[page] + '加载中'}>
    {placement === 'route' && <div className="aw-loading-mast" data-native-plan={nativePlan || undefined} aria-hidden="true"><Skeleton className="h-6 w-24"/><Skeleton className="h-8 w-16 rounded-[var(--radius-md)]"/></div>}
    <div className={centerRoute ? 'aw-loading-center' : undefined}>
      {centerRoute && <div className="aw-loading-nav" aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-5 rounded-[var(--radius-md)]" />)}
      </div>}
      <div className={centerRoute ? 'aw-loading-center-content' : undefined}>
        {page==='plan'?<div className="commerce embedded" aria-hidden="true"><OffersSkeleton account /></div>:page==='usage'?<AccountUsageSkeleton/>:<div className="aw-loading-inner" aria-hidden="true">
          {placement !== 'list' && <h1>{titles[page]}</h1>}
          {page === 'profile' && <div className="aw-loading-profile"><Skeleton className="size-16 rounded-full"/><Skeleton className="h-5 w-28"/></div>}
          {page === 'billing' && <div className="aw-loading-summary"><div><Skeleton className="h-3 w-16"/><Skeleton className="h-8 w-28"/></div><div><Skeleton className="h-3 w-20"/><Skeleton className="h-6 w-16"/></div></div>}
          {page === 'docs' ? <>
            <Skeleton className="mx-auto mb-10 h-12 max-w-xl rounded-full"/>
            <div className="aw-loading-guides">{[0, 1, 2].map(i => <Skeleton key={i} className="h-32"/>)}</div>
          </> : page === 'download' ? <div className="aw-loading-download">
            <div><Skeleton className="mb-4 h-6 w-32"/><Skeleton className="h-4 w-48"/></div><Skeleton className="aspect-video"/>
          </div> : <div className="aw-loading-rows">{[0, 1, 2].map(row => <div key={row}><Skeleton className="h-4 w-1/3"/><Skeleton className="h-3 w-1/5"/></div>)}</div>}
        </div>}
      </div>
    </div>
  </div>
}
