import type { ReactNode } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { ApiClientError } from '@/app/api-client'
import Button from '@/components/ui/Button'
import { AdminPanelState } from '../AdminLayout'

export default function AdminContentListState({ query, page, firstPage, children }: {
  query: UseQueryResult<{ items: unknown[] }>
  page: number
  firstPage: () => void
  children: ReactNode
}) {
  if (query.isError) {
    const status = query.error instanceof ApiClientError ? query.error.status : undefined
    return <div role="alert" className="space-y-3 py-12 text-center text-sm">
      <p>{status === 400 ? '请检查搜索、筛选或分页条件。'
        : status === 401 ? '请重新登录管理后台。'
        : status === 403 ? '当前账号无权查看此列表。' : '列表加载失败，请重试。'}</p>
      <Button size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>重试</Button>
    </div>
  }
  if (page > 1 && query.data?.items.length === 0) {
    return <div className="space-y-3 py-12 text-center text-sm">
      <p>当前页暂无数据</p>
      <Button size="sm" onClick={firstPage}>返回首页</Button>
    </div>
  }
  return <AdminPanelState state={query.isLoading ? 'loading' : query.data?.items.length === 0 ? 'empty' : 'ready'}>
    {children}
  </AdminPanelState>
}
