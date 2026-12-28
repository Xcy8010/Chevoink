// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeviceContext } from '@/components/layout/device-context'
import { ToastContext } from '@/components/ui/toast-context'
import { useShellStore } from '@/store/useShellStore'
import * as api from '@/features/community/api'
import * as transport from '@/app/api-client'
import MessagesPage from '@/pages/MessagesPage'
import { mockNativeDialog } from '../helpers/test-native-dialog'

vi.mock('@/features/community/api', async original => ({
  ...await original<typeof import('@/features/community/api')>(),
  getMe: vi.fn(), listConversations: vi.fn(), listMessages: vi.fn(), listUserFollowers: vi.fn(),
  listInteractions: vi.fn(), getInteractionBadges: vi.fn(), markConversationRead: vi.fn(),
}))
vi.mock('@/features/messages/load-detail-pages', () => ({ preloadMessageDetailPages: vi.fn() }))
const date = '2026-11-01T10:00:00Z'
const sender = { id: 'person', nickname: '朋友', avatarUrl: null }
const shell = useShellStore.getState()
const me = { id: 'owner', nickname: '作者', avatarUrl: null, email: null, phone: null, passwordConfigured: true,
  followerCount: 0, followingCount: 0, novelCount: 0, postCount: 0, unreadMessageCount: 0,
  unreadNotificationCount: 0, createdAt: date, updatedAt: date }
const conversation = { id: 'thread', type: 'direct' as const, title: null, avatarUrl: null, members: [me, sender],
  counterpart: sender, isMutualFollow: true, lastMessageAt: date, lastMessagePreview: '消息预览', unreadCount: 1 }
const pagination = { page: 1, pageSize: 20, total: 1, hasMore: false }
const notification = { id: 'same', title: '站内邮件', body: '个人正文', publishedAt: date, unread: true }
const announcement = { ...notification, id: 'announcement', versionId: 'same', contentVersion: 1, title: '全站公告', body: '公告正文' }
const request = () => ({ viewerId: me.id, serverNow: date, nextBoundaryAt: null, items: [announcement], personalItems: [notification] })
let restore: () => void

function open(url: string, mobile = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const toast = { toast: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), pinSuccess: vi.fn() }
  render(<QueryClientProvider client={client}>
    <DeviceContext.Provider value={{ device: mobile ? 'mobile' : 'desktop', isMobile: mobile, isTablet: false, isDesktop: !mobile,
      isTouch: mobile, mobileSize: 'standard', orientation: 'portrait' }}>
      <ToastContext.Provider value={toast}><MemoryRouter initialEntries={[url]}><MessagesPage /></MemoryRouter></ToastContext.Provider>
    </DeviceContext.Provider>
  </QueryClientProvider>)
}

beforeEach(() => {
  restore = mockNativeDialog()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: me })
  vi.spyOn(transport, 'requestJson').mockResolvedValue(request())
  vi.mocked(api.getMe).mockResolvedValue({ user: me, shelf: [], drafts: [], activities: [], notifications: [] })
  vi.mocked(api.listConversations).mockResolvedValue({ items: [conversation], pagination })
  vi.mocked(api.listUserFollowers).mockResolvedValue({ items: [], total: 0 })
  vi.mocked(api.listInteractions).mockResolvedValue({ items: [], total: 0 })
  vi.mocked(api.getInteractionBadges).mockResolvedValue({ followersUnseen: 0, interactionsUnseen: 0, followersSeenAt: null, interactionsSeenAt: null })
  vi.mocked(api.markConversationRead).mockResolvedValue({ conversationId: conversation.id, lastReadAt: date })
})
afterEach(() => {
  cleanup()
  restore()
  useShellStore.setState(shell, true)
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it.each([['personal', '个人正文'], ['announcement', '公告正文']])('opens the matching %s item only and does not open the first conversation', async (source, body) => {
  open('/messages?preview=ink&inbox=' + source + '&notificationId=same', false)
  const detail = (await screen.findByText(body)).closest('dialog')
  await waitFor(() => expect(detail?.open).toBe(true))
  fireEvent.click(screen.getByText('关闭', { selector: 'button.studio-announcement-close' }))
  await waitFor(() => expect(screen.queryByText(body)).toBeNull())
  expect(api.markConversationRead).not.toHaveBeenCalled()
  expect(api.listMessages).not.toHaveBeenCalled()
  expect(vi.mocked(transport.requestJson).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

it('conveys a missing notification without selecting a replacement', async () => {
  open('/messages?preview=ink&inbox=personal&notificationId=gone')
  expect(await screen.findByText('这条通知已失效或暂时不可见。')).toBeTruthy()
  expect(screen.queryByText('个人正文')).toBeNull()
  expect(api.markConversationRead).not.toHaveBeenCalled()
})

it('loads just enough private history and focuses the exact message, including a system row', async () => {
  vi.mocked(api.listMessages).mockImplementation(async (conversationId, _, page = 1) => ({
    conversation, pagination: { ...pagination, page, total: 80, hasMore: page < 4 },
    items: [{ id: 'm-' + page, conversationId, type: page === 3 ? 'system' : 'text', senderId: sender.id,
      content: '来自第' + page + '页', createdAt: date, relatedId: null }],
  }))
  open('/messages?preview=ink&conversationId=thread&messageId=m-3')
  await waitFor(() => expect(document.activeElement?.getAttribute('data-message-id')).toBe('m-3'))
  expect(api.markConversationRead).not.toHaveBeenCalled()
  expect(vi.mocked(api.listMessages).mock.calls.map(([id, , page]) => [id, page])).toEqual([['thread', 1], ['thread', 2], ['thread', 3]])
})

it('stops on a failed private history page and leaves the chosen conversation intact', async () => {
  vi.mocked(api.listMessages).mockResolvedValueOnce({ conversation, pagination: { ...pagination, hasMore: true }, items: [] })
    .mockRejectedValueOnce(Error('offline'))
  open('/messages?preview=ink&conversationId=thread&messageId=unreachable')
  expect(await screen.findByText('未能定位这条消息，请稍后重试。')).toBeTruthy()
  expect(api.listMessages).toHaveBeenCalledTimes(2)
  expect(api.markConversationRead).not.toHaveBeenCalled()
})

it('keeps the original automatic mark on entering a normal conversation', async () => {
  vi.mocked(api.listMessages).mockResolvedValue({ conversation, pagination, items: [] })
  open('/messages?conversationId=thread')
  await waitFor(() => expect(api.markConversationRead).toHaveBeenCalledWith('thread'))
})
