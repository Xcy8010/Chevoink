// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiClientError } from '../../src/app/api-client'
import AdminInkRunsPage from '../../src/features/admin/pages/AdminInkRunsPage'
import AdminUserDetailPage from '../../src/features/admin/pages/AdminUserDetailPage'
import AdminCreditsManagementPage from '../../src/features/admin/pages/AdminCreditsManagementPage'
import { adminInkTabs } from '../../shared/contracts/admin-ink'
import { tabs } from '../../src/features/admin/ink/display'

const read = vi.hoisted(() => vi.fn())
const admin = vi.hoisted(() => ({ id: 'synthetic-admin', isSuperAdmin: true }))
vi.mock('../../src/app/api-client', async original => ({ ...await original<object>(), requestJson: read }))
vi.mock('../../src/features/admin/admin-shared', async original => ({
  ...await original<object>(), useAdminSession: () => ({ admin }),
}))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }))

const at = '2026-12-28T16:20:00.000Z'
const user = { id: 'actor', nickname: '合成甲' }
const other = { id: 'other', nickname: '合成乙' }
const quota = {
  user, planLabel: 'Free', plan: 'free', suspended: false, studioRemainingPercent: 82, inkRemainingPercent: 0,
  inkUsedPercent: 100, inkHeldPercent: 0, recoversAt: null, state: 'trialEnded', pendingCount: 0, disputedCount: 0,
}
const run = {
  id: '3c83b797-2b4f-4d4b-9390-4256c14c09aa', user, at, kind: 'chat', status: 'done', traced: true, durationMs: 260,
  firstResponseMs: 85, receivedAt: at, appliedAt: null, applyFailedAt: at, error: 'client_failed', duplicates: 2,
  settlement: 'settled', hadDispute: true, steps: [
    { name: 'ink_find', subject: 'chapter', source: 'model', state: 'ok', readOnly: true, at },
    { name: 'account_profile_update', subject: 'accountName', source: 'model', state: 'failed', error: 'commit_failed', commit: 'failed', at },
    { name: 'assistant_profile_update', subject: 'assistantName', source: 'model', state: 'ok', commit: 'ok', at },
  ],
  task: { mode: 'delegate', returned: true, status: 'running' },
  memory: { count: 4, readMs: 3, write: 'ok', sync: 'pending', content: 'PRIVATE' },
  cost: { receipts: 1, coverage: 'linked', costCny: 0.003, platformCny: 0.00123, cacheReadTokens: 56 },
  quota, rawError: 'PRIVATE', body: 'PRIVATE',
}
const summary = {
  runs: 3, tracedRuns: 2, activeUsers: 1, successRate: 50, outcomeSamples: 2, averageDurationMs: 77,
  durationSamples: 2, averageFirstResponseMs: null, firstResponseSamples: 0, adoptedUsers: 43,
  averageRunsPerActiveUser: 3, plans: [{ plan: 'free', adopted: 43, active: 1 }], trend: [],
}
function list(tab = 'runs', page = 1) {
  return { tab, items: [run], snapshotAt: at, from: at, to: at, pagination: { page, pageSize: 20, total: 21 }, summary }
}
const parse = (path: string) => new URL(path, 'https://synthetic.invalid').searchParams
const latest = () => parse(read.mock.calls.at(-1)?.[0])
function History() {
  const go = useNavigate()
  return <>
    <button onClick={() => go(-1)}>后退</button><button onClick={() => go(1)}>前进</button>
    <button onClick={() => go('/admin/ink-runs?userId=other')}>切换用户</button>
  </>
}
function mount(path = '/admin/ink-runs?tab=runs') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
    <History /><Routes>
      <Route path="/admin/ink-runs" element={<AdminInkRunsPage />} />
      <Route path="/admin/users/:userId" element={<AdminUserDetailPage />} />
      <Route path="/admin/credits" element={<AdminCreditsManagementPage />} />
    </Routes>
  </MemoryRouter></QueryClientProvider>)
}
beforeEach(() => {
  admin.isSuperAdmin = true
  sessionStorage.clear()
  read.mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith('/api/admin/ink/runs?')) return list(parse(path).get('tab') ?? 'runs', Number(parse(path).get('page')))
    if (path === '/api/admin/ink/runs/actor/' + run.id) return run
    throw new Error('Unexpected read')
  })
})
afterEach(cleanup)

