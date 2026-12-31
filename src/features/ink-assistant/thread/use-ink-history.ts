import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { InkHistoryDelta, InkTurn, InkView } from '../../../../shared/contracts/ink-assistant'
import { inkApi } from '../ink-client'
import type { DraftScope } from './use-ink-draft'
import { accessLost, historyChecks, verified } from './history-checks'

type Pages = { turns: InkTurn[]; before?: string; gap?: Pages; unread?: InkView['unread'] }
type History = Pages & { owner: string; head?: InkView }
type Archive = { history?: History; closed?: number }
type ArchiveReference = { deref(): Archive | undefined }
const Reference = (globalThis as typeof globalThis & { WeakRef?: new (entry: Archive) => ArchiveReference }).WeakRef
const sessions = new WeakMap<DraftScope, Archive>()
export const historyRetention = 120_000

function release(cache: ArchiveReference) {
  const entry = cache.deref()
  if (entry?.closed && Date.now() - entry.closed >= historyRetention) entry.history = undefined
}

function cursor(page: InkView) {
  // A server that supplies history explicitly owns the message-count boundary.
  // Only the old 40-turn endpoint requires an extra empty read at the end.
  return page.history ? page.history.before : page.turns.length === 40 ? page.turns[0].id : undefined
}

function receiptsFor(turns: InkTurn[], rows: InkView['unread']) {
  if (!rows?.length) return []
  const ids = new Set(turns.map(turn => turn.id))
  return rows.filter(row => ids.has(row.key.split(':')[0]))
}

export function join(page: Pages, previous?: Pages): Pages {
  if (!page.before || !previous?.turns.length) return page
  const first = page.turns[0]
  const index = previous.turns.findIndex(turn => turn.id === first?.id && turn.resentAt === first.resentAt)
  if (index < 0) {
    // A large burst can replace the whole live page. Hold the old range
    // offscreen until a requested page reaches its boundary again.
    const overlap = page.turns.some(turn => turn.id === previous.turns[0].id)
    return { ...page, gap: overlap ? previous.gap : previous }
  }
  // A retried turn keeps its id but can move from a cached page to the live tail.
  const live = new Set(page.turns.map(turn => turn.id))
  const prefix = previous.turns.slice(0, index).filter(turn => !live.has(turn.id))
  const turns = prefix.concat(page.turns)
  const unread = receiptsFor(prefix, previous.unread).concat(page.unread ?? [])
  return { turns, before: previous.before && turns[0]?.id, gap: previous.gap, ...(unread.length && { unread }) }
}

function newest(owner: string, head?: InkView, previous?: History): History {
  const turns = head?.turns ?? []
  const before = head && cursor(head)
  const fresh = { owner, head, turns, before, unread: head?.unread }
  if (!head?.profile || !before || !previous?.head || previous.owner !== owner ||
    previous.head.epoch !== head.epoch || (previous.head.version !== head.version &&
      !previous.turns.every(turn => turn.stamp))) return fresh
  return { owner, head, ...join(fresh, previous) }
}

function prepend(history: History, before: string, page: InkView): History {
  if (history.before !== before || history.head?.epoch !== page.epoch || history.head.version !== page.version) return history
  const ids = new Set(history.turns.map(turn => turn.id))
  const older = page.turns.filter(turn => !ids.has(turn.id))
  const next = cursor(page)
  const unread = receiptsFor(older, page.unread).concat(history.unread ?? [])
  const joined = join({ turns: older.concat(history.turns), unread, before: next !== before ? next : undefined }, history.gap)
  return { ...history, gap: undefined, ...joined }
}

function applyDelta(current: History, sent: Map<string, InkTurn>, delta: InkHistoryDelta): History {
  const { head } = current
  if (!head || head.epoch !== delta.epoch || head.version !== delta.version) return current
  const live = new Set(head.turns.map(turn => turn.id))
  const edits = new Map(delta.changed.map(turn => [turn.id, turn]))
  const missing = new Set(delta.missing)
  const turns: InkTurn[] = []
  for (const turn of current.turns) {
    if (live.has(turn.id) || sent.get(turn.id) !== turn) turns.push(turn)
    else if (!missing.has(turn.id)) {
      const edit = edits.get(turn.id)
      // A moved row belongs to its new page, not its previous slot.
      if (!edit?.resentAt || edit.resentAt === turn.resentAt) turns.push(edit ?? turn)
    }
  }
  return { ...current, turns, unread: receiptsFor(turns, current.unread), before: current.before && turns[0]?.id }
}

