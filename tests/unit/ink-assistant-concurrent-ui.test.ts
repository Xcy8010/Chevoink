// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { createElement, useLayoutEffect, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InkComposer } from '@/features/ink-assistant/InkComposer'
import { inkApi } from '@/features/ink-assistant/ink-client'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { useInkThread, type InkThread } from '@/features/ink-assistant/use-ink-thread'
import { useInkDraftScope } from '@/features/ink-assistant/thread/use-ink-draft'
import { messageActions } from '@/features/ink-assistant/thread/chat-actions.js'
import { createInkOutbox } from '@/features/ink-assistant/thread/ink-outbox'
import { useMessageSequence } from '@/features/ink-assistant/thread/use-message-sequence'
import { prepareArrival } from '@/features/ink-assistant/thread/message-motion'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { InkCommand, InkReply, InkSource, InkTurn, InkView } from '../../shared/contracts/ink-assistant'

const at = '2026-12-27T12:00:00.000Z'
const first = { id: 'first', at, reply: { text: '在呢。' } }
const question = { turnId: first.id, side: 'ink' } as const
const prompts = ['你帮我生成一张宇宙的图片', '算了给我生成月亮的图片吧', '算了改成太阳吧', '算了改成星星吧']
function head(epoch = 1): InkView {
  return { epoch, version: 1, profile: { name: '小墨', look: 'ink' }, turns: [first], silence: null,
    inbox: { epoch, received: 1, seen: 1 } }
}
function deferred<T>() {
  let done!: (result: T) => void, fail!: () => void
  const wait = new Promise<T>((resolve, reject) => { done = resolve; fail = () => reject(Error('timeout')) })
  return { wait, done, fail }
}

function session() {
  let current!: InkThread
  let page = head()
  let replyTo: InkSource | undefined
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  const key = (owner: string, epoch: number) => ['ink', owner, 'thread', epoch]
  client.setQueryData(key('writer', 1), page)
  const requests: Array<ReturnType<typeof deferred<InkReply>> & { command: InkCommand }> = []
  vi.spyOn(inkApi, 'execute').mockImplementation(command => {
    const pending = deferred<InkReply>()
    requests.push({ ...pending, command })
    return pending.wait
  })
  const read = vi.spyOn(inkApi, 'view').mockImplementation(async () => page)
  const refresh = vi.fn(), updated = vi.fn(), latest = vi.fn()
  function Window() {
    const thread = useInkThread()
    useLayoutEffect(() => { current = thread })
    return createElement(InkComposer, { thread, latest, processed: vi.fn(), target: () => replyTo })
  }
  function Host({ owner, epoch, full }: { owner: string; epoch: number; full: boolean }) {
    const draft = useInkDraftScope(owner, epoch)
    const value = { owner, draft, identity: head(epoch), refresh, updated, full, binding: { current: null } } as unknown as InkSessionState
    return createElement(QueryClientProvider, { client }, createElement(InkContext.Provider, { value },
      createElement(Window, { key: owner + epoch + full })))
  }
  const ui = render(createElement(Host, { owner: 'writer', epoch: 1, full: false }), { reactStrictMode: true })
  const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '发送消息' })
  const type = (text: string) => fireEvent.change(input(), { target: { value: text } })
  function send(text: string) {
    type(text)
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '发送' })
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    expect(input().value).toBe('')
  }
  function echo(index: number, text?: string): InkTurn {
    const { id, action } = requests[index].command
    if (action.kind !== 'chat') throw Error()
    return { id, at, message: action.text, drawing: action.drawing ?? (index === 0 && action.text === prompts[0] ? { root: id, rank: 0 } : undefined), replyTo: action.replyTo, pending: text === undefined,
      acknowledgement: '我来画。', reply: { text: text ?? '' } }
  }
  async function publish(...turns: InkTurn[]) {
    page = { ...page, inbox: { ...page.inbox, received: page.inbox.received + 1 }, turns: [first, ...turns] }
    client.setQueryData(key('writer', 1), page)
    await waitFor(() => expect(current.view?.inbox.received).toBe(page.inbox.received))
  }
  function change(owner = 'writer', epoch = 1) {
    if (owner !== 'writer' || epoch !== 1) {
      page = head(epoch)
      client.setQueryData(key(owner, epoch), page)
    }
    ui.rerender(createElement(Host, { owner, epoch, full: true }))
  }
  return { requests, type, send, input, echo, publish, change, refresh, client, read,
    target: (source?: InkSource) => { replyTo = source },
    current: () => current, messages: () => current.turns.map(t => t.message).filter(Boolean) }
}

