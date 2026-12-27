import { z } from 'zod'
import type { InkReply } from '../../../shared/contracts/ink-assistant.js'

// Integer hundredths of a micro-yuan. These are private cost ceilings, not
// Credits. This module neither reads nor updates a Studio Credits balance.
export const day = 86_400_000
export const paidCaps = { plus: 7_500_000, pro69: 18_000_000, pro149: 37_500_000, pro299: 75_000_000, ultra: 120_000_000 } as const
export type Plan = 'free' | keyof typeof paidCaps
export type Policy = { trial: number; proactive: number }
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
  request: string; epoch: number; version: number; started: number; plan: Plan; pool: 'paid' | 'free' | 'proactive'
  ceiling: number; cap: number; tariff: Tariff; minimum?: number
  disputed?: { receipt: string; usage: Metering; receivedAt: number }
  phase?: 'prepared' | 'dispatched' | 'unresolved'
  dispatchedAt?: number
  gateway?: { id: string; checks: number; next?: number }
}
export type Budget = {
  paid: Debit[]; trialUsed: number; proactive: Debit[]; hold?: Hold
}
export const emptyBudget = (): Budget => ({ paid: [], trialUsed: 0, proactive: [] })
export function allowance(budget: Budget, plan: Plan, policy: Policy, now: number, proactive = false, minimum = 1) {
  const pool = proactive ? 'proactive' : plan === 'free' ? 'free' : 'paid'
  const cap = proactive ? policy.proactive : plan === 'free' ? policy.trial : paidCaps[plan]
  if (!Number.isSafeInteger(cap) || cap < 0) throw Error('Missing assistant allowance')
  const entries = pool === 'free' ? [] : budget[pool].filter(d => d.until > now).sort((a, b) => a.until - b.until)
  const used = pool === 'free' ? budget.trialUsed : entries.reduce((sum, d) => sum + d.value, 0)
  let remaining = cap - used
  let next: number | undefined
  for (const entry of entries) {
    remaining += entry.value
    if (remaining >= minimum) { next = entry.until; break }
  }
  return { pool, cap, free: cap - used >= minimum ? cap - used : 0, next } as const
}

// Serialized by the account row lock. An unknown outcome keeps its hold
// across midnight, upgrades and a chat reset until a trusted receipt arrives.
export function reserve(budget: Budget, hold: Hold, policy: Policy) {
  const available = allowance(budget, hold.plan, policy, hold.started, hold.pool === 'proactive')
  if (budget.hold || hold.cap !== available.cap || hold.pool !== available.pool
    || !Number.isSafeInteger(hold.ceiling) || hold.ceiling <= 0 || hold.ceiling > available.free) return false
  budget.hold = { ...structuredClone(hold), phase: 'prepared' }
  return true
}

export function settle(budget: Budget, request: string, metered: Metering, now: number) {
  const hold = budget.hold
  if (!hold || hold.request !== request) throw Error('Unmatched assistant receipt')
  const price = cost(hold.tariff, metered)
  if (price > hold.ceiling) throw Error('Assistant receipt outside reservation')
  if (hold.pool === 'free') budget.trialUsed += price
  else {
    const previous = budget[hold.pool].filter(entry => entry.until > now)
    const spent = previous.reduce((sum, d) => sum + d.value, price)
    // When the last debit exhausts this tier, lock the previous debits as
    // one until 24 h after exhaustion. A larger plan still gets its delta.
    budget[hold.pool] = hold.cap - spent < (hold.minimum ?? 1)
      ? [{ value: spent, until: now + day }]
      : [...previous, { value: price, until: now + day }]
  }
  delete budget.hold
  return { price, hold }
}

export function limitReply(plan: Plan, name: string, next?: number): InkReply {
  if (plan === 'free') return {
    text: '免费体验已经用完啦。我们的对话还在这里，升级套餐后可以再来找我。',
    component: { kind: 'limit', upgrade: true },
  }
  const text = plan === 'ultra'
    ? '你已经是今天和' + name + '聊得最多的用户之一啦。先休息一下，明天再来聊吧。'
    : '今天你和' + name + '已经聊了很多啦。可以升级套餐，也可以休息一下，明天再来找我。'
  return { text, component: { kind: 'limit', upgrade: plan !== 'ultra', ...(next ? { availableAt: new Date(next).toISOString() } : {}) } }
}
