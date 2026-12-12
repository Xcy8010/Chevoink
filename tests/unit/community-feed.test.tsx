// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { DeviceProvider } from '@/components/layout/DeviceProvider'
import { ToastContext } from '@/components/ui/toast-context'
import { createPost, listPosts, listRecommendedTopics } from '@/features/community/api'
import CommunityPage from '@/pages/CommunityPage'
import { CommunityPageSkeleton } from '@/features/community/components/CommunityPageLayout'
import { PostDetailSkeleton } from '@/components/ui/Skeleton'
import { useShellStore } from '@/store/useShellStore'
import type { Post } from '../../shared/contracts/index.js'

vi.mock('@/features/community/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/community/api')>(),
  listPosts: vi.fn(),
  createPost: vi.fn(),
  listTopics: vi.fn(async () => ({ items: [{ id: 'fantasy', name: '玄幻', slug: 'fantasy', postCount: 2 }] })),
  listRecommendedTopics: vi.fn(async () => ({ items: [] })),
}))

const initialShell = useShellStore.getState()
const toast = { toast: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() }
const snapshotAt = '2026-11-13T00:00:00.000Z'
const list = vi.mocked(listPosts)
const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})

afterEach(() => {
  cleanup()
  useShellStore.setState(initialShell)
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

function post(id: string, content: string): Post {
  return {
    id,
    content,
    excerpt: content,
    topic: null,
    imageUrls: [],
    relatedNovel: null,
    likeCount: 0,
    commentCount: 0,
    favoriteCount: 0,
    auditStatus: 'approved',
    author: { id: 'writer', nickname: '测试作者', avatarUrl: null },
    createdAt: snapshotAt,
    updatedAt: snapshotAt,
  }
}

function page(items: Post[], pageNumber = 1, hasMore = false) {
  return {
    items,
    pagination: { total: 2, page: pageNumber, pageSize: 10, hasMore },
    snapshotAt,
  }
}

function Destination() {
  const { state, search } = useLocation()
  return <output>{state?.communitySearch ?? search}</output>
}

function renderFeed(initial = '/community') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <ToastContext.Provider value={toast}>
        <DeviceProvider>
          <MemoryRouter initialEntries={[initial]}>
            <main data-app-main-scroll>
              <Routes>
                <Route path="/community" element={<><Destination /><CommunityPage /></>} />
                <Route path="/post/:id" element={<Destination />} />
              </Routes>
            </main>
          </MemoryRouter>
        </DeviceProvider>
      </ToastContext.Provider>
    </QueryClientProvider>,
  )
  const scroll = vi.fn()
  const main = view.getByRole('main')
  Object.defineProperty(main, 'scrollTo', { value: scroll })
  return { ...view, main, scroll }
}

it('reserves an entire composer position, independent of the topic picker', () => {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <DeviceProvider><MemoryRouter><CommunityPageSkeleton /></MemoryRouter></DeviceProvider>
    </QueryClientProvider>,
  )
  const compose = container.querySelector('.community-composer-loading')
  expect(compose?.closest('.community-topic-panel')).toBeNull()
  expect(compose?.getAttribute('aria-hidden')).toBe('true')
  expect(compose?.querySelectorAll('.skeleton-shimmer')).toHaveLength(2)
  expect(container.querySelectorAll('.community-topic-panel .skeleton-shimmer')).toHaveLength(1)
  expect(container.querySelector('[data-community-compose]')).toBeNull()
})

it('keeps a post, the comment thread, related posts and the reply bar in their final columns', () => {
  const { container } = render(<PostDetailSkeleton />)
  const columns = container.querySelector('.post-detail-page > .post-detail-columns')
  expect(columns?.querySelector('[data-post-skeleton] + [data-comments-loading]')).toBeTruthy()
  expect(columns?.querySelector(':scope > aside')?.textContent).toContain('相关讨论')
  expect(columns?.nextElementSibling?.classList.contains('post-composer-bar')).toBe(true)
  expect(container.querySelector('textarea, button')).toBeNull()
})

it('keeps the toolbar and draft during feed loading, filter errors and rejected publishing', async () => {
  let finishFirstLoad!: (value: ReturnType<typeof page>) => void
  list.mockImplementationOnce(() => new Promise((resolve) => { finishFirstLoad = resolve }))
  list.mockRejectedValueOnce(new Error('列表暂不可用'))
  vi.mocked(createPost).mockRejectedValueOnce(new Error('发帖失败'))
  useShellStore.setState({ authStatus: 'authenticated' })
  const { scroll } = renderFeed()

  const composer = screen.getByRole('button', { name: '发帖' })
  expect(screen.getByLabelText('讨论加载中')).toBeTruthy()
  fireEvent.click(composer)
  fireEvent.input(screen.getByRole('textbox'), { target: { value: '我正在写一条讨论' } })
  await act(async () => finishFirstLoad(page([post('first', '最初的讨论')])))
  expect(await screen.findByText('最初的讨论')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '最新' }))
  expect(await screen.findByRole('heading', { name: '社区内容暂时没有打开' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '发帖' })).toBe(composer)
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('我正在写一条讨论')
  expect(scroll).toHaveBeenCalledWith({ top: 0 })

  fireEvent.click(screen.getByRole('button', { name: '发布讨论' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('发帖失败'))
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('我正在写一条讨论')
})

