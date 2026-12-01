import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { CreditAccountSummary } from '../../../../../shared/contracts'

type Balance = Pick<CreditAccountSummary, 'balance' | 'reserved' | 'totalRemaining'>
type Snapshot = { wallet: number; available: number }
type Observation = { balance?: Snapshot; updatedAt: number }
type Exhaustion = Observation & { confirmed: boolean }

function readBalance(summary?: Balance): Snapshot | undefined {
  if (!summary || !Number.isFinite(summary.totalRemaining)) return undefined
  return { available: summary.totalRemaining, wallet: summary.balance ?? summary.totalRemaining + (summary.reserved ?? 0) }
}

export function useAgentCreditLimit(summary: Balance | undefined, updatedAt: number) {
  const current = readBalance(summary)
  const wallet = current?.wallet
  const available = current?.available
  const latest = useRef<Observation>({ balance: current, updatedAt })
  const [exhaustion, setExhaustion] = useState<Exhaustion | null>(null)

  useLayoutEffect(() => {
    const balance = wallet === undefined || available === undefined ? undefined : { wallet, available }
    const observation = { balance, updatedAt }
    latest.current = observation
    if (!balance) return
    setExhaustion(previous => {
      // A zero spendable balance can mean all credits are reserved by other calls.
      if (!previous) return balance.wallet <= 0 ? { ...observation, confirmed: true } : null
      if (updatedAt <= previous.updatedAt) return previous
      const rejected = previous.balance
      if (rejected && balance.wallet > rejected.wallet && balance.available > rejected.wallet) return null
      // A rejected fixed-price operation can leave a positive wallet. Repeated
      // polls, other charges and released reservations don't lower that threshold.
      // Confirm the baseline with the first refresh after the rejection.
      return previous.confirmed ? previous : { ...observation, confirmed: true }
    })
  }, [wallet, available, updatedAt])

  const reportExhausted = useCallback(() => setExhaustion(previous => previous ?? { ...latest.current, confirmed: false }), [])
  return { exhausted: exhaustion !== null || wallet !== undefined && wallet <= 0, reportExhausted }
}
