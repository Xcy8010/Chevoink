// @vitest-environment jsdom
import { createElement, type PropsWithChildren } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InkTurn, InkView } from '../../shared/contracts/ink-assistant'
import { ApiClientError } from '../../src/app/api-client'
import { inkApi } from '../../src/features/ink-assistant/ink-client'
import * as context from '../../src/features/ink-assistant/ink-context'
import { useInkThread } from '../../src/features/ink-assistant/use-ink-thread'
import { useInkHistory } from '../../src/features/ink-assistant/thread/use-ink-history'
import { useInkDraftScope, type DraftScope } from '../../src/features/ink-assistant/thread/use-ink-draft'
import { messageActions } from '../../src/features/ink-assistant/thread/chat-actions.js'
import { transcript } from '../../src/features/ink-assistant/thread/transcript'

function turn(i: number): InkTurn {
  return { id: 't' + i, at: new Date(1660990000000 + i * 60000).toISOString(), message: '来信 ' + i, reply: { text: '回信 ' + i } }
}
function page(start: number, length = 50): InkView {
  return {
    epoch: 1, version: 5, profile: { name: '小墨', look: 'ink' }, silence: null, inbox: { epoch: 1, received: 2, seen: 2 },
    history: start ? { before: 't' + start } : {}, turns: Array.from({ length }, (_, i) => turn(start + i)),
  }
}
function scope() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const wrapper = ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client }, children)
  return { client, wrapper, refresh: vi.fn() }
}
function stamped(start: number, length = 50) {
  const view = page(start, length)
  view.turns.forEach(turn => { turn.stamp = turn.id + '-stamp' })
  return view
}
function open(head = page(50), draft?: DraftScope) {
  const { client, wrapper, refresh } = scope()
  const read = vi.spyOn(inkApi, 'view').mockResolvedValue(page(25, 25))
  const hook = renderHook(({ owner, head, updated }) => useInkHistory(owner, head, refresh, draft, updated), {
    wrapper, initialProps: { owner: 'a', head, updated: 0 }, reactStrictMode: true,
  })
  const replace = (next: InkView, owner = 'a', updated = 0) => hook.rerender({ owner, head: next, updated })
  const load = () => act(async () => { await hook.result.current.older?.() })
  return { ...hook, client, refresh, read, replace, load, ids: () => [...hook.result.current.persisted.keys()] }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('an open conversation has one live page and a contiguous archive', () => {
  it('keeps the pushed-off boundary during a slow page, deduplicates taps and stops at the supplied end', async () => {
    const ui = open()
    let finish!: (value: InkView) => void
    ui.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    act(() => { const load = ui.result.current.older!; void load(); void load() })
    expect(ui.result.current.loadingOlder).toBe(true)
    expect(ui.read).toHaveBeenCalledOnce()
    ui.replace(page(52))
    await act(async () => { finish(page(25, 26)) })
    expect(ui.ids()).toEqual(page(25, 77).turns.map(t => t.id))
    ui.read.mockResolvedValueOnce(page(0, 25))
    await ui.load()
    expect(ui.read.mock.calls.map(([, before]) => before)).toEqual(['t50', 't25'])
    expect(ui.result.current.older).toBeUndefined()
    ui.replace(page(53))
    expect(ui.ids()).toHaveLength(103)
    expect(ui.read).toHaveBeenCalledTimes(2)
    ui.replace(page(140))
    expect(ui.ids()[0]).toBe('t140')
    ui.read.mockResolvedValueOnce(page(115, 25)).mockResolvedValueOnce(page(90, 25))
    await ui.load()
    await ui.load()
    expect(ui.ids()).toEqual(page(0, 190).turns.map(t => t.id))
    expect(ui.result.current.older).toBeUndefined()
  })

  it('uses the legacy forty-turn fallback only in the absence of history metadata', async () => {
    const ui = open({ ...page(40, 40), history: undefined })
    ui.read.mockResolvedValueOnce({ ...page(0, 40), history: undefined })
    await ui.load()
    ui.read.mockResolvedValueOnce({ ...page(0, 0), history: undefined })
    await ui.load()
    expect(ui.read.mock.calls.map(([, id]) => id)).toEqual(['t40', 't0'])
    expect(ui.ids()).toHaveLength(80)
    expect(ui.result.current.older).toBeUndefined()
    ui.replace(page(0, 40))
    expect(ui.result.current.older).toBeUndefined()
  })

  it('consumes a successful cursor before another scroll can reuse its previous callback', async () => {
    const ui = open()
    const stale = ui.result.current.older!
    await act(async () => { await stale(); await stale() })
    await act(async () => { await stale() })
    expect(ui.read).toHaveBeenCalledOnce()
    expect(ui.ids()[0]).toBe('t25')
    ui.read.mockResolvedValueOnce(page(0, 25))
    await ui.load()
    expect(ui.read.mock.calls.map(([, before]) => before)).toEqual(['t50', 't25'])
    expect(ui.result.current.older).toBeUndefined()
  })

  it('retains a verified range across window changes and a new look, never across a reset or another session', async () => {
    const draft = renderHook(() => useInkDraftScope('a', 1)).result.current
    const first = open(stamped(50), draft)
    first.read.mockResolvedValueOnce(stamped(25, 25))
    await first.load()
    expect(first.read).toHaveBeenCalledOnce()
    first.read.mockRestore()
    first.unmount()
    const next = open(stamped(52), draft)
    expect(next.ids()[0]).toBe('t25')
    next.replace({ ...stamped(52), profile: { name: '大肥鱼', look: 'fish' }, version: 6 })
    expect(next.ids()[0]).toBe('t25')
    expect(next.read).not.toHaveBeenCalled()
    next.replace({ ...stamped(52), epoch: 2 })
    expect(next.ids()[0]).toBe('t52')
    expect(open(stamped(52)).ids()[0]).toBe('t52')
  })

  it('drops the in-memory archive after a two-minute absence', async () => {
    vi.useFakeTimers()
    const draft = renderHook(() => useInkDraftScope('a', 1)).result.current
    const first = open(stamped(50), draft)
    first.read.mockResolvedValueOnce(stamped(25, 25))
    await first.load()
    expect(first.ids()[0]).toBe('t25')
    first.read.mockRestore()
    first.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    const reopened = open(stamped(50), draft)
    expect(reopened.ids()[0]).toBe('t50')
    expect(reopened.read).not.toHaveBeenCalled()
  })

  it('checks only stale visible ids, applies changes and missing turns once without fetching old pages', async () => {
    vi.useFakeTimers()
    const head = stamped(50)
    const ui = open(head)
    ui.read.mockResolvedValueOnce(stamped(25, 25))
    const edited = { ...turn(26), stamp: 'new', reactions: { ink: { revision: 3, emoji: '👍' } } }
    const delta = { epoch: 1, version: 5, inbox: head.inbox, changed: [edited, turn(81)], missing: ['t30', 't31'] }
    const check = vi.spyOn(inkApi, 'checkHistory').mockResolvedValue(delta)
    await ui.load()
    ui.result.current.watchHistory(['t26', 't26', 't30', 't81'])
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(check).not.toHaveBeenCalled()
    ui.replace(head, 'a', Date.now())
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(check.mock.calls.map(([item]) => item)).toEqual([{ epoch: 1,
      items: [{ id: 't26', stamp: 't26-stamp' }, { id: 't30', stamp: 't30-stamp' }] }])
    expect(ui.result.current.persisted.get('t26')).toEqual(edited)
    expect(ui.result.current.persisted.get('t81')?.stamp).toBe('t81-stamp')
    expect(ui.ids()).not.toContain('t30')
    expect(ui.ids()).toContain('t31')
    ui.result.current.watchHistory([])
    await act(async () => { await vi.advanceTimersByTimeAsync(100_000) })
    expect(check).toHaveBeenCalledOnce()
    ui.result.current.watchHistory(['t26'])
    check.mockRejectedValueOnce(new ApiClientError('denied', 403))
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(ui.ids()[0]).toBe('t50')
    expect(ui.refresh).toHaveBeenCalledOnce()
    expect(ui.read).toHaveBeenCalledOnce()
  })

  it('rechecks an old withdrawal by stamp and never reads its page again', async () => {
    const head = stamped(50)
    const ui = open(head)
    ui.read.mockResolvedValueOnce(stamped(25, 25))
    await ui.load()
    const changed = { ...turn(28), stamp: 'done', reply: { text: '已撤回。' } }
    const check = vi.spyOn(inkApi, 'checkHistory').mockResolvedValue({
      epoch: 1, version: 5, inbox: head.inbox, changed: [changed], missing: [],
    })
    await act(async () => { await ui.result.current.recheck('t28', head) })
    expect(check).toHaveBeenCalledOnce()
    expect(ui.result.current.persisted.get('t28')).toEqual(changed)
    expect(ui.read).toHaveBeenCalledOnce()
  })

  it('aborts an outstanding visibility check when the account changes and ignores its late results', async () => {
    vi.useFakeTimers()
    const head = stamped(50)
    const ui = open(head)
    ui.read.mockResolvedValueOnce(stamped(25, 25))
    await ui.load()
    const delta = { epoch: 1, version: 5, inbox: head.inbox, changed: [turn(26)], missing: [] }
    let finish!: (value: typeof delta) => void
    const check = vi.spyOn(inkApi, 'checkHistory').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    ui.result.current.watchHistory(['t26'])
    await act(async () => { await vi.advanceTimersByTimeAsync(90_100) })
    ui.replace(stamped(50), 'b')
    expect(check.mock.calls[0][1]?.aborted).toBe(true)
    await act(async () => { finish(delta) })
    expect(ui.ids()[0]).toBe('t50')
    expect(ui.refresh).not.toHaveBeenCalled()
  })

  it.each(['owner', 'epoch', 'version'])('drops late pages on a change of %s', async field => {
    const ui = open()
    let finish!: (value: InkView) => void
    ui.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    act(() => { void ui.result.current.older!() })
    const incoming = page(50)
    if (field !== 'owner') incoming[field as 'epoch' | 'version']++
    ui.replace(incoming, field === 'owner' ? 'b' : 'a')
    expect(ui.read.mock.calls[0][0]?.aborted).toBe(true)
    await act(async () => { finish(page(25, 25)) })
    expect(ui.ids()[0]).toBe('t50')
    expect(ui.result.current.loadingOlder).toBe(false)
  })

  it('retries a transient history failure explicitly and discards stale excerpts on access loss or edits', async () => {
    const ui = open()
    ui.read.mockRejectedValueOnce(new Error('offline'))
    await ui.load()
    expect(ui.result.current.olderFailed).toBe(true)
    await ui.load()
    expect(ui.ids()[0]).toBe('t25')
    ui.read.mockRejectedValueOnce(new ApiClientError('gone', 403))
    await ui.load()
    expect(ui.ids()[0]).toBe('t50')
    expect(ui.refresh).toHaveBeenCalledOnce()
    await ui.load()
    const queryKey = ['studio-chapter', 'work', 'chapter']
    ui.client.setQueryData(queryKey, {})
    await act(async () => { await ui.client.invalidateQueries({ queryKey }) })
    expect(ui.ids()[0]).toBe('t50')
    expect(ui.refresh).toHaveBeenCalledTimes(2)
  })

  it('catches up once when identity saw a delivery missing from an idle thread', async () => {
    const { wrapper, refresh } = scope()
    const head = page(50)
    const state = { owner: 'a', identity: head, updated: vi.fn(), refresh } as unknown as context.InkSessionState
    vi.spyOn(context, 'useInk').mockReturnValue(state)
    const read = vi.spyOn(inkApi, 'view').mockResolvedValue(head)
    const ui = renderHook(useInkThread, { wrapper })
    await waitFor(() => expect(ui.result.current.turns).toHaveLength(50))
    const incoming = { ...page(51), inbox: { ...head.inbox, received: 3 } }
    read.mockResolvedValue(incoming)
    state.identity = incoming
    ui.rerender()
    await waitFor(() => expect(ui.result.current.turns.at(-1)?.id).toBe('t100'))
    ui.rerender()
    expect(read.mock.calls.map(([, id]) => id)).toEqual([undefined, undefined])
  })

  it('refreshes only the live head and checks a withdrawn older assignment without repeating the command', async () => {
    const { client, wrapper, refresh } = scope()
    const head = page(50)
    const state = { owner: 'a', identity: head, updated: vi.fn(), refresh } as unknown as context.InkSessionState
    vi.spyOn(context, 'useInk').mockReturnValue(state)
    const read = vi.spyOn(inkApi, 'view').mockResolvedValue(head)
    const send = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '已撤回。' })
    const ui = renderHook(useInkThread, { wrapper })
    await waitFor(() => expect(ui.result.current.turns).toHaveLength(50))
    read.mockResolvedValueOnce(page(25, 25))
    await act(async () => { await ui.result.current.older!() })
    read.mockResolvedValue(page(52))
    await act(async () => { await client.invalidateQueries({ queryKey: ['ink', 'a'] }) })
    await waitFor(() => expect(ui.result.current.turns).toHaveLength(77))
    expect(read.mock.calls.map(([, id]) => id)).toEqual([undefined, 't50', undefined])
    const changed = page(10, 25)
    changed.turns[24].reply = { text: '已撤回。' }
    read.mockResolvedValueOnce(page(53)).mockResolvedValueOnce(changed)
    act(() => {
      expect(ui.result.current.send({ kind: 'withdraw', deliveryId: 't34' })).toBe(true)
      expect(ui.result.current.send({ kind: 'withdraw', deliveryId: 't34' })).toBe(false)
    })
    expect(ui.result.current.sending).toBe(true)
    await waitFor(() => expect(ui.result.current.sending).toBe(false))
    expect(read.mock.calls.slice(-2).map(([, id]) => id)).toEqual([undefined, 't35'])
    expect(ui.result.current.turns.find(t => t.id === 't34')?.reply.text).toBe('已撤回。')
    expect(send).toHaveBeenCalledOnce()
  })
})