it('keeps running separate from queued across deep links, task rows and the status filter', async () => {
  read.mockImplementation(async (path: string) => {
    const status = parse(path).get('status') ?? 'queued'
    return { ...list('tasks'), items: [{ ...run, status, task: { mode: 'delegate', status } }] }
  })
  mount('/admin/ink-runs?tab=tasks&userId=actor&status=running')
  const first = await screen.findByRole('article')
  expect(Object.fromEntries(latest())).toMatchObject({ tab: 'tasks', userId: 'actor', status: 'running' })
  expect(within(first).getAllByText('运行中')).toHaveLength(2)
  expect(first.textContent).not.toContain('排队中')
  fireEvent.change(screen.getByLabelText('运行状态'), { target: { value: 'queued' } })
  fireEvent.click(screen.getByText('查询'))
  await waitFor(() => expect(latest().get('status')).toBe('queued'))
  await waitFor(() => expect(within(screen.getByRole('article')).getAllByText('排队中')).toHaveLength(2))
  fireEvent.click(screen.getByText('清空'))
  await waitFor(() => expect(Object.fromEntries(latest())).toEqual({ tab: 'tasks', page: '1', pageSize: '20' }))
})

it('loads only the current tab, uses real samples and never shows free text or costs outside costs', async () => {
  const markers = { runs: '运行结束', users: '43 / 1', tools: '只读', costs: '0.00123 元', tasks: '已回传',
    memory: '3 ms', errors: '已结算', stats: '未知 · 0 样本' }
  mount()
  for (const tab of adminInkTabs) {
    if (tab !== 'runs') fireEvent.click(screen.getByRole('link', { name: tabs[tab] }))
    const row = await screen.findByRole('article')
    expect(latest().get('tab')).toBe(tab)
    expect(document.body.textContent).toContain(markers[tab])
    expect(row.textContent).not.toContain('PRIVATE')
    if (tab !== 'costs') expect(row.textContent).not.toContain('0.00123 元')
    if (tab === 'stats') expect(screen.getByText('50% · 2 样本')).toBeTruthy()
  }
  expect(read.mock.calls.filter(([path]) => parse(path).get('tab') === 'costs')).toHaveLength(1)
})

it('keeps Beijing inclusive dates, filters and page through a deep detail, back and forward', async () => {
  mount()
  await screen.findByRole('article')
  expect(Object.fromEntries(latest())).toEqual({ tab: 'runs', page: '1', pageSize: '20' })
  const set = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
  set('用户 ID', ' actor ')
  set('请求类型', 'chat')
  set('运行状态', 'done')
  set('开始日期（北京）', '2026-12-28')
  fireEvent.click(screen.getByText('查询'))
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(1)
  set('结束日期（含）', '2026-12-28')
  fireEvent.click(screen.getByText('查询'))
  fireEvent.click(await screen.findByRole('button', { name: '下一页' }))
  await screen.findByRole('article')
  expect(Object.fromEntries(latest())).toMatchObject({ userId: 'actor', kind: 'chat', status: 'done', page: '2',
    from: '2026-12-27T16:00:00.000Z', to: '2026-12-28T16:00:00.000Z' })
  fireEvent.click(screen.getByText('运行详情'))
  const detail = await screen.findByRole('article')
  for (const label of ['模型选择', '伙伴名称', '账号昵称', '作品章节', '落库失败', '客户端应用失败', '已结算', '运行结束']) {
    expect(detail.textContent).toContain(label)
  }
  expect(detail.textContent).not.toContain('PRIVATE')
  expect(detail.textContent).not.toContain('0.00123 元')
  expect(read.mock.calls.at(-1)?.[0]).toBe('/api/admin/ink/runs/actor/' + run.id)
  fireEvent.click(screen.getByText('后退'))
  await screen.findByText('运行详情')
  expect(latest().get('page')).toBe('2')
  fireEvent.click(screen.getByText('前进'))
  await screen.findByText('工具与数据库提交')
  fireEvent.click(screen.getByText('← 返回小墨运行管理'))
  fireEvent.click(await screen.findByText('清空'))
  await waitFor(() => expect(Object.fromEntries(latest())).toEqual({ tab: 'runs', page: '1', pageSize: '20' }))
})

