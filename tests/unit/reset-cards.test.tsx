// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { ResetCardHost, ResetCardSection } from '@/features/account/ResetCards'
import { AgentCreditLimitCard } from '@/features/studio/agent/components/AgentCreditLimit'
import { requestJson } from '@/app/api-client'

vi.mock('@/app/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/api-client')>()),
  requestJson: vi.fn(),
}))
const expiry = '2027-01-02T12:00:00Z'
const cards = {
  availableCards: [{ id: "first", expiresAt: expiry }, { id: "second", expiresAt: expiry }],
  availableCount: 2,
  nextCardId: 'first',
  nextExpiresAt: expiry,
  agentEnabled: false,
  expiryGroups: [{ count: 2, expiresAt: expiry }],
}
const summary = { dailyAllowance: 450, dailyRemaining: 0, publicBetaEnabled: true, resetsAt: expiry, resetCards: cards }
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it('offers a card instead of an invitation, retaining upgrade', () => {
  render(<AgentCreditLimitCard open summary={summary} onInvite={() => {}} />)
  expect(screen.queryByText('邀请好友')).toBeNull()
  expect(screen.getByRole('button', { name: '使用重置卡' })).toBeTruthy()
  expect(screen.getByRole('link', { name: '升级套餐' })).toBeTruthy()
})
it('confirms only the reviewed card and reuses the request identity after a lost response', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const proto = HTMLDialogElement.prototype
  Object.defineProperty(proto, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true
    },
  })
  Object.defineProperty(proto, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false
    },
  })
  const client = new QueryClient()
  client.setQueryData(['credits', 'summary'], summary)
  const request = vi.mocked(requestJson)
  request.mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce({ resetsAt: expiry })
  render(
    <QueryClientProvider client={client}>
      <ResetCardHost />
      <ResetCardSection cards={cards} />
    </QueryClientProvider>,
  )
  function openSelected() {
    const rows = within(screen.getByRole('region', { name: '重置卡' }))
    fireEvent.click(rows.getAllByRole('button', { name: '使用重置卡' })[1])
    const dialog = within(screen.getByRole('dialog'))
    const toggle = dialog.getByRole('button', { name: /使用重置卡\s*可用/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(dialog.queryByRole('button', { name: '使用重置卡', exact: true })).toBeNull()
    expect(dialog.getByRole('link', { name: '升级套餐' })).toBeTruthy()
    expect(dialog.getByRole('link', { name: '购买额度' })).toBeTruthy()
    fireEvent.click(toggle)
    fireEvent.click(dialog.getAllByRole('button', { name: '使用重置卡', exact: true })[1])
    return dialog
  }
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
  fireEvent.click(openSelected().getByRole('button', { name: '关闭' }))
  expect(request).not.toHaveBeenCalled()
  const dialog = openSelected()
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole('button', { name: '确认重置' }))
  await dialog.findByRole('alert')
  fireEvent.click(dialog.getByRole('button', { name: '确认重置' }))
  await waitFor(() => expect(dialog.getByRole('meter').getAttribute('aria-valuenow')).toBe('100'))
  expect(dialog.getByText('可用 1 张')).toBeTruthy()
  expect(request.mock.calls[0]).toEqual(request.mock.calls[1])
  expect(request.mock.calls[0][1]?.body).toContain('second')
})
