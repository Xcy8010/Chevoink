// @vitest-environment jsdom
import { createElement, type PropsWithChildren } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })))
import type { InkView } from '../../shared/contracts/ink-assistant'
import { inkApi } from '../../src/features/ink-assistant/ink-client'
import { useInkHistory } from '../../src/features/ink-assistant/thread/use-ink-history'
import { visibleReceipts } from '../../src/features/ink-assistant/thread/use-message-sequence'
import { visibleBubbleKeys } from '../../src/features/ink-assistant/thread/use-thread-surface'

const inbox = { epoch: 1, seen: 10, received: 13 }
const ack = { key: 'a:ack', sequence: 11 }
const interim = { key: 'b:ink', sequence: 12 }
const answer = { key: 'a:ink', sequence: 13 }
const unread = [ack, interim, answer]

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('requires actual viewport intersection even when the observer or focused transcript reports every bubble', () => {
  const log = document.createElement('div')
  document.body.append(log)
  log.getBoundingClientRect = () => new DOMRect(10, 30, 300, 300)
  function bubble(key: string, y: number) {
    const node = document.createElement('div')
    node.dataset.msg = key
    node.getBoundingClientRect = () => new DOMRect(25, y, 150, 40)
    log.append(node)
    return node
  }
  const nodes = [bubble(ack.key, 25), bubble(interim.key, 330), bubble(answer.key, 170), bubble('removed', 99)]
  nodes.at(-1)!.remove()
  expect(visibleBubbleKeys(log, nodes, 70)).toEqual(new Set([answer.key]))
  expect(visibleBubbleKeys(log, nodes)).toEqual(new Set([ack.key, answer.key]))
})

it('remembers earlier frames but never crosses a gap, even at the live tail', () => {
  const read = visibleReceipts()
  expect(read(inbox, [answer], new Set([answer.key]))).toBeUndefined()
  expect(read(inbox, [ack, answer], new Set([ack.key]))).toEqual({ ...inbox, received: 11 })
  expect(read(inbox, unread, new Set([interim.key]))).toEqual(inbox)
  expect(read({ ...inbox, epoch: 2 }, unread, new Set([ack.key]))).toEqual({ ...inbox, epoch: 2, received: 11 })
})

it('does not transfer a visible old sequence to another key or infer missing mappings', () => {
  const read = visibleReceipts()
  expect(read(inbox, unread, new Set([interim.key, answer.key]))).toBeUndefined()
  expect(read(inbox, [ack, { ...interim, key: 'c:ink' }, answer], new Set([ack.key]))?.received).toBe(11)
  expect(read(inbox, undefined, new Set([ack.key]))).toBeUndefined()
})

it('merges older mappings in delivery order only on manual paging and isolates account changes', async () => {
  const client = new QueryClient()
  const wrapper = ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client }, children)
  function page(id: string, rows: typeof unread, before?: string): InkView {
    return { epoch: 1, version: 5, profile: { name: '小墨', look: 'ink' }, silence: null, inbox,
      history: before ? { before } : {}, turns: [{ id, at: new Date(0).toISOString(), message: id, reply: { text: id } }], unread: rows }
  }
  const older = vi.spyOn(inkApi, 'view').mockResolvedValue(page('a', [ack, answer]))
  const refresh = vi.fn()
  const hook = renderHook(({ owner, view }) => useInkHistory(owner, view, refresh), {
    wrapper, initialProps: { owner: 'one', view: page('b', [interim], 'b') },
  })
  expect(hook.result.current.unread).toEqual([interim])
  expect(older).not.toHaveBeenCalled()
  await act(async () => { await hook.result.current.older?.() })
  expect(hook.result.current.unread).toEqual(unread)
  hook.rerender({ owner: 'one', view: page('b', [interim], 'b') })
  expect(hook.result.current.unread).toEqual(unread)
  hook.rerender({ owner: 'two', view: page('b', [interim], 'b') })
  expect(hook.result.current.unread).toEqual([interim])
  expect(older).toHaveBeenCalledOnce()
})