it.each([
  [null, null, null],
  [at, null, null],
  [null, at, null],
  [at, at, null],
  [at, null, at],
])('keeps receipt %s, applied %s and failure %s independent of the database commit', async (receivedAt, appliedAt, applyFailedAt) => {
  read.mockResolvedValueOnce({ ...run, receivedAt, appliedAt, applyFailedAt, error: null, steps: [run.steps[2]] })
  mount('/admin/ink-runs?owner=actor&runId=' + run.id)
  const detail = within(await screen.findByRole('article'))
  const value = (label: string) => detail.getByText(label).nextElementSibling?.textContent
  expect(value('数据库提交')).toBe('成功')
  expect(detail.getByText(/至少一个客户端已应用/).textContent).toContain('缺少回执时结果未知')
  expect(value('错误原因')).toBe('未知')
  for (const [label, instant] of [['客户端收件', receivedAt], ['身份应用成功', appliedAt], ['身份应用失败', applyFailedAt]] as const) {
    expect(value(label)).toBe(instant ? '2026-12-29 00:20:00' : '未知')
  }
})

it('shows an explicit decision application failure independently of a missing delivery receipt', async () => {
  const decision = { runId: '86d9921f-6eb3-43f3-9871-8d5dc4e101b0', originId: run.id,
    index: 0, state: 'confirmed', commit: 'ok', receivedAt: null, appliedAt: null, applyFailedAt: at }
  read.mockResolvedValueOnce({ ...run, decisions: [decision] })
  mount('/admin/ink-runs?owner=actor&runId=' + run.id)
  const detail = within(await screen.findByRole('article'))
  expect(detail.getByText('决策回执收件').nextElementSibling?.textContent).toBe('未知')
  expect(detail.getByText('决策后身份应用成功').nextElementSibling?.textContent).toBe('未知')
  expect(detail.getByText('决策后身份应用失败').nextElementSibling?.textContent).toBe('2026-12-29 00:20:00')
})

