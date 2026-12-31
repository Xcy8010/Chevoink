// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { messageActions } from '@/features/ink-assistant/thread/chat-actions.js'
import { liveArrivals, prepareArrival } from '@/features/ink-assistant/thread/message-motion'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import type { InkTurn } from '../../shared/contracts/ink-assistant'

const turn = (id: string): InkTurn => ({ id, at: '2026-12-20T11:20:00Z', message: id, reply: { text: '' } })

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
})
afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount() {
  const thread = document.createElement('div')
  thread.className = 'thread'
  thread.innerHTML = '<header></header><div class="history"><div class="paper"></div></div><footer><textarea></textarea></footer>'
  document.body.append(thread)
  const log = thread.querySelector<HTMLElement>('.history')!
  const paper = thread.querySelector<HTMLElement>('.paper')!
  Object.defineProperty(log, 'clientHeight', { value: 600 })
  let live = false
  const actions = messageActions({ paper, log, thread, input: thread.querySelector('textarea')!, name: () => '小墨',
    onReaction: vi.fn(), onViewport: vi.fn(), openPhoto: vi.fn(), live: () => live ? new Set() : undefined })
  const list = transcript(paper, actions, { navigate: vi.fn(), act: vi.fn(), end: vi.fn(), photo: vi.fn() })
  return { list, paper, log, resume(value: boolean) { live = value }, close() { list.dispose(); actions.dispose() } }
}

it('animates a peer commit once alongside an independent reply, without imitating this device’s send', () => {
  const ui = mount()
  const { list, log, paper } = ui
  const first = turn('old')
  list.render([first])
  const peer = { ...turn('peer'), pending: true }
  const progress: InkTurn = { id: 'progress', modelMessageOf: peer.id, reply: { text: '查到了第一条线索。' }, at: peer.at }
  const arrive = prepareArrival(paper, log, undefined, new Set([peer.id, progress.id]))
  list.render([first, peer, progress, turn('draft')], 'draft')
  const remote = list.find(peer.id)!
  const reply = list.find(progress.id, 'ink')!
  const draft = list.find('draft')!
  const enter = vi.fn<HTMLElement['animate']>()
  remote.animate = enter
  reply.animate = vi.fn()
  draft.animate = vi.fn()
  arrive()
  expect(reply.animate).toHaveBeenCalledOnce()
  expect(enter).toHaveBeenCalledOnce()
  expect(enter.mock.calls[0][1]).toMatchObject({ duration: 220, delay: 0 })
  expect(enter.mock.calls[0][1]).not.toHaveProperty('id')
  const repeat = prepareArrival(paper, log, undefined, new Set())
  list.render([turn('prior'), first, { ...peer }, progress, turn('draft')], 'draft')
  repeat()
  expect(enter).toHaveBeenCalledOnce()
  expect(reply.animate).toHaveBeenCalledOnce()
  expect(draft.animate).not.toHaveBeenCalled()
  ui.close()
})

it('keeps historical and catch-up reactions still and only pops a fresh face once', () => {
  const ui = mount()
  const badge = () => ui.paper.querySelector<HTMLElement>('.rx-badge')!
  const paint = (revision: number, emoji: string) => ui.list.render([{ ...turn('msg'), reactions: { user: { revision, emoji } } }])
  paint(1, '🌱')
  expect(badge().style.animation).toBe('none')
  ui.resume(true)
  paint(2, '❤️')
  const fresh = badge()
  expect(fresh.style.animation).toBe('')
  paint(2, '❤️')
  expect(badge()).toBe(fresh)
  ui.resume(false)
  paint(3, '🌟')
  expect(badge().style.animation).toBe('none')
  ui.close()
})

it('treats reopening, leaving prewarm, tab restore and SSE recovery as baselines even when cached data renders first', () => {
  const lifetime = new AbortController()
  const arrivals = liveArrivals(lifetime.signal, 10)
  let stamp = 10
  let rows = [turn('cached')]
  const read = () => {
    rows = [...rows, turn(String(++stamp))]
    return arrivals(stamp, rows, true, false)
  }
  const recover = () => {
    expect(arrivals(stamp, rows, true, true)).toBeUndefined()
    expect(read()).toBeUndefined()
    expect(read()).toEqual(new Set([String(stamp)]))
    expect(arrivals(stamp, rows, true, false)).toEqual(new Set())
  }
  recover()
  arrivals(stamp, rows, false, false)
  recover()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  expect(read()).toBeUndefined()
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  recover()
  window.dispatchEvent(new Event('online'))
  recover()
  window.dispatchEvent(new CustomEvent('chevoink:ink-updated', { detail: 'reconnect' }))
  recover()
  window.dispatchEvent(new Event('chevoink:ink-updated'))
  expect(read()).toEqual(new Set([String(stamp)]))
  arrivals(stamp, rows, false, false)
  expect(arrivals(stamp, rows, true, false)).toBeUndefined()
  expect(read()).toEqual(new Set([String(stamp)]))
  lifetime.abort()
})
