import { z } from 'zod'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'

// Integer hundredths of a micro-yuan. These are private cost ceilings, not
// Credits. This module neither reads nor updates a Studio Credits balance.
export const day = 86_400_000
export const longStreamTimeoutMs = 240_000
export const longStreamRecoveryMs = longStreamTimeoutMs + 10_000
export const paidCaps = { plus: 7_500_000, pro69: 18_000_000, pro149: 37_500_000, pro299: 75_000_000, ultra: 120_000_000 } as const
export type Plan = 'free' | keyof typeof paidCaps
export type Policy = { trial: number; proactive: number }
export const inkPolicy: Readonly<Policy> = { trial: 5_000_000, proactive: 200_000 }
export type Tariff = { id: string; model: string; routeRevision: string; input: number; output: number; shortWrite: number; hourWrite: number; read: number }

const tokens = z.number().int().min(0).max(100_000_000)
export const metering = z.strictObject({ input: tokens, output: tokens, shortWrite: tokens, hourWrite: tokens, read: tokens })
export type Metering = z.infer<typeof metering>

export function cost(card: Tariff, receipt: Metering): number {
  const usage = metering.parse(receipt)
  const price = (Object.keys(usage) as (keyof Metering)[]).reduce((sum, kind) => {
    if (!Number.isSafeInteger(card[kind]) || card[kind] <= 0) throw Error('Invalid assistant tariff')
    return sum + card[kind] * usage[kind]
  }, 0)
  if (!Number.isSafeInteger(price) || !price) throw Error('Invalid assistant metering')
  return price
}

type Debit = { value: number; until: number }
export type Hold = {
  // Continuations share the visible turn, never a provider request or a receipt.
  // Frozen at admission. A late receipt still uses the original gift,
  // even if it expires while the provider is working.
  bonusReserved?: number
  turnId?: string
  request: string; epoch: number; version: number; started: number; plan: Plan; pool: 'paid' | 'free' | 'proactive'
  ceiling: number; cap: number; tariff: Tariff; minimum?: number
  disputed?: { receipt: string; usage: Metering; receivedAt: number }
  phase?: 'prepared' | 'dispatched' | 'unresolved'
  dispatchedAt?: number
  recoverAt?: number
  stream?: true
  gateway?: { id: string; checks: number; next?: number }
}
// Old and short requests retain the original two-minute recovery boundary.
export function recoveryAt(hold: Hold) {
  return hold.recoverAt ?? (hold.dispatchedAt ?? hold.started) + 120_000
}
export type ReceiptSlot = {
  proof?: { continuing?: boolean; completedEmpty?: true; request: string; receipt: string; usage: Metering; receivedAt: number; refundedQuota?: number }
}
export type Budget = {
  bonus?: Debit & { percent: number }
  adjustmentRevision?: number
  paid: Debit[]; trialUsed: number; proactive: Debit[]; hold?: Hold
  // Existing accounts keep the primary slot. Each overlapping command
  // owns its own proof and reserved ceiling, even across an API restart.
  parallel?: (Hold & ReceiptSlot)[]
  unresolved?: (Hold & ReceiptSlot)[]
}
export type Funding = ReceiptSlot & { budget: Budget }

// A missing result reserves only that request's ceiling, never the whole
// conversation. No text or attachment is stored with these reservations.
export function deferUnknown({ budget, proof }: Funding) {
  if (budget.hold?.phase === 'unresolved' && !proof) {
    const earlier = budget.unresolved ??= []
    earlier.push(budget.hold)
    delete budget.hold
  }
  if (!budget.parallel) return
  budget.parallel = budget.parallel.filter(hold => {
    if (hold.phase !== 'unresolved' || hold.proof) return true
    const earlier = budget.unresolved ??= []
    earlier.push(hold)
    return false
  })
  if (!budget.parallel.length) delete budget.parallel
}

export function hasActiveRequest(budget: Budget) {
  return !!(budget.hold && budget.hold.phase !== 'unresolved' ||
    budget.parallel?.some(hold => hold.phase !== 'unresolved'))
}

export function reservations(fund: Funding) {
  const { budget } = fund
  const all: Array<{ budget: Budget; hold: Hold; slot: ReceiptSlot }> =
    [...(budget.unresolved ?? []), ...(budget.parallel ?? [])].map(hold => ({ budget, hold, slot: hold }))
  if (budget.hold) all.push({ budget, hold: budget.hold, slot: fund })
  return all
}

export function release(budget: Budget, request: string) {
  if (budget.hold?.request === request) delete budget.hold
  else for (const key of ['unresolved', 'parallel'] as const) {
    if (!budget[key]) continue
    budget[key] = budget[key].filter(hold => hold.request !== request)
    if (!budget[key].length) delete budget[key]
  }
}

export const emptyBudget = (): Budget => ({ paid: [], trialUsed: 0, proactive: [] })
// Gift grants have one fixed window. An administrator cannot replace that
// window until all outstanding receipts (including disputes) have settled.
export function availableBonus(budget: Budget, now: number) {
  if (!budget.bonus || budget.bonus.until <= now) return 0
  const held = reservations({ budget }).reduce((sum, { hold }) => sum + (hold.bonusReserved ?? 0), 0)
  return Math.max(0, budget.bonus.value - held)
}

