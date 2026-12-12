// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import AccountLoading from '../../src/features/account/AccountLoading'

afterEach(() => { cleanup(); vi.useRealTimers() })

it.each(['profile', 'posts', 'billing', 'usage'] as const)('reserves the real account navigation and %s content column', page => {
  vi.useFakeTimers()
  const view = render(<AccountLoading page={page} />)
  act(() => vi.advanceTimersByTime(200))
  expect(view.container.querySelector('.account-center-header')?.textContent).toContain('账户中心')
  expect(view.container.querySelectorAll('.account-center-nav > *')).toHaveLength(4)
  expect(view.container.querySelector('.account-center-main')).toBeTruthy()
  expect(view.container.querySelector('button, a[href]')).toBeNull()
})

it('shows ready content without briefly mounting a ledger skeleton', () => {
  vi.useFakeTimers()
  const view = render(<AccountLoading page="usage" placement="content" />)
  act(() => vi.advanceTimersByTime(80))
  expect(screen.queryByRole('status')).toBeNull()
  view.rerender(<div>实际用量</div>)
  act(() => vi.advanceTimersByTime(300))
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByText('实际用量')).toBeTruthy()
})

it('shows the billing layout while waiting and removes it as soon as content arrives', () => {
  vi.useFakeTimers()
  const view = render(<AccountLoading page="billing" placement="content" />)
  act(() => vi.advanceTimersByTime(200))
  expect(screen.getByRole('status', { name: '我的账单加载中' })).toBeTruthy()
  view.rerender(<div>实际账单</div>)
  expect(screen.queryByRole('status')).toBeNull()
})
