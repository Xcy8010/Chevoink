import { readAdminView, useAdminReadRetry } from '../admin-read'
import { useAdminNumberQuery } from './admin-page-query'
import { useAdminQueryState } from '../admin-query-state'
import { AdminRowActions } from './AdminPageControls'
import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import Button from '@/components/ui/Button'
import TextInput from '../components/AdminTextInput'
import { useToast } from '@/components/ui/toast-context'
import { ApiClientError } from '@/app/api-client'
import type { AdminPostRow } from '../../../../shared/contracts/index.js'
import { deleteAdminPost, listAdminPosts } from '../api'
import { AdminCard, AdminConfirmDialog, AdminPageHeader, AdminPager, AdminPanelState } from '../AdminLayout'
import { formatDateTime, useAdminSession } from '../admin-shared'

export default function AdminPostsPage() {
  const location = useLocation()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [search, setSearch] = useAdminQueryState('search', '')
  const [keyword, setKeyword] = useState(search)
  const [page, setPage] = useAdminNumberQuery('page', 1)
  const [pageSize, setPageSize] = useAdminNumberQuery('pageSize', 10)
  const [selection, setPendingDelete] = useState<AdminPostRow | null>(null)

  const { admin } = useAdminSession()
  const retry = useAdminReadRetry()
  const query = useQuery({
    queryKey: ['admin', 'posts', search, page, pageSize, admin?.id],
    enabled: Boolean(admin?.id), retry,
    queryFn: ctx => readAdminView(ctx, () => listAdminPosts({ search: search || undefined, page, pageSize })),
  })

  const handlePageSizeChange = (size: number) => {
    setPageSize(size)
    setPage(1)
  }

  const deleteMutation = useMutation({
    mutationFn: (postId: string) => deleteAdminPost(postId),
    onSuccess: () => {
      toast.success('帖子已删除')
      void queryClient.invalidateQueries({ queryKey: ['admin', 'posts'] })
      setPendingDelete(null)
    },
    onError: (error) => toast.error(error instanceof ApiClientError ? error.message : '删除失败'),
  })

  function filterBy(text:string) {
    setKeyword(text.trim())
    setSearch(text.trim())
    setPage(1)
  }

  const data = query.data
  const pendingDelete = selection && data?.items.includes(selection) ? selection : null

  return (
    <div>
      <AdminPageHeader title="社区管理" />


      <div className="wb-community-tools">
        <form onSubmit={event=>{event.preventDefault();filterBy(keyword)}}>
          <TextInput type="search" aria-label="搜索帖子" value={keyword} placeholder="内容 / 作者昵称" onChange={event=>setKeyword(event.target.value)} />
          <Button type="submit" variant="primary">搜索</Button>
          {search && <Button variant="ghost" type="button" onClick={()=>filterBy('')}>清除</Button>}
        </form>

      </div>

      <AdminCard>
        <AdminPanelState
          state={query.isLoading ? 'loading' : query.isError ? 'error' : data && data.items.length === 0 ? 'empty' : 'ready'}
        >
          {data ? (
            <>
              <div className="wb-community">
                <div aria-hidden="true"><span>帖子</span><span>作者</span><span>互动</span><span>发布时间</span><span/></div>
                {data.items.map((item) => (
                  <article key={item.id}>
                    <Link to={`/admin/posts/${item.id}`} state={{ adminReturnTo: location.pathname + location.search }}>
                      <strong>{item.excerpt}</strong>
                      <small>{item.topicTitle && '#'+item.topicTitle+' '}{item.imageCount>0 && item.imageCount+' 图'}</small>
                    </Link>
                    <button type="button" title="按昵称搜索" onClick={()=>filterBy(item.author.nickname)}>{item.author.nickname}</button>
                    <span>{item.likeCount} 赞 · {item.commentCount} 评论</span>
                    <time>{formatDateTime(item.createdAt)}</time>
                    <div><AdminRowActions><Button size="sm" variant="ghost" onClick={()=>setPendingDelete(item)}>删除</Button></AdminRowActions></div>
                  </article>
                ))}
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
        </AdminPanelState>
      </AdminCard>

      <AdminConfirmDialog
        open={pendingDelete !== null}
        title="删除帖子"
        description={
          pendingDelete ? (
            <>
              将永久删除该帖子及其全部评论，无法恢复。
              <span className="mt-2 block rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                {pendingDelete.excerpt}
              </span>
            </>
          ) : null
        }
        confirmLabel="确认删除"
        loading={deleteMutation.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => pendingDelete && deleteMutation.mutate(pendingDelete.id)}
      />
    </div>
  )
}
