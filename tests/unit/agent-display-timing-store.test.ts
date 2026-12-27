import { beforeEach, expect, it } from 'vitest'
import { useAgentStore, readSessionMessagesCache } from '../../src/features/studio/agent/agentStore.js'
import { executionWaitLabel, executionWaitTarget } from '../../src/features/studio/agent/execution-wait.js'
import { runElapsedMs } from '../../shared/agent-timing.js'
import { projectBlockTimings, projectMessages } from '../../src/features/studio/agent/lib/message-projection.js'
import type { AgentRunTiming, AgentStreamEvent, AgentUIMessage } from '../../shared/contracts/agent-events.js'

const ts = (seconds: number) => new Date(Date.UTC(2026, 9, 18) + seconds * 1000).toISOString()
const user: AgentUIMessage = { id: 'u', runId: 'r', role: 'user', parts: [], createdAt: ts(0) }
const start = (seq: number, seconds: number): AgentStreamEvent => ({ type: 'run.started', runId: 'r', seq, ts: ts(seconds), mode: 'act', title: '隔离测试', agent: { type: 'novelist', title: '测试', model: 'speed' } })
const finish = (status: 'succeeded' | 'failed' | 'cancelled', seq = 4, seconds = 10): AgentStreamEvent => ({ type: 'run.finished', runId: 'r', seq, ts: ts(seconds), status, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, artifacts: [], outputSummary: '' })
beforeEach(() => {
  useAgentStore.getState().resetRun()
  useAgentStore.setState({
    runId: 'r', activeSessionId: 's', loadedSessionId: 's', phase: 'starting',
    messages: [{ ...user }], lastSeq: 0, workspaceActivities: [], sessionTerminals: {}, viewedSessionId: null,
  })
})
const current = () => useAgentStore.getState().messages[0].runTiming!
it('preserves the full latest measurement through repeated compaction events and run changes', () => {
  const { applyEvent } = useAgentStore.getState()
  const measure = (seq: number, estimatedTokens: number) => applyEvent({ type: 'context.usage', runId: 'r', seq,
    ts: ts(seq), estimatedTokens, contextWindowTokens: 128000, compactAtTokens: 99840 })
  const complete = (seq: number) => applyEvent({ type: 'context.compaction', state: 'completed', runId: 'r', seq,
    messageId: 'compact-' + seq, ts: ts(seq) })
  measure(1, 115391)
  complete(2)
  measure(3, 91570)
  measure(4, 103082)
  complete(2)
  expect(useAgentStore.getState().requestContext).toMatchObject({ sessionId: 's', runId: 'r', seq: 4, estimatedTokens: 103082 })
  complete(5)
  measure(6, 70400)
  useAgentStore.setState({ runId: 'next', phase: 'starting' })
  expect(useAgentStore.getState().requestContext).toMatchObject({ sessionId: 's', runId: 'r', seq: 6, estimatedTokens: 70400 })
})
it.each(['succeeded', 'failed', 'cancelled'] as const)('freezes %s runs using their terminal event', status => {
  useAgentStore.getState().applyEvent(start(1, 0))
  useAgentStore.getState().applyEvent({ type: 'message.start', runId: 'r', seq: 2, ts: ts(1), messageId: 'a', role: 'assistant' })
  expect(useAgentStore.getState().messages[1].runTiming).toEqual(current())
  useAgentStore.getState().applyEvent(finish(status))
  expect(runElapsedMs(current(), Date.parse(ts(999)))).toBe(10000)
  expect(current().status).toBe('finished')
})
it('pauses, resumes in the same run, and preserves time through cache and history restoration', () => {
  const state = useAgentStore.getState()
  state.applyEvent(start(1, 0))
  state.applyEvent({ type: 'run.paused', runId: 'r', seq: 2, ts: ts(10), reason: 'user_stop' })
  expect(runElapsedMs(current(), Date.parse(ts(99)))).toBe(10000)
  state.resumeRun('r', 's')
  state.applyEvent(start(3, 100))
  state.syncRemoteRunStatuses({ s: { runId: 'r', status: 'paused', finishedAt: ts(10) } })
  expect(useAgentStore.getState().phase).toBe('running')
  expect(runElapsedMs(current(), Date.parse(ts(105)))).toBe(15000)
  state.resetRun()
  const cached = readSessionMessagesCache('s')!
  expect(cached[0].runTiming?.activeSince).toBe(ts(100))
  state.restoreMessages(cached, 's')
  state.resumeRun('r', 's')
  state.applyEvent(start(3, 100)) // already included in the snapshot
  expect(runElapsedMs(current(), Date.parse(ts(107)))).toBe(17000)
})
it('suspends the activity clock during long waits and resumes only on actual execution', () => {
  const { applyEvent } = useAgentStore.getState()
  applyEvent(start(1, 0))
  applyEvent({ type: 'run.question_wait', waiting: true, runId: 'r', seq: 2, ts: ts(10) })
  expect(useAgentStore.getState().phase).toBe('awaiting_input')
  expect(runElapsedMs(current(), Date.parse(ts(1000)))).toBe(10000)
  applyEvent({ type: 'run.question_wait', waiting: false, runId: 'foreign', seq: 3, ts: ts(1000) })
  expect(useAgentStore.getState().phase).toBe('awaiting_input')
  applyEvent({ type: 'run.question_wait', waiting: false, runId: 'r', seq: 3, ts: ts(1000) })
  expect(useAgentStore.getState().phase).toBe('running')
  applyEvent(finish('succeeded', 4, 1005))
  expect(current()).toMatchObject({ status: 'finished', elapsedMs: 15000 })
})
it('rejects late events and timing responses after a session switch', () => {
  useAgentStore.getState().applyEvent(start(1, 0))
  const original = current()
  useAgentStore.getState().reconcileRunTimings([{ ...user, runTiming: { ...original, elapsedMs: 99999 } }], 'other', 'r')
  useAgentStore.getState().applyEvent({ ...start(2, 5), runId: 'other' })
  expect(current()).toEqual(original)
  useAgentStore.getState().reconcileRunTimings([{ ...user, runTiming: { ...original, lastSeq: 0, elapsedMs: 99999 } }], 's', 'r')
  expect(current()).toEqual(original)
})
it('reconciles durable resume timing on retained message identities without counting root replay', () => {
  const timing: AgentRunTiming = { scopeId: 'root:root', sourceRunId: 'new', elapsedMs: 10000, activeSince: ts(100), status: 'running', lastSeq: 1 }
  useAgentStore.setState({ runId: 'new', messages: [{ ...user, runTiming: { ...timing, sourceRunId: 'r', activeSince: null, status: 'paused' } }] })
  useAgentStore.getState().reconcileRunTimings([{ ...user, runTiming: timing }], 's', 'new')
  useAgentStore.getState().applyEvent({ ...start(1, 0), runId: 'new' })
  expect(runElapsedMs(current(), Date.parse(ts(105)))).toBe(15000)
  useAgentStore.getState().applyEvent({ ...finish('succeeded', 2, 110), runId: 'new' })
  expect(runElapsedMs(current(), Date.parse(ts(999)))).toBe(20000)
})
it('routes the waiting label to just the prior author block until the new run emits an actual reply', () => {
  const timing: AgentRunTiming = { scopeId: 'root:root', sourceRunId: 'new', awaitingExecution: 'device',
    elapsedMs: 10000, activeSince: null, status: 'unknown', lastSeq: 1 }
  const history = [{ ...user, runTiming: timing }, { ...user, id: 'a', role: 'assistant' as const, runTiming: timing },
    { ...user, id: 'follow-up', liveInput: true as const, runTiming: timing }]
  const { blockInfoById, blockByAuthorId } = projectMessages(history)
  expect(blockByAuthorId.get('u')?.runIds).not.toContain('new')
  expect(executionWaitTarget(history, 'new', blockInfoById)).toBe('u')
  expect(executionWaitTarget(history, 'other', blockInfoById)).toBeUndefined()
  const withNewFollowup = [...history, { ...history[2], id: 'follow-up-2', runId: 'new' }]
  expect(executionWaitTarget(withNewFollowup, 'new', projectMessages(withNewFollowup).blockInfoById)).toBe('u')
  expect(executionWaitLabel(timing, 'ready', true)).toBe('正在等待设备接手')
  const single = history.slice(1)
  expect(executionWaitTarget(single, 'new', projectMessages(single).blockInfoById)).toBe('a')
})

