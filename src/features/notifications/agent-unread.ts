import { useSyncExternalStore } from 'react'

type Entry = { id: string; session: string; at: number; unread: boolean }
type Ledger = { cursor?: string; floor?: string; entries: Entry[] }
const empty = new Set<string>() as ReadonlySet<string>
const snapshots = new Map<string, { ledger: Ledger; unread: ReadonlySet<string> }>()
const subscribers = new Set<() => void>()
const key = (owner: string) => 'chevoink:agent:notification-ledger:' + owner
function read(owner: string): Ledger {
  try {
    const value = localStorage.getItem(key(owner))
    if (value) return JSON.parse(value) as Ledger
  } catch { /* Private storage may be unavailable. */ }
  return snapshots.get(owner)?.ledger ?? { entries: [] }
}
function publish(owner: string, ledger: Ledger) {
  snapshots.set(owner, { ledger, unread: new Set(ledger.entries.filter(row => row.unread).map(row => row.session)) })
  subscribers.forEach(listener => listener())
}
function load(owner: string) {
  if (!snapshots.has(owner)) {
    const ledger = read(owner)
    snapshots.set(owner, { ledger, unread: new Set(ledger.entries.filter(row => row.unread).map(row => row.session)) })
  }
  return snapshots.get(owner)!
}
function storage(event: StorageEvent) {
  if (event.key?.startsWith('chevoink:agent:notification-ledger:')) {
    const owner = event.key.slice('chevoink:agent:notification-ledger:'.length)
    if (snapshots.has(owner)) publish(owner, read(owner))
  }
}
function subscribe(listener: () => void) {
  if (!subscribers.size) window.addEventListener('storage', storage)
  subscribers.add(listener)
  return () => {
    subscribers.delete(listener)
    if (!subscribers.size) window.removeEventListener('storage', storage)
  }
}
export function useAgentUnreadSessions(owner?: string | null): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => owner ? load(owner).unread : empty, () => empty)
}
export function useAgentUnread(owner?: string | null) {
  return useAgentUnreadSessions(owner).size > 0
}
async function edit<T>(owner: string, change: (ledger: Ledger) => T): Promise<T> {
  const commit = () => {
    const ledger = read(owner)
    const result = change(ledger)
    try { localStorage.setItem(key(owner), JSON.stringify(ledger)) } catch { /* In-memory owner scope. */ }
    publish(owner, ledger)
    return result
  }
  return navigator.locks ? navigator.locks.request(key(owner), commit) : commit()
}
export const agentNoticeCursor = (owner: string) => load(owner).ledger.cursor
export const agentNoticeFloor = (owner: string) => load(owner).ledger.floor
export function rememberAgentNotice(owner: string, item: Omit<Entry, 'unread'>, viewed: boolean, active: () => boolean) {
  return edit(owner, ledger => {
    if (!active() || ledger.entries.some(row => row.id === item.id)) return false
    ledger.entries.push({ ...item, unread: !viewed })
    // Keep unread rows plus the short overlap window of read delivery receipts.
    const cutoff = Date.now() - 5 * 60_000
    ledger.entries = ledger.entries.filter(row => row.unread || row.at >= cutoff)
    return true
  })
}
export function advanceAgentNoticeCursor(owner: string, cursor: string, active: () => boolean) {
  return edit(owner, ledger => { if (active()) { ledger.floor ??= cursor; if (!ledger.cursor || cursor > ledger.cursor) ledger.cursor = cursor } })
}
export function markAgentSessionRead(owner: string, session: string, active: () => boolean) {
  if (!load(owner).unread.has(session)) return Promise.resolve()
  return edit(owner, ledger => {
    if (active()) for (const row of ledger.entries) if (row.session === session) row.unread = false
  })
}
