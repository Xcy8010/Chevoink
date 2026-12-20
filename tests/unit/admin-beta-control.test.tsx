// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
const mocks = vi.hoisted(() => ({ credits: vi.fn(), captcha: vi.fn(), pause: vi.fn(), reset: vi.fn() }))
vi.mock('../../src/features/admin/api', () => ({ listPendingAdminCreditBatches: vi.fn().mockResolvedValue([]), getAdminCreditsManagement: mocks.credits, getAdminCaptcha: mocks.captcha, getAdminMe: vi.fn().mockResolvedValue({ isSuperAdmin: true }),
  resetAdminUserCredits: mocks.reset, resetAllAdminCredits: mocks.reset, resetSelectedAdminCredits: mocks.reset,
  setAdminCreditsPaused: mocks.pause, setAdminUserCreditsPaused: mocks.pause, setSelectedAdminCreditsPaused: mocks.pause }))
vi.mock('../../src/features/admin/components/AdminAnalytics', () => ({ default: () => null }))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
import AdminCreditsManagementPage from '../../src/features/admin/pages/AdminCreditsManagementPage'
beforeEach(() => { vi.clearAllMocks(); mocks.credits.mockResolvedValue({ pagination: { page:1,pageSize:20,total:0,hasMore:false }, summary: { publicBetaEnabled: true, publicBetaRevision: 4, globallyPaused: false, users: 0, dailyAllowance: 0, dailyUsed: 0, bonusBalance: 0, exhaustedUsers: 0 }, users: [] }); mocks.captcha.mockResolvedValue({ captchaId: 'fixture-captcha', imageBase64: 'data:image/png;base64,AA==', expiresInSeconds: 120 }) })
afterEach(cleanup)
it('labels a stopped aggregate allowance as base quota rather than current availability', async () => {
  mocks.credits.mockResolvedValue({ pagination: { page:1,pageSize:20,total:0,hasMore:false }, summary: { publicBetaEnabled: false, publicBetaRevision: 5, globallyPaused: false, users: 1, dailyAllowance: 450, dailyUsed: 450, bonusBalance: 0, exhaustedUsers: 1 }, users: [] })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}><MemoryRouter><AdminCreditsManagementPage /></MemoryRouter></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: '全局政策' }))
  expect(await screen.findByText('基础总额度')).toBeTruthy()
  expect(screen.queryByText('可用额度')).toBeNull()
})
it('retires public beta controls even when an older policy response still reports beta active', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/?tab=policy']}><AdminCreditsManagementPage /></MemoryRouter></QueryClientProvider>)
  await screen.findByRole('heading', { name: '全局状态' })
  expect(screen.queryByRole('heading', { name: /公测已/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /停止公测|恢复公测/ })).toBeNull()
})

it('requires the independent global pause challenge and never resets accounts', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><AdminCreditsManagementPage /></MemoryRouter></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: '全局政策' }))
  fireEvent.click(await screen.findByRole('button', { name: '暂停全部' }))
  await screen.findByAltText('人机验证码')
  expect(mocks.pause).not.toHaveBeenCalled()
  fireEvent.change(screen.getByPlaceholderText('输入图中字符'), { target: { value: 'abcd' } })
  fireEvent.click(screen.getByRole('button', { name: '下一步' }))
  const confirm = screen.getByRole('button', { name: '确认执行' })
  expect(confirm.hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByPlaceholderText('PAUSE_ALL'), { target: { value: 'RESET_ALL' } })
  expect(confirm.hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByPlaceholderText('PAUSE_ALL'), { target: { value: 'PAUSE_ALL' } })
  fireEvent.click(confirm)
  await waitFor(() => expect(mocks.pause).toHaveBeenCalledWith({ paused: true, captchaId: 'fixture-captcha', captchaAnswer: 'abcd', confirmation: 'PAUSE_ALL' }))
  expect(mocks.reset).not.toHaveBeenCalled()
})

it('names the global danger dialog, contains keyboard focus and returns focus on Escape without mutating', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={client}><MemoryRouter><AdminCreditsManagementPage /></MemoryRouter></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: '全局政策' }))
  const stop = await screen.findByRole('button', { name: '暂停全部' })
  stop.focus(); fireEvent.click(stop)
  const dialog = await screen.findByRole('dialog', { name: /暂停全部模型调用/ })
  expect(dialog.contains(document.activeElement)).toBe(true)
  expect(screen.getByRole('textbox', { name: '人机验证码' })).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(stop)
  expect(mocks.pause).not.toHaveBeenCalled(); expect(mocks.reset).not.toHaveBeenCalled()
})