it('ignores a slow queued history response after equal-sequence execution progress', () => {
  const queued: AgentRunTiming = { scopeId: 'root:root', sourceRunId: 'new', awaitingExecution: 'device',
    elapsedMs: 10000, activeSince: null, status: 'unknown', lastSeq: 1 }
  const active: AgentRunTiming = { scopeId: 'root:root', sourceRunId: 'new', elapsedMs: 10000, activeSince: ts(100), status: 'running', lastSeq: 1 }
  const history = [{ ...user, runTiming: queued }]
  useAgentStore.setState({ runId: 'new', messages: history })
  const store = useAgentStore.getState()
  store.applyEvent({ type: 'execution.progress', seq: 2, runId: 'new', ts: ts(100), revision: 1, stage: 'model', durableTiming: active })
  expect(current()).toEqual(active)
  store.reconcileRunTimings(history, 's', 'new')
  expect(current()).toEqual(active)
  expect(executionWaitLabel(current(), 'ready', true)).toBeUndefined()
  expect(runElapsedMs(current(), Date.parse(ts(104)))).toBe(14000)
})

it('keeps the real completion time on assistant identities retained from a prior durable run', () => {
  useAgentStore.setState({ runId: 'new', messages: [{ ...user, role: 'assistant', runTiming: {
    scopeId: 'root:root', sourceRunId: 'new', elapsedMs: 10000, activeSince: ts(100), status: 'running', lastSeq: 1,
  } }] })
  useAgentStore.getState().applyEvent({ ...finish('succeeded', 2, 110), runId: 'new' })
  expect(useAgentStore.getState().messages[0].completedAt).toBe(ts(110))
})
it('settles a lost terminal frame from a status read, but never invents a missing stop', () => {
  useAgentStore.getState().applyEvent(start(1, 0))
  useAgentStore.getState().syncRemoteRunStatuses({ s: { runId: 'r', status: 'failed', finishedAt: ts(10) } })
  expect(runElapsedMs(current(), Date.parse(ts(99)))).toBe(10000)
  expect(current().lastSeq).toBe(1)
  useAgentStore.setState({ phase: 'running', messages: [{ ...user, runTiming: { elapsedMs: 0, activeSince: ts(0), status: 'running', lastSeq: 1 } }] })
  useAgentStore.getState().syncRemoteRunStatuses({ s: { runId: 'r', status: 'cancelled' } })
  expect(current()).toMatchObject({ status: 'running', elapsedMs: 0, activeSince: ts(0) })
  const messages = useAgentStore.getState().messages.map(message => ({ ...message, role: 'assistant' as const }))
  const { blockInfoById } = projectMessages(messages)
  expect(projectBlockTimings(messages, blockInfoById, null).get('u')).toMatchObject({ elapsedMs: null, activeSince: null, status: 'unknown' })
})
it('stops nonrecoverable errors without changing body or billing', () => {
  useAgentStore.getState().applyEvent(start(1, 0))
  useAgentStore.getState().applyEvent({ type: 'error', runId: 'r', seq: 2, ts: ts(5), code: 'ISOLATED', message: '测试错误', recoverable: false })
  expect(current()).toMatchObject({ status: 'finished', elapsedMs: 5000 })
  expect(useAgentStore.getState().messages[0].parts).toEqual([])
  expect(useAgentStore.getState().usage.totalTokens).toBe(0)
})

