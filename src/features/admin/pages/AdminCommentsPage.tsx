import { readAdminView } from '../admin-read'
import AdminContentListState from '../components/AdminContentListState'
import { AdminMultiFilter } from '../components/AdminMultiFilter'
import { SiteAnchor } from '@/components/EmbeddedRouteLink'
import { newTabTarget } from '@/lib/web-client'
import { useAdminNumberQuery } from './admin-page-query'
import { useAdminQueryState } from '../admin-query-state'
import { AdminRowActions } from './AdminPageControls'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import Button from '@/components/ui/Button'
import TextInput from '../components/AdminTextInput'
import { useToast } from '@/components/ui/toast-context'
import { ApiClientError } from '@/app/api-client'
import type { AdminCommentRow } from '../../../../shared/contracts/index.js'
import { deleteAdminComment, listAdminComments } from '../api'
import { AdminCard, AdminConfirmDialog, AdminPageHeader, AdminPager } from '../AdminLayout'
import { formatDateTime, useAdminSession } from '../admin-shared'

const TARGET_TYPE_LABELS: Record<string, string> = {
  novel: '作品评论',
  chapter: '章节评论',
  post: '帖子评论',
}

/** 作品评论下细分：章节评论 / 段落评论（paragraphIndex 非空） */
function commentTypeLabel(comment: AdminCommentRow): string {
  if (comment.targetType === 'chapter' && comment.paragraphIndex !== null && comment.paragraphIndex !== undefined) {
    return '段落评论'
  }
  return TARGET_TYPE_LABELS[comment.targetType] ?? comment.targetType
}

export default function AdminCommentsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const { admin } = useAdminSession()
  const [search, setSearch] = useAdminQueryState('search', '')
  const [keyword, setKeyword] = useState(search)
  const [category, setCategory] = useAdminQueryState('category', '')
  const [page, setPage] = useAdminNumberQuery('page', 1)
  const [pageSize, setPageSize] = useAdminNumberQuery('pageSize', 10)
  const [selection, setPendingDelete] = useState<AdminCommentRow | null>(null)

  const query = useQuery({
    retry: false,
    queryKey: ['admin', 'comments', search, category, page, pageSize, admin?.id],
    enabled: Boolean(admin?.id),
    queryFn: ctx => readAdminView(ctx, () =>
      listAdminComments({
        search: search || undefined,
        category: category || undefined,
        page,
        pageSize,
      })),
  })

  const handlePageSizeChange = (size: number) => {
    setPageSize(size)
    setPage(1)
  }

  const deleteMutation = useMutation({
    mutationFn: (commentId: string) => deleteAdminComment(commentId),
    onSuccess: () => {
      toast.success('评论已删除')
      void queryClient.invalidateQueries({ queryKey: ['admin', 'comments'] })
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
          <TextInput type="search" aria-label="搜索评论" maxLength={160} value={keyword} placeholder="内容 / 作者昵称" onChange={event=>setKeyword(event.target.value)} />
          <Button type="submit" variant="primary">搜索</Button>
          {search && <Button variant="ghost" type="button" onClick={()=>filterBy('')}>清除</Button>}
        </form>
        <AdminMultiFilter label="类型" value={category} options={[['novel','作品评论（含章节/段落评论）'],['post','帖子评论']]} onChange={choice=>{setCategory(choice);setPage(1)}}/>
      </div>

      <AdminCard>
        <AdminContentListState query={query} page={page} firstPage={() => setPage(1)}>
          {data ? (
            <>
              <div className="wb-community">
                <div aria-hidden="true"><span>评论</span><span>作者</span><span>互动</span><span>发布时间</span><span/></div>
                {data.items.map((item) => (
                  <article key={item.id}>
                    <div><strong>{item.content}</strong>
                      <small>{commentTypeLabel(item)} {item.targetHref?<SiteAnchor href={item.targetHref} target={newTabTarget()} rel="noreferrer">{item.targetTitle || '查看原文'} ↗</SiteAnchor>:item.targetTitle}</small>
                    </div>
                    <button type="button" title="按昵称搜索" onClick={()=>filterBy(item.author.nickname)}>{item.author.nickname}</button>
                    <span>{item.likeCount} 赞 · {item.replyCount} 回复</span>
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
        </AdminContentListState>
      </AdminCard>

      <AdminConfirmDialog
        open={pendingDelete !== null}
        title="删除评论"
        description={
          pendingDelete ? (
            <>
              将删除该评论及其全部回复，无法恢复。
              <span className="mt-2 block rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                {pendingDelete.content}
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
