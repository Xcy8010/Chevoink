// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import AdminOrdersPage from '@/features/admin/pages/AdminOrdersPage'
import type { AdminMembershipOrder } from '../../shared/contracts/refunds'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/app/api-client', () => ({ requestJson: mocks.request }))
vi.mock('@/features/admin/admin-shared', () => ({ useAdminSession: () => ({ admin: { id: 'order-agent' } }) }))
vi.mock('@/features/account/BillComponents', () => ({
  BillDialog: ({ title, children }: { title: string; children: ReactNode }) => <dialog open aria-label={title}>{children}</dialog>,
}))

const order: AdminMembershipOrder = {
  id: 'Q0000000000000000001', productId: 'plus', product: 'Plus', amountFen: 2900,
  createdAt: '2026-12-07T12:00:00.000Z', expiresAt: '2026-12-07T12:30:00.000Z', status: 'paid',
  userId: 'fixture-author', nickname: '合成订单用户', maskedContact: '138****1234',
  paymentId: 'fixture-payment', paidAt: '2026-12-07T12:01:00.000Z', refund: null,
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand')
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
  if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand)
  else Reflect.deleteProperty(document, 'execCommand')
})

it('shows and copies the complete phone and order number only after opening the order', async () => {
  const phone = '+8613800001234'
  mocks.request.mockImplementation(async (url: string) => url.endsWith('/' + order.id)
    ? { ...order, contactPhone: phone } : { items: [order], total: 1 })
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('unavailable')) } })
  Object.defineProperty(document, 'execCommand', { configurable: true, value: (action: string) => {
    const textarea = document.querySelector('dialog[open] textarea')
    expect(action).toBe('copy')
    expect(document.activeElement).toBe(textarea)
    copied.push(textarea!.value)
    return true
  } })
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={query}><MemoryRouter><AdminOrdersPage /></MemoryRouter></QueryClientProvider>)
  const row = await screen.findByRole('button', { name: /合成订单用户/ })
  expect(screen.queryByText(phone)).toBeNull()
  fireEvent.click(row)
  const dialog = await screen.findByRole('dialog', { name: '订单详情' })
  expect(within(dialog).getByText(phone)).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: '复制手机号' }))
  await waitFor(() => expect(copied).toEqual([phone]))
  fireEvent.click(within(dialog).getByRole('button', { name: '复制订单号' }))
  await waitFor(() => expect(copied).toEqual([phone, order.id]))
})
