// @vitest-environment jsdom
import { mockNativeDialog } from '../helpers/test-native-dialog'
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
  summary:vi.fn(async()=>({plan:'plus',planLabel:'Plus'})),
  policy: vi.fn(async () => ({ planLabel: '测试方案', publicBetaEnabled: true })),
  referral: vi.fn(async () => ({ inviteUrl: '/invite/local' })),
}))
vi.mock('../../src/features/account/WebMasthead', () => ({ default: () => <header>网页导航</header> }))
vi.mock('../../src/features/site-content/public-api', () => ({
  usePublicSiteContent: () => ({ data: { settings: { contact: { url: 'https://support.example.test/contact' } } } }),
}))
vi.mock('../../src/features/account/credits-api', () => ({ fetchCreditSummary:mocks.summary, fetchPublicCreditPolicy: mocks.policy, fetchReferral: mocks.referral }))
vi.mock('../../src/features/account/InviteCreditsDialog', () => ({ default: ({open}: {open: boolean}) => open && <div role="dialog">合成邀请</div> }))
vi.mock('../../src/features/feedback/components/FeedbackDialog', () => ({ default: () => null }))
vi.mock('../../src/components/ui/toast-context', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../../src/store/useShellStore', () => ({
  useShellStore: (selector: (state: unknown) => unknown) => selector({ sessionUser: mocks.user }),
}))

function mount(page: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/account/plan']}>{page}</MemoryRouter></QueryClientProvider>)
}

afterEach(() => {
  cleanup()
  localStorage.removeItem('chevoink:account-sidebar-collapsed')
  mocks.user = null
  mocks.referral.mockClear()
  vi.restoreAllMocks()
})

it('presents the public policy and login action to a guest without fetching a private referral', async () => {
  mount(<AccountPlanPage/>)
  expect(await screen.findByRole('heading', { name: '套餐定价' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '你当前的套餐' }).hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('link', { name: '获取 Ultra' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '查看更多套餐' }))
  expect(screen.getByRole('link', { name: '获取 Ultra' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '收起更多套餐' }))
  const restore = mockNativeDialog()
  try {
    fireEvent.click(screen.getByRole('link', { name: '获取 Plus' }))
    const prompt = screen.getByRole('dialog', { name: '登录后继续' })
    expect(prompt.textContent).toContain('Plus 套餐')
    fireEvent.click(within(prompt).getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally { restore() }
  expect(screen.getByText('计费规则',{selector:'.commerce a'}).getAttribute('target')).toBe('_blank')
  expect(screen.getByText(/创作区用量约为 Free 的 10 倍/)).toBeTruthy()
  expect(screen.getByText('解锁你的私人助理小墨')).toBeTruthy()
  expect(screen.getByRole('link', { name:'登录后反馈' }).getAttribute('href')).toBe('/login?redirect=%2Faccount%2Fprofile')
  const footer = within(screen.getByRole('contentinfo'))
  const policies = within(footer.getByRole('navigation', { name: '条款与政策' }))
  expect(policies.getAllByRole('link').map(link => link.getAttribute('href')))
    .toEqual(['/legal?kind=terms', '/legal?kind=privacy', '/report', '/appeal'])
  expect(footer.getByRole('link', { name: '更新日志' }).getAttribute('href')).toBe('/account/docs?doc=changelog')
  expect(footer.getByRole('link', { name: '商业合作' }).getAttribute('href')).toBe('https://support.example.test/contact')
  expect(mocks.referral).not.toHaveBeenCalled()
})

it('retries failed private summary before identifying the current plan', async () => {
  mocks.user={id:'u',nickname:'作者'}
  mocks.summary.mockRejectedValueOnce(new Error('offline'))
  mount(<AccountPlanPage/>)
  const retry=await screen.findByRole('button',{name:'重试'})
  expect(screen.queryByText('你当前的套餐')).toBeNull()
  fireEvent.click(retry)
  const current=await screen.findByText('续费当前套餐')
  expect(current.getAttribute('href')).toBe('/checkout?product=plus')
  expect(current.closest('article')?.getAttribute('data-product')).toBe('plus')
  fireEvent.click(screen.getByRole('button',{name:'Pro 149'}))
  fireEvent.click(screen.getByRole('link',{name:'获取 Pro 149'}))
  for(const name of ['微信支付',/支付宝/,'暂未开放付款']) expect(screen.getByRole('button',{name}).hasAttribute('disabled')).toBe(true)
})

it('exposes all four account pages and opens the existing invite flow', () => {
  mocks.user = { id: 'fixture', nickname: '测试作者' }
  mount(<AccountLayout active="profile">合成正文</AccountLayout>)
  const nav = within(screen.getByRole('navigation', { name: '账号页面' }))
  expect(nav.getAllByRole('link')).toHaveLength(4)
  expect(nav.getByRole('link', { name: '个人信息' }).getAttribute('aria-current')).toBe('page')
  expect(nav.getByRole('link', { name: '我的账单' }).getAttribute('href')).toBe('/account/billing')
  expect(screen.getByRole('link', { name: '返回个人中心' }).getAttribute('href')).toBe('/me')
  fireEvent.click(screen.getByRole('button', { name: '折叠侧栏' }))
  expect(screen.getByRole('button', { name: '展开侧栏' }).getAttribute('aria-expanded')).toBe('false')
  expect(nav.getByRole('link', { name: '个人信息' }).getAttribute('aria-current')).toBe('page')
  expect(localStorage.getItem('chevoink:account-sidebar-collapsed')).toBe('1')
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