it('hides previously authorized cost data on 403 and supports a clean retry', async () => {
  mount('/admin/ink-runs?tab=costs')
  await screen.findByText('0.00123 元')
  read.mockRejectedValueOnce(new ApiClientError('PRIVATE', 403))
  fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  expect((await screen.findByRole('alert')).textContent).toContain('无权')
  expect(document.body.textContent).not.toContain('PRIVATE')
  expect(screen.queryByText('0.00123 元')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await screen.findByText('0.00123 元')
})

it('distinguishes settled subtotals from the unknown final price and clears both on permission loss', async () => {
  read.mockResolvedValueOnce({ ...list('costs'), items: [{ ...run, settlement: 'disputed',
    cost: { coverage: 'partial', receipts: 1, costCny: null, platformCny: null,
      subtotal: { costCny: 0.00237, platformCny: 0 } } }] })
  mount('/admin/ink-runs?tab=costs')
  await screen.findByText('0.00237 元')
  expect(screen.getByText('本次总成本').nextElementSibling?.textContent).toBe('未知')
  expect(screen.getByText('模型成本已结算小计').nextElementSibling?.textContent).toBe('0.00237 元')
  expect(screen.getByText('结算异常')).toBeTruthy()
  read.mockRejectedValueOnce(new ApiClientError('PRIVATE', 403))
  fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  await screen.findByRole('alert')
  expect(document.body.textContent).not.toContain('0.00237')
})

it('shows the actual reply source and linked receipt without replacing the historical step or duplicating it', async () => {
  const runId = '86d9921f-6eb3-43f3-9871-8d5dc4e101b0'
  const decision = { runId, originId: run.id, index: 0, state: 'confirmed', commit: 'ok', receivedAt: at, appliedAt: at }
  read.mockResolvedValueOnce({ ...list('tools', 2), items: [{ ...run, steps: [{ ...run.steps[2], state: 'pending' }],
    decisions: [decision] }] })
  read.mockResolvedValueOnce({ ...run, id: runId, kind: 'actionConfirm', steps: [], decisions: [decision], replySource: 'system' })
  read.mockResolvedValueOnce({ ...run, replySource: 'tool_receipt', decisions: [decision], steps: [{ ...run.steps[2], state: 'pending' }] })
  mount('/admin/ink-runs?tab=tools&userId=actor&page=2')
  await screen.findByText('等待中')
  const link = screen.getByText('查看决策记录')
  expect(link.getAttribute('href')).toContain('page=2')
  expect(screen.getByText('决策后身份应用成功').nextElementSibling?.textContent).toBe('2026-12-29 00:20:00')
  expect(screen.getByText('决策后身份应用失败').nextElementSibling?.textContent).toBe('未知')
  expect(screen.getByText(/至少一个客户端已应用/).textContent).toContain('不能证明所有界面已同步或用户已读')
  fireEvent.click(link)
  await screen.findByText('系统状态提示')
  expect(screen.queryByText(/assistant_profile_update/)).toBeNull()
  fireEvent.click(screen.getByText('查看原始工具选择'))
  await screen.findByText('工具回执')
  expect(screen.getAllByText(/assistant_profile_update/)).toHaveLength(1)
  expect(read.mock.calls.slice(-2).map(([path]) => path)).toEqual([
    '/api/admin/ink/runs/actor/' + runId, '/api/admin/ink/runs/actor/' + run.id,
  ])
})

it('discards a late page after switching user and distinguishes empty data', async () => {
  let resolve!: (data: unknown) => void
  read.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  read.mockResolvedValueOnce({ ...list(), items: [], pagination: { page: 1, pageSize: 20, total: 0 } })
  mount('/admin/ink-runs?userId=actor')
  await waitFor(() => expect(read).toHaveBeenCalledOnce())
  fireEvent.click(screen.getByText('切换用户'))
  await screen.findByText('暂无数据')
  expect(read.mock.calls[0][1].signal.aborted).toBe(true)
  await act(async () => resolve(list()))
  expect(screen.queryByRole('article')).toBeNull()
})

it('does not widen invalid links into unfiltered reads', () => {
  mount('/admin/ink-runs?tab=costs&since=2026-02-30&until=2026-03-01')
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
})

it.each([
  ['ink', '小墨 · Moki'],
  ['qivi', '小启 · Qivi'],
  ['fish', '大肥鱼·鱼酱'],
  ['whale', '大肥鱼·鱼仔'],
  ['dragonGirl', '防御龙·龙酱'],
  ['dragonBoy', '防御龙·龙仔'],
  ['catGirl', '哈吉米·米酱'],
  ['catBoy', '哈吉米·米仔'],
] as const)('reads the audited summary only on demand and opens all retained user runs without a date override (%s)', async (look, label) => {
  read.mockResolvedValueOnce({ user: { ...user, role: 'user', createdAt: at, lastActiveAt: null, followerCount: 0 },
    stats: { novels: 0, posts: 0, comments: 0, favorites: 0, totalTokens: 0, webSearchCalls: 0, imageCalls: 0 } })
  read.mockResolvedValueOnce({ ...quota, adopted: true, profile: { name: 'Nova', look }, snapshotAt: at,
    adoptedAt: at, memoryEnabled: true, coverage: { retainedRuns: 3, tracedRuns: 2, oldestAt: at, reset: true },
    chatCount: 1, errorCount: null, toolCount: null, taskCount: null, memoryCount: 3 })
  mount('/admin/users/actor')
  fireEvent.click(await screen.findByRole('link', { name: '小墨' }))
  await screen.findByText('Nova')
  expect(read.mock.calls.map(([path]) => path)).toEqual(['/api/admin/users/actor', '/api/admin/ink/users/actor'])
  expect(screen.getByText(label)).toBeTruthy()
  expect(screen.getByText('一次性体验，无每日重置')).toBeTruthy()
  expect(screen.getByText(/部分历史记录缺少追踪数据/)).toBeTruthy()
  fireEvent.click(screen.getByText('查看全部可见运行记录'))
  await screen.findByRole('article')
  expect(Object.fromEntries(latest())).toEqual({ userId: 'actor', tab: 'runs', page: '1', pageSize: '20' })
})

it('joins a reversed quota page by ID, then uses server filtering without cross-pool bulk selection', async () => {
  const pagination = { page: 1, pageSize: 20, total: 2 }
  const quotas = { items: [{ ...quota, user: other, inkRemainingPercent: 76, state: 'normal' }, quota], snapshotAt: at, pagination }
  read.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/admin/credits?')) return { pagination, summary: { publicBetaEnabled: true },
      users: [user, other].map(owner => ({ user: owner, planLabel: 'Free', dailyUsed: 4, dailyAllowance: 100,
        bonusBalance: 5, totalRemaining: 101, usedPercent: 4 })) }
    if (path.startsWith('/api/admin/ink/quotas?')) return parse(path).has('state') ? { ...quotas, items: [quota] } : quotas
    throw new Error('Unexpected read')
  })
  mount('/admin/credits?plan=free&activeWithinDays=5')
  await screen.findByRole('link', { name: '小墨剩余额度 76%' })
  const rows = screen.getAllByRole('article')
  for (const [index, value] of [0, 76].entries()) {
    const row = within(rows[index])
    const link = row.getByRole('link', { name: '小墨剩余额度 ' + value + '%' })
    expect(link.getAttribute('href')).toBe('/admin/ink-runs?view=adopters&userId=' + [user.id, other.id][index])
    expect(link.textContent).toBe(value + '%')
    expect(row.getByRole('progressbar', { name: '小墨剩余额度' }).getAttribute('value')).toBe(String(value))
    expect(row.getByRole('progressbar', { name: '使用率' }).getAttribute('value')).toBe('4')
  }
  expect(latest().get('userIds')).toBe('actor,other')
  fireEvent.click(screen.getByRole('button', { name: /^筛选/ }))
  fireEvent.change(screen.getByLabelText('小墨状态'), { target: { value: 'trialEnded' } })
  await screen.findByText('管理账户额度')
  expect(Object.fromEntries(latest())).toEqual({ page: '1', pageSize: '20', plan: 'free', state: 'trialEnded', activeWithinDays: '5' })
  expect(screen.queryByRole('button', { name: '批量管理' })).toBeNull()
  fireEvent.click(screen.getByText('清除小墨状态'))
  await screen.findByRole('button', { name: '批量管理' })
})