function paper() {
  const thread = document.createElement('div')
  thread.innerHTML = '<header></header><div class="history"><div class="paper"></div></div><footer><textarea></textarea></footer>'
  document.body.append(thread)
  const log = thread.querySelector<HTMLElement>('.history')!, page = thread.querySelector<HTMLElement>('.paper')!
  const actions = messageActions({ thread, log, paper: page, input: thread.querySelector('textarea')!, name: () => '小墨',
    openPhoto: vi.fn(), onReaction: vi.fn(), onViewport: vi.fn() })
  const list = transcript(page, actions, { end: vi.fn(), navigate: vi.fn(), act: vi.fn(), photo: vi.fn() })
  const draw = (ui: InkThread) => list.render(ui.turns, ui.ephemeral, ui.profileChoice, ui.composing, false, ui.considering)
  return { thread, page, draw, list, close() { list.dispose(); actions.dispose(); thread.remove() } }
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('independent assistant messages', () => {
  it('reveals one delivery at a time, even across refetches and an intervening send', () => {
    vi.useFakeTimers()
    const panel = paper()
    const page = head()
    const items = ['介绍和能力', '对了，之前我说错了。', '还有一件事。']
    const replies = items.map((text, i) => ({ id: 'part' + i, at, reply: { text } }))
    page.turns.push(...replies)
    page.unread = replies.map(({ id }, i) => ({ sequence: i + 2, key: id + ':ink' }))
    page.inbox.received = 4
    const outbox = createInkOutbox('writer', 1)
    const hook = renderHook((outgoing?: { id: string; until: number }) =>
      useMessageSequence(outbox, { ...useSyncExternalStore(outbox.subscribe, outbox.read), arrival: outgoing }, page.turns, page), { reactStrictMode: true })
    function check(count: number) {
      const ui = hook.result.current
      panel.list.render(ui.turns, undefined, undefined, ui.composing, false, ui.typing)
      const bubbles = Array.from(panel.page.querySelectorAll('.bubble.ink:not(.waiting)'), node => node.textContent)
      expect(bubbles).toEqual([first.reply.text, ...items.slice(0, count)])
      expect(!!panel.page.querySelector('.waiting')).toBe(count < 3)
      expect(ui.displayed?.received).toBe(count + 1)
    }
    check(1)
    act(() => vi.advanceTimersByTime(350))
    page.inbox.seen = 2
    page.unread = page.unread.slice(1)
    page.turns.push({ id: 'new', at, message: '接着说', reply: { text: '' }, pending: true })
    hook.rerender({ id: 'new', until: Date.now() + 350 })
    expect(hook.result.current.turns.map(row => row.id)).toEqual(['first', 'part0', 'new'])
    act(() => vi.advanceTimersByTime(360))
    check(1)
    act(() => vi.advanceTimersByTime(400))
    check(2)
    hook.rerender()
    check(2)
    act(() => vi.advanceTimersByTime(1200))
    page.turns.pop()
    hook.rerender()
    check(3)
    panel.close()
  })

  it('pauses in a hidden tab, skips seen history and resets the timer on account change', () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const page = head()
    page.turns.push({ id: 'next', at, reply: { text: '补充' } })
    page.inbox = { epoch: 1, received: 2, seen: 0 }
    page.unread = [{ sequence: 1, key: 'first:ink' }, { sequence: 2, key: 'next:ink' }]
    const box = createInkOutbox('writer', 1)
    const mount = () => renderHook((outbox: typeof box) =>
      useMessageSequence(outbox, useSyncExternalStore(outbox.subscribe, outbox.read), page.turns, page), { initialProps: box })
    const popup = mount()
    expect(popup.result.current.turns).toHaveLength(1)
    popup.unmount()
    page.inbox.seen = 1
    const hook = mount()
    expect(hook.result.current.turns).toHaveLength(1)
    hidden.mockReturnValue(true)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    act(() => vi.advanceTimersByTime(5000))
    expect(hook.result.current.turns).toHaveLength(1)
    hidden.mockReturnValue(false)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(hook.result.current.turns).toHaveLength(2)
    page.inbox.seen = 0
    hook.rerender(createInkOutbox('other', 1))
    expect(hook.result.current.turns).toHaveLength(1)
    page.inbox.seen = 2
    page.unread = []
    hook.rerender(box)
    expect(hook.result.current.turns).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('posts four drawing requests immediately, keeps their positions across partial echoes and shows the late result once', async () => {
    const ui = session(), view = paper()
    ui.send(prompts[0])
    await ui.publish(ui.echo(0))
    prompts.slice(1).forEach(ui.send)
    expect(ui.messages()).toEqual(prompts)
    expect(ui.requests).toHaveLength(4)
    expect(new Set(ui.requests.map(row => row.command.id)).size).toBe(4)
    const changes = ui.requests.slice(1).map(({ command }) => command.action.kind === 'chat' ? command.action.drawing : undefined)
    expect(changes.map(c => c?.root)).toEqual(Array(3).fill(ui.requests[0].command.id))
    expect(changes[2]!.rank).toBeGreaterThan(changes[1]!.rank)
    expect(changes[1]!.rank).toBeGreaterThan(changes[0]!.rank)
    view.draw(ui.current())
    const dots = view.page.querySelector('.waiting')
    expect(dots?.querySelectorAll('i')).toHaveLength(3)
    expect(view.page.querySelectorAll('.waiting')).toHaveLength(1)
    const originals = Array.from(view.page.querySelectorAll('.bubble.user'))
    ui.type('还没写完的要求')
    await ui.publish(ui.echo(0), ui.echo(2))
    await act(async () => ui.requests[2].done({ text: '稍等。' }))
    expect(ui.messages()).toEqual(prompts)
    expect(ui.current().sending).toBe(true)
    view.draw(ui.current())
    expect(view.page.lastElementChild).toBe(dots)
    originals.forEach((node, index) => expect(node).toBe(view.list.find(ui.requests[index].command.id)))
    await ui.publish(ui.echo(0), ui.echo(1), ui.echo(2), ui.echo(3, '好的。'))
    await act(async () => ui.requests[3].done({ text: '好的。' }))
    const late = { id: 'late', at, reply: { text: '这是星空。' } }
    await ui.publish(ui.echo(0, ''), ui.echo(1, '换成月亮。'), ui.echo(2, '知道了。'), ui.echo(3, '好的。'), late)
    await act(async () => { ui.requests[1].done({ text: '换成月亮。' }); ui.requests[0].done(late.reply) })
    await waitFor(() => expect(ui.current().sending).toBe(false))
    view.draw(ui.current())
    expect(ui.messages()).toEqual(prompts)
    expect(view.page.querySelector('.waiting')).toBeNull()
    expect(view.page.textContent?.split(late.reply.text)).toHaveLength(2)
    expect(ui.input().value).toBe('还没写完的要求')
    expect(view.page.querySelectorAll('.bubble.user')).toHaveLength(4)
    originals.forEach((node, index) => expect(node).toBe(view.list.find(ui.requests[index].command.id)))
    ui.read.mockResolvedValueOnce(head())
    await act(async () => { await ui.client.refetchQueries({ queryKey: ['ink', 'writer', 'thread', 1] }) })
    expect(ui.messages()).toEqual(prompts)
    expect(ui.current().turns.at(-1)?.id).toBe('late')
    view.close()
  })

  it('keeps two uncertain outcomes across a window change and confirms only their original ids, once each', async () => {
    const ui = session()
    const status = vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', absent: true })
    ui.target(question)
    ui.send('接着说说')
    ui.target()
    ui.send('再来一个')
    await act(async () => { ui.requests[1].fail(); ui.requests[0].fail() })
    expect(ui.current().uncertainCount).toBe(2)
    expect(ui.current().turns[1].replyTo).toEqual(question)
    expect(ui.current().turns[2].replyTo).toBeUndefined()
    ui.send('继续')
    ui.type('没有发出的内容')
    ui.change()
    expect(ui.messages()).toEqual(['接着说说', '再来一个', '继续'])
    expect(ui.input().value).toBe('没有发出的内容')
    const retry = ui.current().retry!
    await act(async () => { retry(); retry() })
    expect(ui.requests).toHaveLength(4)
    expect(ui.requests[3].command).toBe(ui.requests[0].command)
    await ui.publish(ui.echo(0, '收到'), ui.echo(2))
    await act(async () => ui.requests[3].fail())
    await act(async () => { retry(); ui.current().retry!() })
    expect(status.mock.calls).toEqual(ui.requests.slice(0, 2).map(r => [r.command.id, 1]))
    expect(ui.requests).toHaveLength(5)
    expect(ui.requests[4].command).toBe(ui.requests[1].command)
    await act(async () => { ui.requests[4].done({ text: '第二条' }); ui.requests[2].done({ text: '继续' }) })
    expect(ui.current().retry).toBeUndefined()
    expect(ui.input().value).toBe('没有发出的内容')
  })

  it.each([['other', 1], ['writer', 2]] as const)('drops late results and stale retry controls after moving to %s/%s', async (owner, epoch) => {
    const ui = session()
    ui.send('我的第一条')
    ui.send('我的第二条')
    await act(async () => ui.requests[0].fail())
    const retry = ui.current().retry!
    ui.change(owner, epoch)
    ui.refresh.mockClear()
    await act(async () => { retry(); ui.requests[1].done({ text: '旧消息' }) })
    expect(ui.current().retry).toBeUndefined()
    expect(ui.messages()).toEqual([])
    expect(ui.requests).toHaveLength(2)
    expect(ui.refresh).not.toHaveBeenCalled()
    expect(ui.current().sending).toBe(false)
  })

  it('guards image revisions and explicit controls while still accepting plain chat', async () => {
    const ui = session()
    const edit = { kind: 'chat', text: '调整图片', image: { data: 'data:image/webp;base64,AAAA', revise: true } } as const
    act(() => {
      expect(ui.current().send(edit)).toBe(true)
      expect(ui.current().send(edit)).toBe(false)
      expect(ui.current().send({ kind: 'withdraw', deliveryId: 'job' })).toBe(false)
    })
    ui.send('先聊聊天')
    await act(async () => { ui.requests[0].fail(); ui.requests[1].done({ text: '好。' }) })
    act(() => expect(ui.current().send(edit)).toBe(false))
    expect(ui.requests).toHaveLength(2)
  })

  it('keeps the keyboard target when tapping send but respects an already dismissed keyboard', () => {
    const ui = session()
    ui.type('我先说第一句')
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '发送' })
    ui.input().focus()
    expect(fireEvent.mouseDown(button, { button: 0 })).toBe(false)
    fireEvent.click(button)
    expect(document.activeElement).toBe(ui.input())
    ui.type('这是第二句')
    ui.input().blur()
    expect(fireEvent.mouseDown(button, { button: 0 })).toBe(true)
    fireEvent.click(button)
    expect(document.activeElement).not.toBe(ui.input())
    expect(ui.messages()).toEqual(['我先说第一句', '这是第二句'])
  })

  it('checks the whole burst for early acknowledgements once when no event or final receipt arrived', async () => {
    vi.useFakeTimers()
    const ui = session()
    prompts.forEach(ui.send)
    ui.read.mockResolvedValue({ ...head(), turns: [first, ...prompts.map((_, index) => ui.echo(index))] })
    await act(async () => { await vi.advanceTimersByTimeAsync(499) })
    expect(ui.read).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
    expect(ui.read).toHaveBeenCalledOnce()
    expect(ui.current().turns.filter(turn => turn.acknowledgement)).toHaveLength(4)
    expect(ui.current().ephemeral.size).toBe(0)
    expect(ui.current().sending).toBe(true)
  })

  it('shows a single tail bubble only during a requested reaction review and removes it after a silent decision', async () => {
    vi.useFakeTimers()
    const ui = session(), view = paper(), decision = deferred<{ ok: boolean }>()
    vi.spyOn(inkApi, 'react').mockImplementation(async ({ emoji, revision }) =>
      ({ ok: true, tag: { revision: revision + 1, emoji }, review: emoji === '👍' }))
    const review = vi.spyOn(inkApi, 'review').mockReturnValue(decision.wait)
    await act(async () => { await ui.current().react(question, '😀'); await vi.advanceTimersByTimeAsync(1000) })
    view.draw(ui.current())
    expect(view.page.querySelector('.waiting')).toBeNull()
    expect(review).not.toHaveBeenCalled()
    await act(async () => { await ui.current().react(question, '👍'); await vi.advanceTimersByTimeAsync(379) })
    view.draw(ui.current())
    expect(view.page.querySelector('.waiting')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    view.draw(ui.current())
    expect(view.page.lastElementChild?.classList.contains('waiting')).toBe(true)
    expect(view.page.querySelectorAll('.waiting i')).toHaveLength(3)
    expect(ui.current().turns).toHaveLength(1)
    await act(async () => decision.done({ ok: false }))
    view.draw(ui.current())
    expect(view.page.querySelector('.waiting')).toBeNull()
    expect(ui.current().turns).toHaveLength(1)
    view.close()
  })

  it('keeps one indicator at the visible end even when the only pending turn is outside mounted history', () => {
    const view = paper()
    const entries: InkTurn[] = Array.from({ length: 250 }, (_, i) => ({ id: String(i), at,
      message: '发出 ' + i, pending: i === 140, reply: { text: i === 140 ? '' : '回复 ' + i } }))
    view.list.render(entries)
    expect(view.page.querySelector('[data-turn="140"]')).toBeNull()
    const dots = view.page.lastElementChild
    expect(dots?.classList.contains('waiting')).toBe(true)
    const extra = { id: 'active', at, message: '新消息', pending: true, reply: { text: '' } }
    view.list.render([...entries, extra], extra.id, undefined, extra.id, true, true)
    expect(view.page.querySelectorAll('.waiting')).toHaveLength(1)
    expect(view.page.lastElementChild).toBe(dots)
    view.close()
  })

  it('eases the existing bubble back to its resting position when a review ends without an answer', () => {
    const view = paper()
    view.list.render([first], undefined, undefined, undefined, false, true)
    const row = view.list.find(first.id, 'ink')!
    const animate = vi.fn()
    row.animate = animate
    const finish = prepareArrival(view.page, view.page.parentElement!)
    view.list.render([first])
    Object.defineProperty(row, 'offsetTop', { value: 54 })
    finish()
    expect(animate.mock.calls[0][0]).toEqual([{ transform: 'translateY(-54px)' }, { transform: 'translateY(0)' }])
    prepareArrival(view.page, view.page.parentElement!)()
    expect(animate).toHaveBeenCalledOnce()
    view.close()
  })
})
