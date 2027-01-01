import type { QueryClient, QueryKey } from '@tanstack/react-query'
import type { InkReply } from '../../../shared/contracts/ink-assistant'
import { wakeAgentNotice } from '@/features/notifications/use-agent-notifications'

type Hint = { id: string; novelId?: string; sessionId?: string; runId?: string; throughSeq?: number; library?: true; created?: true; messages?: true; planSaved?: true; contentSaved?: true; chapterId?: string }
const id = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,64}$/u.test(value)
const channels = new WeakMap<QueryClient, ReturnType<typeof connect>>()
const visible = () => document.visibilityState !== 'hidden' && navigator.onLine !== false
const all = '*'

// A workspace can open before the authenticated stream connects. Subscribe
// independently and wake only its plan folder, even without an Agent session.
type PlanObserver = { owner: string; novelId: string; refresh: () => void }
const planObservers = new WeakMap<QueryClient, Set<PlanObserver>>()
export function observeInkPlanWrites(client: QueryClient, owner: string, novelId: string, refresh: () => void) {
  const observers = planObservers.get(client) ?? new Set<PlanObserver>()
  planObservers.set(client, observers)
  const observer = { owner, novelId, refresh }
  observers.add(observer)
  return () => { observers.delete(observer) }
}

type ContentObserver = { owner: string; novelId: string; refresh: (chapters: Set<string>) => void }
const contentObservers = new WeakMap<QueryClient, Set<ContentObserver>>()
export function observeInkContentWrites(client: QueryClient, observer: ContentObserver) {
  const observers = contentObservers.get(client) ?? new Set<ContentObserver>()
  contentObservers.set(client, observers)
  observers.add(observer)
  return () => { observers.delete(observer) }
}

function parse(raw: unknown): Hint | undefined {
  if (typeof raw !== 'string' || raw.length > 512) return
  try {
    const data = JSON.parse(raw)
    if (!data || !id(data.id) || data.novelId !== undefined && !id(data.novelId) ||
      data.sessionId !== undefined && !id(data.sessionId) || data.library !== undefined && data.library !== true ||
      data.messages !== undefined && data.messages !== true ||
      data.contentSaved !== undefined && (data.contentSaved !== true || !data.novelId) ||
      data.chapterId !== undefined && (!id(data.chapterId) || !data.contentSaved) ||
      data.planSaved !== undefined && (data.planSaved !== true || !data.novelId) ||
      data.runId !== undefined && (!id(data.runId) || !id(data.sessionId) || !Number.isSafeInteger(data.throughSeq) || data.throughSeq < 1) ||
      data.created !== undefined && (data.created !== true || !data.novelId || !data.library)) return
    return { id: data.id, novelId: data.novelId, sessionId: data.sessionId, runId: data.runId, throughSeq: data.throughSeq, library: data.library, created: data.created, messages: data.messages, planSaved: data.planSaved, contentSaved: data.contentSaved, chapterId: data.chapterId }
  } catch { return }
}

function batch() {
  return { sessions: new Set<string>(), books: new Set<string>(), plans: new Set<string>(), content: new Map<string, Set<string>>(), navigation: false, messages: false }
}

export function modelPreferenceKey(family: unknown, area: unknown, scope: unknown) {
  return family === 'agent' && (area === 'model-assignments' ||
    area === 'window-configuration' && typeof scope === 'string' && !scope.startsWith('draft:'))
}

// A wake-up is only a hint. The authenticated GET, never the event payload,
// supplies titles, messages and plans. Never reload the chapter or restart a run.
async function refresh(client: QueryClient, owner: string, work: ReturnType<typeof batch>, active: () => boolean) {
  const { sessions, books, plans, navigation } = work
  if (plans.size && active()) for (const observer of planObservers.get(client) ?? []) {
    if (observer.owner === owner && plans.has(observer.novelId)) observer.refresh()
  }
  if (work.content.size && active()) for (const observer of contentObservers.get(client) ?? []) {
    const chapters = work.content.get(observer.novelId)
    if (observer.owner === owner && chapters) observer.refresh(chapters)
  }
  const match = (values: Set<string>, key: unknown) => typeof key === 'string' && (values.has(all) || values.has(key))
  const me = (key: QueryKey) => key.length === 2 && key[0] === 'community' && key[1] === 'me'
  const titles = (key: QueryKey) => key[0] === 'studio' && key[1] === 'my-novels'
  const lists = ([area, key, facet, uid]: QueryKey) =>
    area === 'agent' && key === 'sessions' && (facet !== 'mobile-history' && facet !== 'studio-mobile-search' || uid === owner) ||
    books.size > 0 && (modelPreferenceKey(area, key, facet) || area === 'agent' && key === 'skill-share-invites' || area === 'studio' && match(books, key) &&
      (facet === 'skills' || facet === 'style-learning' || facet === 'research-workbench' || facet === 'memory-graph'))
  const queue = ([area, key]: QueryKey) => area === 'agent-queue' && match(sessions, key)
  const inbox = ([area, key, account]: QueryKey) =>
    area === 'site-content' && key === 'announcement-inbox' && account === owner ||
    area === 'community' && (key === 'conversations' || key === 'messages' || key === 'interactions' ||
      key === 'interaction-badges' || key === 'me' && !books.size)
  async function group(accept: (key: QueryKey) => boolean, booksList = false) {
    // Refetching during an older, initial GET reuses its promise. Wait once,
    // then take a fresh snapshot, independently for queue, library and lists.
    const earlier = client.getQueryCache().findAll({ fetchStatus: 'fetching',
      predicate: query => accept(query.queryKey) || booksList && me(query.queryKey) })
    if (earlier.length) await Promise.allSettled(earlier.map(query => query.promise))
    if (!active()) return
    // A simultaneous message can change the active badge even on a page
    // without a book list. Share its refresh with the derived Studio list.
    const account = booksList && client.invalidateQueries({ queryKey: ['community', 'me'], exact: true,
      refetchType: work.messages ? 'active' : 'none' }, { cancelRefetch: false })
    await Promise.all([account, client.invalidateQueries({ predicate: query => accept(query.queryKey) }, { cancelRefetch: false })])
  }
  const memories = ([area, facet, uid, novelId]: QueryKey) => area === 'studio' &&
    ((facet === 'memory-sets' || facet === 'memory-context') && uid === owner && work.content.has(String(novelId)) ||
      uid === 'memory-graph' && work.content.has(String(facet)))
  await Promise.all([work.content.size > 0 && group(memories), navigation && group(lists), books.size > 0 && group(titles, true),
    sessions.size > 0 && group(queue), work.messages && group(inbox)])
}

