// @vitest-environment jsdom
import { useRef } from 'react'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectionObservation } from '../../src/features/studio/agent/connection-owner'
import { useAgentStream } from '../../src/features/studio/agent/useAgentStream'
import { AgentConnectionNotice } from '../../src/features/studio/agent/components/AgentConnectionNotice'
import { AgentWaitNotice } from '../../src/features/studio/agent/components/AuthorThinking'
import * as agentApi from '../../src/features/studio/agent/agentApi'
import { restoreActiveRunHistory, useAgentStore } from '../../src/features/studio/agent/agentStore'
import { claimWorkspaceStreamEvent, isReviewStreamReplay, isStaleChapterReview, isWorkspaceStreamOwnerCurrent, type ChapterStreamOwner, type ReviewStreamCursor } from '../../src/features/studio/components/chapter-stream-handoff'
import type { AgentStreamEvent, AgentUIMessage } from '../../shared/contracts/index.js'
import type { ChapterPendingReview, PlanPendingReview } from '../../src/features/studio/types'
import { buildServerPlanFile, mergeWorkspacePlanFiles, readStoredPendingReviewList, writeStoredPendingReview } from '../../src/features/studio/lib/plan-review'
import { observePlanFolderWrites } from '../../src/features/studio/lib/plan-folder-writes'

class Source {
  static opened: Source[] = []
  listeners = new Map<string, (event: MessageEvent) => void>()
  onerror: ((event?: Event) => void) | null = null
  onopen: (() => void) | null = null
  close = vi.fn()
  constructor(readonly url: string) { Source.opened.push(this) }
  addEventListener(type: string, callback: (event: MessageEvent) => void) { this.listeners.set(type, callback) }
  send(event: AgentStreamEvent) { this.listeners.get(event.type)?.(new MessageEvent(event.type, { data: JSON.stringify(event) })) }
}
const owner: ChapterStreamOwner = { novelId: 'a', scope: 'user:a:task-a', sessionId: 'session-a', epoch: 1 }
const resultEvent = (seq = 3, runId = 'run-a'): Extract<AgentStreamEvent, { type: 'tool.result' }> => ({
  type: 'tool.result', seq, runId, ts: '2026-10-15T00:00:00Z', messageId: 'message-a', callId: 'write-a', toolName: 'chapter_write', ok: true,
  summary: '已保存', display: { kind: 'chapterDiff', chapterId: 'chapter-a', chapterTitle: 'A', before: '原文', after: 'AI正文', revision: 7, appliedDirectly: true },
})
beforeEach(() => {
  Source.opened = []
  vi.stubGlobal('EventSource', Source)
  useAgentStore.setState({ runId: 'run-a', activeSessionId: 'session-a', phase: 'running', lastSeq: 0, messages: [], planFolderWriteReceipts: new Set() })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear() })

it('streams chapter snapshots without moving the journal cursor, replaying offsets or accepting old connections', () => {
  const receive = vi.fn()
  const hook = renderHook(() => useAgentStream(receive))
  act(() => hook.result.current.connect('run-a'))
  const source = Source.opened[0]
  const send = (offset: number, content: string, runId = 'run-a') => act(() => {
    const frame = { runId, messageId: 'm', callId: 'c', offset, preface: '我从码头写起。', draft: { kind: 'chapter', toolName: 'chapter_write', content } }
    source.listeners.get('chapter.preview')?.(new MessageEvent('chapter.preview', { data: JSON.stringify(frame) }))
  })
  send(0, '醉')
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({ preface: '我从码头写起。' }))
  // A prior page can finish delivering receipts after the new draft begins.
  act(() => source.send({ ...resultEvent(0), messageId: 'old', callId: 'c' }))
  act(() => source.send({ ...resultEvent(0), messageId: 'm', callId: 'other' }))
  send(1, '翁')
  send(1, '翁')
  act(() => source.send({ ...resultEvent(0), messageId: 'm', callId: 'c' }))
  send(2, '迟到')
  send(0, '别的任务', 'other')
  expect(receive).toHaveBeenCalledTimes(2)
  expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ previewOnly: 'live', draft: expect.objectContaining({ content: '醉翁' }) }))
  expect(useAgentStore.getState().lastSeq).toBe(0)
  expect(useAgentStore.getState().messages).toHaveLength(0)
  act(() => hook.result.current.disconnect())
  send(0, '错误')
  expect(receive).toHaveBeenCalledTimes(2)
})

it('restores only the current wait snapshot without changing the cursor, and clears it at handoff', () => {
  const hook = renderHook(() => useAgentStream())
  const notify = (source: Source, reason: unknown, runId = 'run-a') => act(() => {
    source.listeners.get('agent_wait')?.(new MessageEvent('agent_wait', { data: JSON.stringify({ runId, reason }) }))
  })
  act(() => hook.result.current.connect('run-a'))
  const source = Source.opened[0]
  notify(source, 'model')
  expect(hook.result.current.wait?.reason).toBe('model')
  notify(source, 'server', 'other')
  notify(source, 'invalid')
  expect(hook.result.current.wait?.reason).toBe('model')
  expect(useAgentStore.getState().lastSeq).toBe(0)
  expect(useAgentStore.getState().messages).toHaveLength(0)
  notify(source, null)
  expect(hook.result.current.wait).toBeNull()
  notify(source, 'model')
  act(() => hook.result.current.connect('run-a'))
  notify(source, 'server')
  expect(hook.result.current.wait).toBeNull()
  notify(Source.opened[1], 'server')
  expect(hook.result.current.wait?.reason).toBe('server')
  act(() => hook.result.current.disconnect())
  expect(hook.result.current.wait).toBeNull()
})

it.each(['model', 'server'] as const)('shows one accessible waiting status for %s', reason => {
  const view = render(<AgentWaitNotice reason={reason} />)
  const status = view.getByRole('status')
  expect(status.querySelectorAll('.agent-processing-shimmer')).toHaveLength(1)
  expect(status.textContent).not.toContain('正在思考')
  expect(status.textContent).toContain('排队')
})

