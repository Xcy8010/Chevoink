// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import AccountLayout from '../../src/features/account/AccountLayout'
import * as api from '../../src/app/api-client'
import AccountProfilePage from '../../src/features/account/AccountProfilePage'
import AccountPlanPage from '../../src/features/account/AccountPlanPage'

const mocks = vi.hoisted(() => ({
  user: null as { id: string; nickname: string; email?: string } | null,
  policy: vi.fn(async () => ({ planLabel: '测试方案', publicBetaEnabled: true })),
  referral: vi.fn(async () => ({ inviteUrl: '/invite/local' })),
}))
vi.mock('../../src/features/account/WebMasthead', () => ({ default: () => <header>网页导航</header> }))
vi.mock('../../src/features/site-content/public-api', () => ({
  usePublicSiteContent: () => ({ data: { settings: { contact: { url: 'https://support.example.test/contact' } } } }),
}))
vi.mock('../../src/features/account/credits-api', () => ({ fetchPublicCreditPolicy: mocks.policy, fetchReferral: mocks.referral }))
vi.mock('../../src/features/account/InviteCreditsDialog', () => ({ default: ({open}: {open: boolean}) => open && <div role="dialog">合成邀请</div> }))
vi.mock('../../src/features/feedback/components/FeedbackDialog', () => ({ default: () => null }))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../../src/store/useShellStore', () => ({
  useShellStore: (selector: (state: unknown) => unknown) => selector({ sessionUser: mocks.user }),
}))

function mount(page: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={client}><MemoryRouter>{page}</MemoryRouter></QueryClientProvider>)
}

afterEach(() => {
  cleanup()
  mocks.user = null
  mocks.referral.mockClear()
  vi.restoreAllMocks()
})

it('presents the public policy and login action to a guest without fetching a private referral', async () => {
  mount(<AccountPlanPage/>)
  expect(await screen.findByRole('heading', { name: '测试方案' })).toBeTruthy()
  expect(screen.getByRole('link', { name: /登录后开始创作/ }).getAttribute('href')).toBe('/login?redirect=%2Fstudio')
  expect(screen.queryByText('你当前的订阅计划')).toBeNull()
  expect(screen.getByRole('link', { name:'登录后反馈' }).getAttribute('href')).toBe('/login?redirect=%2Faccount%2Fprofile')
  const footer = within(screen.getByRole('contentinfo'))
  const policies = within(footer.getByRole('navigation', { name: '条款与政策' }))
  expect(policies.getAllByRole('link').map(link => link.getAttribute('href')))
    .toEqual(['/legal?kind=terms', '/legal?kind=privacy', '/report', '/appeal'])
  expect(footer.getByRole('link', { name: '更新日志' }).getAttribute('href')).toBe('/account/docs?doc=changelog')
  expect(footer.getByRole('link', { name: '商业合作' }).getAttribute('href')).toBe('https://support.example.test/contact')
  expect(mocks.referral).not.toHaveBeenCalled()
})

it('keeps plan details unavailable until a failed public policy request succeeds', async () => {
  mocks.policy.mockRejectedValueOnce(new Error('offline'))
  mount(<AccountPlanPage/>)
  const retry = await screen.findByRole('button', { name: '重新加载' })
  expect(screen.queryByRole('heading', { name: '包含权益' })).toBeNull()
  fireEvent.click(retry)
  expect(await screen.findByRole('heading', { name: '包含权益' })).toBeTruthy()
  expect(mocks.referral).not.toHaveBeenCalled()
})

it('exposes all four account pages and opens the existing invite flow', () => {
  mocks.user = { id: 'fixture', nickname: '测试作者' }
  mount(<AccountLayout active="profile">合成正文</AccountLayout>)
  const nav = within(screen.getByRole('navigation', { name: '账号页面' }))
  expect(nav.getAllByRole('link')).toHaveLength(4)
  expect(nav.getByRole('link', { name: '个人信息' }).getAttribute('aria-current')).toBe('page')
  expect(nav.getByRole('link', { name: '我的账单' }).getAttribute('href')).toBe('/account/billing')
  fireEvent.click(screen.getByRole('button', { name: '邀请好友' }))
  expect(screen.getByRole('dialog').textContent).toContain('合成邀请')
})

it('edits identity in place and reflects the saved email preference on the accessible switch', async () => {
  mocks.user = { id: 'fixture', nickname: '测试作者', email: 'author@example.invalid' }
  const endpoint = '/api/users/me/return-email'
  const request = vi.spyOn(api, 'requestJson').mockResolvedValueOnce({ available: true, subscribed: true })
    .mockResolvedValueOnce({ available: true, subscribed: false })
  mount(<AccountProfilePage/>)
  fireEvent.click(screen.getByRole('button', { name: '编辑资料' }))
  expect(screen.queryByRole('heading', { name: '测试作者' })).toBeNull()
  expect((screen.getByRole('textbox', { name: '名称' }) as HTMLInputElement).value).toBe('测试作者')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(screen.getByRole('heading', { name: '测试作者' })).toBeTruthy()
  const control = await screen.findByRole('switch', { name: '创作活动邮件' })
  expect(control.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(control)
  await waitFor(() => expect(control.getAttribute('aria-checked')).toBe('false'))
  expect(request).toHaveBeenCalledWith(endpoint, { method: 'PUT', body: JSON.stringify({ subscribed: false }) })
})

it.each(['ChevoinkApp/1.0.0', 'ChevoinkDesktop/1.0.0'])('preserves the native account shell on %s', ua => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua)
  mount(<AccountLayout active="usage">原生页面</AccountLayout>)
  expect(screen.getByText('原生页面')).toBeTruthy()
  expect(screen.queryByRole('contentinfo')).toBeNull()
  expect(screen.queryByText('网页导航')).toBeNull()
  expect(screen.getByRole('button', { name: '账户菜单' })).toBeTruthy()
})
