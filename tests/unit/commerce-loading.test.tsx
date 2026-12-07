// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AccountPlanPage from '../../src/features/account/AccountPlanPage'
import AccountLoading from '../../src/features/account/AccountLoading'
import CommerceSkeleton from '../../src/features/account/CommerceSkeleton'

const mocks = vi.hoisted(() => ({ summary: vi.fn() }))
vi.mock('../../src/features/account/credits-api', () => ({ fetchCreditSummary: mocks.summary }))
vi.mock('../../src/features/account/purchase-orders', () => ({ usePurchase: () => ({ enabled: true }) }))
vi.mock('../../src/features/account/BillComponents', () => ({ BillDialog: () => null, SupportButton: () => null }))
vi.mock('../../src/features/account/OrderBill', () => ({ default: () => null }))
vi.mock('../../src/features/account/AccountLayout', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('../../src/store/useShellStore', () => ({
  useShellStore: (select: (state: unknown) => unknown) => select({
    sessionUser: { id: 'author' },
    authStatus: 'authenticated',
  }),
}))

beforeEach(() => { mocks.summary.mockReset() })
afterEach(() => { cleanup(); vi.useRealTimers() })

function layout(container: HTMLElement) {
  return [...container.querySelectorAll('.offers-grid > .offer')].map(card => ({
    product: card.getAttribute('data-product'),
    benefits: card.querySelectorAll('li').length,
  }))
}

it('keeps a cold account plan route on the same account-entitled card layout as the loaded page', async () => {
  vi.useFakeTimers()
  const client = new QueryClient()
  client.setQueryData(['credits', 'summary', 'author'], { plan: 'pro149' })
  const frame = (children: ReactNode) => <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/account/plan?select=pro299']}>{children}</MemoryRouter>
  </QueryClientProvider>
  const view = render(frame(<AccountLoading page="plan" />))
  act(() => vi.advanceTimersByTime(200))
  const loading = screen.getByRole('status', { name: '套餐定价加载中' })
  expect(loading.querySelector('.commerce.embedded [data-commerce-loading="plan"]')).toBeTruthy()
  const placeholders = layout(view.container)
  expect(placeholders.map(card => card.product)).toEqual(['pro299', 'ultra'])
  expect(screen.queryByRole('button', { name: '查看更多套餐' })).toBeNull()

  view.rerender(frame(<AccountPlanPage />))
  expect(layout(view.container)).toEqual(placeholders)
  expect(screen.getByRole('heading', { name: '套餐定价' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '查看更多套餐' })).toBeTruthy()
  expect(mocks.summary).not.toHaveBeenCalled()
})

it('renders the same route and inner skeleton when entitlement is still loading', async () => {
  let resolve!: (data: { plan: string }) => void
  mocks.summary.mockImplementation(() => new Promise(accept => { resolve = accept }))
  const client = new QueryClient()
  const frame = (children: ReactNode) => <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/plan']}>{children}</MemoryRouter>
  </QueryClientProvider>
  const view = render(frame(<CommerceSkeleton page="plan" />))
  expect(layout(view.container).map(card => card.product)).toEqual(['free', 'plus', 'pro69'])
  expect(view.container.querySelector('main.commerce.standalone > [data-commerce-loading="plan"]')).toBeTruthy()

  view.rerender(frame(<AccountPlanPage />))
  expect(layout(view.container).map(card => card.product)).toEqual(['free', 'plus', 'pro69'])
  expect(mocks.summary).toHaveBeenCalledTimes(1)
  await act(async () => resolve({ plan: 'ultra' }))
  expect(await screen.findByRole('heading', { name: '你的订阅套餐' })).toBeTruthy()
  expect(layout(view.container).map(card => card.product)).toEqual(['ultra'])
  expect(screen.queryByRole('status', { name: '正在加载套餐' })).toBeNull()
})

it('uses the actual offer card order and benefit rows for the credit-pack list fallback', () => {
  const client = new QueryClient()
  const frame = (children: ReactNode) => <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/packs']}>{children}</MemoryRouter>
  </QueryClientProvider>
  const view = render(frame(<CommerceSkeleton page="packs" />))
  const placeholders = layout(view.container)
  expect(placeholders).toEqual(['pack20', 'pack100', 'pack200'].map(product => ({ product, benefits: 3 })))
  expect(screen.getByRole('status', { name: '正在加载额度包' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: '获取额度包' })).toBeNull()

  view.rerender(frame(<AccountPlanPage />))
  expect(layout(view.container)).toEqual(placeholders)
  expect(screen.getByRole('heading', { name: '购买额度' })).toBeTruthy()
  expect(view.container.querySelector('.offer[data-product="pack20"] a')?.getAttribute('href')).toBe('/checkout?product=pack20')
})

it('uses the actual checkout panels and mobile submit layout during credit-pack checkout loading', async () => {
  const client = new QueryClient()
  const frame = (children: ReactNode) => <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/checkout?product=pack20']}>{children}</MemoryRouter>
  </QueryClientProvider>
  const view = render(frame(<CommerceSkeleton page="checkout" />))
  const panels = () => [...view.container.querySelectorAll('.checkout-columns > section')].map(section => section.className)
  expect(panels()).toEqual(['checkout-methods', 'checkout-summary'])
  expect(view.container.querySelectorAll('.checkout-benefits li')).toHaveLength(3)
  expect(view.container.querySelector('.checkout-submit .checkout-mobile')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '购买' })).toBeNull()
  const paymentNotice = () => view.container.querySelector('.checkout-methods p')?.textContent
  expect(paymentNotice()).toContain('支付暂未开放')
  act(() => client.setQueryData(['orders', 'author', ''], { enabled: true }))
  await waitFor(() => expect(paymentNotice()).toContain('15 分钟内付款'))

  view.rerender(frame(<AccountPlanPage />))
  expect(panels()).toEqual(['checkout-methods', 'checkout-summary'])
  expect(view.container.querySelectorAll('.checkout-benefits li')).toHaveLength(3)
  expect(screen.getByRole('heading', { name: '付款详情' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '购买' })).toBeTruthy()
})