// Only the newest page is live. Older turns and their cursor belong to this
// open chat, not to a shared query which refetches every page on each event.
export function useInkHistory(owner: string, view: InkView | undefined, refresh: () => void,
  scope?: DraftScope, updatedAt = 0, active = true) {
  const client = useQueryClient()
  const [saved, update] = useState(() => {
    const cached = scope && sessions.get(scope)
    return newest(owner, view, cached?.closed && Date.now() - cached.closed >= historyRetention ? undefined : cached?.history)
  })
  const history = saved.owner === owner && saved.head === view ? saved : newest(owner, view, saved)
  if (saved !== history) update(history)
  const persisted = useMemo(() => new Map(history.turns.map(turn => [turn.id, turn])), [history.turns])
  // A late answer to an older turn can follow a newer turn's delivery.
  // Keep the page boundary independent from the inbox's sequence order.
  const unread = useMemo(() => history.unread?.filter(row => view && row.sequence > view.inbox.seen &&
    row.sequence <= view.inbox.received).sort((a, b) => a.sequence - b.sequence), [history.unread, view])
  const flight = useRef<AbortController>()
  const checks = useRef<AbortController>()
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle')
  const { before } = history
  const epoch = view?.epoch, version = view?.version
  const boundary = useMemo(() => ({ owner, epoch, version, before }), [owner, epoch, version, before])
  const available = useRef<typeof boundary>()
  const scanner = useMemo(() => historyChecks(
    (sent, delta) => update(current => current.owner === owner ? applyDelta(current, sent, delta) : current),
    () => {
      flight.current?.abort()
      flight.current = undefined
      setStatus('idle')
      update(current => current.owner === owner && current.head?.epoch === epoch && current.head?.version === version
        ? newest(owner, current.head) : current)
      refresh()
    },
    refresh,
  ), [owner, epoch, version, refresh])
  useLayoutEffect(() => { if (active) return scanner.start() }, [scanner, active])
  useLayoutEffect(() => {
    if (active) scanner.sync(view, persisted, updatedAt)
    // The scope is only a weak key. No draft or transcript is serialized.
    if (scope) {
      if (view?.profile) sessions.set(scope, { history })
      else sessions.delete(scope)
    }
  }, [history, scanner, view, persisted, updatedAt, scope, active])
  useLayoutEffect(() => () => {
    const entry = scope && sessions.get(scope)
    if (!entry) return
    entry.closed = Date.now()
    window.setTimeout(release, historyRetention, Reference ? new Reference(entry) : { deref: () => entry })
  }, [scope])
  useLayoutEffect(() => {
    const controller = new AbortController()
    checks.current = controller
    return () => controller.abort()
  }, [owner, view?.epoch, view?.version])
  useLayoutEffect(() => {
    if (!active) return
    available.current = boundary
    setStatus('idle')
    return () => { available.current = undefined; flight.current?.abort(); flight.current = undefined }
  }, [boundary, active])

  useLayoutEffect(() => {
    // A local chapter edit or a loss of book/session access invalidates cached
    // excerpts too. Do not keep rendering the old text until the next scroll.
    if (!active) return
    return client.getQueryCache().subscribe(event => {
      if (event.type !== 'updated') return
      const [group, subject] = event.query.queryKey
      if (group !== 'studio-chapter' && group !== 'studio' && group !== 'novel-detail' &&
        !(group === 'agent' && subject === 'sessions')) return
      if (!(event.action.type === 'error' && accessLost(event.action.error)) &&
        !(event.action.type === 'invalidate' && (group === 'studio-chapter' || group === 'novel-detail'))) return
      flight.current?.abort()
      flight.current = undefined
      setStatus('idle')
      update(current => newest(owner, current.head))
      refresh()
    })
  }, [client, owner, refresh, active])

  async function older() {
    if (!view || !before || flight.current || available.current !== boundary) return
    const controller = new AbortController()
    flight.current = controller
    setStatus('loading')
    try {
      const page = await inkApi.view(controller.signal, before)
      if (controller.signal.aborted) return
      if (!page.profile || view.epoch !== page.epoch || view.version !== page.version) {
        update(current => newest(owner, current.head))
        refresh()
        setStatus('failed')
        return
      }
      verified(page.turns)
      // A second scroll event can arrive after the response but before
      // React has committed the next cursor. Consume this boundary once.
      available.current = undefined
      update(current => prepend(current, before, page))
      setStatus('idle')
    } catch (error) {
      if (controller.signal.aborted) return
      if (accessLost(error)) {
        update(current => newest(owner, current.head))
        refresh()
      }
      setStatus('failed')
    } finally {
      if (flight.current === controller) flight.current = undefined
    }
  }
  // A withdrawal can change an original assignment far outside the live
  // page. Re-read just that boundary, without replaying the command.
  async function recheck(id: string, latest?: InkView) {
    const signal = checks.current?.signal
    const index = history.turns.findIndex(turn => turn.id === id)
    const next = history.turns[index + 1]
    if (!signal || signal.aborted || index < 0 || !next || !latest || !view ||
      latest.epoch !== view.epoch || latest.version !== view.version || latest.turns.some(turn => turn.id === id)) return
    let found: InkTurn | undefined
    try {
      const original = history.turns[index]
      if (original.stamp) {
        const delta = await inkApi.checkHistory({ epoch: latest.epoch, items: [{ id, stamp: original.stamp }] }, signal)
        if (signal.aborted) return
        if (delta.epoch === latest.epoch && delta.version === latest.version) {
          verified([original, ...delta.changed])
          update(current => applyDelta(current, new Map([[id, original]]), delta))
          return
        }
      } else {
        const page = await inkApi.view(signal, next.id)
        if (page.profile && page.epoch === latest.epoch && page.version === latest.version) {
          found = page.turns.find(turn => turn.id === id)
        }
      }
    } catch {
      // Discard the stale action when its current state can't be verified.
    }
    if (signal.aborted) return
    update(current => {
      if (current.owner !== owner || current.head?.epoch !== latest.epoch || current.head.version !== latest.version ||
        current.head.turns.some(turn => turn.id === id)) return current
      if (!found) return newest(owner, current.head)
      return { ...current, turns: current.turns.map(turn => turn.id === id ? found : turn) }
    })
  }
  return { persisted, unread, recheck, watchHistory: scanner.watch, older: before && status !== 'loading' ? older : undefined,
    loadingOlder: status === 'loading', olderFailed: status === 'failed' }
}
