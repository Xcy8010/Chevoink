// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiClientError } from '../../src/app/api-client'
import AdminNovelsPage from '../../src/features/admin/pages/AdminNovelsPage'
import AdminCommentsPage from '../../src/features/admin/pages/AdminCommentsPage'
import GovernanceReconciliation from '../../src/features/admin/GovernanceReconciliation'

const read = vi.hoisted(() => vi.fn())
vi.mock('../../src/app/api-client', async original => ({ ...await original<object>(), requestJson: read }))
vi.mock('../../src/features/admin/admin-shared', async original => ({
  ...await original<object>(), useAdminSession: () => ({ admin: { id: 'admin-fixture' } }),
}))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

function mount(page: React.ReactNode, entry = '/admin') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[entry]}>{page}</MemoryRouter></QueryClientProvider>)
}
beforeEach(() => { read.mockReset() })
afterEach(cleanup)

const lists = [
  { path: 'novels', Page: AdminNovelsPage, field: '搜索作品', filter: '状态筛选', key: 'status', choices: 'draft,published' },
  { path: 'comments', Page: AdminCommentsPage, field: '搜索评论', filter: '类型筛选', key: 'category', choices: 'novel,post' },
]
it.each(lists)('loads, pages, searches, multi-selects and clears $path', async ({ path, Page, field, filter, key, choices }) => {
  read.mockResolvedValue({
    items: [{ id: 'synthetic', title: '测试', content: '内容', wordCount: 50, chapterCount: 1, targetType: 'novel',
      status: 'draft', author: { nickname: '样例' }, updatedAt: '2026-01-01T00:00Z', createdAt: '2026-01-01T00:00Z' }],
    pagination: { total: 22, page: 1, pageSize: 10 },
  })
  mount(<Page />)
  const expectParams = async (params: Record<string, string>) => {
    await waitFor(() => {
      const url = new URL(read.mock.calls.at(-1)?.[0], 'https://fixture.invalid')
      expect(url.pathname).toBe('/api/admin/' + path)
      expect(Object.fromEntries(url.searchParams)).toEqual({ page: '1', pageSize: '10', ...params })
    })
  }
  await expectParams({})
  fireEvent.click(await screen.findByRole('button', { name: '下一页' }))
  await expectParams({ page: '2' })
  fireEvent.change(screen.getByLabelText(field), { target: { value: ' 样例 ' } })
  fireEvent.click(screen.getByRole('button', { name: '搜索' }))
  await expectParams({ search: '样例' })
  if (path === 'novels') fireEvent.click(screen.getByRole('button', { name: '筛选' }))
  fireEvent.click(screen.getByRole('button', { name: filter }))
  fireEvent.click(screen.getAllByRole('checkbox')[0])
  await expectParams({ [key]: choices.split(',')[0], search: '样例' })
  fireEvent.click(screen.getAllByRole('checkbox')[1])
  await expectParams({ [key]: choices, search: '样例' })
  fireEvent.click(screen.getByRole('button', { name: '清空' }))
  await expectParams({ search: '样例' })
  fireEvent.click(screen.getByRole('button', { name: '清除' }))
  await expectParams({})
})
it.each(lists)('keeps $path errors distinct from empty results and returns to page one after a retry', async ({ Page }) => {
  read.mockRejectedValueOnce(new ApiClientError('sensitive', 403)).mockResolvedValue({ items: [], pagination: {total: 0} })
  mount(<Page />, '/admin?page=3')
  expect((await screen.findByRole('alert')).textContent).toContain('无权')
  expect(screen.queryByText('sensitive')).toBeNull()
  expect(screen.queryByText('暂无数据')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  fireEvent.click(await screen.findByRole('button', { name: '返回首页' }))
  await screen.findByText('暂无数据')
  expect(read).toHaveBeenCalledTimes(3)
})

it('uses the served page, treats a failed reconciliation as stale and clears denied receipts', async () => {
  const result = {
    page: 2, hasMore: false, observedAt: '2026-11-01T10:00:00Z', state: 'partial', paginationComplete: true,
    message: '部分覆盖', fixedFees: [], rows: [{ state: 'difference', upstreamId: 'request-test', userId: 'user-a',
      actionId: 'business', observedAt: '2026-11-01T10:00:00Z', chargedMilli: 2000, expectedMilli: 1000, refundMilli: null }],
  }
  read.mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, page: 1 })
    .mockRejectedValueOnce(new ApiClientError('sensitive', 504))
    .mockRejectedValueOnce(new ApiClientError('sensitive', 403))
    .mockResolvedValueOnce({ ...result, page: 1, rows: [] })
  mount(<GovernanceReconciliation />, '/admin/governance/reconciliation?page=8&requestId=request-test')
  await screen.findByText('第 2 页')
  fireEvent.click(screen.getByText('上一页'))
  await screen.findByText('第 1 页')
  expect(read).toHaveBeenLastCalledWith('/api/admin/governance/reconciliation?page=1&requestId=request-test', expect.anything())
  fireEvent.click(screen.getByText('查询'))
  await screen.findByText(/旧快照/)
  expect(screen.getByRole('alert').textContent).toContain('超时')
  expect(screen.queryByText('登记人工核查')).toBeNull()
  fireEvent.click(screen.getByText('重新读取'))
  await screen.findByText('当前管理员无权查看此数据。')
  expect(screen.queryByText('账本差异')).toBeNull()
  expect(screen.queryByText('sensitive')).toBeNull()
  fireEvent.click(screen.getByText('重新读取'))
  await screen.findByText('当前页没有可核对的记录。')
  expect(read).toHaveBeenCalledTimes(5)
})
