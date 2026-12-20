import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HashRouter, Route, Routes, Link } from 'react-router-dom'
import { ToastProvider } from '../../src/components/ui/Toast'
import { DeviceProvider } from '../../src/components/layout/DeviceProvider'
import AccountDocsPage from '../../src/features/account/AccountDocsPage'
import AccountPostsPage from '../../src/features/account/AccountPostsPage'
import MessagesPage from '../../src/pages/MessagesPage'
import { useShellStore } from '../../src/store/useShellStore'
import type { User } from '../../shared/contracts'
import '../../src/index.css'

document.documentElement.classList.toggle('dark', new URLSearchParams(location.search).get('theme') !== 'light')
const user = { id: 'preview', nickname: '示例作者', avatarUrl: null }
useShellStore.setState({ sessionUser: user as User })
const pagination = { page: 1, pageSize: 30, hasMore: false }
const now = new Date().toISOString()
const threads = ['林溪', '远舟'].map((nickname, i) => {
  const counterpart = { id: 'reader-' + i, nickname, avatarUrl: null }
  return { id: i ? 'friend' : 'stranger', type: 'direct', title: nickname, counterpart, members: [user, counterpart],
    isMutualFollow: !!i, unreadCount: 0, lastMessageAt: now,
    lastMessagePreview: i ? '好，晚上一起看。' : '你好，想和你聊聊新书的设定。' }
})
const posts = ['新一卷的细纲已经整理好了，欢迎来讨论。', '这周更新了创作区的章节预览。', '这条讨论未通过审核。'].map((content, i) => ({
  id: 'post-' + i, content, auditStatus: ['pending', 'approved', 'rejected'][i],
  author: user, imageUrls: [], createdAt: now, likeCount: i ? 0 : 3, favoriteCount: 0, commentCount: i ? 0 : 2,
}))
const stable = ['创作区目标模式、写入体验与封面选图优化', '长篇创作任务中的封面生成与应用修复', '封面制作、任务命名与创作区菜单优化',
  '创作任务断流恢复与重试优化', '创作任务中断恢复优化', '创作区操作授权优化', '历史任务续跑修复', '长任务续跑与作品导出优化'].map((label, i) => ({
  label, revision: 148 - i, releaseId: 'local-' + i, action: 'full_release',
  releasedAt: new Date(Date.UTC(2026, 11, 19 - i)).toISOString(), notes: { features: [], fixes: [], changes: [] },
}))
function data(path: string) {
  if (path === '/api/posts') return { items: posts, pagination: { ...pagination, total: posts.length } }
  if (path === '/api/app-releases/changelog') return { stable, test: null }
  if (path === '/api/users/me') return { user }
  if (path === '/api/conversations') return { items: threads, pagination }
  const conversation = threads.find(t => path === '/api/conversations/' + t.id + '/messages')
  if (conversation) return { conversation, pagination, items: [
    { id: conversation.id + '-1', conversationId: conversation.id, type: 'text', senderId: user.id,
      createdAt: now, content: conversation.lastMessagePreview },
  ] }
  return { items: [], pagination: { ...pagination, total: 0 } }
}
// Isolate the preview from all real API calls, including read receipts and sends.
window.fetch = async (input, init) => {
  const req = new Request(input, init)
  if (req.method !== 'GET') return Response.json({ success: false, error: { message: '本地预览不发送消息' } }, { status: 405 })
  return Response.json({ success: true, data: data(new URL(req.url).pathname) })
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const links = [['更新日志', '/account/docs?doc=changelog'], ['我的发布', '/account/posts'],
  ['陌生人私信', '/messages?conversationId=stranger'], ['普通私信', '/messages?conversationId=friend']]
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><DeviceProvider><ToastProvider><HashRouter>
    <Routes>
      <Route path="/account/docs" element={<AccountDocsPage />} />
      <Route path="/account/posts" element={<AccountPostsPage />} />
      <Route path="/messages" element={<main className="flex h-dvh min-h-0 flex-col bg-[var(--surface-default)] text-[var(--text-primary)]"><MessagesPage /></main>} />
      <Route path="*" element={<main className="mx-auto max-w-lg space-y-6 p-8"><h1>本地预览 · 示例数据</h1>
        {links.map(([name, to]) => <Link key={name} to={to} className="block underline">{name}</Link>)}</main>} />
    </Routes>
  </HashRouter></ToastProvider></DeviceProvider></QueryClientProvider>
)
