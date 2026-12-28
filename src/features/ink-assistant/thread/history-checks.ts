import { ApiClientError } from '@/app/api-client'
import type { InkHistoryDelta, InkTurn, InkView } from '../../../../shared/contracts/ink-assistant'
import { inkApi } from '../ink-client'

export function accessLost(error: unknown) {
  return error instanceof ApiClientError && [401, 403, 404].includes(error.status)
}

// A weak timestamp travels with the authorized object during the switch
// between mini and full chat. It carries no message text or account details.
const checked = new WeakMap<InkTurn, number>()
const lifetime = 90_000

export function verified(turns: InkTurn[], at = Date.now()) {
  for (const turn of turns) if (turn.stamp) checked.set(turn, at)
}

export function historyChecks(
  commit: (sent: Map<string, InkTurn>, delta: InkHistoryDelta) => void,
  expire: () => void,
  refresh: () => void,
) {
  let visible = new Set<string>()
  let live = new Set<string>()
  let turns = new Map<string, InkTurn>()
  let head: InkView | undefined
  let changedAt = 0
  let retryAt = 0
  let timer: number | undefined
  let active = false
  let flight: AbortController | undefined

  function candidates() {
    const rows: { turn: InkTurn; at: number; due: number }[] = []
    for (const id of visible) {
      if (live.has(id)) continue
      const turn = turns.get(id)
      if (!turn?.stamp) continue
      const at = checked.get(turn) ?? 0
      rows.push({ turn, at, due: at + (at < changedAt ? 1200 : lifetime) })
    }
    return rows
  }

  function schedule() {
    window.clearTimeout(timer)
    if (!active || flight || !head || document.hidden) return
    const due = Math.min(...candidates().map(row => row.due))
    if (Number.isFinite(due)) timer = window.setTimeout(run, Math.max(180, Math.max(due, retryAt) - Date.now()))
  }

  async function run() {
    const started = Date.now()
    const rows = candidates().filter(row => row.due <= started).slice(0, 200)
    if (!head || !rows.length || !active || flight || document.hidden) return schedule()
    const controller = new AbortController()
    flight = controller
    const timeout = window.setTimeout(() => controller.abort(), 12_000)
    try {
      // Only visible older bubbles are checked. Neither scrolling back down
      // nor a background inbox refresh fetches a previously downloaded page.
      const items = rows.map(({ turn }) => ({ id: turn.id, stamp: turn.stamp! }))
      const delta = await inkApi.checkHistory({ epoch: head.epoch, items }, controller.signal)
      if (flight !== controller || !head) return
      if (delta.epoch !== head.epoch || delta.version !== head.version) return expire()
      retryAt = 0
      const sent = new Map(rows.map(({ turn }) => [turn.id, turn]))
      verified([...sent.values(), ...delta.changed], started)
      if (delta.changed.length || delta.missing.length) commit(sent, delta)
      if (delta.inbox.received > head.inbox.received || delta.inbox.seen > head.inbox.seen) refresh()
    } catch (error) {
      if (flight !== controller) return
      retryAt = Date.now() + 15_000
      if (accessLost(error) || rows.some(row => Date.now() - row.at >= 120_000)) expire()
    } finally {
      window.clearTimeout(timeout)
      if (flight === controller) { flight = undefined; schedule() }
    }
  }

  function wake() {
    if (!document.hidden) changedAt = Date.now()
    schedule()
  }
  function start() {
    active = true
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    schedule()
    return () => {
      active = false
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
      window.clearTimeout(timer)
      flight?.abort()
      flight = undefined
    }
  }
  function sync(view: InkView | undefined, persisted: Map<string, InkTurn>, updatedAt: number) {
    if (view !== head) {
      head = view
      live = new Set(view?.turns.map(t => t.id))
      if (view) verified(view.turns, updatedAt || Date.now())
    }
    changedAt = Math.max(changedAt, updatedAt)
    turns = persisted
    schedule()
  }
  function watch(ids: string[]) {
    const next = new Set(ids)
    if (next.size === visible.size && ids.every(id => visible.has(id))) return
    visible = next
    schedule()
  }
  return { start, sync, watch }
}
