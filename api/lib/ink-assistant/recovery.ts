import { cost, type Hold } from './allowance.js'
import type { InkModel, ReceiptQuery } from './model.js'
import type { Funding, InkStore } from './store.js'

export function onResponse(store: InkStore, owner: string, request: string) {
  return async (id: string) => {
    if (!/^[0-9]{23}[0-9A-Za-z]{16}$/.test(id)) return
    await store.locked(owner, async ({ account }) => {
      const fund = account.platform.budget.hold?.request === request ? account.platform : account
      const hold = fund.budget.hold
      if (fund.proof || hold?.request !== request || hold.phase === 'prepared' ||
        hold.gateway || hold.dispatchedAt == null) return
      hold.gateway = { id, checks: 0, next: hold.dispatchedAt + 120_000 }
    })
  }
}

type Check = ReceiptQuery & { request: string }
// A claim advances the clock under the account lock. Network I/O is
// performed outside it. Crashes cost at most one read, never another POST.
export function claimReceipt(hold: Hold, now: number): Check | undefined {
  const gateway = hold.gateway
  if (hold.phase !== 'unresolved' || hold.dispatchedAt == null || !gateway ||
    gateway.next == null || gateway.next > now || gateway.checks >= 3) return
  const delay = [600_000, 3_600_000][gateway.checks++]
  gateway.next = delay ? now + delay : undefined
  return { request: hold.request, id: gateway.id, model: hold.tariff.model,
    routeRevision: hold.tariff.routeRevision, dispatchedAt: hold.dispatchedAt }
}

export async function recoverOriginal(store: InkStore, model: InkModel, owner: string, { request, ...query }: Check, now: () => number) {
  const proof = await model.recover?.(query).catch(() => null)
  if (!proof || proof.id !== query.id || !Number.isSafeInteger(proof.quota) || proof.quota <= 0) return false
  return store.locked(owner, async ({ account }) => {
    const fund: Funding = account.platform.budget.hold?.request === request ? account.platform : account
    const hold = fund.budget.hold
    if (fund.proof || hold?.request !== request || hold.phase !== 'unresolved' ||
      hold.gateway?.id !== query.id || hold.dispatchedAt !== query.dispatchedAt ||
      hold.tariff.routeRevision !== query.routeRevision || hold.tariff.model !== query.model) return false
    const observed = { request, receipt: 'yunshu:' + query.id, receivedAt: now() }
    if (proof.kind === 'refunded') {
      fund.proof = { ...observed, refundedQuota: proof.quota,
        usage: { input: 0, output: 0, read: 0, shortWrite: 0, hourWrite: 0 } }
    } else {
      try {
        if (cost(hold.tariff, proof.usage) > hold.ceiling) return false
      } catch { return false }
      fund.proof = { ...observed, usage: proof.usage }
    }
    return true
  })
}