function savedPlanHistory(runId: string, orders: number[]): AgentUIMessage[] {
  return [{ id: `${runId}-message`, runId, role: 'assistant', createdAt: '2026-11-27T02:05:00Z', parts: orders.map(order => ({
    type: 'tool-call', toolName: 'plan_save', callId: `${runId}-save-${order}`, title: '写入计划', args: null,
    status: 'success', display: { kind: 'planFile', artifactId: `${runId}-plan-${order}`, title: `第${order}章细纲`, content: '合成细纲。' },
  })) }]
}

it('announces the first reconnect and its subsequent attempt count without requiring an action', () => {
  const view = render(<AgentConnectionNotice attempt={1} />)
  const notice = view.getByRole('status')
  expect(notice.getAttribute('aria-live')).toBe('polite')
  expect(notice.textContent).toContain('正在重新连接')
  expect(notice.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  view.rerender(<AgentConnectionNotice attempt={2} />)
  expect(notice.querySelector('.agent-connection-counter-new')?.textContent).toBe('2')
  expect(notice.textContent).toContain('第 2 次重连，共 5 次')
  expect(view.queryByRole('button')).toBeNull()
})

it.each(['already active', 'active', 'completed'] as const)('refreshes the plan folder once when %s history supplies both missed receipts', (phase) => {
  const cloudFiles = Array.from({ length: 20 }, (_, index) => buildServerPlanFile({
    id: `plan-${index + 1}`, runId: 'run-a', title: `第${index + 1}章细纲`, content: '合成细纲。',
    createdAt: new Date(index).toISOString(), updatedAt: new Date(index).toISOString(),
    orderIndex: null, planKind: 'detail', planHash: 'a'.repeat(64), parentPlanId: 'parent', parentPlanHash: 'b'.repeat(64),
    target: { kind: 'future', targetOrderIndex: index + 1 }, reviewState: 'current',
  }))
  let sidebar = cloudFiles.slice(0, 18)
  const refresh = vi.fn(() => { sidebar = mergeWorkspacePlanFiles([], cloudFiles) })
  useAgentStore.setState({ workspaceActivities: [] })
  const history = savedPlanHistory('run-a', [19, 20])
  if (phase === 'already active') restoreActiveRunHistory(history, 'run-a', 'session-a', undefined, null, 10)
  const unsubscribe = observePlanFolderWrites('session-a', refresh)
  try {
    if (phase === 'active') restoreActiveRunHistory(history, 'run-a', 'session-a', undefined, null, 10)
    if (phase === 'completed') useAgentStore.getState().restoreMessages(history, 'session-a')
    expect(refresh).toHaveBeenCalledOnce()
    expect(sidebar).toHaveLength(20)
    expect(sidebar.slice(-2).map(file => file.backendArtifactId)).toEqual(['plan-19', 'plan-20'])
    useAgentStore.getState().restoreMessages(history, 'session-a')
    expect(refresh).toHaveBeenCalledOnce()
    useAgentStore.getState().restoreMessages(savedPlanHistory('run-b', [1]), 'session-b')
    expect(refresh).toHaveBeenCalledOnce()
  } finally { unsubscribe() }
})

it('refreshes on a saved plan SSE witness and ignores streaming deltas and replayed history while the session stays open', () => {
  const refresh = vi.fn()
  useAgentStore.setState({ workspaceActivities: [], loadedSessionId: 'session-a' })
  const unsubscribe = observePlanFolderWrites('session-a', refresh)
  const hook = renderHook(() => useAgentStream())
  try {
    act(() => hook.result.current.connect('run-a'))
    const source = Source.opened[0]
    const history = savedPlanHistory('run-a', [19])
    const part = history[0].parts[0]
    if (part.type !== 'tool-call') throw Error('Missing fixture receipt')
    const { id: messageId, createdAt: ts, runId } = history[0]
    const { callId, toolName, display, title } = part
    act(() => {
      source.send({ type: 'tool.call', seq: 1, ts, runId, messageId, callId, toolName, title, args: null })
      for (let seq = 2; seq < 10; seq++) source.send({ type: 'tool.delta', seq, ts, runId, messageId, callId, toolName, argsChars: seq * 50 })
    })
    expect(refresh).not.toHaveBeenCalled()
    act(() => source.send({ type: 'tool.result', seq: 10, ts, runId, messageId, callId, toolName, ok: true, summary: '已保存', display }))
    expect(refresh).toHaveBeenCalledOnce()
    const savedReceipts = useAgentStore.getState().planFolderWriteReceipts
    act(() => {
      for (let seq = 11; seq < 20; seq++) {
        useAgentStore.getState().applyEvent({ type: 'reasoning.delta', seq, ts, runId, messageId, delta: '合成流式推理' })
      }
    })
    expect(useAgentStore.getState().planFolderWriteReceipts).toBe(savedReceipts)
    expect(refresh).toHaveBeenCalledOnce()
    act(() => useAgentStore.getState().restoreMessages(history, 'session-a'))
    expect(refresh).toHaveBeenCalledOnce()
  } finally { unsubscribe() }
})

it('observes two runs that reuse the same provider call ID for the same plan', () => {
  const refresh = vi.fn()
  useAgentStore.setState({ workspaceActivities: [], loadedSessionId: 'session-a' })
  const unsubscribe = observePlanFolderWrites('session-a', refresh)
  const planResult = (runId: string, messageId: string): AgentStreamEvent => ({
    type: 'tool.result', runId, messageId, seq: 1, ts: '', callId: 'provider-call-0', toolName: 'plan_save',
    ok: true, summary: '已保存', display: { kind: 'planDiff', artifactId: 'plan-19', title: '第十九章细纲', beforeTitle: '第十九章细纲', before: '', after: runId },
  })
  try {
    useAgentStore.getState().applyEvent(planResult('run-a', 'message-a'))
    useAgentStore.getState().resumeRun('run-b', 'session-a')
    useAgentStore.getState().applyEvent(planResult('run-b', 'message-b'))
    expect(refresh).toHaveBeenCalledTimes(2)
    const { messages, workspaceActivities } = useAgentStore.getState()
    expect(workspaceActivities).toMatchObject([
      { messageId: 'message-a', callId: 'provider-call-0', status: 'done', display: { after: 'run-a' } },
      { messageId: 'message-b', callId: 'provider-call-0', status: 'done', display: { after: 'run-b' } },
    ])
    expect(useAgentStore.getState().planFolderWriteReceipts.size).toBe(2)
    // Duplicate delivery from the current run and stale delivery from its predecessor
    // cannot create a third activity, receipt or refresh.
    useAgentStore.getState().applyEvent(planResult('run-b', 'message-b'))
    useAgentStore.getState().applyEvent(planResult('run-a', 'message-a'))
    expect(useAgentStore.getState().workspaceActivities).toEqual(workspaceActivities)
    useAgentStore.getState().restoreMessages(messages, 'session-a')
    expect(useAgentStore.getState().workspaceActivities).toEqual(workspaceActivities.map(activity => ({ ...activity, accepted: false })))
    expect(useAgentStore.getState().planFolderWriteReceipts.size).toBe(2)
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally { unsubscribe() }
})

it('observes a restored child receipt whose call ID overlaps a top-level save, and consumes its SSE replay once', () => {
  const refresh = vi.fn()
  const [message] = savedPlanHistory('run-a', [19])
  const saved = message.parts[0]
  if (saved.type !== 'tool-call') throw Error('Missing fixture receipt')
  const unsubscribe = observePlanFolderWrites('session-a', refresh)
  try {
    useAgentStore.getState().restoreMessages([message], 'session-a')
    expect(refresh).toHaveBeenCalledOnce()
    const restored = [{ ...message, parts: [...message.parts, { ...saved, subagentCallId: 'inline-writer' }] }]
    restoreActiveRunHistory(restored, 'run-a', 'session-a', undefined, null, 1)
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(useAgentStore.getState().workspaceActivities).toHaveLength(1)
    useAgentStore.getState().applyEvent({ type: 'tool.result', runId: message.runId, messageId: message.id, seq: 2, ts: message.createdAt,
      callId: saved.callId, toolName: saved.toolName, subagentCallId: 'inline-writer', ok: true, summary: '已保存', display: saved.display })
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally { unsubscribe() }
})

it('rejects callbacks and errors from an old source even when a new connection resumes the same run', () => {
  const received = vi.fn(), error = vi.fn()
  const hook = renderHook(() => useAgentStream(received, error))
  act(() => hook.result.current.connect('run-a'))
  const old = Source.opened[0]
  act(() => hook.result.current.connect('run-a'))
  act(() => { old.send(resultEvent()); old.onerror?.() })
  expect(received).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled()
  expect(useAgentStore.getState().lastSeq).toBe(0)
  act(() => Source.opened[1].send(resultEvent()))
  expect(received).toHaveBeenCalledExactlyOnceWith(resultEvent())
})

it('reconnects every ten seconds to the same event cursor and delivers a replayed save only once', () => {
  vi.useFakeTimers()
  const received = vi.fn(), reconcile = vi.fn()
  const hook = renderHook(() => useAgentStream(received, reconcile))
  act(() => hook.result.current.connect('run-a'))
  const first = Source.opened[0]
  const progress: AgentStreamEvent = { type: 'text.delta', seq: 2, runId: 'run-a', ts: '', messageId: 'm', delta: '合成正文' }
  act(() => { first.send(progress); first.onerror?.(); first.onerror?.() })
  expect(hook.result.current.reconnectingRunId).toBe('run-a')
  expect(hook.result.current.reconnectAttempt).toBe(1)
  expect(useAgentStore.getState().lastSeq).toBe(2)
  expect(reconcile).toHaveBeenCalledTimes(1)
  act(() => vi.advanceTimersByTime(9_999))
  expect(Source.opened).toHaveLength(1)
  act(() => vi.advanceTimersByTime(1))
  expect(hook.result.current.reconnectAttempt).toBe(1)
  expect(Source.opened[1].url).toMatch(/\/run-a\/stream\?since=2&sync=1&pulse=1$/)
  // A handshake that never reports either success or failure gets a fresh attempt.
  act(() => vi.advanceTimersByTime(10_000))
  expect(hook.result.current.reconnectAttempt).toBe(2)
  expect(Source.opened[1].close).toHaveBeenCalledOnce()
  const active = Source.opened[2]
  expect(active.url).toBe(Source.opened[1].url)
  act(() => {
    Source.opened[1].onopen?.()
    active.onopen?.()
    active.send(progress)
    active.send(resultEvent())
    active.send(resultEvent())
    vi.advanceTimersByTime(30_000)
  })
  expect(hook.result.current.reconnectingRunId).toBeNull()
  expect(hook.result.current.reconnectAttempt).toBe(0)
  expect(received.mock.calls.map(([event]) => event.seq)).toEqual([2, 3])
  expect(Source.opened).toHaveLength(3)
})

it.each(['web', 'android'])('resumes on attempt four and starts a second outage at one (%s)', platform => {
  vi.useFakeTimers()
  if (platform === 'android') vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.18')
  const stop = vi.spyOn(agentApi, 'stopDisconnectedAgentRun')
  const received = vi.fn()
  const hook = renderHook(() => useAgentStream(received))
  act(() => {
    hook.result.current.connect('run-a', 0, 'owner-grant', platform === 'android' ? true : undefined)
    Source.opened[0].send(resultEvent(1))
    Source.opened[0].onerror?.()
  })
  for (let attempt = 1; attempt <= 4; attempt++) {
    act(() => vi.advanceTimersByTime(10_000))
    expect(hook.result.current.reconnectAttempt).toBe(attempt)
    expect(Source.opened[attempt].url).toMatch(/\/run-a\/stream\?since=1&sync=1&pulse=1$/)
  }

  const recovered = Source.opened[4]
  act(() => {
    recovered.onopen?.()
    recovered.send(resultEvent(2))
  })
  expect(hook.result.current.reconnectingRunId).toBeNull()
  expect(hook.result.current.reconnectAttempt).toBe(0)
  expect(useAgentStore.getState()).toMatchObject({ phase: 'running', lastSeq: 2 })

  act(() => recovered.onerror?.())
  expect(hook.result.current.reconnectAttempt).toBe(1)
  act(() => vi.advanceTimersByTime(10_000))
  expect(hook.result.current.reconnectAttempt).toBe(1)
  expect(Source.opened[5].url).toMatch(/\/run-a\/stream\?since=2&sync=1&pulse=1$/)
  act(() => {
    Source.opened[5].send(resultEvent(2))
    Source.opened[5].send(resultEvent(3))
    vi.advanceTimersByTime(60_000)
  })
  expect(hook.result.current.reconnectAttempt).toBe(0)
  expect(received.mock.calls.map(([event]) => event.seq)).toEqual([1, 2, 3])
  expect(stop).not.toHaveBeenCalled()
  expect(Source.opened).toHaveLength(6)
})

it('keeps application errors separate from a broken connection and cancels retries on switch or unmount', () => {
  vi.useFakeTimers()
  const reconcile = vi.fn()
  const hook = renderHook(() => useAgentStream(undefined, reconcile))
  act(() => hook.result.current.connect('run-a', 8))
  const first = Source.opened[0]
  act(() => first.onerror?.(new MessageEvent('error', { data: '{}' })))
  expect(reconcile).not.toHaveBeenCalled()
  act(() => {
    first.onerror?.()
    useAgentStore.getState().resumeRun('run-b', 'session-b')
    hook.result.current.connect('run-b')
    Source.opened[1].onopen?.()
    vi.advanceTimersByTime(20_000)
  })
  expect(Source.opened).toHaveLength(2)
  expect(hook.result.current.reconnectingRunId).toBeNull()
  act(() => Source.opened[1].onerror?.())
  hook.unmount()
  act(() => vi.advanceTimersByTime(30_000))
  expect(Source.opened).toHaveLength(2)
})

it('stops reconnecting if the persisted task status confirms completion during the outage', () => {
  vi.useFakeTimers()
  const hook = renderHook(() => useAgentStream())
  act(() => {
    hook.result.current.connect('run-a')
    Source.opened[0].onerror?.()
    useAgentStore.getState().syncRemoteRunStatuses({ 'session-a': { runId: 'run-a', status: 'completed', finishedAt: '2026-12-01T10:20:00.000Z' } })
    vi.advanceTimersByTime(30_000)
  })
  expect(Source.opened).toHaveLength(1)
  expect(useAgentStore.getState().phase).toBe('succeeded')
  expect(hook.result.current.reconnectingRunId).toBeNull()
})

it('detects a stalled first handshake and can restore the connection on the first valid replay frame', () => {
  vi.useFakeTimers()
  const reconcile = vi.fn()
  const hook = renderHook(() => useAgentStream(undefined, reconcile))
  act(() => { hook.result.current.connect('run-a', 8); vi.advanceTimersByTime(10_000) })
  expect(Source.opened.map(source => source.url)).toHaveLength(2)
  expect(Source.opened[1].url).toMatch(/\/run-a\/stream\?since=8&sync=1&pulse=1$/)
  expect(reconcile).toHaveBeenCalledExactlyOnceWith('run-a')
  expect(hook.result.current.reconnectingRunId).toBe('run-a')
  act(() => { Source.opened[1].send(resultEvent(9)); vi.advanceTimersByTime(20_000) })
  expect(hook.result.current.reconnectingRunId).toBeNull()
  expect(Source.opened).toHaveLength(2)
})

it.each(['background', 'offline'] as const)('waits for the Android app to return from %s and restores the original cursor', async condition => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.18')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const stop = vi.spyOn(agentApi, 'stopDisconnectedAgentRun').mockResolvedValue({ status: 'changed' })
  const reconcile = vi.fn()
  const hook = renderHook(() => useAgentStream(undefined, reconcile))
  act(() => hook.result.current.connect('run-a', 8, 'owner-grant'))
  act(() => {
    Source.opened[0].send(resultEvent(9))
    Source.opened[0].onerror?.()
    vi.advanceTimersByTime(40_000)
    if (condition === 'background') {
      hidden.mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
    } else {
      online.mockReturnValue(false)
      window.dispatchEvent(new Event('offline'))
    }
    vi.advanceTimersByTime(120_000)
  })
  expect(Source.opened).toHaveLength(5)
  expect(stop).not.toHaveBeenCalled()
  expect(hook.result.current.reconnectingRunId).toBeNull()

  await act(async () => {
    if (condition === 'background') {
      hidden.mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
    } else {
      online.mockReturnValue(true)
      window.dispatchEvent(new Event('online'))
    }
  })
  expect(Source.opened).toHaveLength(6)
  expect(new URL(Source.opened[5].url, 'http://localhost').searchParams.get('since')).toBe('9')
  expect(hook.result.current.reconnectAttempt).toBe(0)
  act(() => Source.opened[5].send({ type: 'run.paused', runId: 'run-a', seq: 10, ts: '', reason: 'connection_lost' }))
  expect(useAgentStore.getState().phase).toBe('paused')
  expect(hook.result.current.reconnectingRunId).toBeNull()
  expect(stop).not.toHaveBeenCalled()
})

it.each([false, true])('allows at most five stream retries and stops only the owning tab (%s)', async owns => {
  vi.useFakeTimers()
  const stop = vi.spyOn(agentApi, 'stopDisconnectedAgentRun').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ status: 'changed' })
  const hook = renderHook(() => useAgentStream())
  act(() => { hook.result.current.connect('network-' + owns, 0, owns ? 'owner-grant' : undefined) })
  useAgentStore.setState({ runId: 'network-' + owns, phase: 'running' })
  act(() => Source.opened[0].onerror?.())
  for (let n = 1; n <= 5; n++) {
    act(() => vi.advanceTimersByTime(10_000))
    expect(hook.result.current.reconnectAttempt).toBe(n)
    await act(async () => Source.opened[n].onerror?.())
  }
  expect(Source.opened).toHaveLength(6)
  expect(hook.result.current.reconnectStatus).toBe(owns ? 'stop_pending' : 'observer')
  expect(stop).toHaveBeenCalledTimes(owns ? 1 : 0)
  if (owns) {
    hook.unmount()
    const restored = renderHook(() => useAgentStream())
    await act(async () => restored.result.current.connect('network-true'))
    expect(restored.result.current.reconnectStatus).toBe('changed')
    expect(stop).toHaveBeenLastCalledWith('network-true', 'owner-grant', expect.any(AbortSignal))
  }
  act(() => vi.advanceTimersByTime(60_000))
  expect(Source.opened).toHaveLength(6)
})