function conversation() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
  const thread = document.createElement('div')
  thread.innerHTML = '<header></header><div class="history"><div class="paper"></div></div><footer><textarea></textarea></footer>'
  document.body.append(thread)
  const log = thread.querySelector<HTMLElement>('.history')!, paper = thread.querySelector<HTMLElement>('.paper')!
  const actions = messageActions({ paper, log, thread, name: () => '小墨', input: thread.querySelector('textarea')!,
    onReaction: vi.fn(), onViewport: vi.fn(), openPhoto: vi.fn() })
  const list = transcript(paper, actions, { end: vi.fn(), act: vi.fn(), navigate: vi.fn(), photo: vi.fn() })
  return { list, paper, actions }
}

it('numbers eligible destinations in server order as inline text and updates the ordinal after revocation', () => {
  const { list, paper, actions } = conversation()
  const one = { novelId: 'n2', novelTitle: '来信', sessionId: 's2', title: '第二章' }
  const two = { novelId: 'n1', novelTitle: '归途', sessionId: 's1', title: '第一章' }
  const draw = (options: typeof one[]) => list.render([{ ...turn(3), reply: { text: '你想选哪个？', component: { kind: 'target', options } } }])
  draw([one, two])
  expect(list.find('t3', 'ink')?.textContent).toContain('1. 《来信》「第二章」\n2. 《归途》「第一章」')
  expect(paper.querySelector('.message-options')).toBeNull()
  draw([two])
  expect(list.find('t3', 'ink')?.textContent).toContain('1. 《归途》「第一章」')
  expect(paper.textContent).not.toContain('《来信》')
  list.dispose()
  actions.dispose()
})

