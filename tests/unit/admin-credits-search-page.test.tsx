// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
const mocks = vi.hoisted(() => ({ credits: vi.fn(), reset: vi.fn(), pause: vi.fn(), batch: vi.fn(), confirmBatch: vi.fn(), stepBatch: vi.fn(), captcha: vi.fn(), me: vi.fn(), changePlan: vi.fn() }))
vi.mock('../../src/features/admin/api', () => ({ getAdminCreditsManagement: mocks.credits, resetAdminUserCredits: mocks.reset,
  setAdminUserCreditsPaused: mocks.pause, previewAdminCreditBatch: mocks.batch, confirmAdminCreditBatch: mocks.confirmBatch,
  stepAdminCreditBatch: mocks.stepBatch, listPendingAdminCreditBatches: vi.fn().mockResolvedValue([]),
  resetAllAdminCredits: vi.fn(), setAdminCreditsPaused: vi.fn(), getAdminCaptcha: mocks.captcha, getAdminMe: mocks.me,
  adjustAdminUserPlan: mocks.changePlan }))
vi.mock('../../src/features/admin/components/AdminAnalytics', () => ({ default: () => null }))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
import AdminCreditsManagementPage from '../../src/features/admin/pages/AdminCreditsManagementPage'

const row = (id: string, nickname: string, suspended = false) => ({ user: { id, nickname, avatarUrl: null }, planLabel: '公测版',
  dailyAllowance: 450, dailyUsed: 10, dailyRemaining: 440, bonusBalance: 1, totalRemaining: 441, usedPercent: 2.2,
  resetsAt: '2026-11-01T00:00:00Z', suspended })
const first = row('first-page-user', '首页作者'), target = row('outside-user-id', '目标作者')
const summary = { publicBetaEnabled: true, publicBetaRevision: 1, globallyPaused: false, users: 35, dailyAllowance: 15750, dailyUsed: 350, bonusBalance: 35, exhaustedUsers: 0 }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.credits.mockImplementation(async (search?: string) => ({ summary, pagination:{page:1,pageSize:20,total:search==='missing'?0:search?1:2,hasMore:false},users: search === 'missing' ? [] : search ? [target] : [first, target] }))
  mocks.captcha.mockResolvedValue({ captchaId: 'synthetic-captcha', imageBase64: 'data:image/png;base64,AA==', expiresInSeconds: 120 })
  mocks.reset.mockResolvedValue({ stoppedRuns: 0 }); mocks.pause.mockResolvedValue({ users: 1, stoppedRuns: 0 }); mocks.batch.mockResolvedValue({ id: 'batch-snapshot', targetCount: 1 })
  mocks.confirmBatch.mockResolvedValue({ id: 'batch-snapshot' })
  mocks.stepBatch.mockResolvedValue({ id: 'batch-snapshot', targetCount: 1, processed: 1, applied: 1, skipped: 0, done: true })
  mocks.me.mockResolvedValue({ id: 'preview-admin', isSuperAdmin: true })
})
afterEach(cleanup)
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter><AdminCreditsManagementPage /></MemoryRouter></QueryClientProvider>)
}
function search(value: string) {
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索用户' }), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: '搜索', exact: true }))
}

