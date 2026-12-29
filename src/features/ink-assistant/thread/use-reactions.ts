import { useLayoutEffect, useMemo, useReducer } from 'react'
import type { InkReaction, InkSource, InkTag, InkTurn } from '../../../../shared/contracts/ink-assistant'
import { inkApi } from '../ink-client'

type Tap = { key: string; emoji: string | null }
type Entry = { target: InkSource; saved: InkTag; taps: Tap[]; stamp?: string }
type Turns = Map<string, InkTurn>

function supersedes(entry: Entry, incoming?: InkTag) {
  if (!incoming || incoming.revision <= entry.saved.revision) return false
  // SSE can show our own first write while a changed selection is queued.
  return incoming.revision !== entry.saved.revision + 1 || incoming.emoji !== entry.taps[0]?.emoji
}

// A redacted reply can retain its turn id while losing all original content
// and tags. Never project a local badge or pending review onto that row.
function replaced(entry: Entry, turn: InkTurn) {
  return entry.stamp && turn.stamp && turn.stamp !== entry.stamp &&
    !turn.message && !turn.image && !turn.attachmentNames?.length && !turn.acknowledgement && !turn.reply.component && !turn.reactions
}

// Writes are ordered per bubble. Only the most recent tap in the conversation
// may start a review, and a new message supersedes it without waiting for it.
function reactionQueue(owner: string, epoch: number, refresh: (broadcast?: boolean) => void, notify: (message: string) => void, redraw: () => void) {
  const entries = new Map<string, Entry>()
  let current: Turns | undefined
  let latest: Tap | undefined
  let timer: number | undefined
  let considering = false
  function interrupt() {
    latest = undefined
    window.clearTimeout(timer)
    if (considering) { considering = false; redraw() }
  }
  async function review(tap: Tap, input: InkReaction) {
    if (latest !== tap || !navigator.onLine) return
    considering = true
    redraw()
    try {
      const result = await inkApi.review(input)
      if (latest === tap && result.ok) refresh(true)
    } catch {
      // The tag was already saved. An unknown review must never be replayed.
      if (latest === tap) refresh()
    } finally {
      if (latest === tap) interrupt()
    }
  }
  async function save(key: string, entry: Entry) {
    const { target, taps } = entry
    try {
      while (taps.length) {
        const tap = taps[0]
        const change = await inkApi.react({ epoch, target, revision: entry.saved.revision, emoji: tap.emoji })
        if (entries.get(key) !== entry) return
        if (!change.tag || change.tag.revision < entry.saved.revision) break
        entry.saved = change.tag
        if (!change.ok) break
        taps.shift()
        if (latest === tap && tap.emoji && change.review === true && change.tag.emoji) {
          const { revision, emoji } = change.tag
          timer = window.setTimeout(() => void review(tap, { epoch, target, revision, emoji }), 380)
        }
      }
    } catch {
      if (entries.get(key) === entry) notify('表情没能送达，稍后再试试。')
    } finally {
      if (entries.get(key) === entry) {
        taps.length = 0
        redraw()
        refresh(true)
      }
    }
  }
  function react(target: InkSource, emoji: string | null) {
    const turn = current?.get(target.turnId)
    if (!turn) return
    const key = owner + ':' + target.turnId + ':' + target.side
    const saved = turn.reactions?.[target.side] ?? { revision: 0, emoji: null }
    const entry: Entry = entries.get(key) ?? { target, saved, taps: [], stamp: turn.stamp }
    if ((entry.taps.at(-1) ?? entry.saved).emoji === emoji) return
    interrupt()
    latest = { key, emoji }
    entries.set(key, entry)
    entry.taps.push(latest)
    redraw()
    if (entry.taps.length === 1) return save(key, entry)
  }

  // An older page or a refetch already in flight may still carry the old
  // value after a successful save. Keep the revision even for a removal.
  function sync(turns: Turns) {
    current = turns
    for (const [key, entry] of entries) {
      const { turnId, side } = entry.target
      const turn = turns.get(turnId)
      const incoming = turn?.reactions?.[side]
      if (turn && !replaced(entry, turn) && !supersedes(entry, incoming)) continue
      if (latest?.key === key) interrupt()
      if (incoming) entries.set(key, { target: entry.target, saved: incoming, taps: [], stamp: turn?.stamp })
      else entries.delete(key)
    }
  }
  function project(turns: Turns) {
    const copy = new Map(turns)
    for (const entry of entries.values()) {
      const { target: { turnId, side }, saved, taps } = entry
      const turn = copy.get(turnId)
      const incoming = turn?.reactions?.[side]
      if (!turn || replaced(entry, turn) || supersedes(entry, incoming)) continue
      const tap = taps.at(-1)
      if (!tap && incoming?.revision === saved.revision) continue
      const tag = tap ? { revision: saved.revision, emoji: tap.emoji } : saved
      copy.set(turnId, { ...turn, reactions: { ...turn.reactions, [side]: tag } })
    }
    return Array.from(copy.values())
  }
  function dispose() {
    current = undefined
    entries.clear()
    considering = false
    interrupt()
  }
  return { react, interrupt, sync, project, dispose, get considering() { return considering } }
}

export function useReactions(owner: string, epoch: number, persisted: Turns, refresh: (broadcast?: boolean) => void, notify: (message: string) => void) {
  const [, redraw] = useReducer(n => n + 1, 0)
  const queue = useMemo(() => reactionQueue(owner, epoch, refresh, notify, redraw), [owner, epoch, refresh, notify])
  useLayoutEffect(() => queue.dispose, [queue])
  useLayoutEffect(() => queue.sync(persisted), [queue, persisted])
  return { react: queue.react, interrupt: queue.interrupt, considering: queue.considering, history: queue.project(persisted) }
}
