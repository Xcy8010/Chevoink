import { readAdminView } from '../admin-read'
import AdminContentListState from '../components/AdminContentListState'
import { AdminMultiFilter } from '../components/AdminMultiFilter'
import { useAdminNumberQuery } from './admin-page-query'
import { useAdminQueryState } from '../admin-query-state'
import AdminFilters from '../components/AdminFilters'
import { AdminActions } from '../components/CreditActions'
import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import Button from '@/components/ui/Button'
import TextInput from '../components/AdminTextInput'
import { useToast } from '@/components/ui/toast-context'
import { ApiClientError } from '@/app/api-client'
import { listAdminNovels, restoreAdminNovel, takeDownAdminNovel } from '../api'
import { AdminCard, AdminConfirmDialog, AdminPageHeader, AdminPager, StatusPill } from '../AdminLayout'
import { formatDateTime, isNovelTakenDown, NOVEL_STATUS_LABELS, useAdminSession } from '../admin-shared'
import type { AdminNovelRow } from '../../../../shared/contracts/index.js'

export default function AdminNovelsPage() {
  const location = useLocation()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { admin } = useAdminSession()
  const [search, setSearch] = useAdminQueryState('search', '')
  const [keyword, setKeyword] = useState(search)
  const [status, setStatus] = useAdminQueryState('status', '')
  const [page, setPage] = useAdminNumberQuery('page', 1)
  const [pageSize, setPageSize] = useAdminNumberQuery('pageSize', 10)
  const [selection, setPendingTakeDown] = useState<AdminNovelRow | null>(null)

  const query = useQuery({
    retry: false,
    queryKey: ['admin', 'novels', search, status, page, pageSize, admin?.id],
    enabled: Boolean(admin?.id),
    queryFn: ctx => readAdminView(ctx, () =>
      listAdminNovels({
        search: search || undefined,
        status: status || undefined,
        page,
        pageSize,
      })),
  })

  const handlePageSizeChange = (size: number) => {
    setPageSize(size)
    setPage(1)
  }

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'novels'] })
  }

  const takeDownMutation = useMutation({
    mutationFn: (novelId: string) => takeDownAdminNovel(novelId),
    onSuccess: () => {
      toast.success('已下架，前台不再展示该作品')
      invalidate()
      setPendingTakeDown(null)
    },
    onError: (error) => toast.error(error instanceof ApiClientError ? error.message : '下架失败'),
  })

  const restoreMutation = useMutation({
    mutationFn: (novelId: string) => restoreAdminNovel(novelId),
    onSuccess: () => {
      toast.success('已恢复上架')
      invalidate()
    },
    onError: (error) => toast.error(error instanceof ApiClientError ? error.message : '恢复失败'),
  })

  const data = query.data
  const pendingTakeDown = selection && data?.items.includes(selection) ? selection : null

  return (
    <div>
      <AdminPageHeader title="作品管理" />

      <AdminCard className="mb-4">
        <div className="flex flex-wrap items-center gap-3">
          <form
            className="wb-query"
            onSubmit={(event) => {
              event.preventDefault()
              setSearch(keyword.trim())
              setPage(1)
            }}
          >
            <TextInput
              type="search"
              aria-label="搜索作品"
              maxLength={160}
              value={keyword}
              placeholder="书名 / 作者名"
              onChange={(event) => setKeyword(event.target.value)}
            />
            <Button type="submit" variant="primary">
              搜索
            </Button>
            {search && <Button variant="ghost" type="button" onClick={() => { setKeyword(''); setSearch(''); setPage(1) }}>清除</Button>}
            <AdminFilters active={!!status}><AdminMultiFilter label="状态" value={status} options={[['draft','草稿'],['published','连载中'],['completed','已完结'],['archived','已归档']]} onChange={choice => {
              setStatus(choice)
              setPage(1)
            }} /></AdminFilters></form>
        </div>
      </AdminCard>

      <AdminCard>
        <AdminContentListState query={query} page={page} firstPage={() => setPage(1)}>
          {data ? (
            <>
              <div className="wb-directory wb-novels">
                <div className="wb-directory-head" aria-hidden="true"><span>作品</span><span>作者</span><span>状态</span><span>创作进度</span><span>最后更新</span><span/></div>
                <ul aria-label="作品列表">
                  {data.items.map(novel=>{
                    const takenDown=isNovelTakenDown(novel)
                    return <li key={novel.id}>
                      <div className="wb-name">
                        <Link to={`/admin/novels/${novel.id}`} state={{adminReturnTo:location.pathname+location.search}}>{novel.displayTitle??novel.title}</Link>
                        <small>{novel.categoryName??'未分类'}</small>
                      </div>
                      <button type="button" className="wb-meta text-left" onClick={()=>{setKeyword(novel.author.nickname);setSearch(novel.author.nickname);setPage(1)}}>{novel.author.nickname}</button>
                      <div className="wb-state"><StatusPill tone={takenDown?'danger':'neutral'}>{takenDown?'已下架':NOVEL_STATUS_LABELS[novel.status]??novel.status}</StatusPill></div>
                      <div className="wb-totals">{novel.wordCount.toLocaleString('zh-CN')} 字<small>{novel.chapterCount} 章</small></div>
                      <time className="wb-when">{formatDateTime(novel.updatedAt)}</time>
                      <div className="wb-more"><AdminActions subject={novel.displayTitle??novel.title}>
                        <Link to={`/admin/novels/${novel.id}/preview`}>预览作品</Link>
                        {takenDown?<Button size="sm" disabled={restoreMutation.isPending} onClick={()=>restoreMutation.mutate(novel.id)}>恢复上架</Button>:<Button size="sm" onClick={()=>setPendingTakeDown(novel)}>下架</Button>}
                      </AdminActions></div>
                    </li>
                  })}
                </ul>
              </div>
              <AdminPager
                pagination={data.pagination}
                page={page}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={handlePageSizeChange}
              />
            </>
          ) : null}
        </AdminContentListState>
      </AdminCard>

      <AdminConfirmDialog
        open={pendingTakeDown !== null}
        title="下架作品"
        description={
          pendingTakeDown ? (
            <>
              下架后 <span className="font-medium text-[var(--text-primary)]">{pendingTakeDown.displayTitle ?? pendingTakeDown.title}</span>{' '}
              将从前台列表、搜索和详情页消失，作者本人也无法继续阅读发布态。可随时恢复。
            </>
          ) : null
        }
        confirmLabel="确认下架"
        loading={takeDownMutation.isPending}
        onCancel={() => setPendingTakeDown(null)}
        onConfirm={() => pendingTakeDown && takeDownMutation.mutate(pendingTakeDown.id)}
      />
    </div>
  )
}
