import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { fixture } from './ink-assistant.fixture.js'
import { applyInkAdjustment, inkAllowanceSnapshot, isInkFunding } from '../../api/lib/admin-ink/adjustments.js'
import { allowance, day, deferUnknown, emptyBudget, inkPolicy, paidCaps, release, reserve, settle,
  type Funding, type Plan } from '../../api/lib/ink-assistant/allowance.js'
import { privateUsage } from '../../api/lib/ink-assistant/private-usage.js'

const tariff = { id: 'test', model: 'test', routeRevision: '1', input: 1, output: 1, shortWrite: 1, hourWrite: 1, read: 1 }
const usage = (input: number) => ({ input, output: 0, shortWrite: 0, hourWrite: 0, read: 0 })
const start = Date.UTC(2026, 8, 21)
function change(account: Funding, plan: Plan, percent?: number, now = start) {
  return applyInkAdjustment(account, plan, now, {
    expectedVersion: inkAllowanceSnapshot(account, plan, now).version, requestKey: randomUUID(), reason: '测试补偿',
    mode: percent === undefined ? 'reset' : 'add', percent,
  })
}
function hold({ budget }: Funding, request: string, plan: Plan, ceiling: number, proactive = false) {
  const { pool, cap } = allowance(budget, plan, inkPolicy, start, proactive)
  return reserve(budget, { request, epoch: 1, version: 1, started: start, plan, pool, ceiling, cap, tariff }, inkPolicy)
}

it('赠送按基础额度累加，消耗、重置和换套餐都不续期或重新发放', () => {
  const budget = emptyBudget(), account = { budget }
  const first = change(account, 'free', 30)
  expect(first.after.remaining).toBe(6_500_000)
  expect(privateUsage(budget, 'free', inkPolicy, start, 1)).toMatchObject({ 剩余: '130%', 恢复方式: expect.stringContaining('赠送') })
  expect(hold(account, 'a', 'free', 1_500_000)).toBe(true)
  expect(settle(budget, 'a', usage(1_500_000), start).price).toBe(1_500_000)
  expect(budget.trialUsed).toBe(0)
  const second = change(account, 'plus', 70, start + 1234)
  expect(second.after).toMatchObject({ bonus: 5_250_000, bonusPercent: 100, bonusExpiresAt: first.after.bonusExpiresAt })
  expect(change(account, 'plus', undefined, start + 1235).after.bonus).toBe(5_250_000)
  expect(() => change(account, 'free', 1, start + day - 1)).toThrow(/累计/)
  expect(inkAllowanceSnapshot(account, 'free', start + day)).toMatchObject({ bonus: 0, remaining: inkPolicy.trial })
  expect(change(account, 'free', 10, start + day).after.bonus).toBe(500_000)
})

it('并行请求冻结各自的赠送份额，跨套餐、重启和迟到结算不超扣，原实际费用保持完整', () => {
  const account = { budget: emptyBudget() }
  change(account, 'free', 10)
  expect(hold(account, 'a', 'free', 300_000)).toBe(true)
  expect(hold(account, 'b', 'plus', 500_000)).toBe(true)
  expect(account.budget.parallel?.[0].bonusReserved).toBe(200_000)
  expect(hold(account, 'c', 'plus', paidCaps.plus - 300_000 + 1)).toBe(false)
  expect(hold(account, 'd', 'plus', inkPolicy.proactive, true)).toBe(true)
  expect(account.budget.parallel?.[1].bonusReserved).toBeUndefined()
  release(account.budget, 'd')
  Object.assign(account.budget.hold!, { phase: 'unresolved', disputed: { receipt: 'a', usage: usage(300_000), receivedAt: start } })
  deferUnknown(account)
  const restarted = structuredClone(account)
  const { budget } = restarted
  expect(() => change(restarted, 'plus')).toThrow(/未结算/)
  expect(settle(budget, 'b', usage(400_000), start + 1).price).toBe(400_000)
  expect(budget.paid).toEqual([{ value: 200_000, until: start + day + 1 }])
  const prior = structuredClone(restarted)
  expect(() => change(restarted, 'free', 10, start + day)).toThrow(/未结算/)
  expect(restarted).toEqual(prior)
  expect(settle(budget, 'a', usage(250_000), start + day + 1).price).toBe(250_000)
  expect(budget.trialUsed).toBe(0)
  expect(allowance(budget, 'free', inkPolicy, start + day + 1).free).toBe(inkPolicy.trial)
  expect(() => settle(budget, 'a', usage(250_000), start + day + 2)).toThrow(/Unmatched/)
})