it('forwards only store-accepted events and a foreign or duplicate terminal cannot close the active stream', () => {
  const received = vi.fn()
  const hook = renderHook(() => useAgentStream(received))
  act(() => hook.result.current.connect('run-a'))
  const source = Source.opened[0]
  act(() => { source.send(resultEvent()); source.send(resultEvent()); source.send({ type: 'run.paused', runId: 'other', seq: 9, ts: '', reason: 'needs_input' }); source.send({ type: 'run.paused', runId: 'run-a', seq: 2, ts: '', reason: 'needs_input' }) })
  expect(received).toHaveBeenCalledOnce(); expect(source.close).not.toHaveBeenCalled()
  act(() => source.send({ type: 'run.paused', runId: 'run-a', seq: 4, ts: '', reason: 'needs_input' }))
  expect(received).toHaveBeenCalledTimes(2); expect(source.close).toHaveBeenCalledOnce()
})

it.each(['foreign-run','user-role'] as const)('does not forward rejected tool ownership to workspace callbacks: %s',kind=>{
  const parts=[],message={id:'message-a',runId:kind==='foreign-run'?'old-run':'run-a',role:kind==='user-role'?'user' as const:'assistant' as const,parts,createdAt:'2026-10-15T00:00:00Z'}
  useAgentStore.setState({messages:[message],liveToolDrafts:{},workspaceActivities:[]})
  const received=vi.fn(),hook=renderHook(()=>useAgentStream(received))
  act(()=>hook.result.current.connect('run-a'))
  const source=Source.opened[0],base={runId:'run-a',messageId:'message-a',callId:'write-a',ts:message.createdAt,toolName:'chapter_write'}
  act(()=>source.send({...base,seq:1,type:'tool.delta',argsChars:20,draft:{kind:'chapter',toolName:'chapter_write',targetId:'chapter-a',content:'Rejected preview'}}))
  act(()=>source.send({...base,seq:2,type:'tool.call',title:'写入正文',args:{chapterId:'chapter-a'}}))
  act(()=>source.send(resultEvent(3)))
  expect(received).not.toHaveBeenCalled()
  expect(useAgentStore.getState()).toMatchObject({lastSeq:0,messages:[message],liveToolDrafts:{},workspaceActivities:[]})
  expect(source.close).not.toHaveBeenCalled()
})