it('links a delayed quote across pages, preserves focus and removes excerpts as soon as the parent disappears', () => {
  const { list, paper, actions } = conversation()
  const parent: InkTurn = { ...turn(1), acknowledgement: '我来查查。' }
  const child: InkTurn = { ...turn(2), replyTo: { turnId: parent.id, side: 'ink' } }
  const draw = (turns: InkTurn[]) => list.render(turns, undefined, undefined, undefined, true)
  draw([child])
  const node = list.find(child.id)!
  node.focus()
  expect(node.dataset.topic).toBeUndefined()
  draw([parent, child])
  expect(list.find(parent.id, 'ack')?.textContent).toContain('我来查查。')
  expect(list.find(child.id, 'ack')).toBe(node)
  expect(node.previousElementSibling?.querySelector('.rx-quote-text')?.textContent).toBe('回信 1')
  expect(document.activeElement).toBe(node)
  draw([turn(0), parent, child])
  expect(paper.querySelectorAll('time')).toHaveLength(1)
  expect(paper.querySelector('time')?.dateTime).toBe(turn(0).at)
  expect(node.previousElementSibling?.matches('.rx-quote')).toBe(true)
  expect(node.querySelector('.rx-quote')).toBeNull()
  list.find(parent.id, 'ink')!.querySelector<HTMLElement>('.rx-reply')!.click()
  expect(actions.focusedMessages()?.has('t2:user')).toBe(true)
  actions.hide()
  draw([child])
  expect(node.previousElementSibling).toMatchObject({ hidden: true, textContent: '' })
  expect(node.dataset.topic).toBeUndefined()
  expect(paper.textContent).not.toContain('回信 1')
  list.dispose()
  expect(paper.childElementCount).toBe(0)
  actions.dispose()
})

