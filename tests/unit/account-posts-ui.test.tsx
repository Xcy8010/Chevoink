// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import AccountPostsPage from '../../src/features/account/AccountPostsPage'

vi.mock('../../src/features/account/AccountLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../../src/store/useShellStore', () => ({ useShellStore: () => ({ id: 'author' }) }))
afterEach(cleanup)

it('shows published discussions even when the default moderation flag is pending', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const items = ['pending', 'approved', 'rejected'].map(auditStatus => ({
    id: auditStatus, auditStatus, content: auditStatus, imageUrls: [], createdAt: '2026-10-10T10:00:00Z',
    likeCount: 0, commentCount: 0, favoriteCount: 0,
  }))
  client.setQueryData(['account', 'my-posts', 'author'], { items, pagination: { total: 3 } })
  client.setQueryData(['account', 'my-novels', 'author'], { items: [], pagination: { total: 0 } })
  render(<QueryClientProvider client={client}><MemoryRouter><AccountPostsPage /></MemoryRouter></QueryClientProvider>)
  for (const item of items) {
    const row = screen.getByText(item.content).closest('li')!
    expect(within(row).getByText(item.auditStatus === 'rejected' ? '未通过' : '已发布')).toBeTruthy()
  }
  expect(screen.queryByText('审核中')).toBeNull()
})