it('distinguishes unknown, unadopted and above-plan Ink balances on the credits list', async () => {
  const pagination = { page: 1, pageSize: 20, total: 3 }
  const items = [{ ...quota, user, state: 'unadopted', inkRemainingPercent: null },
    { ...quota, user: other, state: 'unknown', inkRemainingPercent: null },
    { ...quota, user: { id: 'gift', nickname: '合成丙' }, state: 'normal', inkRemainingPercent: 130 }]
  read.mockImplementation(async (path: string) => path.startsWith('/api/admin/credits?')
    ? { pagination, summary: { publicBetaEnabled: true }, users: items.map(item => ({
      user: item.user, planLabel: 'Free', dailyUsed: 0, dailyAllowance: 100, bonusBalance: 0, totalRemaining: 100, usedPercent: 0,
    })) } : path.startsWith('/api/admin/ink/quotas?') ? { pagination, items, snapshotAt: at } : [])
  mount('/admin/credits')
  await screen.findByRole('link', { name: '小墨剩余额度 未领养' })
  expect(screen.getByRole('link', { name: '小墨剩余额度 未知' })).toBeTruthy()
  const bar = screen.getByRole('progressbar', { name: '小墨剩余额度' })
  expect(bar.getAttribute('value')).toBe('100')
  expect(bar.getAttribute('aria-valuetext')).toBe('130%')
})