it('bounds the mounted transcript, keeps the focused bubble and restores a distant message with its original side', () => {
  const { list, paper, actions } = conversation()
  const turns = page(0, 1600).turns
  turns[811].acknowledgement = '我来找找。'
  const log = paper.parentElement!
  Object.defineProperty(log, 'clientHeight', { value: 830 })
  list.render(turns)
  expect(paper.querySelectorAll('[data-msg]').length).toBeLessThan(260)
  expect(paper.querySelectorAll('.history-gap')).toHaveLength(1)
  expect(paper.querySelector('[data-turn="t811"]')).toBeNull()
  const selected = list.find('t811', 'ack')!
  expect(selected.textContent).toContain('我来找找。')
  selected.focus()
  log.scrollTop = 49000
  list.scroll()
  expect(document.activeElement).toBe(selected)
  expect(paper.querySelector('[data-turn="t360"]')).toBeTruthy()
  expect(paper.querySelectorAll('[data-msg]').length).toBeLessThan(260)
  selected.blur()
  list.scroll()
  expect(selected.isConnected).toBe(false)
  expect(list.line('t811:ack')?.textContent).toContain('我来找找。')
  list.render([turn(0)])
  expect(paper.querySelector('.history-gap')).toBeNull()
  expect(list.find('t811')).toBeUndefined()
  expect(paper.querySelectorAll('[data-msg]')).toHaveLength(2)
  list.dispose()
  actions.dispose()
})