it('filters the desktop feed from a single topic menu and keeps the sort', async () => {
  list.mockResolvedValueOnce(page([post('first', '全部讨论内容')]))
  list.mockResolvedValueOnce(page([post('second', '玄幻讨论内容')]))
  const { scroll } = renderFeed()

  expect(await screen.findByText('全部讨论内容')).toBeTruthy()
  const sort = screen.getByRole('group', { name: '讨论排序' })
  expect(within(sort).getByRole('button', { name: '推荐' }).getAttribute('aria-pressed')).toBe('true')
  const filter = screen.getByRole('button', { name: '筛选话题' })
  fireEvent.click(filter)
  const topic = await screen.findByRole('menuitemradio', { name: '玄幻' })
  expect(screen.getByRole('menuitemradio', { name: '全部话题' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(topic)
  expect(await screen.findByText('玄幻讨论内容')).toBeTruthy()
  expect(filter.textContent).toContain('玄幻')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(within(sort).getByRole('button', { name: '推荐' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('status').textContent).toBe('?topic=fantasy')
  expect(list).toHaveBeenLastCalledWith(10, { page: 1, topicId: 'fantasy', sort: 'recommended', snapshotAt: undefined })
  expect(scroll).toHaveBeenCalledWith({ top: 0 })
})

it('pages from the AppShell scroller and carries the feed selection into a post link', async () => {
  const observe = vi.fn()
  const unobserve = vi.fn()
  const disconnect = vi.fn()
  let entriesCallback!: IntersectionObserverCallback
  let observerRoot: Element | Document | null | undefined
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
      entriesCallback = callback
      observerRoot = options.root
    }
    observe = observe
    unobserve = unobserve
    disconnect = disconnect
  })
  list.mockResolvedValueOnce(page([post('first', '第一条')], 1, true))
  list.mockRejectedValueOnce(new Error('下一页失败'))
  list.mockResolvedValueOnce(page([post('second', '第二条')], 2))
  const { main } = renderFeed('/community?topic=fantasy&sort=latest')

  const first = await screen.findByText('第一条')
  expect(observerRoot).toBe(main)
  expect(observe).toHaveBeenCalledTimes(1)
  act(() => entriesCallback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver))
  const retry = await screen.findByRole('button', { name: '重试加载更多' })
  expect(screen.getByText('第一条')).toBe(first)
  fireEvent.click(retry)
  expect(await screen.findByText('第二条')).toBeTruthy()
  expect(list).toHaveBeenLastCalledWith(10, { page: 2, topicId: 'fantasy', sort: 'latest', snapshotAt })
  fireEvent.click(first)
  expect(screen.getByRole('status').textContent).toBe('?topic=fantasy&sort=latest')
})

it('keeps the post draft across animated close/reopen and restores the feed scroller', async () => {
  list.mockResolvedValue(page([]))
  useShellStore.setState({ authStatus: 'authenticated' })
  const { main } = renderFeed()
  fireEvent.click(screen.getByRole('button', { name: '发帖' }))
  const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: '发帖' })
  fireEvent.input(screen.getByRole('textbox', { name: '帖子内容' }), { target: { value: '保留这条草稿' } })
  expect(main.style.overflowY).toBe('hidden')
  fireEvent.click(screen.getByRole('button', { name: '添加话题' }))
  expect(screen.getByText('使用 # 引用或创建话题，话题名最多 9 个字')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '关闭发帖' }))
  await waitFor(() => expect(dialog.open).toBe(false))
  expect(main.style.overflowY).toBe('')
  fireEvent.click(screen.getByRole('button', { name: '发帖' }))
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: '帖子内容' }).value).toBe('保留这条草稿')
})

it('lets mobile IME keep its native caret through updates and inserts a topic at that caret', async () => {
  vi.stubGlobal('innerWidth', 390)
  list.mockResolvedValue(page([]))
  vi.mocked(listRecommendedTopics).mockResolvedValueOnce({ items: [{ id: 'fantasy', name: '玄幻', slug: 'fantasy', postCount: 2 }] })
  useShellStore.setState({ authStatus: 'authenticated' })
  renderFeed()
  fireEvent.click(screen.getByRole('button', { name: '发帖' }))
  const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '帖子内容' })
  editor.focus()
  fireEvent.input(editor, { target: { value: '开头结尾' } })
  editor.setSelectionRange(2, 2)
  fireEvent.compositionStart(editor)
  editor.value = '开头zhong结尾'
  editor.setSelectionRange(7, 7)
  fireEvent.input(editor, { data: 'zhong', isComposing: true })
  expect(document.activeElement).toBe(editor)
  expect(editor.selectionStart).toBe(7)
  expect(editor.classList.contains('text-transparent')).toBe(false)

  editor.value = '开头中结尾'
  editor.setSelectionRange(3, 3)
  fireEvent.compositionEnd(editor, { data: '中' })
  fireEvent.click(screen.getByRole('button', { name: '添加话题' }))
  fireEvent.click(await screen.findByRole('button', { name: '#玄幻' }))
  expect(editor.value).toBe('开头中#玄幻 结尾')
  expect(editor.selectionStart).toBe(7)
  expect(editor.selectionEnd).toBe(7)
  expect(document.activeElement).toBe(editor)
})