it('retains the original host epoch when callbacks change before the old connection cleanup', () => {
  const received = vi.fn()
  const hook = renderHook(({ current }: { current: ChapterStreamOwner }) => {
    const latest = useRef(current); latest.current = current
    return useAgentStream(event => {
      const live = useAgentStore.getState()
      if (isWorkspaceStreamOwnerCurrent({ origin: current, current: latest.current, activeSessionId: live.activeSessionId, activeRunId: live.runId, eventRunId: event.runId })) received(event)
    })
  }, { initialProps: { current: owner } })
  act(() => hook.result.current.connect('run-a'))
  hook.rerender({ current: { ...owner, epoch: 3 } })
  act(() => Source.opened[0].send(resultEvent()))
  expect(received).not.toHaveBeenCalled()
})

it('keeps saved revision8 and pending body/plan baselines after A -> B -> A and actual seq0 stream replay', () => {
  const after = { id: 'chapter-a', title: 'A', content: 'AI正文', summary: '', revision: 7, status: 'draft' as const, visibility: 'private' as const, orderIndex: 1, localOnly: false }
  let review: ChapterPendingReview = { id: 'review-a', chapterId: after.id, runId: 'run-a', before: { ...after, content: '原文', revision: 6 }, after, rollbackSnapshot: { kind: 'restore_chapter', chapter: { ...after, content: '原文', wordCount: 2, updatedAt: null } }, description: '待确认', createdAt: '' }
  const plan: PlanPendingReview = { id: 'plan-a', backendArtifactId: 'plan-a', title: '计划', beforeTitle: '旧计划', before: '原计划', after: '最新计划', description: '待确认', runId: 'run-a', createdAt: '', lastAppliedEvent: { runId: 'run-a', seq: 5 } }
  const cursors = new Map<string, ReviewStreamCursor>()
  const applied = vi.fn()
  const hook = renderHook(({ current }: { current: ChapterStreamOwner }) => useAgentStream(event => {
    if (!claimWorkspaceStreamEvent(cursors, current, event)) return
    if (event.type !== 'tool.result') return
    if (event.display?.kind === 'chapterDiff') {
      if (isReviewStreamReplay(review.lastAppliedEvent, event) || isStaleChapterReview(event.display.revision, review.after.revision)) return
      applied(event)
    } else if (event.display?.kind === 'planFile' && !isReviewStreamReplay(plan.lastAppliedEvent, event)) applied(event)
  }), { initialProps: { current: owner } })
  act(() => hook.result.current.connect('run-a'))
  act(() => Source.opened[0].send(resultEvent()))
  // The switch save advances only after/revision; serialize and restore the same
  // pending review, exactly as the durable review storage does between novels.
  review = { ...review, after: { ...review.after, revision: 8, content: '作者保存的新输入' } }
  writeStoredPendingReview('pending:a', [review])
  act(() => { hook.result.current.disconnect(); useAgentStore.getState().resumeRun('run-b', 'session-b') })
  hook.rerender({ current: { novelId: 'b', scope: 'user:b:task-b', sessionId: 'session-b', epoch: 2 } })
  act(() => hook.result.current.connect('run-b'))
  act(() => { hook.result.current.disconnect(); useAgentStore.getState().resumeRun('run-a', 'session-a') })
  hook.rerender({ current: { ...owner, epoch: 3 } })
  review = readStoredPendingReviewList<ChapterPendingReview>('pending:a')[0]
  const saved = structuredClone(review)
  act(() => hook.result.current.connect('run-a', 0))
  const replay = Source.opened[2]
  expect(replay.url).toContain('/run-a/stream')
  act(() => { replay.send(resultEvent()); replay.send({ ...resultEvent(5), display: { kind: 'planFile', artifactId: 'plan-a', title: '计划', content: '旧的重放计划' } }) })
  expect(useAgentStore.getState().lastSeq).toBe(5)
  expect(applied).not.toHaveBeenCalled()
  expect(review).toEqual(saved); expect(review.after.revision).toBe(8)
  expect(plan).toMatchObject({ before: '原计划', after: '最新计划', runId: 'run-a', lastAppliedEvent: { seq: 5 } })
  const newer = { ...resultEvent(6), display: { ...resultEvent().display, kind: 'chapterDiff' as const, chapterId: 'chapter-a', chapterTitle: 'A', before: '作者保存的新输入', after: '后续真实修改', revision: 9, appliedDirectly: true } }
  act(() => replay.send(newer))
  expect(applied).toHaveBeenCalledExactlyOnceWith(newer)
})

