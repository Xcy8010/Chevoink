// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ request: vi.fn(), tokens: vi.fn(), yunshu: vi.fn(), operations: vi.fn(), feedback: vi.fn(), logs: vi.fn() }))
vi.mock('../../src/app/api-client', () => ({ requestJson: mocks.request }))
vi.mock('../../src/features/admin/api', () => ({ getAdminTokenManagement: mocks.tokens, getAdminYunshuModelUsage: mocks.yunshu, getAdminYunshuOperations: mocks.operations, listAdminFeedbacks: mocks.feedback, listAdminAuditLogs: mocks.logs, adminLogout: vi.fn() }))
vi.mock('../../src/features/admin/admin-shared', () => ({ formatTokens: (value: number) => String(value), formatDateTime: (value: string) => value, describeAdminAction: (value: string) => value, useAdminSession: () => ({ admin: { id: 'admin-synthetic', nickname: '测试管理员' } }) }))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
import { adminYunshuOperationsFixture } from '../fixtures/admin-yunshu-operations'
import AdminDashboardPage from '../../src/features/admin/pages/AdminDashboardPage'
import AdminGovernance from '../../src/features/admin/governance/AdminGovernance'
import AdminTokenManagementPage from '../../src/features/admin/pages/AdminTokenManagementPage'
import AdminLogsPage from '../../src/features/admin/pages/AdminLogsPage'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.operations.mockImplementation(async query => adminYunshuOperationsFixture(query))
  mocks.yunshu.mockResolvedValue({source:'yunshu_admin_logs',scope:'configured_platform_tokens',period:'month',window:{from:'2026-11-01T00:00:00Z',to:'2026-11-04T00:00:00Z'},observedAt:null,state:'unconfigured',coverage:'partial',paginationComplete:false,message:'',lastAttemptAt:null,sources:{configured:0,verified:0,unresolved:0},models:[]})
  mocks.tokens.mockResolvedValue({ summary: { totalTokens: 0, requestTokens: 0, responseTokens: 0, cacheHitTokens: null, cacheMissTokens: null, cacheObservedTokens: 0, users: 0, webSearchCalls: 0, imageCalls: 0 }, models: [], runs: [], runTurns: [], users: [], actions: [], trend: [] })
  mocks.request.mockImplementation(async (url: string) => url.endsWith('/governance/summary')
    ? {pending:2,appeals:1,review:5,overdue:0}
    : url.includes('/governance/cases?') ? {items:[],next:null}
    : url.endsWith('/governance/mail-status') ? {items:[{state:'delivered',mode:'mock',count:7}],expiring:3}
    : url.includes('/integrations/status') ? {resources:[]} : url.includes('/operations/health') ? { source:'provider_attempts',coverage:[],snapshotAt:'2026-11-01T10:00:00Z',window:{from:'2026-11-01T00:00:00Z',to:'2026-11-02T00:00:00Z',timeZone:'UTC+8',boundary:'created_at'},observation:'no_samples',counts:{total:0,success:0,failure:0,pending:0,cancelled:0,unknown:0},lastSampleAt:null } : url.includes('supplier-balances') ? [] : { labels: [], metrics: [{ key: 'failed', label: '失败执行', total: 2, values: [] }], tools: [], cost: { knownCalls: 0, unknownCalls: 4, models: [] }, to: '2026-11-01T10:00:00Z' })
  mocks.feedback.mockResolvedValue({ counts: { pending: 3 }, items: [] })
})
afterEach(cleanup)
function mount(element: React.ReactNode, entry = '/admin') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[entry]}>{element}</MemoryRouter></QueryClientProvider>)
}

