import type { InfiniteData, QueryClient } from '@tanstack/react-query'

import { patchReaction } from './reaction-cache'
import type { Post, PostDetailPayload } from '../../../shared/contracts/index.js'

type PostPatch = Partial<Pick<Post, 'likeCount' | 'favoriteCount' | 'likedByViewer' | 'bookmarkedByViewer'>>

/**
 * 把帖子互动的服务端权威状态写回所有含该帖子的 community 缓存
 * （社区列表、帖子详情、作者页、个人主页喜欢列表等），保证点赞/收藏跨页面一致。
 * 对不含该帖子的缓存原样返回引用，不触发无关重渲染。
 */
export function patchPostInCaches(queryClient: QueryClient, postId: string, patch: PostPatch) {
  function patchItems(items: Post[]) {
    if (!items.some(item => item.id === postId)) return undefined
    return items.map(item => item.id === postId ? { ...item, ...patch } : item)
  }

  patchReaction<PostDetailPayload>(queryClient, ['community', 'post-detail', postId], data => ({
    ...data, post: { ...data.post, ...patch },
  }))

  type Page = { items: Post[] }
  for (const list of ['posts', 'liked-posts', 'bookmarked-posts']) {
    const queries = queryClient.getQueryCache().findAll({ queryKey: ['community', list] })
    for (const { queryKey } of queries) {
      patchReaction<Page | InfiniteData<Page>>(queryClient, queryKey, data => {
        if ('pages' in data) {
          const pages = data.pages.map(page => {
            const items = patchItems(page.items)
            return items ? { ...page, items } : page
          })
          return pages.some((page, index) => page !== data.pages[index]) ? { ...data, pages } : undefined
        }
        const items = patchItems(data.items)
        return items ? { ...data, items } : undefined
      })
    }
  }
}

/**
 * 把已删除的帖子从所有 community 列表缓存中移除（社区列表/作者页/话题页/个人主页），
 * 并让详情缓存失效（详情页重新拉取会得到 404，走“内容不存在”分支）。
 */
export function removePostFromCaches(queryClient: QueryClient, postId: string) {
  const filterItems = (items: unknown): unknown => {
    if (!Array.isArray(items)) return items
    const next = items.filter((item) => !(item && typeof item === 'object' && (item as Post).id === postId))
    return next.length === items.length ? items : next
  }

  queryClient.setQueriesData({ queryKey: ['community'] }, (data: unknown) => {
    if (!data || typeof data !== 'object') return data
    const record = data as Record<string, unknown>

    if (Array.isArray(record.pages)) {
      let changed = false
      const pages = record.pages.map((page) => {
        if (!page || typeof page !== 'object') return page
        const pageRecord = page as Record<string, unknown>
        const items = filterItems(pageRecord.items)
        if (items === pageRecord.items) return page
        changed = true
        return { ...pageRecord, items }
      })
      return changed ? { ...record, pages } : data
    }

    if (Array.isArray(record.items)) {
      const items = filterItems(record.items)
      return items === record.items ? data : { ...record, items }
    }

    return data
  })

  void queryClient.invalidateQueries({ queryKey: ['community', 'post-detail', postId] })
}
