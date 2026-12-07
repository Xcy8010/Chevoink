import { OffersSkeleton } from './CommerceSkeleton'
import { isWebClient } from '@/lib/web-client'
import {AccountUsageSkeleton} from './AccountUsageSkeleton'
import { useEffect, useState } from 'react'
import { Skeleton } from '@/components/ui/Skeleton'
import './account-loading.css'

export type AccountLoadingPage = 'profile' | 'usage' | 'posts' | 'billing' | 'plan' | 'docs' | 'download'

const titles = {
  profile: '个人信息', usage: '用量明细', posts: '我的发布', billing: '我的账单',
  plan: '套餐定价', docs: '使用指南', download: '下载启创墨域',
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
  const nativePlan = page === 'plan' && !isWebClient()
  const publicPage = page === 'plan' || page === 'download' || page === 'docs'
  return <div className={'aw-loading aw-loading--' + placement} data-view={page} data-route-loading={placement === 'route' || undefined} role="status" aria-busy="true" aria-label={titles[page] + '加载中'}>
    {placement === 'route' && <div className="aw-loading-mast" data-native-plan={nativePlan || undefined} aria-hidden="true"><Skeleton className="h-6 w-24"/><Skeleton className="h-8 w-16 rounded-full"/></div>}
    {placement === 'route' && !publicPage && <div className="aw-loading-nav" aria-hidden="true"><Skeleton className="h-4 w-60 max-w-full"/></div>}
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
}
