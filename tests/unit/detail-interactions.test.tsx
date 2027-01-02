// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'

import { DeviceProvider } from '@/components/layout/DeviceProvider'
import { ToastContext } from '@/components/ui/toast-context'
import { setCommentLike, setNovelFavorite } from '@/features/community/api'
import { refreshAfterWrite } from '@/features/community/reaction-cache'
import { patchPostInCaches } from '@/features/community/post-cache'
import { refreshComments } from '@/features/community/comment-cache'
import { getNovelDetailPayload } from '@/features/discover/api'
import NovelDetailPage from '@/pages/NovelDetailPage'
import { useShellStore } from '@/store/useShellStore'

vi.mock('@/features/community/api', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/community/api')>(),
  setCommentLike: vi.fn(),
  setNovelFavorite: vi.fn(),
}))

vi.mock('@/features/discover/api', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/discover/api')>(),
  getNovelDetailPayload: vi.fn(),
}))

const original = useShellStore.getState()
const toast = { toast: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() }
const author = { id: 'writer', nickname: '作者', avatarUrl: null, followerCount: 3, novelCount: 2 }
const comment = {
  id: 'first', author, content: '不错', createdAt: '2026-12-01', rating: 5,
  targetId: 'a', targetType: 'novel', likeCount: 2, likedByViewer: false, replyCount: 0,
}

afterEach(() => {
  cleanup()
  useShellStore.setState(original)
  vi.resetAllMocks()
})

function renderDetail() {
  useShellStore.setState({ sessionUser: { id: 'reader' } as NonNullable<typeof original.sessionUser>, authStatus: 'authenticated' })
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  vi.mocked(getNovelDetailPayload).mockImplementation(async id => {
    return {
      novel: { id, title: id, author, favoriteCount: 4, status: 'published', visibility: 'public', tags: [] },
      chapters: [], volumes: [], relatedNovels: [],
    } as unknown as Awaited<ReturnType<typeof getNovelDetailPayload>>
  })
  for (const id of ['a', 'b']) {
    client.setQueryData(['comments', 'novel', id], {
      items: id === 'a' ? [comment, { ...comment, id: 'second', likeCount: 0 }] : [],
      pagination: { total: id === 'a' ? 2 : 0 },
    })
  }
  client.setQueryData(['community', 'user-replies', author.id], { items: [comment] })
  render(
    <QueryClientProvider client={client}>
      <ToastContext.Provider value={toast}>
        <DeviceProvider>
          <MemoryRouter initialEntries={['/novel/a']}>
            <Link to="/novel/b">切到作品 B</Link>
            <Routes><Route path="/novel/:novelId" element={<NovelDetailPage />} /></Routes>
          </MemoryRouter>
        </DeviceProvider>
      </ToastContext.Provider>
    </QueryClientProvider>,
  )
  return client
}

function tab(name: RegExp) {
  fireEvent.click(screen.getByRole('tab', { name }))
}

