// @vitest-environment jsdom
import { StrictMode } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InkIdentity } from '../../src/features/ink-assistant/ink-client'
import { latestIdentity } from '../../src/features/ink-assistant/ink-situation'
import { useAppliedReceipt } from '../../src/features/ink-assistant/use-ink-receipts'

const receipt = vi.hoisted(() => vi.fn())
vi.mock('../../src/features/ink-assistant/ink-client', () => ({ inkApi: { receipt } }))
vi.mock('../../src/store/useShellStore', () => ({
  useShellStore: { getState: () => ({ sessionUser: { id: 'actor' } }) },
}))

const current: InkIdentity = {
  profile: { name: 'Nova', look: 'ink' }, epoch: 2, version: 4, profileTicket: 'fresh',
  inbox: { epoch: 2, received: 4, seen: 3 },
}
const expected = { surface: 'profile', epoch: 2, version: 4, ticket: 'fresh' }

function Surface({ owner = 'actor', identity }: { owner?: string; identity: InkIdentity }) {
  useAppliedReceipt(owner, 'profile', identity.profile ? identity : undefined, identity.profileTicket)
  return <span>{identity.profile?.name}</span>
}

beforeEach(() => { receipt.mockReset().mockResolvedValue(undefined) })
afterEach(cleanup)

it('acknowledges the committed account identity once and ignores older tickets after inbox changes', () => {
  const committed: (string | null)[] = []
  receipt.mockImplementation(async () => { committed.push(document.body.textContent) })
  const renderIdentity = (identity: InkIdentity) => <StrictMode><Surface identity={identity} /></StrictMode>
  const view = render(renderIdentity(current))
  for (const [epoch, version] of [[1, 9], [2, 3]]) {
    const previous = latestIdentity(current, { ...current, epoch, version, profileTicket: 'old',
      inbox: { epoch, received: 5, seen: 4 } })
    view.rerender(renderIdentity(previous))
  }
  expect(receipt).toHaveBeenCalledExactlyOnceWith(expected)
  expect(committed).toEqual(['Nova'])
})

it('requires the current owner, an applied profile and its own ticket even when multiple surfaces load', () => {
  render(<>
    <Surface owner="other" identity={current} />
    <Surface identity={{ ...current, profile: null }} />
    <Surface identity={{ ...current, profileTicket: undefined }} />
  </>)
  expect(receipt).not.toHaveBeenCalled()
  receipt.mockRejectedValueOnce(new Error('offline'))
  render(<Surface identity={current} />)
  render(<Surface identity={current} />)
  expect(receipt.mock.calls).toEqual([[expected], [expected]])
})
