import { exposure, initialSimulation, propose, recordReceipt, transition, type Proposal } from '../../scripts/ink-review-simulation.js'
import { expect, it } from 'vitest'
import { allowance, cost, emptyBudget, inkPolicy, type Plan, type Tariff } from '../../api/lib/ink-assistant/allowance.js'

// Scenario only. Unit = 10^-8 CNY. Neither price card is a live quote.
// The cache columns are disjoint; output already includes reasoning tokens.
const internal: Tariff = { id: 'simulation', model: 'fixture', routeRevision: 'example',
  input: 20, output: 100, read: 2, shortWrite: 25, hourWrite: 40 }
// Preserve fractional procurement rates using tenths of the internal unit.
const scaled: Tariff = { ...internal, id: 'scenario-7.3', input: 1460, output: 7300, read: 146, shortWrite: 1825, hourWrite: 2920 }
const light = { input: 1000, output: 200, read: 0, shortWrite: 0, hourWrite: 0 }
const deep = { ...light, input: 6000, output: 1000 }
const cohort: Record<Plan, [number, number, number]> = {
  free: [90000, 0, 0], plus: [6000, 4, 0], pro69: [2500, 8, 1],
  pro149: [1000, 12, 2], pro299: [400, 16, 4], ultra: [100, 20, 8],
}

it('separates internal limits from procurement, without funding new work from either foreground or observations', () => {
  const budget = emptyBudget()
  expect(cost(internal, deep)).toBe(220000)
  expect(allowance(budget, 'plus', inkPolicy, 0, true).free).toBeLessThan(cost(internal, deep))
  expect(allowance(budget, 'free', inkPolicy, 0, true).free).toBe(0)
  expect(budget).toEqual(emptyBudget())
  expect(cost(scaled, light) / 1e9).toBe(0.00292)
  expect(cost(scaled, deep) / 1e9).toBe(0.01606)
  expect(cost(scaled, { ...light, input: 0, read: 1000 })).toBe(1606000)
  expect(() => cost({ ...scaled, input: 0 }, light)).toThrow()
})

it('projects the supplied six-tier scenario per 100k active users, not a quota or a ceiling', () => {
  let requests = 0
  let total = 0
  for (const [users, small, large] of Object.values(cohort)) {
    requests += users * (small + large)
    total += users * (small * cost(scaled, light) + large * cost(scaled, deep))
  }
  expect(requests).toBe(71300)
  expect(total / 1e9).toBe(298.862)
  expect(requests * 0.019451).toBeCloseTo(1386.8563, 4)
})

const day = new Date('2026-12-31T23:59:59Z')
const nextMonth = new Date('2027-01-01T00:00:00Z')
const offer: Proposal = { owner: 'alice', plan: 'plus', operation: 'chain', request: 'first', quote: scaled, maximum: deep, deep: true }
const maximum = cost(scaled, deep)
const caps = { daily: maximum, monthly: maximum, owner: maximum, operation: maximum, request: maximum }

it.each(['daily', 'monthly', 'owner', 'operation', 'request'])('enforces the independent %s limit', key => {
  const state = initialSimulation()
  expect(propose(state, offer, { ...caps, [key]: maximum - 1 }, day)).toBe(false)
  expect(state.rows).toEqual([])
})

it('carries an unknown across month end and uses the original price even after a restart', () => {
  const state = initialSimulation()
  const input = structuredClone(offer)
  expect(propose(state, input, caps, day)).toBe(true)
  input.quote.input++
  expect(transition(state, 'first', 'dispatch')).toBe(true)
  expect(transition(state, 'first', 'unknown')).toBe(true)
  const restart = structuredClone(state)
  expect(transition(restart, 'first', 'release')).toBe(false)
  expect(transition(restart, 'first', 'dispatch')).toBe(false)
  expect(exposure(restart, nextMonth, 'alice', 'chain')).toMatchObject({ unknown: maximum, daily: maximum, monthly: maximum })
  const next = { ...offer, owner: 'bob', request: 'second', operation: 'other' }
  expect(propose(restart, next, caps, nextMonth)).toBe(false)
  expect(recordReceipt(restart, 'first', 'receipt', light)).toBe(true)
  expect(recordReceipt(restart, 'first', 'receipt', light)).toBe(false)
  expect(exposure(restart, nextMonth, 'alice', 'chain')).toMatchObject({ daily: 0, unknown: 0, operation: cost(scaled, light) })
  expect(propose(restart, { ...offer, request: 'new' }, caps, nextMonth)).toBe(false)
  expect(propose(restart, next, caps, nextMonth)).toBe(true)
  expect(transition(restart, 'second', 'dispatch')).toBe(true)
  expect(recordReceipt(restart, 'second', 'receipt', light)).toBe(false)
  expect(recordReceipt(restart, 'second', 'receipt2', { ...deep, output: deep.output + 1 })).toBe(true)
  expect(restart.pausePaid).toBe(true)
})

it('never funds recovery, unknown prices or free accounts from another allowance', () => {
  const state = initialSimulation()
  expect(propose(state, { ...offer, plan: 'free' }, caps, day)).toBe(false)
  expect(propose(state, { ...offer, quote: { ...scaled, read: 0 } }, caps, day)).toBe(false)
  state.pauseDeep = true
  expect(propose(state, offer, caps, day)).toBe(false)
  expect(propose(state, { ...offer, maximum: light, deep: false }, caps, day)).toBe(true)
  state.recovery = true
  expect(transition(state, 'first', 'dispatch')).toBe(false)
  expect(transition(state, 'first', 'release')).toBe(true)
  expect(propose(state, { ...offer, request: 'other', deep: false }, caps, day)).toBe(false)
})

it('keeps unknown operation identity blocked even if every spending limit could cover another request', () => {
  const state = initialSimulation()
  const wide = { daily: maximum * 3, monthly: maximum * 3, operation: maximum * 3, request: maximum, owner: maximum * 3 }
  expect(propose(state, offer, wide, day)).toBe(true)
  expect(transition(state, offer.request, 'dispatch')).toBe(true)
  expect(transition(state, offer.request, 'unknown')).toBe(true)
  expect(propose(state, { ...offer, request: 'duplicate' }, wide, nextMonth)).toBe(false)
  expect(propose(state, { ...offer, operation: 'independent', request: 'other' }, wide, nextMonth)).toBe(true)
})
