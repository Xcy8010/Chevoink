// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentCreditLimitCard, AgentCreditLimitNotice } from '@/features/studio/agent/components/AgentCreditLimit'
import { useAgentCreditLimit } from '@/features/studio/agent/hooks/use-agent-credit-limit'

afterEach(cleanup)

const summary = { publicBetaEnabled: true, dailyAllowance: 450, resetsAt: '2026-12-04T12:14:00Z' }

it('renders the actual Shanghai reset time and routes both actions by credited invitation history', () => {
  const onInvite = vi.fn()
  const onUnavailable = vi.fn()
  const card = (successfulInvites: number, totalEarned: number) => <AgentCreditLimitCard open summary={summary} referral={{ successfulInvites, totalEarned }} onInvite={onInvite} onUnavailable={onUnavailable} />
  const view = render(<>{card(0, 0)}<AgentCreditLimitNotice open summary={summary} /></>)
  expect(screen.getByText('你已达到使用上限。升级套餐或充值额度以继续，或在 2026年12月4日 20:14后重试。')).toBeTruthy()
  expect(screen.getByText(/额度将于 2026年12月4日 20:14 恢复/)).toBeTruthy()
  expect(screen.getAllByRole('button')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '邀请好友' }))
  fireEvent.click(screen.getByRole('button', { name: '升级套餐' }))
  expect(onInvite).toHaveBeenCalledTimes(1)
  expect(onUnavailable).toHaveBeenCalledTimes(1)
  for (const [invites, earned] of [[1, 0], [0, 300]]) {
    view.rerender(card(invites, earned))
    expect(screen.getByRole('button', { name: '邀请好友' })).toBeTruthy()
  }
  view.rerender(card(1, 300))
  fireEvent.click(screen.getByRole('button', { name: '购买额度' }))
  expect(onUnavailable).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('button', { name: '邀请好友' })).toBeNull()
})

it.each([undefined, { ...summary, publicBetaEnabled: false }, { ...summary, dailyAllowance: 0 }, { ...summary, resetsAt: 'invalid' }])('only promises a scheduled retry for accounts with an actual renewal', (account) => {
  render(<><AgentCreditLimitCard open summary={account} onInvite={vi.fn()} onUnavailable={vi.fn()} /><AgentCreditLimitNotice open summary={account} /></>)
  expect(screen.getByText('你已达到使用上限。升级套餐或充值额度以继续。')).toBeTruthy()
  expect(screen.queryByText(/后重试|额度将于/)).toBeNull()
})

type Query = { updatedAt: number; summary?: { totalRemaining: number; balance?: number; reserved?: number } }
const mountBalance = (initialProps: Query) => renderHook(({ summary, updatedAt }: Query) => useAgentCreditLimit(summary, updatedAt), { initialProps })

it('treats reservations, including pre-balance-field snapshots, as distinct from an empty wallet', () => {
  const view = mountBalance({ updatedAt: 1, summary: { totalRemaining: 0, reserved: 8 } })
  expect(view.result.current.exhausted).toBe(false)
  view.rerender({ updatedAt: 2, summary: { totalRemaining: 0, balance: 0, reserved: 0 } })
  expect(view.result.current.exhausted).toBe(true)
  view.rerender({ updatedAt: 3, summary: { totalRemaining: 0, balance: 20, reserved: 20 } })
  expect(view.result.current.exhausted).toBe(true)
  view.rerender({ updatedAt: 4, summary: { totalRemaining: 20, balance: 20, reserved: 0 } })
  expect(view.result.current.exhausted).toBe(false)
})

it('retains a real rejection across failed refetches, unchanged positive funds, falling funds and released reservations', () => {
  const view = mountBalance({ updatedAt: 1 })
  act(() => view.result.current.reportExhausted())
  const report = view.result.current.reportExhausted
  for (const state of [
    { updatedAt: 2, summary: { balance: 8, totalRemaining: 5 } },
    { updatedAt: 3, summary: { balance: 8, totalRemaining: 5 } },
    { updatedAt: 4, summary: { balance: 7, totalRemaining: 2 } },
    { updatedAt: 5, summary: { balance: 7, totalRemaining: 7 } },
    { updatedAt: 6 },
    { updatedAt: 7, summary: { balance: 8, totalRemaining: 8 } },
    { updatedAt: 8, summary: { balance: 15, totalRemaining: 7 } },
  ]) {
    view.rerender(state)
    expect(view.result.current.exhausted).toBe(true)
  }
  view.rerender({ updatedAt: 9, summary: { balance: 300, totalRemaining: 300 } })
  expect(view.result.current.reportExhausted).toBe(report)
  expect(view.result.current.exhausted).toBe(false)
})

it('fades out and removes both surfaces once the account has spendable credit again', () => {
  const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: vi.fn() })
  vi.useFakeTimers()
  try {
    function Panel({ balance }: { balance: number }) {
      const { exhausted } = useAgentCreditLimit({ balance, totalRemaining: balance }, balance + 1)
      return <><AgentCreditLimitCard open={exhausted} summary={summary} onInvite={() => {}} onUnavailable={() => {}} /><AgentCreditLimitNotice open={exhausted} summary={summary} /></>
    }
    const view = render(<Panel balance={0} />)
    const status = screen.getByRole('status')
    const notice = screen.getByText(/你已达到使用上限/)
    view.rerender(<Panel balance={300} />)
    expect(status.closest('[data-phase="closing"]')).toBeTruthy()
    expect(notice.closest('[data-phase="closing"]')).toBeTruthy()
    act(() => vi.advanceTimersByTime(150))
    expect(status.isConnected).toBe(false)
    expect(notice.isConnected).toBe(false)
  } finally {
    if (originalAnimate) Object.defineProperty(Element.prototype, 'animate', originalAnimate)
    else Reflect.deleteProperty(Element.prototype, 'animate')
    vi.useRealTimers()
  }
})