const directoryUrl = '/admin/ink-runs'
const api = '/api/admin/ink/'
const allowance = { cap: 1000, remaining: 380, bonus: 200, bonusPercent: 30, pending: false,
  bonusExpiresAt: at, version: 'a'.repeat(64) }
const adopter = { ...quota, state: 'normal', plan: 'plus', planLabel: 'Plus', adopted: true, allowance,
  identifier: 'a***@example.invalid', lastChatAt: at, profile: { name: '墨团', look: 'ink' } }
function directory(page = 1) {
  return { items: [adopter], adoptedCount: 84, exhaustedCount: 12, canManage: true,
    pagination: { page, pageSize: 20, total: 84 } }
}
function fixtureDirectory(emptyFirstPage = false) {
  read.mockImplementation(async (path: string) => {
    if (path.startsWith(api + 'adopters?')) return directory(Number(parse(path).get('page') ?? 1))
    if (path.startsWith(api + 'users/actor/conversations')) {
      const params = parse(path)
      const item = { id: 'm1', role: 'user', text: '明天有雨吗', at, attachments: ['练习.txt'] }
      if (params.has('before')) return { items: [{ ...item, id: 'm0', text: '上一页内容' }], before: null }
      if (emptyFirstPage) return { items: [], before: 'older' }
      return { items: [item, { ...item, role: 'assistant', text: '写一场小雨吧', attachments: [] }], before: 'older' }
    }
    throw Error('Unexpected path')
  })
}

it('首屏只读取领养用户，服务端筛选排序并保留返回页码，原技术标签仍可用', async () => {
  fixtureDirectory()
  mount(directoryUrl)
  await screen.findByText('墨团')
  expect(read).toHaveBeenCalledOnce()
  expect(Object.fromEntries(latest())).toEqual({ filter: 'all', sort: 'recent', page: '1', pageSize: '20' })
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('38')
  expect(screen.getByText('84')).toBeTruthy()
  expect(screen.getByText('12')).toBeTruthy()
  expect(screen.getByText(adopter.identifier)).toBeTruthy()
  expect(screen.queryByText('运行记录')).toBeNull()
  fireEvent.change(screen.getByLabelText('搜索领养用户'), { target: { value: '  墨团  ' } })
  fireEvent.click(screen.getByRole('button', { name: '搜索' }))
  fireEvent.change(screen.getByLabelText('排序'), { target: { value: 'balance' } })
  fireEvent.click(screen.getByRole('button', { name: '快用完' }))
  fireEvent.click(await screen.findByRole('button', { name: '下一页' }))
  const open = await screen.findByRole('link', { name: '看对话' })
  const expected = { filter: 'low', sort: 'balance', search: '墨团', page: '2', pageSize: '20' }
  expect(Object.fromEntries(latest())).toEqual(expected)
  fireEvent.click(open)
  await screen.findByText('写一场小雨吧')
  fireEvent.click(screen.getByText('返回用户列表'))
  await screen.findByText('墨团')
  expect(Object.fromEntries(latest())).toEqual(expected)
  fireEvent.click(screen.getByRole('button', { name: '运行与统计' }))
  expect(screen.getByRole('link', { name: '运行记录' })).toBeTruthy()
  expect(latest().get('tab')).toBe('runs')
})

