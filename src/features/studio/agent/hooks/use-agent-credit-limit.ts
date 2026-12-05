import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { CreditAccountSummary } from '../../../../../shared/contracts'

type Balance = Pick<CreditAccountSummary, 'balance' | 'reserved' | 'totalRemaining' | 'formalMembership'> & Partial<Pick<CreditAccountSummary, 'plan'>>
type Snapshot = { wallet: number; available: number }
type Observation = { balance?: Snapshot; membership?: Balance['formalMembership']; plan?: Balance['plan']; updatedAt: number }
type Exhaustion = Observation & { confirmed: boolean }

function readBalance(summary?: Balance): Snapshot | undefined {
  if (summary?.totalRemaining === undefined || !Number.isFinite(summary.totalRemaining)) return undefined
  return { available: summary.totalRemaining, wallet: summary.balance ?? summary.totalRemaining + (summary.reserved ?? 0) }
}

export function useAgentCreditLimit(summary: Balance | undefined, updatedAt: number) {
  const current = readBalance(summary)
  const wallet = current?.wallet
  const available = current?.available
  const membership = summary?.formalMembership
  const plan = summary?.plan
  const latest = useRef<Observation>({ balance: current, membership, plan, updatedAt })
  const [exhaustion, setExhaustion] = useState<Exhaustion | null>(null)

  useLayoutEffect(() => {
    const balance = wallet === undefined || available === undefined ? undefined : { wallet, available }
    const observation = { balance, membership, plan, updatedAt }
    latest.current = observation
    if (!balance && !membership) return
    setExhaustion(previous => {
      // A zero spendable balance can mean all credits are reserved by other calls.
      if (!previous) return (membership?.walletExhausted ?? (balance !== undefined && balance.wallet <= 0)) ? { ...observation, confirmed: true } : null
      if (updatedAt <= previous.updatedAt) return previous
      if (membership) {
        const rejected = previous.membership
        if (rejected && membership.spendable && !membership.walletExhausted && (
          rejected.walletExhausted || (membership.extraRemaining ?? membership.bonusRemaining) > (rejected.extraRemaining ?? rejected.bonusRemaining) ||
          membership.periodStartedAt !== rejected.periodStartedAt || plan !== previous.plan ||
          (membership.remainingPercent === 100 && rejected.remainingPercent < 100)
        )) return null
        return rejected && previous.confirmed ? previous : { ...observation, confirmed: true }
      }
      const rejected = previous.balance
      if (balance && rejected && balance.wallet > rejected.wallet && balance.available > rejected.wallet) return null
      // A rejected fixed-price operation can leave a positive wallet. Repeated
      // polls, other charges and released reservations don't lower that threshold.
      // Confirm the baseline with the first refresh after the rejection.
      return previous.confirmed ? previous : { ...observation, confirmed: true }
    })
  }, [wallet, available, membership, plan, updatedAt])

  const reportExhausted = useCallback(() => setExhaustion(previous => previous ?? { ...latest.current, confirmed: false }), [])
  return { exhausted: exhaustion !== null || (membership?.walletExhausted ?? (wallet !== undefined && wallet <= 0)), reportExhausted }
}