it('removes only a deferred running proposal after a real child CHECK result, preserving that result and late terminal cards', () => {
  const apply = useAgentStore.getState().applyEvent
  apply(start(1, 0))
  apply({ type: 'message.start', runId: 'r', seq: 2, ts: ts(1), messageId: 'a', role: 'assistant' })
  apply({ type: 'tool.call', runId: 'r', seq: 3, ts: ts(2), messageId: 'a', callId: 'commit', toolName: 'chapter_bridge_commit', title: '提交', args: { terminalState: {} } })
  apply({ type: 'tool.call', runId: 'r', seq: 4, ts: ts(3), messageId: 'a', callId: 'check', toolName: 'continuity_validate', title: '核验', args: {} })
  apply({ type: 'tool.result', runId: 'r', seq: 5, ts: ts(4), messageId: 'a', callId: 'check', toolName: 'continuity_validate', ok: true, summary: '真实报告完成', durationMs: 1 })
  apply({ type: 'tool.deferred', runId: 'r', seq: 6, ts: ts(5), messageId: 'a', callId: 'commit', toolName: 'chapter_bridge_commit', execution: 'not_dispatched', reason: '当前真实意见交回写者' })
  expect(useAgentStore.getState().messages[1].parts.filter(part => part.type === 'tool-call')).toEqual([
    expect.objectContaining({ callId: 'check', status: 'success' }),
  ])
  for (const [index, ok] of [true, false].entries()) {
    const callId = 'actual-' + index
    apply({ type: 'tool.call', runId: 'r', seq: 7 + index * 3, ts: ts(6), messageId: 'a', callId, toolName: 'chapter_bridge_commit', title: '提交', args: {} })
    apply({ type: 'tool.result', runId: 'r', seq: 8 + index * 3, ts: ts(7), messageId: 'a', callId, toolName: 'chapter_bridge_commit', ok, summary: '真实结果', durationMs: 1 })
    apply({ type: 'tool.deferred', runId: 'r', seq: 9 + index * 3, ts: ts(8), messageId: 'a', callId, toolName: 'chapter_bridge_commit', execution: 'not_dispatched', reason: '迟到事件不能抹去真实执行' })
  }
  expect(useAgentStore.getState().messages[1].parts.filter(part => part.type === 'tool-call').map(part => [part.callId, part.status])).toEqual([
    ['check', 'success'], ['actual-0', 'success'], ['actual-1', 'failed'],
  ])
})
it.each(['paused', 'cancelled'] as const)('can settle a late %s frame after a status poll without a stop timestamp', status => {
  const state = useAgentStore.getState()
  state.applyEvent(start(1, 0))
  state.syncRemoteRunStatuses({ s: { runId: 'r', status } })
  state.applyEvent(status === 'paused'
    ? { type: 'run.paused', runId: 'r', seq: 2, ts: ts(10), reason: 'user_stop' }
    : finish('cancelled', 2, 10))
  expect(runElapsedMs(current(), Date.parse(ts(999)))).toBe(10000)
  expect(current().status).toBe(status === 'paused' ? 'paused' : 'finished')
})
