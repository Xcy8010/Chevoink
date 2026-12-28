// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InkSource, InkTag, InkTurn } from '../../shared/contracts/ink-assistant'
import { inkApi } from '../../src/features/ink-assistant/ink-client'
import { useReactions } from '../../src/features/ink-assistant/thread/use-reactions'
import { messageActions } from '../../src/features/ink-assistant/thread/chat-actions.js'
import { chatFlow } from '../../src/features/ink-assistant/thread/chat-flow.js'

const target: InkSource = { turnId: 'reply', side: 'ink' }
const saved = (emoji: string | null, revision: number, review = true) => ({ ok: true, review, tag: { emoji, revision } })
const source = (tag?: InkTag) => new Map<string, InkTurn>([
  ['reply', { id: 'reply', at: '2026-01-01', reply: { text: '信到了。' }, reactions: { ink: tag } }],
])
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function mount(tag?: InkTag) {
  const refresh = vi.fn()
  const notify = vi.fn()
  const write = vi.spyOn(inkApi, 'react').mockImplementation(async ({ emoji, revision }) => saved(emoji, revision + 1))
  const review = vi.spyOn(inkApi, 'review').mockResolvedValue({ ok: true })
  const props = { owner: 'a', epoch: 7, turns: source(tag) }
  const hook = renderHook(({ owner, epoch, turns }) => useReactions(owner, epoch, turns, refresh, notify),
    { initialProps: props, reactStrictMode: true })
  const tap = (emoji: string | null, side: InkSource['side'] = 'ink') =>
    act(async () => { void hook.result.current.react({ ...target, side }, emoji) })
  const badge = () => hook.result.current.history[0]?.reactions?.ink
  const page = (incoming?: InkTag) => hook.rerender({ ...props, turns: source(incoming) })
  return { ...hook, props, tap, badge, page, write, review, refresh, notify }
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('reaction saves and optional decisions', () => {
  it('removes a saved badge and cancels a review when access to its source was revoked', async () => {
    const ui = mount()
    const original: InkTurn = { ...source().get('reply')!, message: '原文', stamp: 'shown' }
    ui.rerender({ ...ui.props, turns: new Map([['reply', original]]) })
    await ui.tap('👍')
    const masked: InkTurn = { id: 'reply', at: original.at, reply: { text: '暂时无法查看。' }, stamp: 'redacted' }
    ui.rerender({ ...ui.props, turns: new Map([['reply', masked]]) })
    await advance(500)
    expect(ui.badge()).toBeUndefined()
    expect(ui.review).not.toHaveBeenCalled()
  })

  it('keeps the latest tap over a stale page and an early SSE echo, then reviews the final confirmed revision once', async () => {
    const ui = mount()
    const first = deferred<ReturnType<typeof saved>>()
    const decision = deferred<{ ok: boolean }>()
    ui.write.mockReturnValueOnce(first.promise)
    ui.review.mockReturnValueOnce(decision.promise)
    await ui.tap('👍')
    await ui.tap('👍')
    await ui.tap('👎')
    await ui.tap('🩷')
    ui.page()
    ui.page({ emoji: '👍', revision: 1 })
    expect(ui.badge()?.emoji).toBe('🩷')
    expect(ui.write).toHaveBeenCalledOnce()
    await advance(900)
    expect(ui.review).not.toHaveBeenCalled()
    await act(async () => first.resolve(saved('👍', 1)))
    expect(ui.write.mock.calls.map(([x]) => [x.emoji, x.revision])).toEqual([['👍', 0], ['👎', 1], ['🩷', 2]])
    ui.page()
    expect(ui.badge()).toEqual({ emoji: '🩷', revision: 3 })
    await advance(379)
    expect(ui.result.current.considering).toBe(false)
    expect(ui.review).not.toHaveBeenCalled()
    await advance(1)
    expect(ui.result.current.considering).toBe(true)
    expect(ui.result.current.history).toHaveLength(1)
    expect(ui.review.mock.calls).toEqual([[{ epoch: 7, target, emoji: '🩷', revision: 3 }]])
    ui.refresh.mockClear()
    await act(async () => decision.resolve({ ok: true }))
    expect(ui.refresh.mock.calls).toEqual([[true]])
    expect(ui.result.current.considering).toBe(false)
  })

  it('saves an undo during the grace period and never revives it from an older page', async () => {
    const ui = mount()
    await ui.tap('👍')
    await advance(340)
    await ui.tap(null)
    ui.page({ emoji: '👍', revision: 1 })
    await advance(1000)
    expect(ui.badge()).toEqual({ emoji: null, revision: 2 })
    expect(ui.write).toHaveBeenLastCalledWith({ target, epoch: 7, emoji: null, revision: 1 })
    expect(ui.review).not.toHaveBeenCalled()
  })

  it('respects a newer cross-device revision while saving, while considering, and after cancellation', async () => {
    const ui = mount()
    const first = deferred<ReturnType<typeof saved>>()
    ui.write.mockReturnValueOnce(first.promise)
    await ui.tap('👍')
    await ui.tap('😂')
    ui.page({ emoji: null, revision: 2 })
    await act(async () => first.resolve(saved('👍', 1)))
    expect(ui.write).toHaveBeenCalledOnce()
    expect(ui.badge()).toEqual({ emoji: null, revision: 2 })
    const decision = deferred<{ ok: boolean }>()
    ui.review.mockReturnValueOnce(decision.promise)
    await ui.tap('😂')
    await advance(400)
    expect(ui.result.current.considering).toBe(true)
    ui.page({ emoji: '👋', revision: 4 })
    ui.page({ emoji: '👍', revision: 1 })
    expect(ui.badge()).toEqual({ emoji: '👋', revision: 4 })
    expect(ui.result.current.considering).toBe(false)
    ui.refresh.mockClear()
    await act(async () => decision.resolve({ ok: true }))
    expect(ui.refresh).not.toHaveBeenCalled()
  })

  it('does not let late results clear a newer decision or allow a send to restart a queued decision', async () => {
    const ui = mount()
    const old = deferred<{ ok: boolean }>()
    const next = deferred<{ ok: boolean }>()
    ui.review.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    await ui.tap('👍')
    await advance(400)
    await ui.tap('🩷', 'ack')
    expect(ui.result.current.considering).toBe(false)
    await advance(400)
    await act(async () => old.resolve({ ok: true }))
    expect(ui.result.current.considering).toBe(true)
    act(() => ui.result.current.interrupt())
    expect(ui.result.current.considering).toBe(false)
    await act(async () => next.resolve({ ok: false }))
    await ui.tap('😂')
    act(() => ui.result.current.interrupt())
    await advance(1000)
    expect(ui.review).toHaveBeenCalledTimes(2)
  })

  it('cancels work on owner, epoch, and mount changes even if an old receipt arrives after returning', async () => {
    const ui = mount()
    const first = deferred<ReturnType<typeof saved>>()
    ui.write.mockReturnValueOnce(first.promise)
    await ui.tap('👍')
    ui.rerender({ ...ui.props, owner: 'b' })
    expect(ui.badge()).toBeUndefined()
    ui.rerender(ui.props)
    await act(async () => first.resolve(saved('👍', 1)))
    expect(ui.refresh).not.toHaveBeenCalled()
    expect(ui.badge()).toBeUndefined()
    await ui.tap('🩷')
    ui.rerender({ ...ui.props, epoch: 8 })
    await advance(410)
    await ui.tap('👋')
    ui.unmount()
    await advance(410)
    expect(ui.review).not.toHaveBeenCalled()
  })

  it('keeps saved reactions on a declined or failed review, rolls back failed saves and never retries on its own', async () => {
    const ui = mount()
    ui.write.mockResolvedValueOnce({ ok: true, tag: { revision: 1, emoji: '✅' } })
      .mockResolvedValueOnce({ ok: false, tag: { revision: 2, emoji: null } })
      .mockRejectedValueOnce(Error('offline'))
    await ui.tap('✅')
    await advance(400)
    await ui.tap('👋')
    expect(ui.badge()).toEqual({ emoji: null, revision: 2 })
    await ui.tap('👍')
    expect(ui.notify).toHaveBeenCalledOnce()
    expect(ui.badge()?.emoji).toBeNull()
    await advance(400)
    expect(ui.review).not.toHaveBeenCalled()
    ui.review.mockResolvedValueOnce({ ok: false }).mockRejectedValueOnce(Error('unknown'))
    await ui.tap('😂')
    await advance(400)
    expect(ui.result.current.considering).toBe(false)
    await ui.tap('🩷')
    await advance(30_000)
    expect(ui.result.current.considering).toBe(false)
    expect(ui.badge()).toEqual({ emoji: '🩷', revision: 4 })
    expect(ui.review).toHaveBeenCalledTimes(2)
    expect(ui.notify).toHaveBeenCalledOnce()
  })
})

it.each([true, false])('removes the live badge immediately and animates only its inert copy, reduced motion=%s', reduced => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
  const thread = document.createElement('div')
  thread.innerHTML = '<header></header><div class="history"><div class="paper"><div class="bubble user same">嗨</div></div></div><footer><textarea></textarea></footer>'
  document.body.append(thread)
  const find = (css: string) => thread.querySelector<HTMLElement>(css)!
  const actions = messageActions({ thread, log: find('.history'), paper: find('.paper'), name: () => '小墨',
    input: thread.querySelector('textarea')!, onReaction: vi.fn(), onViewport: vi.fn(), openPhoto: vi.fn() })
  const bubble = find('.bubble')
  actions.record(bubble, 'user', '嗨', undefined, { ...target, side: 'user' }, '12:00')
  actions.paint('reply:user', '👍')
  const fade = { onfinish: () => {} }
  const animate = vi.fn(() => fade)
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate })
  try {
    find('.rx-badge').click()
    expect(find('.rx-badges')).toBeNull()
    expect(bubble.classList.contains('same')).toBe(true)
    if (reduced) expect(animate).not.toHaveBeenCalled()
    else {
      expect(find('.rx-exit').getAttribute('aria-hidden')).toBe('true')
      expect(animate).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ duration: 155 }))
      fade.onfinish()
    }
    expect(find('.rx-exit')).toBeNull()
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original)
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    actions.dispose()
  }
})

