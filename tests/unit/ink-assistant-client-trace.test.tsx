// @vitest-environment jsdom
import { StrictMode } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppliedReceipt, useDeliveryReceipts } from '@/features/ink-assistant/use-ink-receipts'
import type { InkView } from '../../shared/contracts/ink-assistant'

const send = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }))
vi.mock('@/features/ink-assistant/ink-client', () => ({ inkApi: { receipt: send } }))
vi.mock('@/store/useShellStore', () => ({ useShellStore: { getState: () => ({ sessionUser: { id: 'a' } }) } }))
afterEach(() => { cleanup(); send.mockClear() })

function Host({ owner, view }: { owner: string; view?: InkView }) {
  useAppliedReceipt(owner, 'profile', view, view?.profileTicket)
  useDeliveryReceipts(owner, view)
  return <span>{view?.profile?.name}</span>
}

it('reports committed React identity and delivery separately, deduplicates strict effects and fences owners', () => {
  const items = [{ id: 'turn', ticket: 'delivery' }]
  const view: InkView = { epoch: 2, version: 7, turns: [], silence: null, inbox: { epoch: 2, received: 1, seen: 0 },
    profile: { name: 'Nova', look: 'ink' }, profileTicket: 'one', deliveries: items }
  const host = (owner: string, current?: InkView) => <StrictMode><Host owner={owner} view={current}/></StrictMode>
  const page = render(host('b', view))
  page.rerender(host('a'))
  expect(send).not.toHaveBeenCalled()
  send.mockRejectedValueOnce(new Error('offline'))
  page.rerender(host('a', view))
  page.rerender(host('a', structuredClone(view)))
  expect(page.container.textContent).toBe('Nova')
  expect(send.mock.calls).toEqual([[{ epoch: 2, version: 7, ticket: 'one', surface: 'profile' }], [{ epoch: 2, version: 7, items }]])
  page.rerender(host('a', { ...view, version: 8, profileTicket: 'two' }))
  expect(send).toHaveBeenCalledTimes(3)
  expect(JSON.stringify(send.mock.calls)).not.toContain('Nova')
})