it('rejects older revisions after a reload even without an in-memory replay cursor', () => {
  expect(isStaleChapterReview(7, 8, 8, 8)).toBe(true)
  expect(isStaleChapterReview(8, 8)).toBe(true)
  expect(isStaleChapterReview(9, 8)).toBe(false)
  expect(isStaleChapterReview(undefined, 8)).toBe(true)
  expect(isStaleChapterReview(7, undefined, 8)).toBe(true)
})

it('filters old and duplicate deltas before merging the next animation-frame batch', () => {
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const received = vi.fn()
  const hook = renderHook(() => useAgentStream(received))
  act(() => {
    hook.result.current.connect('run-a')
    useAgentStore.setState({ lastSeq: 5, messages: [{ id: 'm', runId: 'run-a', role: 'assistant', parts: [], createdAt: '' }] })
  })
  const source = Source.opened[0]
  const delta = (seq: number, text: string): AgentStreamEvent => ({ type: 'text.delta', runId: 'run-a', messageId: 'm', seq, delta: text, ts: '' })
  // The actual author-text stream publishes complete paragraphs, not partial prose.
  act(() => { source.send(delta(5, '旧')); source.send(delta(6, '新')); source.send(delta(6, '重复')); source.send(delta(7, '内容\n\n')); frame?.(0) })
  expect(received).toHaveBeenCalledExactlyOnceWith(delta(7, '新内容\n\n'))
  expect(useAgentStore.getState().messages[0].parts).toEqual([{ type: 'text', text: '新内容\n\n' }])
})

