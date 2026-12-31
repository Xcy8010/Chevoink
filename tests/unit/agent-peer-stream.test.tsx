// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useShellStore } from '../../src/store/useShellStore'
import { readSessionMessagesCache, useAgentStore } from '../../src/features/studio/agent/agentStore'
import { connectionObservation } from '../../src/features/studio/agent/connection-owner'
import { useAgentStream } from '../../src/features/studio/agent/useAgentStream'
import { useAgentGoalStream } from '../../src/features/studio/agent/useAgentGoalStream'
import { useMissingNextPrompt } from '../../src/features/studio/agent/useMissingNextPrompt'
import * as api from '../../src/features/studio/agent/agentApi'
import type { AgentStreamEvent, User } from '../../shared/contracts/index'

class Feed extends EventTarget {
  static opened: Feed[] = []
  constructor(readonly url: string) { super(); Feed.opened.push(this) }
  close = vi.fn()
  send(event: AgentStreamEvent) {
    this.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }))
  }
  history(events: AgentStreamEvent[]) {
    this.dispatchEvent(new MessageEvent('stream.sync', { data: JSON.stringify({ runId: 'r', events, done: true }) }))
  }
}
const base = { runId: 'r', messageId: 'reply', ts: '2026-12-30T00:00:00Z' }
const delta = (seq: number, text: string): AgentStreamEvent => ({ ...base, seq, type: 'text.delta', delta: text })
const final = (seq: number): AgentStreamEvent => ({ ...base, seq, type: 'run.paused', reason: 'needs_input' })
beforeEach(() => {
  vi.stubGlobal('EventSource', Feed)
  Feed.opened = []
  useShellStore.setState({ sessionUser: { id: 'a' } as User })
  useAgentStore.getState().beginRun('r', '校对', 's')
})
afterEach(() => {
  cleanup()
  useShellStore.setState({ sessionUser: null })
  useAgentStore.getState().resetRun()
  connectionObservation('r', null)
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('recovers a gap before a terminal event from the applied prefix once without stopping or reissuing work', () => {
  const receive = vi.fn(), stop = vi.spyOn(api, 'stopDisconnectedAgentRun')
  const hook = renderHook(() => useAgentStream(receive))
  act(() => hook.result.current.connect('r', 0, 'ignored-owner', true))
  const first = Feed.opened[0]
  act(() => {
    first.send(delta(1, '甲'))
    first.send(delta(3, '丙'))
    first.send(final(4))
  })
  expect(useAgentStore.getState()).toMatchObject({ lastSeq: 1 })
  expect(Feed.opened).toHaveLength(2)
  expect(Feed.opened[1].url).toContain('/r/stream?since=1&sync=1')
  act(() => {
    first.send(delta(2, '迟到'))
    Feed.opened[1].history([final(4), delta(3, '丙'), delta(2, '乙'), delta(2, '重复')])
  })
  expect(receive.mock.calls.map(([event]) => event.delta ?? event.type)).toEqual(['甲', '乙丙', 'run.paused'])
  expect(useAgentStore.getState()).toMatchObject({ lastSeq: 4, phase: 'paused' })
  expect(stop).not.toHaveBeenCalled()
})

it('accepts intentionally sparse saved history but rechecks new live gaps against that cursor', () => {
  const receive = vi.fn()
  const hook = renderHook(() => useAgentStream(receive))
  act(() => hook.result.current.connect('r', 0, undefined, true))
  act(() => Feed.opened[0].history([delta(2, '甲'), delta(5, '乙')]))
  expect(useAgentStore.getState().lastSeq).toBe(5)
  act(() => Feed.opened[0].send(final(7)))
  expect(Feed.opened[1]?.url).toContain('since=5&sync=1')
  act(() => Feed.opened[1].history([delta(6, '丙'), final(7)]))
  expect(receive.mock.calls.map(([event]) => event.delta ?? event.type)).toEqual(['甲乙', '丙', 'run.paused'])
})

it('retires the original stream, its buffered delta, cached messages and stop rights synchronously on account change', () => {
  vi.useFakeTimers()
  const receive = vi.fn(), stop = vi.spyOn(api, 'stopDisconnectedAgentRun')
  const hook = renderHook(() => useAgentStream(receive))
  act(() => {
    useAgentStore.getState().resetRun()
    useAgentStore.getState().beginRun('r', '新请求', 's2')
    hook.result.current.connect('r', 0, 'owner')
    Feed.opened[0].send(delta(1, '暂存'))
    useShellStore.setState({ sessionUser: { id: 'b' } as User })
    Feed.opened[0].send(final(2))
    vi.advanceTimersByTime(70_000)
  })
  expect(receive).not.toHaveBeenCalled()
  expect(readSessionMessagesCache('s')).toBeNull()
  expect(useAgentStore.getState()).toMatchObject({ runId: null, messages: [], lastSeq: 0 })
  expect(connectionObservation('r')).toBeUndefined()
  expect(Feed.opened[0].close).toHaveBeenCalledOnce()
  expect(stop).not.toHaveBeenCalled()
})

it('a newly opened observation cannot inherit a copied sessionStorage stop token', () => {
  vi.useFakeTimers()
  sessionStorage.setItem('chevoink:agent-connection:r', JSON.stringify({ token: 'other-window', pending: true }))
  const stop = vi.spyOn(api, 'stopDisconnectedAgentRun').mockResolvedValue({ status: 'changed' })
  const hook = renderHook(() => useAgentStream())
  act(() => { hook.result.current.connect('r'); vi.advanceTimersByTime(70_000) })
  expect(stop).not.toHaveBeenCalled()
  expect(hook.result.current.reconnectStatus).toBe('observer')
})

it('rejects late goal and conversation events after an account switch, including a batched return to the same account', () => {
  const receive = vi.fn(), refresh = vi.fn()
  const hook = renderHook(() => useAgentGoalStream(receive, refresh))
  act(() => hook.result.current.connect('s'))
  const old = Feed.opened[0]
  act(() => {
    old.dispatchEvent(new MessageEvent('conversation'))
    useShellStore.setState({ sessionUser: null })
    useShellStore.setState({ sessionUser: { id: 'a' } as User })
    old.dispatchEvent(new MessageEvent('conversation'))
    old.dispatchEvent(new MessageEvent('snapshot', { data: JSON.stringify({ snapshot: null }) }))
  })
  expect(old.close).toHaveBeenCalledOnce()
  expect(refresh).toHaveBeenCalledOnce()
  expect(receive).not.toHaveBeenCalled()
})

it('reads an existing suggestion on a peer completion without initiating a supplement request', async () => {
  const observe = vi.spyOn(api, 'observeAgentNextPrompt').mockResolvedValue({ nextPrompt: '核对设定' })
  const start = vi.spyOn(api, 'supplementAgentNextPrompt')
  useAgentStore.getState().resumeRun('r', 's')
  renderHook(() => useMissingNextPrompt('s'))
  await act(async () => {
    useAgentStore.getState().applyEvent({ ...base, seq: 1, type: 'run.finished', status: 'succeeded', outputSummary: '',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, artifacts: [] })
  })
  expect(start).not.toHaveBeenCalled()
  expect(observe).toHaveBeenCalledExactlyOnceWith('s', 'r', expect.any(AbortSignal))
  expect(useAgentStore.getState().nextPrompt?.text).toBe('核对设定')
})