it('binds a plan change to the selected account and its reviewed cycle', async () => {
  const current = { plan: 'pro149', subscriptionEndsAt: '2027-01-05T10:00:00.000Z', revision: 4 }
  mocks.credits.mockResolvedValue({ summary: { ...summary, formalMembershipEnabled: true },
    pagination: { page: 1, pageSize: 20, total: 2 }, users: [first, { ...target, planLabel: 'Pro 149', planAdjustment: current }] })
  mocks.changePlan.mockResolvedValue({ plan: 'plus', revision: 5, subscriptionEndsAt: '2027-01-10T10:00:00.000Z', resetsAt: null })
  mount()
  fireEvent.click((await screen.findAllByRole('button', { name: '操作' }))[1])
  fireEvent.click(await screen.findByRole('button', { name: '调整套餐', exact: true }))
  const dialog = screen.getByRole('dialog', { name: '调整套餐', exact: true })
  expect(dialog.textContent).toContain('目标作者 · Pro 149')
  expect(within(dialog).getByRole('radio', { name: '保留当前周期' })).toHaveProperty('checked', true)
  fireEvent.change(within(dialog).getByRole('combobox', { name: '目标套餐' }), { target: { value: 'plus' } })
  fireEvent.click(within(dialog).getByRole('radio', { name: '重开时间周期' }))
  fireEvent.change(within(dialog).getByRole('textbox', { name: '调整原因' }), { target: { value: '线下核对完成' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '验证并确认' }))
  expect(mocks.changePlan).not.toHaveBeenCalled()
  await confirm('CHANGE_PLAN')
  await waitFor(() => expect(mocks.changePlan).toHaveBeenCalledExactlyOnceWith(target.user.id, expect.objectContaining({
    plan: 'plus', cycle: 'restart', current, reason: '线下核对完成', requestKey: expect.any(String), confirmation: 'CHANGE_PLAN',
  })))
})
async function confirm(word: string) {
  await screen.findByAltText('人机验证码')
  fireEvent.change(screen.getByPlaceholderText('输入图中字符'), { target: { value: 'abcd' } })
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  fireEvent.change(screen.getByPlaceholderText(word), { target: { value: word } })
  fireEvent.click(screen.getByRole('button', { name: '确认执行' }))
}
it.each(['outside-user-id', '目标作者', 'MAIL+tag@example.invalid'])('requests server search by ID/name/email and clear restores the list: %s', async keyword => {
  mount(); await screen.findByRole('link', { name: '首页作者' })
  fireEvent.click(await screen.findByRole('button',{name:'批量管理'}))
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 首页作者' }))
  expect(screen.getByText('已选 1 位')).toBeTruthy()
  search('  ' + keyword + '  ')
  await waitFor(() => expect(mocks.credits).toHaveBeenLastCalledWith(keyword, { page:1,pageSize:20 }))
  const match = await screen.findByRole('link', { name: '目标作者' })
  expect(match.getAttribute('href')).toBe('/admin/users/outside-user-id')
  expect(screen.queryByRole('link', { name: '首页作者' })).toBeNull()
  expect(screen.queryByText('已选 1 位')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'退出批量'}))
  fireEvent.click(screen.getByRole('button',{name:'全局政策'}))
  expect(screen.getByText('15,750')).toBeTruthy()
  fireEvent.click(screen.getByText(/返回额度与套餐/))
  fireEvent.click(screen.getByRole('button',{name:'筛选'}))
  fireEvent.click(screen.getByRole('button', { name: '清空' }))
  await screen.findByRole('link', { name: '首页作者' })
  expect(screen.getByRole('searchbox', { name: '搜索用户' }).getAttribute('value')).toBe('')
})
it('shows a no-result state while preserving global totals and clears back to all users', async () => {
  mount(); await screen.findByRole('link', { name: '首页作者' }); search('missing')
  expect(await screen.findByText('未找到匹配的用户')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'全局政策'}))
  expect(screen.getByText('15,750')).toBeTruthy()
  fireEvent.click(screen.getByText(/返回额度与套餐/))
  fireEvent.click(screen.getByRole('button',{name:'筛选'}))
  expect(screen.queryByRole('button', { name: '重置', exact: true })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '清空' }))
  await screen.findByRole('link', { name: '首页作者' })
})
it.each([{ label: '暂停', word: 'PAUSE_USER', suspended: false }, { label: '恢复', word: 'RESUME_USER', suspended: true }])('keeps the searched userId bound to $label through the existing confirmation flow', async ({ label, word, suspended }) => {
  mocks.credits.mockResolvedValue({ summary, pagination:{page:1,pageSize:20,total:1,hasMore:false},users: [row(target.user.id, target.user.nickname, suspended)] })
  mount(); await screen.findByRole('link', { name: '目标作者' }); search('outside-user-id')
  await waitFor(() => expect(mocks.credits).toHaveBeenLastCalledWith('outside-user-id', { page:1,pageSize:20 }))
  const link = await screen.findByRole('link', { name: '目标作者' })
  fireEvent.click(within(link.closest('article')!).getByRole('button', { name: '操作' }))
  fireEvent.click(within(link.closest('article')!).getByRole('button', { name: label, exact: true }))
  expect(mocks.pause).not.toHaveBeenCalled()
  await confirm(word)
  await waitFor(() => expect(mocks.pause).toHaveBeenCalledWith('outside-user-id', expect.objectContaining({
    captchaId: 'synthetic-captcha', captchaAnswer: 'abcd', confirmation: word, paused: label === '暂停',
  })))
})
it('selects only the visible search result for the existing batch pause operation', async () => {
  mount(); await screen.findByRole('link', { name: '首页作者' }); search('outside-user-id')
  await waitFor(() => expect(screen.queryByRole('link', { name: '首页作者' })).toBeNull())
  fireEvent.click(await screen.findByRole('button',{name:'批量管理'}))
  fireEvent.click(await screen.findByRole('checkbox', { name: '选择当前页用户' }))
  fireEvent.click(screen.getByRole('button', { name: '批量操作' }))
  fireEvent.click(screen.getByRole('button', { name: '批量暂停' }))
  fireEvent.click(screen.getByRole('button', { name: '预览并确认' }))
  await waitFor(() => expect(mocks.batch).toHaveBeenCalledWith({ kind: 'users', userIds: ['outside-user-id'] }, { kind: 'pause', paused: true }))
  expect(mocks.stepBatch).not.toHaveBeenCalled()
  await confirm('APPLY_CREDITS')
  await waitFor(() => expect(mocks.stepBatch).toHaveBeenCalledExactlyOnceWith('batch-snapshot'))
})