it('同一时点重置只改当前基础池，保留独立平台和其他套餐，过期版本不能覆盖', () => {
  const budget = emptyBudget(), account = { budget, platform: { budget: emptyBudget() } }
  budget.trialUsed = inkPolicy.trial
  budget.paid.push({ value: paidCaps.plus, until: start + day })
  budget.proactive.push({ value: 5, until: start + day })
  account.platform.budget.trialUsed = 100
  const { before, after } = change(account, 'plus')
  expect(after.remaining).toBe(paidCaps.plus)
  expect(budget.trialUsed).toBe(inkPolicy.trial)
  expect(() => applyInkAdjustment(account, 'plus', start, { mode: 'reset', expectedVersion: before.version,
    requestKey: randomUUID(), reason: '旧版本' })).toThrow(/刷新/)
  expect(change(account, 'free').after.remaining).toBe(inkPolicy.trial)
  expect(budget.proactive).toEqual([{ value: 5, until: start + day }])
  expect(account.platform.budget.trialUsed).toBe(100)
  expect(isInkFunding(account)).toBe(true)
  expect(isInkFunding({ budget: { ...budget, trialUsed: -1 } })).toBe(false)
})

it('聊天服务在试用耗尽后用赠送额度结算，重置不抹去费用，过期后正常用基础池', async () => {
  const f = fixture()
  f.state.plan = 'free'
  await f.adopt()
  await f.store.locked('a', async ({ account }) => { account.budget.trialUsed = inkPolicy.trial })
  expect((await f.say('给我一段夜景。')).component?.kind).toBe('limit')
  expect(f.post).not.toHaveBeenCalled()
  await f.store.locked('a', async ({ account }) => change(account, 'free', 100, f.state.now))
  await f.say('码头的夜景怎么写？')
  expect(f.post).toHaveBeenCalledOnce()
  const { account, charges } = f.store.read()
  expect(charges).toHaveLength(1)
  const original = structuredClone(charges[0])
  expect(original.price).toBeGreaterThan(0)
  expect(account.budget.bonus?.value).toBe(inkPolicy.trial - original.price)
  expect(account.budget.trialUsed).toBe(inkPolicy.trial)
  await f.store.locked('a', async tx => change(tx.account, 'free', undefined, f.state.now))
  f.state.now += day
  await f.say('接下来怎么写呢？')
  const final = f.store.read()
  expect(final.charges).toHaveLength(2)
  expect(final.charges[0]).toEqual(original)
  expect(final.account.budget.trialUsed).toBe(final.charges[1].price)
  expect(inkAllowanceSnapshot(final.account, 'free', f.state.now).bonus).toBe(0)
})

it('赠送用尽后才扣基础池，已过期的赠送不延长恢复时间', () => {
  const budget = emptyBudget(), account = { budget }
  budget.trialUsed = inkPolicy.trial - 10
  change(account, 'free', 1)
  expect(hold(account, 'a', 'free', 50_011)).toBe(false)
  expect(hold(account, 'a', 'free', 50_010)).toBe(true)
  expect(allowance(budget, 'free', inkPolicy, start)).toMatchObject({ awaitingReceipt: true, free: 0 })
  settle(budget, 'a', usage(50_006), start + 1)
  expect(budget.trialUsed).toBe(inkPolicy.trial - 4)
  expect(allowance(budget, 'free', inkPolicy, start + 2).free).toBe(4)
})
