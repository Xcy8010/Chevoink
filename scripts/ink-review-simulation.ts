import { cost, type Metering, type Plan, type Tariff } from '../api/lib/ink-assistant/allowance.js'

// Procurement simulation only. Inputs are disjoint usage buckets, and every
// monetary amount (including the supplier quote) uses the same integer scale.
// This module has no provider, entitlement, wallet or production DB access.
export type Caps = { daily: number; monthly: number; owner: number; operation: number; request: number }
export type Proposal = {
  owner: string; plan: Plan; operation: string; request: string
  quote: Tariff; maximum: Metering; deep: boolean
}
type Row = {
  proposal: Proposal; day: string; ceiling: number
  phase: 'reserved' | 'dispatched' | 'unknown' | 'settled' | 'released'
  receipt?: string; amount?: number
}
export type Simulation = { rows: Row[]; recovery: boolean; pausePaid: boolean; pauseDeep: boolean }
export const initialSimulation = (): Simulation => ({ rows: [], recovery: false, pausePaid: false, pauseDeep: false })
const valid = (n: number) => Number.isSafeInteger(n) && n > 0

export function exposure(state: Simulation, date: Date, owner: string, operation: string) {
  const day = date.toISOString().slice(0, 10)
  const result = { daily: 0, monthly: 0, owner: 0, operation: 0, unknown: 0, reserved: 0, settled: 0 }
  for (const row of state.rows) {
    if (row.phase === 'released') continue
    const pending = row.phase !== 'settled'
    const amount = pending ? row.ceiling : row.amount!
    if (!valid(amount) || row.day > day) throw Error('Invalid budget snapshot')
    if (pending || row.day === day) result.daily += amount
    if (pending || row.day.slice(0, 7) === day.slice(0, 7)) {
      result.monthly += amount
      if (row.proposal.owner === owner) result.owner += amount
      if (!pending) result.settled += amount
      else if (row.phase === 'unknown') result.unknown += amount
      else result.reserved += amount
    }
    if (row.proposal.owner === owner && row.proposal.operation === operation) result.operation += amount
  }
  return result
}

// Apply one transition to a locked snapshot. Duplicate identifiers never
// grant permission to redispatch. Zero limits disable new paid work.
export function propose(state: Simulation, p: Proposal, caps: Caps, date: Date) {
  if (state.recovery || state.pausePaid || p.deep && state.pauseDeep || p.plan === 'free' ||
      !p.owner || !p.operation || !p.request || !p.quote?.id || !p.quote.model || !p.quote.routeRevision ||
      state.rows.some(r => r.proposal.request === p.request ||
        r.proposal.operation === p.operation && (r.proposal.owner !== p.owner ||
          r.phase === 'unknown' || r.phase === 'reserved' || r.phase === 'dispatched'))) return false
  let limit, used
  try {
    limit = cost(p.quote, p.maximum)
    used = exposure(state, date, p.owner, p.operation)
  } catch { return false }
  if (!valid(caps.request) || limit > caps.request) return false
  for (const key of ['daily', 'monthly', 'owner', 'operation'] as const) {
    if (!valid(caps[key]) || !Number.isSafeInteger(used[key]) || used[key] > caps[key] - limit) return false
  }
  state.rows.push({ proposal: structuredClone(p), day: date.toISOString().slice(0, 10), phase: 'reserved', ceiling: limit })
  return true
}

export function transition(state: Simulation, request: string, action: 'dispatch' | 'unknown' | 'release') {
  const row = state.rows.find(r => r.proposal.request === request)
  if (!row) return false
  if (action === 'unknown' && row.phase === 'dispatched') row.phase = 'unknown'
  else if (action === 'release' && row.phase === 'reserved') row.phase = 'released'
  else if (action === 'dispatch' && row.phase === 'reserved' && !state.recovery && !state.pausePaid &&
      !(state.pauseDeep && row.proposal.deep)) row.phase = 'dispatched'
  else return false
  return true
}

export function recordReceipt(state: Simulation, request: string, receipt: string, usage: Metering) {
  const row = state.rows.find(r => r.proposal.request === request)
  if (!row || !receipt.trim() || state.rows.some(r => r.receipt === receipt) ||
      row.phase !== 'dispatched' && row.phase !== 'unknown') return false
  try {
    const amount = cost(row.proposal.quote, usage)
    row.amount = amount
    row.receipt = receipt
    row.phase = 'settled'
    if (amount > row.ceiling) state.pausePaid = true
    return true
  } catch {
    row.phase = 'unknown'
    state.pausePaid = true
    return false
  }
}
