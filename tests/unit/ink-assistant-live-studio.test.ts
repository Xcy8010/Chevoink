// @vitest-environment jsdom
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLiveConfiguration } from '@/app/live-configuration'
import { listenInkStudio, observeInkPlanWrites, publishInkStudio, wakeInkConversation } from '@/features/ink-assistant/ink-studio-sync'
import { newerBookTitle, newerTaskTitles } from '@/features/ink-assistant/ink-studio-titles'
import { useAgentStore } from '@/features/studio/agent/agentStore'
import type { AgentSession, Novel } from '../../shared/contracts'
import type { AgentTaskWindowState } from '@/features/studio/lib/workspace-types'
import type { NovelFormState } from '@/features/studio/types'

const account = 'owner'
const tick = (ms = 300) => vi.advanceTimersByTimeAsync(ms)
const clients: QueryClient[] = []
const disposers: (() => void)[] = []
function isolated() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  clients.push(client)
  return client
}
function observe(client: QueryClient, key: readonly unknown[], next = vi.fn(async () => 'current')) {
  client.setQueryData(key, 'original')
  const observer = new QueryObserver(client, { queryKey: key, queryFn: next })
  disposers.push(observer.subscribe(() => undefined))
  return next
}
function listen(client: QueryClient, owner = account) {
  const live = listenInkStudio(client, owner)
  disposers.push(live.stop)
  return (id: string, args: object = { sessionId: 's' }) => live.receive(JSON.stringify({ id, ...args }))
}
const sessionKey = ['agent', 'sessions', 'workspace-navigation']
const booksKey = ['studio', 'my-novels']
const queueKey = ['agent-queue', 's']
const store = useAgentStore.getState()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', undefined)
})
afterEach(() => {
  cleanup()
  for (const stop of disposers.splice(0)) stop()
  for (const client of clients.splice(0)) client.clear()
  useAgentStore.setState(store, true)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('live Studio receipt reconciliation', () => {
  it('refreshes only the matching open plan folder for local and streamed writes without an Agent session', async () => {
    const client = isolated()
    const folder = vi.fn(), otherBook = vi.fn(), otherAccount = vi.fn()
    const stop = observeInkPlanWrites(client, account, 'n', folder)
    disposers.push(stop, observeInkPlanWrites(client, account, 'other', otherBook),
      observeInkPlanWrites(client, 'other', 'n', otherAccount))
    const quiet = [observe(client, sessionKey), observe(client, booksKey), observe(client, queueKey),
      observe(client, ['studio', 'n']), observe(client, ['studio-chapter', 'n', 'chapter'])]
    const notify = listen(client)
    const saved = { text: '', planSaved: { novelId: 'n' } }
    expect(publishInkStudio(client, 'other', 'wrong-owner', saved)).toBe(false)
    expect(publishInkStudio(client, account, 'failed', { text: '', failure: 'refused' })).toBe(false)
    notify('malformed', { planSaved: true })
    notify('invalid', { planSaved: 'n', novelId: 'n' })
    notify('path', { planSaved: true, novelId: '../n' })
    await tick()
    expect(folder).not.toHaveBeenCalled()
    expect(publishInkStudio(client, account, 'command', saved)).toBe(true)
    notify('commit', { planSaved: true, novelId: 'n' })
    await tick()
    expect(folder).toHaveBeenCalledOnce()
    publishInkStudio(client, account, 'command', saved)
    notify('commit', { planSaved: true, novelId: 'n' })
    await tick()
    expect(folder).toHaveBeenCalledOnce()
    notify('another', { planSaved: true, novelId: 'n' })
    await tick()
    expect(folder).toHaveBeenCalledTimes(2)
    stop()
    notify('closed', { planSaved: true, novelId: 'n' })
    await tick()
    expect(folder).toHaveBeenCalledTimes(2)
    for (const read of [otherBook, otherAccount, ...quiet]) expect(read).not.toHaveBeenCalled()
  })

  it('drains a plan-only burst queued during a slow earlier refresh, dropping it on logout', async () => {
    const client = isolated()
    const folder = vi.fn()
    disposers.push(observeInkPlanWrites(client, account, 'n', folder))
    let finish!: (result: string) => void
    observe(client, queueKey, vi.fn(() => new Promise<string>(resolve => { finish = resolve })))
    const notify = listen(client)
    notify('queue')
    await tick()
    notify('one', { planSaved: true, novelId: 'n' })
    notify('two', { planSaved: true, novelId: 'n' })
    finish('updated')
    await tick()
    expect(folder).toHaveBeenCalledOnce()
    notify('old', { planSaved: true, novelId: 'n' })
    listen(client, 'other')
    await tick()
    expect(folder).toHaveBeenCalledOnce()
  })

  it('coalesces 500 mixed, duplicate and reversed signals without reading any manuscript or unrelated active conversation', async () => {
    const client = isolated()
    const recent = observe(client, sessionKey)
    const books = observe(client, booksKey)
    const status = observe(client, ['agent', 'sessions', 'run-status', ['s']])
    const queue = observe(client, queueKey)
    const quiet = [observe(client, ['agent-queue', 'other']), observe(client, ['studio', 'n']),
      observe(client, ['studio-chapter', 'n', 'chapter']), observe(client, ['agent', 'sessions', 'mobile-history', 'someone-else'])]
    const notify = listen(client)
    for (let i = 499; i >= 0; i--) {
      notify('change-' + (i % 200))
      wakeInkConversation(client, 's')
    }
    await tick(49)
    expect(queue).not.toHaveBeenCalled()
    await tick(1)
    for (const read of [recent, status, queue]) expect(read).toHaveBeenCalledOnce()
    for (let i = 0; i < 200; i++) notify('change-' + i)
    await tick()
    expect(queue).toHaveBeenCalledOnce()
    expect(books).not.toHaveBeenCalled()
    for (const read of quiet) expect(read).not.toHaveBeenCalled()
  })

  it('invalidates me before deriving books and limits skill updates to the signalled work', async () => {
    const client = isolated()
    const me = ['community', 'me']
    const read = observe(client, me)
    const books = observe(client, booksKey, vi.fn(() => client.fetchQuery({ queryKey: me, queryFn: read, staleTime: 30_000 })))
    const styles = observe(client, ['studio', 'n', 'style-learning'])
    const assignments = observe(client, ['agent', 'model-assignments', 'novel:n', 'scope'])
    const global = observe(client, ['agent', 'model-assignments', 'global'])
    const configuration = observe(client, ['agent', 'window-configuration', 'saved'])
    const draft = observe(client, ['agent', 'window-configuration', 'draft:n:local'])
    const other = observe(client, ['studio', 'other', 'skills'])
    const queue = observe(client, queueKey)
    const notify = listen(client)
    notify('created', { library: true, novelId: 'n', created: true })
    notify('rename', { library: true, novelId: 'n' })
    await tick()
    for (const fn of [books, read, styles, assignments, global, configuration]) expect(fn).toHaveBeenCalledOnce()
    expect(draft).not.toHaveBeenCalled()
    expect(other).not.toHaveBeenCalled()
    expect(queue).not.toHaveBeenCalled()
    expect(client.getQueryData(booksKey)).toBe('current')
  })

  it('refreshes the visible account badge when message and library signals share a batch without a book list', async () => {
    const client = isolated()
    const badge = observe(client, ['community', 'me'])
    const messages = observe(client, ['community', 'messages', 'thread'])
    const notify = listen(client)
    notify('a', { library: true, novelId: 'n' })
    notify('b', { messages: true })
    await tick()
    expect(badge).toHaveBeenCalledOnce()
    expect(messages).toHaveBeenCalledOnce()
  })

  it('waits out a stale initial GET and drains just one trailing burst while the replacement is in flight', async () => {
    const client = isolated()
    let first!: (result: string) => void
    let second!: (result: string) => void
    const read = vi.fn(async () => 'latest')
      .mockImplementationOnce(() => new Promise(resolve => { first = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { second = resolve }))
    const observer = new QueryObserver(client, { queryKey: queueKey, queryFn: read })
    disposers.push(observer.subscribe(() => undefined))
    const notify = listen(client)
    notify('phase-2')
    await tick()
    expect(read).toHaveBeenCalledOnce()
    first('before')
    await tick(1)
    expect(read).toHaveBeenCalledTimes(2)
    for (let i = 0; i < 100; i++) notify('extra-' + i)
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    second('intermediate')
    await tick()
    expect(read).toHaveBeenCalledTimes(3)
    expect(client.getQueryData(queueKey)).toBe('latest')
  })

  it('batches reconnect, foreground and a missed hidden hint, ignoring closed connections and malformed input', async () => {
    const client = isolated()
    const queue = observe(client, queueKey)
    const books = observe(client, booksKey)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const sources: Array<EventTarget & { close: () => void; onopen?: () => void }> = []
    vi.stubGlobal('EventSource', vi.fn(function () {
      const source = Object.assign(new EventTarget(), { close: vi.fn() })
      sources.push(source)
      return source
    }))
    const live = renderHook(() => useLiveConfiguration(client, 'authenticated', account))
    const signal = (index: number, data: string) => sources[index].dispatchEvent(new MessageEvent('ink-studio', { data }))
    sources[0].onopen?.()
    signal(0, JSON.stringify({ id: 'invalid', sessionId: '../' }))
    signal(0, 'not-json')
    await tick()
    expect(queue).not.toHaveBeenCalled()
    signal(0, JSON.stringify({ id: 'start', sessionId: 's' }))
    await tick()
    expect(queue).toHaveBeenCalledOnce()
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    signal(0, JSON.stringify({ id: 'ghost', sessionId: 's' }))
    await tick()
    expect(queue).toHaveBeenCalledOnce()
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    sources[1].onopen?.()
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('pageshow'))
    await tick()
    expect(queue).toHaveBeenCalledTimes(2)
    expect(books).toHaveBeenCalledOnce()
    signal(0, JSON.stringify({ id: 'late', sessionId: 's' }))
    await tick()
    expect(queue).toHaveBeenCalledTimes(2)
    signal(1, JSON.stringify({ id: 'before-switch', sessionId: 's' }))
    live.unmount()
    await tick()
    expect(queue).toHaveBeenCalledTimes(2)
  })

  it('broadcasts IDs only, scopes messages and badges to the same account, and never refreshes another login', async () => {
    const records: string[] = []
    const channels = new Set<Bus>()
    class Bus {
      onmessage?: (event: { data: string }) => void
      constructor(public name: string) { channels.add(this) }
      close() { channels.delete(this) }
      postMessage(data: string) {
        records.push(data)
        for (const peer of channels) if (peer.name === this.name && peer !== this) peer.onmessage?.({ data })
      }
    }
    vi.stubGlobal('BroadcastChannel', Bus)
    const [a, b, other] = [isolated(), isolated(), isolated()]
    const both = [a, b].flatMap(client => [observe(client, ['community', 'conversations']),
      observe(client, ['community', 'messages', 't']), observe(client, ['community', 'interaction-badges']),
      observe(client, ['site-content', 'announcement-inbox', account])])
    const unrelated = [observe(a, queueKey), observe(a, ['site-content', 'announcement-inbox', 'other']),
      observe(other, ['community', 'conversations']), observe(b, sessionKey)]
    listen(a)
    listen(b)
    listen(other, 'other')
    expect(publishInkStudio(a, 'other', 'cmd-1', { text: '', messagesChanged: true })).toBe(false)
    publishInkStudio(a, account, 'cmd-1', { text: 'private content', messagesChanged: true })
    await tick()
    expect(records.map(text => JSON.parse(text))).toEqual([{ id: 'cmd-1', messages: true }])
    for (const read of both) expect(read).toHaveBeenCalledOnce()
    for (const read of unrelated) expect(read).not.toHaveBeenCalled()
    const target = observe(b, queueKey)
    publishInkStudio(a, account, 'cmd-2', { text: '私密标题', component: { kind: 'session', sessionId: 's', novelId: 'n' } })
    await tick()
    expect(target).toHaveBeenCalledOnce()
    expect(records[1]).not.toContain('私密标题')
    const folder = vi.fn(), privateFolder = vi.fn()
    disposers.push(observeInkPlanWrites(b, account, 'n', folder), observeInkPlanWrites(other, 'other', 'n', privateFolder))
    publishInkStudio(a, account, 'cmd-3', { text: '私密计划', planSaved: { novelId: 'n' } })
    await tick()
    expect(JSON.parse(records[2])).toEqual({ id: 'cmd-3', novelId: 'n', planSaved: true })
    expect(folder).toHaveBeenCalledOnce()
    expect(privateFolder).not.toHaveBeenCalled()
  })
})

it('merges newer titles without replacing the current work, draft, or an independently edited field', () => {
  const current = { id: 'n', author: { id: account }, title: '旧名', displayTitle: null, updatedAt: '2026-01-01' } as Novel
  const form = { title: '旧名', displayTitle: '', summary: '刚刚输入' } as NovelFormState
  const remote = { ...current, title: '新名', updatedAt: '2026-01-02' }
  expect(newerBookTitle(current, form, remote, account)?.form).toEqual({ ...form, title: '新名' })
  expect(newerBookTitle(current, { ...form, title: '手动改名' }, remote, account)).toBeUndefined()
  expect(newerBookTitle(current, form, remote, 'other')).toBeUndefined()
  expect(newerBookTitle(remote, { ...form, title: '新名' }, current, account)).toBeUndefined()
  const task = { id: 'local', sessionId: 's', prompt: '草稿', title: '旧名', updatedAt: current.updatedAt } as AgentTaskWindowState
  const row = { id: 's', novelId: 'n', userId: account, title: '新名', updatedAt: remote.updatedAt } as AgentSession
  const tasks = [task]
  expect(newerTaskTitles(tasks, [row], account, 'n')).toEqual([{ ...task, title: '新名', updatedAt: remote.updatedAt }])
  expect(newerTaskTitles(tasks, [row], account, 'other')).toBe(tasks)
})

it('fills a verified sender that arrives after the live prompt, preserving text, order and the current session', () => {
  const original = { id: 'msg', runId: 'run', liveInput: true, createdAt: '2026-01-01', role: 'user', parts: [] } as const
  const item = { ...original, parts: [] }
  useAgentStore.setState({ loadedSessionId: 's', messages: [item] })
  const annotated = { ...item, inkSender: '小墨' }
  store.mergeLiveInputs('other', [annotated])
  expect(useAgentStore.getState().messages[0]).toBe(item)
  store.mergeLiveInputs('s', [annotated, annotated])
  const saved = useAgentStore.getState().messages
  expect(saved).toEqual([annotated])
  store.mergeLiveInputs('s', [annotated])
  expect(useAgentStore.getState().messages).toBe(saved)
})