it('聊天按双方展示，定位日期时更早记录沿用该日期，回到最新时清空游标', async () => {
  fixtureDirectory()
  mount(directoryUrl + '?chat=actor')
  await screen.findByText('写一场小雨吧')
  expect(screen.getByText('练习.txt')).toBeTruthy()
  expect(screen.getByText('明天有雨吗').closest('[data-side]')?.getAttribute('data-side')).toBe('user')
  expect(screen.getByText('写一场小雨吧').closest('[data-side]')?.getAttribute('data-side')).toBe('assistant')
  fireEvent.change(screen.getByLabelText('日期（北京）'), { target: { value: '2026-12-29' } })
  fireEvent.click(await screen.findByText('查看更早的记录'))
  await screen.findByText('上一页内容')
  expect(Object.fromEntries(latest())).toEqual({ date: '2026-12-29', before: 'older' })
  expect(screen.getByRole('region').textContent).toMatch(/上一页内容.*明天有雨吗.*写一场小雨吧/u)
  fireEvent.click(screen.getByText('回到最新'))
  await screen.findByText('写一场小雨吧')
  expect(screen.queryByText('上一页内容')).toBeNull()
  expect(Object.fromEntries(latest())).toEqual({})
})

it('对话索引不提前读取消息正文，不混入调额操作', async () => {
  fixtureDirectory()
  mount(directoryUrl + '?view=chats')
  await screen.findByText('墨团')
  expect(screen.queryByText('重置额度')).toBeNull()
  expect(screen.queryByText('增加额度')).toBeNull()
  expect(read).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('link', { name: '看对话' }))
  await screen.findByText('写一场小雨吧')
  expect(read.mock.calls.filter(([path]) => path.endsWith('/conversations'))).toHaveLength(1)
})

it('完整请求明确成功后展示真实回执，刷新余额且只调一次', async () => {
  fixtureDirectory()
  mount(directoryUrl)
  fireEvent.click(await screen.findByText('重置额度'))
  fireEvent.change(screen.getByLabelText('调整理由'), { target: { value: '核对重置' } })
  fireEvent.click(screen.getByText('核对调整'))
  const response = Promise.withResolvers<void>()
  read.mockImplementationOnce(async (_path, init) => {
    const body = JSON.parse(init.body)
    await response.promise
    return { ...body, userId: user.id, before: allowance, after: { ...allowance, remaining: 1200 } }
  })
  const submit = screen.getByText('确认重置额度')
  fireEvent.click(submit)
  fireEvent.click(submit)
  expect(screen.getByLabelText('关闭').hasAttribute('disabled')).toBe(true)
  await act(async () => response.resolve())
  await screen.findByText('已完成 · 38% → 120%')
  expect(read.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
  expect(read.mock.calls.at(-1)?.[0]).toContain('/adopters?')
})

it('非超管无法通过对话链接访问正文，普通列表不显示调整和聊天操作', async () => {
  admin.isSuperAdmin = false
  fixtureDirectory()
  mount(directoryUrl + '?chat=actor')
  expect(screen.getByRole('alert').textContent).toContain('无权')
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('返回用户列表'))
  await screen.findByText('墨团')
  expect(screen.queryByText('增加额度')).toBeNull()
  expect(screen.queryByText('看对话')).toBeNull()
  expect(read).toHaveBeenCalledOnce()
})

it('最近一页被权限过滤后仍能查看更早的可见记录', async () => {
  fixtureDirectory(true)
  mount(directoryUrl + '?chat=actor')
  fireEvent.click(await screen.findByText('查看更早的记录'))
  await screen.findByText('上一页内容', { exact: false })
  expect(screen.queryByText('暂无对话记录')).toBeNull()
  expect(screen.queryByText('查看更早的记录')).toBeNull()
})

