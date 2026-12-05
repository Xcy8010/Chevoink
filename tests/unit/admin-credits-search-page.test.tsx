// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
const mocks = vi.hoisted(() => ({ credits: vi.fn(), reset: vi.fn(), pause: vi.fn(), batch: vi.fn(), captcha: vi.fn(), me: vi.fn(), changePlan: vi.fn() }))
vi.mock('../../src/features/admin/api', () => ({ getAdminCreditsManagement: mocks.credits, resetAdminUserCredits: mocks.reset,
  setAdminUserCreditsPaused: mocks.pause, resetSelectedAdminCredits: mocks.batch, setSelectedAdminCreditsPaused: mocks.batch,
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
  mocks.reset.mockResolvedValue({ stoppedRuns: 0 }); mocks.pause.mockResolvedValue({ users: 1, stoppedRuns: 0 }); mocks.batch.mockResolvedValue({ users: 1, stoppedRuns: 0 })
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
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 首页作者' }))
  expect(screen.getByText('已选 1 位（当前页）')).toBeTruthy()
  search('  ' + keyword + '  ')
  await waitFor(() => expect(mocks.credits).toHaveBeenLastCalledWith(keyword, { page:1,pageSize:20 }))
  const match = await screen.findByRole('link', { name: '目标作者' })
  expect(match.getAttribute('href')).toBe('/admin/users/outside-user-id')
  expect(screen.queryByRole('link', { name: '首页作者' })).toBeNull()
  expect(screen.queryByText('已选 1 位（当前页）')).toBeNull()
  expect(screen.getByText('15,750')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '清空' }))
  await screen.findByRole('link', { name: '首页作者' })
  expect(screen.getByRole('searchbox', { name: '搜索用户' }).getAttribute('value')).toBe('')
})
it('shows a no-result state while preserving global totals and clears back to all users', async () => {
  mount(); await screen.findByRole('link', { name: '首页作者' }); search('missing')
  expect(await screen.findByText('未找到匹配的用户')).toBeTruthy()
  expect(screen.getByText('15,750')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '重置', exact: true })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '清空' }))
  await screen.findByRole('link', { name: '首页作者' })
})
it.each([{ label: '重置', word: 'RESET_USER', suspended: false }, { label: '暂停', word: 'PAUSE_USER', suspended: false }, { label: '恢复', word: 'RESUME_USER', suspended: true }])('keeps the searched userId bound to $label through the existing confirmation flow', async ({ label, word, suspended }) => {
  mocks.credits.mockResolvedValue({ summary, pagination:{page:1,pageSize:20,total:1,hasMore:false},users: [row(target.user.id, target.user.nickname, suspended)] })
  mount(); await screen.findByRole('link', { name: '目标作者' }); search('outside-user-id')
  await waitFor(() => expect(mocks.credits).toHaveBeenLastCalledWith('outside-user-id', { page:1,pageSize:20 }))
  const link = await screen.findByRole('link', { name: '目标作者' })
  fireEvent.click(within(link.closest('tr')!).getByRole('button', { name: label, exact: true }))
  expect(mocks.reset).not.toHaveBeenCalled(); expect(mocks.pause).not.toHaveBeenCalled()
  await confirm(word)
  await waitFor(() => expect(label === '重置' ? mocks.reset : mocks.pause).toHaveBeenCalledWith('outside-user-id', expect.objectContaining({
    captchaId: 'synthetic-captcha', captchaAnswer: 'abcd', confirmation: word, ...(label === '重置' ? { requestKey: expect.any(String) } : { paused: label === '暂停' }),
  })))
})
it('selects only the visible search result for the existing batch pause operation', async () => {
  mount(); await screen.findByRole('link', { name: '首页作者' }); search('outside-user-id')
  await waitFor(() => expect(screen.queryByRole('link', { name: '首页作者' })).toBeNull())
  fireEvent.click(await screen.findByRole('checkbox', { name: '选择当前页用户' }))
  fireEvent.click(screen.getByRole('button', { name: '批量暂停' }))
  await confirm('PAUSE_SELECTED')
  await waitFor(() => expect(mocks.batch).toHaveBeenCalledWith({ userIds: ['outside-user-id'], paused: true,
    captchaId: 'synthetic-captcha', captchaAnswer: 'abcd', confirmation: 'PAUSE_SELECTED' }))
})

it.each([
  ['常规重置', 'RESET_USER', 'regular'],
  ['Limited reset', 'LIMITED_RESET_USER', 'limited'],
] as const)('binds the formal %s confirmation to its intended user and mode', async (label, word, mode) => {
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
  expect(within(free.closest('tr')!).queryByRole('button', { name: 'Limited reset' })).toBeNull()
  const plus = await screen.findByRole('link', { name: '目标作者' })
  fireEvent.click(within(plus.closest('tr')!).getByRole('button', { name: label, exact: true }))
  expect(mocks.reset).not.toHaveBeenCalled()
  await confirm(word)
  await waitFor(() => expect(mocks.reset).toHaveBeenCalledWith('outside-user-id', expect.objectContaining({ confirmation: word, mode })))
})

it('bounds account rendering to the current page and clears selection when changing pages', async () => {
  const accounts = Array.from({ length: 41 }, (_, index) => row(`account-${index}`, `分页作者${index}`))
  mocks.credits.mockImplementation(async (_search: string | undefined, {page,pageSize}: {page:number;pageSize:number}) => ({summary,pagination:{page,pageSize,total:accounts.length,hasMore:page*pageSize<accounts.length},users:accounts.slice((page-1)*pageSize,page*pageSize)}))
  mount()
  await screen.findByRole('link', { name: '分页作者0', exact: true })
  expect(screen.getAllByRole('link', { name: /^分页作者/ })).toHaveLength(20)
  fireEvent.click(screen.getByRole('checkbox', { name: '选择当前页用户' }))
  expect(screen.getByText('已选 20 位（当前页）')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '下一页' }))
  expect(await screen.findByRole('link', { name: '分页作者20', exact: true })).toBeTruthy()
  expect(mocks.credits).toHaveBeenLastCalledWith(undefined, {page:2,pageSize:20})
  expect(screen.queryByRole('link', { name: '分页作者0', exact: true })).toBeNull()
  expect(screen.queryByRole('button', { name: '批量暂停' })).toBeNull()
  expect(screen.getByText(/全选只选择当前页/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '下一页' }))
  await waitFor(() => expect(screen.getAllByRole('link', { name: /^分页作者/ })).toHaveLength(1))
})