it.each([
  ['重置并保留周期', 'regular'],
  ['立即开启新周期', 'restart'],
] as const)('accepts an optional email reason and binds the formal %s confirmation to its intended user and mode', async (label, mode) => {
  mocks.credits.mockResolvedValue({
    summary: { ...summary, publicBetaEnabled: false, formalMembershipEnabled: true },
    pagination: { page: 1, pageSize: 20, total: 2, hasMore: false },
    users: [
      { ...first, planLabel: 'Free', membership: { plan: 'free' } },
      { ...target, planLabel: 'Plus', membership: { plan: 'plus' } },
    ],
  })
  mount()
  const free = await screen.findByRole('link', { name: '首页作者' })
  fireEvent.click(within(free.closest('article')!).getByRole('button', { name: '操作' }))
  expect(within(free.closest('article')!).getByRole('button', { name: '立即开启新周期' })).toBeTruthy()
  fireEvent.keyDown(document, {key:'Escape'})
  const plus = await screen.findByRole('link', { name: '目标作者' })
  fireEvent.click(within(plus.closest('article')!).getByRole('button', { name: '操作' }))
  fireEvent.click(within(plus.closest('article')!).getByRole('button', { name: label, exact: true }))
  const form = screen.getByRole('dialog')
  expect(within(form).getByRole('button', { name: '预览并确认' })).toHaveProperty('disabled', false)
  fireEvent.change(within(form).getByLabelText('原因'), { target: { value: '合成用户核对' } })
  fireEvent.click(within(form).getByRole('button', { name: '预览并确认' }))
  await waitFor(() => expect(mocks.batch).toHaveBeenCalledWith({ kind: 'users', userIds: ['outside-user-id'] },
    { kind: 'reset', mode, reason: '合成用户核对', notifyReason: true }))
  expect(mocks.stepBatch).not.toHaveBeenCalled()
  await confirm('APPLY_CREDITS')
  await waitFor(() => expect(mocks.stepBatch).toHaveBeenCalledExactlyOnceWith('batch-snapshot'))
})