it('加载历史被拒立即隐藏对话内容，不渲染原始错误', async () => {
  fixtureDirectory()
  mount(directoryUrl + '?chat=actor')
  const button = await screen.findByText('查看更早的记录')
  read.mockRejectedValueOnce(new ApiClientError('PRIVATE', 403))
  fireEvent.click(button)
  expect((await screen.findByRole('alert')).textContent).toContain('无权')
  expect(screen.queryByText('写一场小雨吧')).toBeNull()
  expect(document.body.textContent).not.toContain('PRIVATE')
})

it('本期赠送上限和理由校验，结果未知时重新打开仅按原请求查账', async () => {
  fixtureDirectory()
  mount(directoryUrl)
  fireEvent.click(await screen.findByText('增加额度'))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.change(dialog.getByLabelText('调整理由'), { target: { value: ' 测试补发 ' } })
  fireEvent.change(dialog.getByRole('spinbutton'), { target: { value: '71' } })
  expect(dialog.getByRole('button', { name: '核对调整' }).hasAttribute('disabled')).toBe(true)
  fireEvent.change(dialog.getByRole('spinbutton'), { target: { value: '20' } })
  expect(dialog.getByText('58%')).toBeTruthy()
  fireEvent.click(dialog.getByText('核对调整'))
  read.mockRejectedValueOnce(Error('lost'))
  fireEvent.click(dialog.getByText('确认增加额度'))
  await screen.findByText('查询回执')
  const post = read.mock.calls.at(-1)!
  const payload = JSON.parse(post[1].body)
  expect(payload).toEqual({ mode: 'add', requestKey: expect.any(String), reason: '测试补发', percent: 20, expectedVersion: allowance.version })
  expect(post[0]).toBe(api + 'users/actor/adjustments')
  fireEvent.click(dialog.getByText('查询回执'))
  await waitFor(() => expect(latest().get('requestKey')).toBe(payload.requestKey))
  fireEvent.click(dialog.getByLabelText('关闭'))
  fireEvent.click(screen.getByText('增加额度'))
  read.mockResolvedValueOnce({ items: [{ ...payload, userId: user.id, before: allowance, after: { ...allowance, remaining: 580 } }] })
  fireEvent.click(screen.getByText('查询回执'))
  await screen.findByText('已完成 · 38% → 58%')
  expect(read.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
  expect(sessionStorage.length).toBe(0)
})

it('重置保留赠送额度，版本冲突不重放，刷新后待结算只能查看记录', async () => {
  fixtureDirectory()
  mount(directoryUrl)
  fireEvent.click(await screen.findByText('重置额度'))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('120%')).toBeTruthy()
  fireEvent.change(dialog.getByLabelText('调整理由'), { target: { value: '核对后重置' } })
  fireEvent.click(dialog.getByText('核对调整'))
  read.mockRejectedValueOnce(new ApiClientError('PRIVATE', 409))
  fireEvent.click(dialog.getByText('确认重置额度'))
  await screen.findByText('刷新额度')
  const input = JSON.parse(read.mock.calls.at(-1)![1].body)
  expect(input.mode).toBe('reset')
  expect(input).not.toHaveProperty('percent')
  read.mockResolvedValueOnce({ ...directory(), items: [{ ...adopter, allowance: { ...allowance, pending: true } }] })
  fireEvent.click(dialog.getByText('刷新额度'))
  expect((await screen.findByText('重置额度')).hasAttribute('disabled')).toBe(true)
  expect(screen.getByText('增加额度').hasAttribute('disabled')).toBe(true)
  read.mockResolvedValueOnce({ items: [{ ...input, userId: 'actor', at, before: allowance, after: { ...allowance, remaining: 1200 } }] })
  fireEvent.click(screen.getByLabelText('额度记录'))
  await screen.findByText('核对后重置')
  expect(read.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
})