function connect(client: QueryClient, owner: string) {
  const seen = new Set<string>()
  let pending = batch()
  let running = false
  let timer: number | undefined
  let earliest = 0
  let stopped = false
  let channel: BroadcastChannel | undefined
  function schedule() {
    if (stopped || running || timer !== undefined || !visible()) return
    timer = window.setTimeout(() => {
      timer = undefined
      if (stopped || !visible()) return
      const work = pending
      pending = batch()
      running = true
      earliest = Date.now() + 250
      void refresh(client, owner, work, () => !stopped && visible()).finally(() => {
        running = false
        if (pending.navigation || pending.sessions.size || pending.messages || pending.plans.size || pending.content.size) schedule()
      })
    }, Math.max(50, earliest - Date.now()))
  }
  function hint(data: Hint, send = false) {
    const key = data.contentSaved ? 'content:' + data.id : data.planSaved ? 'plan:' + data.id : data.id
    if (stopped || seen.has(key)) return
    seen.add(key)
    if (seen.size > 256) seen.delete(seen.values().next().value!)
    if (data.messages) pending.messages = true
    if (data.planSaved && data.novelId) pending.plans.add(data.novelId)
    if (data.contentSaved && data.novelId) {
      const chapters = pending.content.get(data.novelId) ?? new Set<string>()
      if (data.chapterId) chapters.add(data.chapterId)
      pending.content.set(data.novelId, chapters)
    }
    if (!data.messages && !data.planSaved && !data.contentSaved || data.library || data.sessionId) pending.navigation = true
    // Creation wakes the same authoritative list as a manual new book. Its
    // empty local composer is projected from that list, never from an SSE id.
    if (data.library || data.created) pending.books.add(data.novelId ?? all)
    if (data.sessionId) { pending.sessions.add(data.sessionId); wakeAgentNotice(data.runId && data.throughSeq ? { sessionId: data.sessionId, runId: data.runId, throughSeq: data.throughSeq } : undefined) }
    if (send) {
      try { channel?.postMessage(JSON.stringify(data)) } catch { /* SSE and foreground reconciliation still work. */ }
    }
    schedule()
  }
  const receive = (raw: unknown) => {
    const data = parse(raw)
    if (data) hint(data)
  }
  function recover() {
    if (stopped || !visible()) return
    pending.navigation = true
    pending.books.add(all)
    pending.sessions.add(all)
    schedule()
  }
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('chevoink:ink-studio:' + owner)
      channel.onmessage = event => receive(event.data)
    }
  } catch { /* Storage partitioning can disable broadcast. */ }
  window.addEventListener('online', recover)
  window.addEventListener('pageshow', recover)
  document.addEventListener('visibilitychange', recover)
  return {
    owner, receive, recover, hint,
    queue(sessionId: string) { pending.sessions.add(sessionId); schedule() },
    stop() {
      stopped = true
      window.clearTimeout(timer)
      window.removeEventListener('online', recover)
      window.removeEventListener('pageshow', recover)
      document.removeEventListener('visibilitychange', recover)
      channel?.close()
    },
  }
}

export function listenInkStudio(client: QueryClient, owner: string) {
  channels.get(client)?.stop()
  const live = connect(client, owner)
  channels.set(client, live)
  return {
    receive: live.receive, recover: live.recover,
    stop() {
      live.stop()
      if (channels.get(client) === live) channels.delete(client)
    },
  }
}

export function wakeInkConversation(client: QueryClient, sessionId: string) {
  const live = channels.get(client)
  if (!live) return false
  live.queue(sessionId)
  return true
}

export function reconcileInkStudio(client: QueryClient) {
  const live = channels.get(client)
  if (!live) return false
  live.recover()
  return true
}

export function publishInkStudio(client: QueryClient, owner: string, command: string, reply: InkReply) {
  const live = channels.get(client)
  if (!live || live.owner !== owner || !id(command)) return false
  const item = reply.component
  const target = item?.kind === 'task' ? item.target : item
  const library = reply.settingsChanged === 'library' || item?.kind === 'book' || item?.kind === 'applied'
  const sessionId = target && 'sessionId' in target && id(target.sessionId) ? target.sessionId : undefined
  const messages = reply.messagesChanged
  const plan = reply.planSaved?.novelId
  const saved = id(plan)
  if (saved) live.hint({ id: command, novelId: plan, planSaved: true }, true)
  const content = reply.contentSaved
  const written = content && id(content.novelId) && (!content.chapterId || id(content.chapterId))
  if (written) live.hint({ id: command, novelId: content.novelId, chapterId: content.chapterId, contentSaved: true }, true)
  if (!sessionId && !library && !messages) return saved || !!written
  const novelId = target && 'novelId' in target && id(target.novelId) ? target.novelId : undefined
  live.hint({ id: command, novelId, sessionId, ...(library && { library: true }), ...(messages && { messages }) }, true)
  return true
}