it('flushes a scheduled visible frame when hidden, then keeps background deltas flowing without rAF', () => {
  vi.useFakeTimers()
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const frame = vi.fn(() => 41), cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', frame)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const received = vi.fn(), hook = renderHook(() => useAgentStream(received))
  act(() => {
    useAgentStore.setState({ messages: [{ id: 'm', runId: 'run-a', role: 'assistant', parts: [], createdAt: '' }] })
    hook.result.current.connect('run-a')
  })
  const source = Source.opened[0]
  const delta = (seq: number): AgentStreamEvent => ({ type: 'text.delta', runId: 'run-a', messageId: 'm', seq, delta: `第${seq}段。\n\n`, ts: '' })
  act(() => source.send(delta(1)))
  expect(frame).toHaveBeenCalledOnce()
  expect(received).not.toHaveBeenCalled()
  act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')) })
  expect(cancel).toHaveBeenCalledWith(41)
  expect(received).toHaveBeenCalledExactlyOnceWith(delta(1))
  act(() => { source.send(delta(2)); vi.advanceTimersByTime(100) })
  expect(received).toHaveBeenCalledTimes(2)
  expect(useAgentStore.getState().lastSeq).toBe(2)
  expect(frame).toHaveBeenCalledOnce()
  act(() => source.send(delta(3)))
  expect(vi.getTimerCount()).toBe(1)
  act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')) })
  expect(received).toHaveBeenCalledTimes(3)
  expect(Source.opened.at(-1)?.url).toContain('since=3&sync=1')
  expect(source.close).toHaveBeenCalledOnce()
  expect(useAgentStore.getState().messages[0].parts).toEqual([{ type: 'text', text: '第1段。\n\n第2段。\n\n第3段。\n\n' }])
  hook.unmount()
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(received).toHaveBeenCalledTimes(3)
})

