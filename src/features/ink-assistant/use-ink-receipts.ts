import { useEffect, useRef } from 'react'
import type { InkApplied, InkView } from '../../../shared/contracts/ink-assistant'
import { useShellStore } from '@/store/useShellStore'
import { inkApi } from './ink-client'

// useEffect runs after the owning React tree commits. Neither callback is
// an inbox read receipt. Network failure leaves evidence unknown.
export function useAppliedReceipt(owner: string | null, surface: InkApplied['surface'],
  applied: Pick<InkView, 'epoch' | 'version'> | undefined, ticket?: string) {
  const last = useRef<string>()
  useEffect(() => {
    if (!owner || !applied || !ticket || ticket === last.current || useShellStore.getState().sessionUser?.id !== owner) return
    last.current = ticket
    void inkApi.receipt({ surface, epoch: applied.epoch, version: applied.version, ticket }).catch(() => undefined)
  }, [owner, surface, applied, ticket])
}

export function useDeliveryReceipts(owner: string, view?: InkView) {
  const sent = useRef(new Set<string>())
  useEffect(() => {
    if (!view?.deliveries?.length || useShellStore.getState().sessionUser?.id !== owner) return
    const items = view.deliveries.filter(item => !sent.current.has(item.ticket))
    if (!items.length) return
    const recent = [...sent.current, ...items.map(item => item.ticket)].slice(-32)
    sent.current = new Set(recent)
    void inkApi.receipt({ epoch: view.epoch, version: view.version, items }).catch(() => undefined)
  }, [owner, view])
}