it('keeps every row once when a delivery enters a full block before the local outgoing message', () => {
  const { list, paper, actions } = conversation()
  const rows = page(0, 11).turns
  const pending = { ...turn(12), reply: { text: '' }, pending: true }
  list.render([...rows, pending], pending.id)
  const first = list.find('t0')!
  list.render([...rows, turn(11), pending], pending.id)
  expect(list.find('t0')).toBe(first)
  expect(Array.from(paper.querySelectorAll<HTMLElement>('.bubble.user'), b => b.dataset.turn))
    .toEqual(page(0, 13).turns.map(t => t.id))
  expect(paper.querySelectorAll('.waiting')).toHaveLength(0)
  list.dispose()
  actions.dispose()
})

it('links distant replies on demand and revokes a virtualized quote immediately when its source disappears', () => {
  const { list, paper, actions } = conversation()
  const turns = page(0, 640).turns
  const replyTo = { turnId: 't204', side: 'ink' } as const
  turns[310].replyTo = turns[639].replyTo = replyTo
  list.render(turns)
  const child = list.find('t639')!
  expect(child.previousElementSibling?.querySelector('.rx-quote-text')?.textContent).toBe('回信 204')
  expect(paper.querySelector('[data-turn="t310"]')).toBeNull()
  list.find('t204', 'ink')!.querySelector<HTMLElement>('.rx-reply')!.click()
  list.scroll()
  expect(paper.querySelector('[data-turn="t310"]')?.getAttribute('data-topic')).toBe('t204:ink')
  actions.hide()
  list.render(turns.filter(t => t.id !== 't204'))
  expect(child.isConnected).toBe(true)
  expect(child.previousElementSibling).toMatchObject({ hidden: true, textContent: '' })
  expect(child.dataset.topic).toBeUndefined()
  list.dispose()
  actions.dispose()
})