it('clears a background batch before cancellation and cannot deliver it into a switched run', () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const received = vi.fn(), hook = renderHook(() => useAgentStream(received))
  act(() => hook.result.current.connect('run-a'))
  const source = Source.opened[0]
  const delta: AgentStreamEvent = { type: 'reasoning.delta', runId: 'run-a', messageId: 'm', seq: 1, delta: '合成思考。', ts: '' }
  const cancelled: AgentStreamEvent = { type: 'run.finished', runId: 'run-a', seq: 2, ts: '', status: 'cancelled',
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, artifacts: [], outputSummary: '' }
  act(() => source.send(delta))
  expect(vi.getTimerCount()).toBe(1)
  act(() => source.send(cancelled))
  expect(received.mock.calls.map(call => call[0])).toEqual([delta, cancelled])
  expect(source.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  act(() => {
    useAgentStore.setState({ runId: 'run-b', phase: 'running', lastSeq: 0, messages: [] })
    hook.result.current.connect('run-b')
    source.send({ ...delta, seq: 3 })
    document.dispatchEvent(new Event('visibilitychange'))
    vi.runOnlyPendingTimers()
  })
  expect(received).toHaveBeenCalledTimes(2)
  expect(useAgentStore.getState()).toMatchObject({ runId: 'run-b', lastSeq: 0, messages: [] })
  hook.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('applies ordered worker batches and drops callbacks after switching streams', () => {
  class StreamWorker {
    static opened: StreamWorker[] = []
    onmessage: ((event: MessageEvent) => void) | null = null
    terminate = vi.fn()
    postMessage = vi.fn()
    constructor() { StreamWorker.opened.push(this) }
    send(events: AgentStreamEvent[]) {
      this.onmessage?.(new MessageEvent('message', { data: { type: 'events', events } }))
    }
  }
  vi.stubGlobal('Worker', StreamWorker)
  const receive = vi.fn()
  const hook = renderHook(() => useAgentStream(receive))
  act(() => hook.result.current.connect('run-a', 2))
  const old = StreamWorker.opened[0]
  expect(old.postMessage).toHaveBeenCalledWith(expect.stringContaining('/run-a/stream?since=2'))

  act(() => hook.result.current.connect('run-a'))
  const worker = StreamWorker.opened[1]
  expect(old.terminate).toHaveBeenCalledOnce()
  act(() => old.send([resultEvent(8)]))
  expect(receive).not.toHaveBeenCalled()

  const delta = (seq: number, text: string): AgentStreamEvent => ({
    type: 'text.delta', runId: 'run-a', ts: '', messageId: 'message-a', seq, delta: text,
  })
  act(() => worker.send([delta(1, '甲'), delta(1, '重复'), delta(2, '乙'), resultEvent(3)]))
  expect(receive.mock.calls.map(([event]) => event.seq)).toEqual([2, 3])
  expect(receive.mock.calls[0][0]).toMatchObject({ delta: '甲乙' })
  expect(useAgentStore.getState().lastSeq).toBe(3)
  expect(Source.opened).toHaveLength(0)
})

it('keeps the requested cursor when worker initialization is unsupported', () => {
  class StreamWorker {
    static current: StreamWorker
    onmessage: ((event: MessageEvent) => void) | null = null
    terminate = vi.fn()
    postMessage = vi.fn()
    constructor() { StreamWorker.current = this }
  }
  vi.stubGlobal('Worker', StreamWorker)
  const receive = vi.fn()
  const hook = renderHook(() => useAgentStream(receive))
  act(() => hook.result.current.connect('run-a', 2))
  const worker = StreamWorker.current
  act(() => worker.onmessage?.(new MessageEvent('message', { data: { type: 'unsupported' } })))
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(Source.opened[0].url).toContain('/run-a/stream?since=2')
  act(() => Source.opened[0].send(resultEvent(3)))
  expect(receive).toHaveBeenCalledExactlyOnceWith(resultEvent(3))
})

it('keeps observing a cloud run after five retries and replays its saved receipt on the same cursor', () => {
  vi.useFakeTimers()
  const receive = vi.fn()
  const stop = vi.spyOn(agentApi, 'stopDisconnectedAgentRun')
  useAgentStore.setState({ lastSeq: 2 })
  const first = renderHook(() => useAgentStream(receive))
  act(() => first.result.current.connect('run-a', 2, undefined, true))
  first.unmount()

  // A Work / IDE remount keeps the server's observation policy for this run.
  const remounted = renderHook(() => useAgentStream(receive))
  act(() => remounted.result.current.connect('run-a', 2))
  for (let attempt = 1; attempt <= 7; attempt++) act(() => { vi.advanceTimersByTime(10_000) })
  expect(Source.opened).toHaveLength(9)
  const latest = Source.opened.at(-1)!
  expect(latest.url).toContain('/run-a/stream?since=2')
  expect(remounted.result.current.reconnectStatus).toBe('retrying')
  expect(remounted.result.current.reconnectAttempt).toBe(5)
  expect(stop).not.toHaveBeenCalled()
  act(() => {
    latest.send(resultEvent(3))
    latest.send(resultEvent(3))
  })
  expect(receive).toHaveBeenCalledExactlyOnceWith(resultEvent(3))
  expect(remounted.result.current.reconnectingRunId).toBeNull()
  connectionObservation('run-a', null)
})

it('delivers deferred tool cleanup after preparation and before the next receipt', () => {
  const receive = vi.fn()
  const hook = renderHook(() => useAgentStream(receive))
  act(() => hook.result.current.connect('run-a'))
  const common = { runId: 'run-a', messageId: 'message-a', callId: 'write-a', toolName: 'chapter_write', ts: '' }
  const source = Source.opened[0]
  act(() => {
    source.send({ ...common, type: 'tool.delta', seq: 1, argsChars: 40, title: '写入章节' })
    source.send({ ...common, type: 'tool.deferred', seq: 2, reason: '合成延后', execution: 'not_dispatched' })
    source.send(resultEvent(3))
  })
  expect(receive.mock.calls.map(([event]) => [event.type, event.seq])).toEqual([
    ['tool.delta', 1], ['tool.deferred', 2], ['tool.result', 3],
  ])
})

it('updates only the active progress slot and drops duplicate or foreign notifications', () => {
  const delta = { type: 'tool.delta', ts: '', runId: 'run-a', messageId: 'live', callId: 'save', toolName: 'chapter_write', argsChars: 12, seq: 1 } as const
  const { applyEvent } = useAgentStore.getState()
  const listener = vi.fn()
  const unsubscribe = useAgentStore.subscribe(listener)
  try {
    applyEvent(delta)
    const current = useAgentStore.getState()
    applyEvent(delta)
    applyEvent({ ...delta, runId: 'other', seq: 90 })
    expect(useAgentStore.getState()).toBe(current)
    expect(listener).toHaveBeenCalledTimes(1)
    applyEvent({ ...delta, seq: 2 })
    expect(useAgentStore.getState().lastSeq).toBe(2)
    expect(useAgentStore.getState().messages).toBe(current.messages)
    applyEvent({ ...delta, seq: 3, argsChars: 80 })
    expect(useAgentStore.getState().messages[0].parts).toMatchObject([{ callId: 'save', progressChars: 80 }])
    expect(current.messages[0].parts).toMatchObject([{ callId: 'save', progressChars: 12 }])
  } finally { unsubscribe() }
})

it('keeps an earlier tool draft when the final progress delta in a frame carries only a count', () => {
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const received = vi.fn()
  const hook = renderHook(() => useAgentStream(received))
  act(() => { hook.result.current.connect('run-a') })
  const source = Source.opened[0]
  const delta = { type: 'tool.delta', ts: '', runId: 'run-a', messageId: 'live', callId: 'save', toolName: 'chapter_write' } as const
  const draft = { kind: 'chapter', toolName: 'chapter_write', targetId: 'c', content: '旧灯塔的钟响了。' } as const
  act(() => {
    source.send({ ...delta, argsChars: 13, seq: 1, draft })
    source.send({ ...delta, argsChars: 24, seq: 2 })
    source.send({ ...delta, argsChars: 36, seq: 3 })
    frame?.(0)
  })
  expect(received.mock.calls.map(([event]) => event.seq)).toEqual([1, 3])
  expect(useAgentStore.getState().liveToolDrafts.save).toEqual(draft)
  expect(useAgentStore.getState().messages[0].parts).toMatchObject([{ progressChars: 36 }])
})

function syncPage(source: Source, events:AgentStreamEvent[], done=true) {
  source.listeners.get('stream.sync')?.(new MessageEvent('stream.sync',{data:JSON.stringify({runId:'run-a',events,done})}))
}

it.each([
  ['device route return', false, 8],
  ['cloud route return', true, 8],
  ['cloud cold launch', true, 0],
  ['device reload while active', false, 0],
] as const)('presents the full saved suffix on %s and animates only the new tail', (_scenario, cloud, cursor)=>{
  useAgentStore.setState({lastSeq:cursor,motionAfterSeq:0,trackLocalRequestTiming:!!cursor,
    textRevealTargets:{prior:'old'},liveToolCallIds:new Set(['old']),liveToolReceiptIds:new Set(['old'])})
  const hook=renderHook(()=>useAgentStream())
  act(()=>hook.result.current.connect('run-a',cursor,undefined,cloud?true:undefined))
  const source=Source.opened[0]
  expect(source.url).toContain('sync=1')
  act(()=>syncPage(source,[resultEvent(9)],false))
  expect(useAgentStore.getState().lastSeq).toBe(cursor)
  act(()=>syncPage(source,[resultEvent(10,'other-run'),{...resultEvent(11),callId:'second'}]))
  expect(useAgentStore.getState().lastSeq).toBe(11)
  expect(useAgentStore.getState().textRevealTargets).toEqual({})
  expect(useAgentStore.getState().liveToolCallIds.size).toBe(0)
  expect(useAgentStore.getState().liveToolReceiptIds.size).toBe(0)
  act(()=>source.send({...resultEvent(12),callId:'new'}))
  expect([...useAgentStore.getState().liveToolCallIds]).toEqual(['new'])
})

it('restarts a partial sync from the last applied cursor and ignores the discarded source',()=>{
  vi.useFakeTimers()
  useAgentStore.setState({lastSeq:4,motionAfterSeq:0})
  const hook=renderHook(()=>useAgentStream())
  act(()=>hook.result.current.connect('run-a',4,undefined,true))
  const first=Source.opened[0]
  act(()=>{syncPage(first,[resultEvent(5)],false);first.onerror?.();vi.advanceTimersByTime(10000)})
  expect(Source.opened[1].url).toContain('since=4')
  act(()=>syncPage(first,[resultEvent(40)]))
  expect(useAgentStore.getState().lastSeq).toBe(4)
  act(()=>syncPage(Source.opened[1],[resultEvent(5),{type:'run.paused',runId:'run-a',seq:6,ts:'',reason:'needs_input'}]))
  expect(useAgentStore.getState().phase).toBe('paused')
  expect(Source.opened[1].close).toHaveBeenCalledOnce()
})

it('reobserves a silent durable connection from the retained cursor only after advertised pulses stop', () => {
  vi.useFakeTimers()
  const hook = renderHook(() => useAgentStream())
  act(() => hook.result.current.connect('run-a'))
  const source = Source.opened[0]
  act(() => source.onopen?.())
  act(() => vi.advanceTimersByTime(75_000))
  expect(Source.opened).toHaveLength(1)
  const pulse = () => source.listeners.get('agent_ping')?.(new MessageEvent('agent_ping', { data: '1' }))
  act(() => { pulse(); vi.advanceTimersByTime(45_000); pulse(); vi.advanceTimersByTime(45_000) })
  expect(Source.opened).toHaveLength(1)
  act(() => useAgentStore.setState({ lastSeq: 17 }))
  act(() => vi.advanceTimersByTime(20_000))
  expect(source.close).toHaveBeenCalledTimes(1)
  expect(Source.opened).toHaveLength(2)
  expect(Source.opened[1].url).toContain('17')
  expect(useAgentStore.getState()).toMatchObject({ runId: 'run-a', lastSeq: 17, phase: 'running' })
  act(() => hook.result.current.disconnect())
  act(() => vi.advanceTimersByTime(70_000))
  expect(Source.opened).toHaveLength(2)
})