it('keeps a shared emoji and viewport in place on keyboard selection, confirmation, and undo in the focused reply', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
  const sheet = document.createElement('section')
  sheet.innerHTML = '<div class="thread"><header></header><div class="history"><div class="paper"><div class="bubble user">嗨</div></div></div><footer><textarea></textarea></footer></div>'
  document.body.append(sheet)
  const find = (css: string) => sheet.querySelector<HTMLElement>(css)!
  const log = find('.history'), paper = find('.paper'), thread = find('.thread')
  Object.defineProperties(log, { scrollHeight: { value: 1000 }, clientHeight: { value: 600 } })
  const flow = chatFlow({ sheet, log, paper })
  flow.end()
  log.scrollTop = 394
  const onReaction = vi.fn()
  const actions = messageActions({ thread, log, paper, name: () => '小墨', input: sheet.querySelector('textarea')!,
    onReaction, onViewport: vi.fn(), openPhoto: vi.fn() })
  const user = { ...target, side: 'user' } as const
  actions.record(find('.bubble'), 'user', '嗨', undefined, user, '11:20')
  actions.paint('reply:user', null, '🩷')
  const face = find('.rx-badge')
  find('.rx-react').click()
  expect(document.activeElement).toBe(find('.rx-tile'))
  find('.rx-tile').click()
  actions.paint('reply:user', '🩷', '🩷')
  flow.end()
  expect(log.scrollTop).toBe(394)
  expect(find('.rx-badge')).toBe(face)
  expect(face.dataset.who).toBe('你和小墨')
  expect(paper.querySelectorAll('.rx-badge')).toHaveLength(1)
  find('.rx-reply').click()
  const copy = find('.rx-stack .rx-badge')
  copy.click()
  expect(find('.rx-stack .rx-badge')).toBe(copy)
  expect(find('.paper .rx-badge')).toBe(face)
  expect(copy.dataset.who).toBe('小墨')
  expect(onReaction.mock.calls).toEqual([[user, '🩷'], [user, null]])
  expect(log.scrollTop).toBe(394)
  actions.dispose()
  flow.dispose()
})