it('keeps checked users across pages and supports all filtered with exclusions', async () => {
  const accounts = Array.from({ length: 41 }, (_, index) => row(`account-${index}`, `分页作者${index}`))
  mocks.credits.mockImplementation(async (_search: string | undefined, {page,pageSize}: {page:number;pageSize:number}) => ({summary,pagination:{page,pageSize,total:accounts.length,hasMore:page*pageSize<accounts.length},users:accounts.slice((page-1)*pageSize,page*pageSize)}))
  mount()
  await screen.findByRole('link', { name: '分页作者0', exact: true })
  expect(screen.getAllByRole('link', { name: /^分页作者/ })).toHaveLength(20)
  fireEvent.click(await screen.findByRole('button',{name:'批量管理'}))
  fireEvent.click(screen.getByRole('checkbox', { name: '选择当前页用户' }))
  expect(screen.getByText('已选 20 位')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '下一页' }))
  expect(await screen.findByRole('link', { name: '分页作者20', exact: true })).toBeTruthy()
  expect(mocks.credits).toHaveBeenLastCalledWith(undefined, {page:2,pageSize:20})
  expect(screen.queryByRole('link', { name: '分页作者0', exact: true })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '批量操作' }))
  expect(screen.getByRole('button', { name: '批量暂停' })).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByText('已选 20 位')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '下一页' }))
  await waitFor(() => expect(screen.getAllByRole('link', { name: /^分页作者/ })).toHaveLength(1))
  fireEvent.click(screen.getByRole('button', { name: '选择全部筛选结果（41 位）' }))
  expect(screen.getByText('已选 41 位（全部筛选结果）')).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 分页作者40' }))
  expect(screen.getByText('已选 40 位（全部筛选结果）')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '批量操作' }))
  fireEvent.click(screen.getByRole('button', { name: '批量发放额度重置卡' }))
  const dialog = screen.getByRole('dialog', { name: '发放额度重置卡' })
  fireEvent.change(within(dialog).getByLabelText('每人张数'), { target: { value: '3' } })
  fireEvent.change(within(dialog).getByLabelText('有效期'), { target: { value: 'custom' } })
  fireEvent.change(within(dialog).getByLabelText('几天后到期'), { target: { value: '12' } })
  fireEvent.change(within(dialog).getByLabelText('原因'), { target: { value: '测试赠送' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '预览并确认' }))
  await waitFor(() => expect(mocks.batch).toHaveBeenCalledWith({ kind: 'filtered', search: undefined, plan: undefined, excludedUserIds: ['account-40'] }, {
    kind: 'grant', quantity: 3, validity: 12, reason: '测试赠送', notifyReason: true,
  }))
  expect(mocks.confirmBatch).not.toHaveBeenCalled()
})

it('applies temporal filters to list queries and the exact all-filtered batch preview', async () => {
  mount()
  await screen.findByRole('link', { name: '首页作者' })
  fireEvent.change(screen.getByLabelText('最近活跃天数'), { target: { value: '19' } })
  fireEvent.change(screen.getByLabelText('注册开始日期（北京时间）'), { target: { value: '2026-11-01' } })
  fireEvent.change(screen.getByLabelText('注册结束日期（含当日）'), { target: { value: '2026-11-20' } })
  fireEvent.click(screen.getByRole('button', { name: '搜索', exact: true }))
  const time = { activeWithinDays: 19, registeredSince: '2026-11-01', registeredBefore: '2026-11-20' }
  await waitFor(() => expect(mocks.credits).toHaveBeenLastCalledWith(undefined, { page: 1, pageSize: 20, ...time }))
  fireEvent.click(await screen.findByRole('button',{name:'批量管理'}))
  fireEvent.click(await screen.findByRole('button', { name: '选择全部筛选结果（2 位）' }))
  fireEvent.click(screen.getByRole('button', { name: '批量操作' }))
  fireEvent.click(screen.getByRole('button', { name: '批量暂停' }))
  fireEvent.click(screen.getByRole('button', { name: '预览并确认' }))
  await waitFor(() => expect(mocks.batch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'filtered', ...time }), { kind: 'pause', paused: true }))
})