it('renders independent quote rows for both sides, including an outgoing retry and an assistant control card, without copying the quote into a bubble', () => {
  const { list, paper, actions } = conversation()
  const parent = { ...turn(1), reply: { text: '原消息的第一行\n\n' + '很长的测试摘要'.repeat(26) } }
  const user: InkTurn = { ...turn(2), message: '短回复', pending: true, reply: { text: '' }, replyTo: { turnId: parent.id, side: 'ink' } }
  const ink: InkTurn = { id: 'assistant-ref', at: turn(3).at, replyTo: { turnId: parent.id, side: 'user' },
    reply: { text: '你要怎么选择？', component: { kind: 'action', label: '确认执行', detail: '测试详情' } } }
  list.render([parent, user], user.id)
  const bubble = list.find(user.id)!
  const reference = bubble.previousElementSibling as HTMLButtonElement
  expect(reference.classList.contains('rx-quote-user')).toBe(true)
  expect(reference.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(reference.querySelector('.rx-quote-text')?.textContent).toMatch(/^原消息的第一行 很长.*…$/u)
  expect(bubble.textContent).toBe('短回复')
  expect(bubble.querySelector('.rx-quote')).toBeNull()
  expect(bubble.dataset.msg).toBeUndefined()
  list.render([parent, { ...user, pending: false, reply: { text: '', delivery: 'not-sent' } }])
  expect(list.find(user.id)).toBe(bubble)
  expect(bubble.previousElementSibling).toBe(reference)
  expect(reference.hidden).toBe(false)
  list.render([parent, { ...user, pending: false, reply: { text: '确认收到' } }, ink])
  const final = list.find(ink.id, 'ink')!
  const left = final.previousElementSibling as HTMLButtonElement
  expect(left.classList.contains('rx-quote-ink')).toBe(true)
  expect(left.textContent).toBe(parent.message)
  expect(final.textContent).not.toContain(parent.message)
  expect(paper.querySelectorAll('.rx-quote')).toHaveLength(2)
  expect(final.textContent).not.toContain('测试详情')
  const card = final.nextElementSibling!
  expect(card.matches('.bubble.ink.ink-confirm')).toBe(true)
  expect(card.classList.contains('has-options')).toBe(true)
  expect(card.textContent).toContain('测试详情')
  expect(card.querySelector('.rx-react')).toBeNull()
  expect(bubble.previousElementSibling).toBe(reference)
  expect(bubble.querySelector('.rx-reply')).toBeTruthy()
  expect(final.querySelector('.rx-react')).toBeTruthy()
  expect(card.querySelector(':scope > .message-options button')?.textContent).toBe('确认执行')
  reference.click()
  expect(actions.replyTarget()).toEqual({ turnId: parent.id, side: 'ink' })
  expect(paper.parentElement?.parentElement?.querySelector('.rx-stack .rx-chosen')?.textContent).toContain('原消息的第一行')
  actions.hide()
  left.click()
  expect(actions.replyTarget()).toEqual({ turnId: parent.id, side: 'user' })
  actions.hide()
  list.render([{ ...user, pending: false, reply: { text: '确认收到' } }, ink])
  expect(reference.hidden).toBe(true)
  expect(reference.textContent).toBe('')
  expect(left.hidden).toBe(true)
  expect(left.textContent).toBe('')
  reference.click()
  expect(actions.replyTarget()).toBeUndefined()
  list.dispose()
  actions.dispose()
})