export function allowance(budget: Budget, plan: Plan, policy: Policy, now: number, proactive = false, minimum = 1) {
  const pool = proactive ? 'proactive' : plan === 'free' ? 'free' : 'paid'
  // Free can receive existing results and reminders, but never funds a
  // background inference. Its one-time trial is exclusively for conversation.
  const cap = proactive ? (plan === 'free' ? 0 : policy.proactive) : plan === 'free' ? policy.trial : paidCaps[plan]
  if (!Number.isSafeInteger(cap) || cap < 0) throw Error('Missing assistant allowance')
  const entries = pool === 'free' ? [] : budget[pool].filter(d => d.until > now)
  const used = pool === 'free' ? budget.trialUsed : entries.reduce((sum, d) => sum + d.value, 0)
  // Evidence outlives the spend window. A trial never rolls over, while
  // a paid or platform request belongs to the day it was dispatched.
  const bonus = proactive ? 0 : availableBonus(budget, now)
  let base = cap - used
  for (const { hold } of reservations({ budget })) {
    if (hold.pool !== pool) continue
    const until = (hold.dispatchedAt ?? hold.started) + day
    if (pool !== 'free' && until <= now) continue
    const value = hold.ceiling - (hold.bonusReserved ?? 0)
    base -= value
    if (pool !== 'free' && value) entries.push({ value, until })
  }
  entries.sort((a, b) => a.until - b.until)
  const free = Math.max(0, base) + bonus
  let remaining = base
  let next: number | undefined
  for (const entry of entries) {
    remaining += entry.value
    if (Math.max(0, remaining) + (entry.until < (budget.bonus?.until ?? 0) ? bonus : 0) >= minimum) { next = entry.until; break }
  }
  const withoutHolds = !proactive && budget.bonus && budget.bonus.until > now ? budget.bonus.value : 0
  const awaitingReceipt = free < minimum && Math.max(0, cap - used) + withoutHolds >= minimum
  return { pool, cap, free: free >= minimum ? free : 0, next, awaitingReceipt } as const
}

// Serialized by the account row lock. An unknown outcome keeps its hold
// across midnight, upgrades and a chat reset until a trusted receipt arrives.
export function reserve(budget: Budget, hold: Hold, policy: Policy) {
  const available = allowance(budget, hold.plan, policy, hold.started, hold.pool === 'proactive')
  if (reservations({ budget }).some(item => item.hold.request === hold.request) || hold.cap !== available.cap || hold.pool !== available.pool
    || !Number.isSafeInteger(hold.ceiling) || hold.ceiling <= 0 || hold.ceiling > available.free) return false
  const prepared: Hold = { ...structuredClone(hold), phase: 'prepared' }
  const bonus = hold.pool === 'proactive' ? 0 : Math.min(hold.ceiling, availableBonus(budget, hold.started))
  if (bonus) prepared.bonusReserved = bonus
  else delete prepared.bonusReserved
  if (!budget.hold) budget.hold = prepared
  else {
    const parallel = budget.parallel ??= []
    parallel.push(prepared)
  }
  return true
}

export function settle(budget: Budget, request: string, metered: Metering, now: number) {
  const hold = reservations({ budget }).find(item => item.hold.request === request)?.hold
  if (!hold) throw Error('Unmatched assistant receipt')
  const price = cost(hold.tariff, metered)
  if (price > hold.ceiling) throw Error('Assistant receipt outside reservation')
  const gifted = Math.min(hold.bonusReserved ?? 0, price)
  if (gifted) {
    if (!budget.bonus || budget.bonus.value < gifted) throw Error('Unmatched assistant gift reservation')
    budget.bonus.value -= gifted
  }
  const debit = price - gifted
  if (hold.pool === 'free') budget.trialUsed += debit
  else if (debit) {
    // A late receipt settles in its original window. Only debits alive
    // when this request was made belong to a possible exhaustion lock.
    // In particular, later spend at an upgraded tier retains its own date.
    const at = hold.phase === 'unresolved' ? hold.dispatchedAt ?? hold.started : now
    const until = at + day
    const entries = budget[hold.pool]
    // Expired debits need not count against current capacity, but may still
    // be evidence for an earlier dispatch whose receipt is in transit.
    let retainAfter = now
    // A receipt can also arrive while the next request is still in its
    // original slot, before a subsequent chat moves it to unresolved.
    for (const { hold: pending } of reservations({ budget })) {
      if (pending.pool !== hold.pool || pending.request === request) continue
      const start = pending.dispatchedAt ?? pending.started
      if (start + day > now) retainAfter = Math.min(retainAfter, start)
    }
    const prior = entries.filter(d => d.until > at && d.until <= until)
    const spent = prior.reduce((sum, d) => sum + d.value, debit)
    if (until <= now) budget[hold.pool] = entries.filter(d => d.until > retainAfter)
    else if (hold.cap - spent < (hold.minimum ?? 1)) {
      budget[hold.pool] = [...entries.filter(d => d.until > until || d.until > retainAfter && d.until <= at), { value: spent, until }]
    } else budget[hold.pool] = [...entries.filter(d => d.until > retainAfter), { value: debit, until }]
  }
  release(budget, request)
  return { price, hold }
}

export function limitReply(plan: Plan, name: string, next?: number, trial?: { cap: number; used: number }): InkReply {
  if (plan === 'free') return {
    text: (trial && trial.used >= trial.cap ? '一次性免费体验额度剩余 0%。' : '一次性免费体验余额不足以继续对话。') +
      '我们的对话还在这里，升级套餐后可以再来找我。',
    component: { kind: 'limit', upgrade: true },
  }
  const text = plan === 'ultra'
    ? '你已经是今天和' + name + '聊得最多的用户之一啦。先休息一下，明天再来聊吧。'
    : '今天你和' + name + '已经聊了很多啦。可以升级套餐，也可以休息一下，明天再来找我。'
  return { text, component: { kind: 'limit', upgrade: plan !== 'ultra', ...(next ? { availableAt: new Date(next).toISOString() } : {}) } }
}