it('keeps the pending choice across tab switches and commits the returned count even while unmounted', async () => {
  let finish!: (value: { liked: boolean; likeCount: number }) => void
  vi.mocked(setCommentLike).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const client = renderDetail()
  await screen.findByRole('tab', { name: /评论/ })
  tab(/评论/)
  const first = screen.getByRole('button', { name: '点赞，2 个赞' })
  fireEvent.click(first)
  fireEvent.click(first)
  tab(/目录/)
  tab(/评论/)
  expect((await screen.findByRole('button', { name: '点赞，3 个赞', pressed: true })).hasAttribute('disabled')).toBe(true)
  expect(setCommentLike).toHaveBeenCalledTimes(1)
  expect(setCommentLike).toHaveBeenCalledWith('first', true)
  tab(/相关推荐/)
  await act(async () => finish({ liked: true, likeCount: 9 }))
  tab(/评论/)
  expect(await screen.findByRole('button', { name: '点赞，9 个赞', pressed: true })).toBeTruthy()
  expect(screen.getByRole('button', { name: '点赞，0 个赞', pressed: false })).toBeTruthy()
  expect(client.getQueryData(['community', 'user-replies', author.id])).toMatchObject({
    items: [{ likedByViewer: true, likeCount: 9 }],
  })

  vi.mocked(setCommentLike).mockRejectedValueOnce(new Error('点赞失败'))
  fireEvent.click(screen.getByRole('button', { name: '点赞，9 个赞' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('点赞失败'))
  expect(await screen.findByRole('button', { name: '点赞，9 个赞', pressed: true })).toBeTruthy()
  expect(setCommentLike).toHaveBeenLastCalledWith('first', false)
})

it('applies a late favorite to its source work and isolates unsent comments', async () => {
  let finish!: (value: { favorited: boolean; favoriteCount: number }) => void
  vi.mocked(setNovelFavorite).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const client = renderDetail()
  await screen.findByRole('tab', { name: /评论/ })
  tab(/评论/)
  fireEvent.change(screen.getByLabelText('作品评论'), { target: { value: '仅属于 A 的草稿' } })
  fireEvent.click(screen.getByRole('button', { name: '收藏' }))
  await waitFor(() => expect(setNovelFavorite).toHaveBeenCalledWith('a', true))
  fireEvent.click(screen.getByText('切到作品 B'))
  await screen.findByRole('tab', { name: /评论/ })
  expect(getNovelDetailPayload).toHaveBeenLastCalledWith('b')
  tab(/评论/)
  expect(screen.queryByDisplayValue('仅属于 A 的草稿')).toBeNull()
  await act(async () => finish({ favorited: true, favoriteCount: 5 }))
  expect(client.getQueryData(['novel-detail', 'a'])).toMatchObject({ novel: { favoriteCount: 5, favoritedByViewer: true } })
  expect(client.getQueryData(['novel-detail', 'b'])).toMatchObject({ novel: { favoriteCount: 4 } })
})

it('patches feeds and details without reviving stale memberships or letting older reads undo a like', async () => {
  const client = new QueryClient()
  const post = { id: 'p', likeCount: 1, likedByViewer: false }
  const detail = ['community', 'post-detail', post.id]
  const feed = ['community', 'posts', 'topic']
  const liked = ['community', 'liked-posts', 'reader']
  const replies = ['community', 'user-replies', 'reader']
  client.setQueryData(feed, { pages: [{ items: [post] }], pageParams: [1] })
  client.setQueryData(liked, { items: [post] })
  client.setQueryData(replies, { items: [] })
  client.setQueryData(detail, { post, comments: [] })
  let finish!: () => void
  const reading = client.prefetchQuery({ queryKey: detail, queryFn: () => new Promise(resolve => {
    finish = () => resolve({ post, comments: [] })
  }) })
  patchPostInCaches(client, 'p', { likedByViewer: true, likeCount: 2 })
  finish()
  await reading
  expect(client.getQueryData(detail)).toMatchObject({ post: { likedByViewer: true, likeCount: 2 } })
  expect(client.getQueryData(feed)).toMatchObject({ pages: [{ items: [{ likedByViewer: true, likeCount: 2 }] }] })
  await refreshComments(client, 'post', 'p', 'reader')
  patchPostInCaches(client, 'p', { bookmarkedByViewer: true, favoriteCount: 3 })
  for (const key of [detail, feed, replies, liked]) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
})

it('keeps an inactive empty membership list stale when its old request completes after the write', async () => {
  const client = new QueryClient()
  const key = ['community', 'liked-posts', 'reader']
  client.setQueryData(key, { items: [] })
  let finish!: () => void
  const reading = client.prefetchQuery({ queryKey: key, queryFn: () => new Promise(resolve => {
    finish = () => resolve({ items: [] })
  }) })
  await refreshAfterWrite(client, key)
  finish()
  await reading
  expect(client.getQueryState(key)?.isInvalidated).toBe(true)
})