it('puts real attention counts before trends and labels unavailable health without inventing success', async () => {
  mount(<AdminDashboardPage />)
  expect(await screen.findByText('3 条')).toBeTruthy()
  expect(await screen.findByText('2 次')).toBeTruthy()
  expect(await screen.findByText('4 次缺价格或用量')).toBeTruthy()
  const queues = within(screen.getByRole('navigation', {name:'治理待办'}))
  expect((await queues.findByRole('link',{name:'待受理举报，2 件'})).getAttribute('href')).toBe('/admin/governance/reports?status=pending')
  expect(queues.getByRole('link',{name:'待受理申诉，1 件'}).getAttribute('href')).toBe('/admin/governance/appeals?status=pending')
  expect(queues.getByRole('link',{name:'调查中，5 件'}).getAttribute('href')).toBe('/admin/governance?status=investigating')
  expect(queues.getByRole('link',{name:'已逾期，0 件'}).getAttribute('href')).toBe('/admin/governance?overdue=true')
  const attention = screen.getByRole('region', { name: '待办与异常' })
  expect(within(attention).getByText('未接入')).toBeTruthy()
  expect(within(attention).getByRole('link', { name: '查看待处理反馈，3 条' }).getAttribute('href')).toBe('/admin/feedback?status=pending')
  const methodology = within(attention).getByText('异常统计口径').closest('details')
  expect(methodology?.open).toBe(false)
  expect(methodology?.textContent).toContain('无样本不代表运行健康')
  expect(attention.compareDocumentPosition(screen.getByRole('heading', { name: '平台趋势' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it.each([
  ['待受理举报，2 件', {kind:'report',status:'pending'}],
  ['待受理申诉，1 件', {kind:'appeal',status:'pending'}],
  ['调查中，5 件', {status:'investigating'}],
  ['已逾期，0 件', {overdue:'true'}],
] as const)('opens the matching case list from the dashboard for %s', async (label, filters) => {
  mount(<Routes><Route path="/admin" element={<AdminDashboardPage/>}/><Route path="/admin/governance/:section?" element={<AdminGovernance/>}/></Routes>)
  fireEvent.click(await screen.findByRole('link', {name:label}))
  expect(await screen.findByText('暂无符合条件的案件。')).toBeTruthy()
  const request = mocks.request.mock.calls.map(([url])=>String(url)).find(url=>url.startsWith('/api/admin/governance/cases?'))
  expect(Object.fromEntries(new URL(request!, 'https://synthetic.invalid').searchParams)).toEqual(filters)
})

it('keeps one period across usage tabs and fetches balances only after opening cost', async () => {
  mount(<AdminTokenManagementPage />, '/admin/tokens?period=month')
  await waitFor(() => expect(mocks.tokens).toHaveBeenCalledWith('month'))
  await waitFor(() => expect(mocks.yunshu).toHaveBeenCalledWith('month', expect.any(AbortSignal)))
  expect(mocks.request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '健康', exact: true }))
  expect(await screen.findByRole('heading', {name:'云枢健康观测'})).toBeTruthy()
  await waitFor(()=>expect(mocks.operations).toHaveBeenCalledWith(expect.objectContaining({period:'month',view:'health'}),expect.any(AbortSignal)))
  expect(mocks.request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '成本与余额' }))
  await waitFor(()=>expect(mocks.operations).toHaveBeenCalledWith(expect.objectContaining({period:'month',view:'cost'}),expect.any(AbortSignal)))
  expect(mocks.request).not.toHaveBeenCalled()
  expect(await screen.findByRole('heading',{name:'云枢管理账号余额'})).toBeTruthy()
  fireEvent.click(screen.getByText('墨域本地记录与估算'))
  await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('/api/admin/analytics?period=month&scope=cost'))
  expect(screen.getAllByRole('button', { name: '本月', exact: true })).toHaveLength(1)
  const period = screen.getByRole('group', { name: '统计周期（UTC+8）' })
  expect(within(period).getByRole('button', { name: '本月', pressed: true })).toBeTruthy()
  expect(screen.queryByText(/未接入对账/)).toBeNull()
  expect(screen.queryByRole('heading', { name: '用量排行' })).toBeNull()
})

it('shows structured audit metadata, hides sensitive fields and sends complete filters to the server', async () => {
  mocks.logs.mockResolvedValue({ items: [{ id: 'log-synthetic', adminId: 'admin-a', adminNickname: '测试管理甲', action: 'model.update', targetType: 'model', targetId: 'model-a', createdAt: '2026-11-01T10:00:00Z', ip: null, detail: { revision: 2, nested: { enabled: true }, password: 'sensitive-synthetic-value' } }], pagination: { total: 1, page: 1, pageSize: 10, totalPages: 1 } })
  mount(<AdminLogsPage />, '/admin/logs?targetType=model&action=model.update')
  expect(await screen.findByText('测试管理甲')).toBeTruthy()
  fireEvent.click(screen.getByText('查看审计详情'))
  expect(screen.getByText('版本')).toBeTruthy()
  expect(screen.getByText('启用')).toBeTruthy()
  expect(screen.queryByText('sensitive-synthetic-value')).toBeNull()
  expect(screen.queryByText('[object Object]')).toBeNull()
  fireEvent.click(screen.getByText('更多筛选'))
  expect(screen.getByText(/全部筛选由服务端执行/)).toBeTruthy()
  fireEvent.change(screen.getByPlaceholderText('管理员昵称 / ID'), { target: { value: '另一位管理员' } })
  await waitFor(() => expect(mocks.logs).toHaveBeenLastCalledWith(expect.objectContaining({ targetType: 'model', action: 'model.update',operator:'另一位管理员',page:1,pageSize:10 })))
})
