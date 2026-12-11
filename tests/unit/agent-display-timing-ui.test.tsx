// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProcessDuration } from '../../src/features/studio/agent/components/ProcessDuration'
import { MessageTime, UserMessageActions } from '../../src/features/studio/agent/components/MessageActions'
import { AgentMessageParts } from '../../src/features/studio/agent/components/AgentMessageParts'
import type { AgentRunTiming, AgentStreamEvent } from '../../shared/contracts/agent-events.js'
import { projectOutgoingMessages, useOutgoingMessages } from '../../src/features/studio/agent/outgoing-messages'
import { useAgentStore } from '../../src/features/studio/agent/agentStore'
import { projectBlockTimings, projectMessages } from '../../src/features/studio/agent/lib/message-projection'

const timing: AgentRunTiming = { elapsedMs: 2000, activeSince: '2026-10-18T00:00:00Z', status: 'running', lastSeq: 1 }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-18T00:00:03Z')) })
afterEach(() => { cleanup(); useOutgoingMessages.setState({ items: [], requestClocks: [] }); useAgentStore.getState().resetRun(); vi.useRealTimers() })

it('keeps one visible clock from run start through first output, history reconciliation and completion', () => {
  const id = useOutgoingMessages.getState().add('scope', 'novel', 'session', '合成请求', [])
  function Display() {
    const canonical = useAgentStore(state => state.messages)
    const items = useOutgoingMessages(state => state.items)
    const clocks = useOutgoingMessages(state => state.requestClocks)
    const messages = projectOutgoingMessages(canonical, items, 'scope', 'novel', 'session', clocks)
    const { blockInfoById } = projectMessages(messages)
    const blockTiming = projectBlockTimings(messages, blockInfoById, 'run').get('m')
    return <ProcessDuration timing={blockTiming ?? messages[0].requestTiming!} />
  }
  render(<Display />)
  expect(screen.getByRole('status').textContent).toBe('正在准备中...')
  act(() => vi.advanceTimersByTime(20000))
  expect(screen.queryByLabelText('20秒')).toBeNull()
  useOutgoingMessages.getState().update(id, { runId: 'run', status: 'sent' })
  useAgentStore.getState().beginRun('run', '合成请求', 'session', [], null, id)
  const apply = useAgentStore.getState().applyEvent
  const startedAt = new Date().toISOString()
  const start = { type: 'run.started' as const, runId: 'run', seq: 1, ts: startedAt, mode: 'build' as const,
    title: '任务', agent: { type: 'novelist' as const, title: '助手', model: 'speed' } }
  act(() => apply(start))
  expect(screen.getByLabelText('0秒')).toBeTruthy()
  act(() => vi.advanceTimersByTime(5000))
  act(() => apply({ type: 'text.delta', runId: 'foreign', messageId: 'm', seq: 2, ts: new Date().toISOString(), delta: '别的任务' }))
  expect(screen.getByLabelText('5秒')).toBeTruthy()
  act(() => apply({ type: 'text.delta', runId: 'run', messageId: 'm', seq: 2, ts: new Date().toISOString(), delta: '响应' }))
  expect(screen.getByLabelText('5秒')).toBeTruthy()
  act(() => {
    const store = useAgentStore.getState()
    const history = store.messages.map(message => ({ ...message,
      runTiming: { elapsedMs: 0, activeSince: startedAt, status: 'running' as const, lastSeq: 1, sourceRunId: 'run', scopeId: 'run' },
    }))
    store.reconcileRunTimings(history, 'session', 'run')
    useOutgoingMessages.getState().reconcile(store.messages, 'scope', 'novel', 'session')
  })
  expect(screen.getByLabelText('5秒')).toBeTruthy()
  act(() => vi.advanceTimersByTime(5000))
  act(() => apply(start))
  act(() => apply({ type: 'text.delta', runId: 'run', messageId: 'm', seq: 3, ts: new Date().toISOString(), delta: '续流' }))
  expect(screen.getByLabelText('10秒')).toBeTruthy()
  act(() => apply({ type: 'run.finished', runId: 'run', seq: 4, ts: new Date().toISOString(), status: 'succeeded' }))
  expect(screen.getByLabelText('10秒')).toBeTruthy()
  expect(vi.getTimerCount()).toBe(0)
  act(() => vi.advanceTimersByTime(30000))
  expect(screen.getByLabelText('10秒')).toBeTruthy()
})

it('uses the durable timing snapshot through activation, pause and resumed replay', () => {
  const local = useOutgoingMessages.getState()
  const id = local.add('scope', 'novel', 'session', '合成请求', [])
  local.update(id, { runId: 'run', status: 'sent' })
  useAgentStore.getState().beginRun('run', '合成请求', 'session', [], null, id)
  const apply = useAgentStore.getState().applyEvent
  const model = { type: 'novelist' as const, title: '助手', model: 'speed' }
  const queued: AgentRunTiming = { scopeId: 'root:original', sourceRunId: 'run', elapsedMs: 0, activeSince: null, status: 'unknown', lastSeq: 1 }
  const start: AgentStreamEvent = { type: 'run.started', runId: 'run', seq: 1, ts: new Date().toISOString(),
    mode: 'build', title: '任务', agent: model, durableTiming: queued }
  const clocks = () => [useAgentStore.getState().messages[0]?.runTiming, useOutgoingMessages.getState().requestClocks[0].timing]
  apply(start)
  vi.advanceTimersByTime(5000)
  expect(clocks()).toEqual([queued, queued])
  const active: AgentRunTiming = { ...queued, activeSince: new Date().toISOString(), status: 'running' }
  apply({ type: 'execution.progress', stage: 'model', revision: 1, runId: 'run', seq: 2, ts: start.ts, durableTiming: active })
  expect(clocks()).toEqual([active, active])
  vi.advanceTimersByTime(2000)
  const paused: AgentRunTiming = { ...active, activeSince: null, status: 'paused', elapsedMs: 2000, lastSeq: 3 }
  apply({ type: 'run.paused', runId: 'run', seq: 3, ts: new Date().toISOString(), reason: 'user_stop', durableTiming: paused })
  expect(clocks()).toEqual([paused, paused])
  vi.advanceTimersByTime(30000)
  useAgentStore.getState().resumeRun('next-run', 'session', null, 0)
  const resuming: AgentRunTiming = { ...paused, status: 'unknown', sourceRunId: 'next-run', lastSeq: 1 }
  apply({ ...start, runId: 'next-run', durableTiming: resuming })
  const resumed: AgentRunTiming = { ...resuming, status: 'running', activeSince: new Date().toISOString() }
  apply({ type: 'execution.progress', stage: 'model', revision: 2, runId: 'next-run', seq: 2, ts: start.ts, durableTiming: resumed })
  apply({ ...start, seq: 4 })
  expect(clocks()).toEqual([resumed, resumed])
})

it('ticks from the real start, then freezes and releases the clock on termination', () => {
  const { rerender } = render(<ProcessDuration timing={timing} />)
  expect(document.querySelector('[data-process-duration]')?.textContent).toBe('已处理 5秒')
  act(() => vi.advanceTimersByTime(60000))
  expect(document.querySelector('[data-process-duration]')?.textContent).toBe('已处理 1分钟 5秒')
  rerender(<ProcessDuration timing={{ ...timing, activeSince: null, elapsedMs: 65000, status: 'finished' }} />)
  expect(document.querySelector('[data-process-duration]')?.textContent).toBe('用时 1分钟 5秒')
  expect(vi.getTimerCount()).toBe(0)
  act(() => vi.advanceTimersByTime(10000))
  expect(document.querySelector('[data-process-duration]')?.textContent).toBe('用时 1分钟 5秒')
})

it('freezes accumulated execution time while a question is parked', () => {
  const outgoing = useOutgoingMessages.getState()
  const id = outgoing.add('scope', 'novel', 'session', '合成请求', [])
  outgoing.update(id, { runId: 'run', status: 'sent' })
  outgoing.observeEvent({ type: 'run.started', runId: 'run', seq: 1, ts: new Date().toISOString(),
    mode: 'build', title: '任务', agent: { type: 'novelist', title: '助手', model: 'speed' } })
  function Display() {
    const timing = useOutgoingMessages(state => state.requestClocks[0].timing)
    return <ProcessDuration timing={timing} active />
  }
  render(<Display />)
  act(() => vi.advanceTimersByTime(5000))
  act(() => outgoing.observeEvent({ type: 'run.question_wait', waiting: true, runId: 'run', seq: 2, ts: new Date().toISOString() }))
  expect(screen.getByLabelText('5秒')).toBeTruthy()
  expect(vi.getTimerCount()).toBe(0)
  act(() => vi.advanceTimersByTime(601000))
  expect(screen.getByLabelText('5秒')).toBeTruthy()
  act(() => outgoing.observeEvent({ type: 'run.question_wait', waiting: false, runId: 'run', seq: 3, ts: new Date().toISOString() }))
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByLabelText('6秒')).toBeTruthy()
})

it('shares a single clock among current summaries and gives historical messages none', () => {
  const { unmount } = render(<>
    {Array.from({ length: 100 }, (_, i) => <ProcessDuration key={i} timing={{ ...timing, activeSince: null, elapsedMs: 5000, status: 'finished' }} />)}
    <ProcessDuration timing={timing} /><ProcessDuration timing={timing} />
  </>)
  expect(vi.getTimerCount()).toBe(1)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('ticks each summary on its own elapsed-second boundary with one shared timer', () => {
  render(<><ProcessDuration timing={timing} /><ProcessDuration timing={{ ...timing, elapsedMs: 2630 }} /></>)
  expect(screen.getAllByLabelText('5秒')).toHaveLength(2)
  act(() => vi.advanceTimersByTime(369))
  expect(screen.getAllByLabelText('5秒')).toHaveLength(2)
  act(() => vi.advanceTimersByTime(1))
  expect(screen.getByLabelText('6秒')).toBeTruthy()
  expect(screen.getByLabelText('5秒')).toBeTruthy()
  act(() => vi.advanceTimersByTime(630))
  expect(screen.getAllByLabelText('6秒')).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(1)
})

it('sleeps while the phone is hidden and synchronizes on the first visible frame', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get')
  try {
    render(<ProcessDuration timing={timing} />)
    visibility.mockReturnValue('hidden')
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(vi.getTimerCount()).toBe(0)
    act(() => vi.advanceTimersByTime(15_000))
    visibility.mockReturnValue('visible')
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(screen.getByLabelText('20秒')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(1)
  } finally { visibility.mockRestore() }
})

it('keeps a visible clock running across a recovery start without inventing a historical duration', () => {
  const identity = { sourceRunId: 'run', scopeId: 'run' }
  const { rerender, unmount } = render(<ProcessDuration timing={{ ...timing, ...identity }} active />)
  act(() => vi.advanceTimersByTime(1000))
  const resumed: AgentRunTiming = { ...identity, elapsedMs: null, activeSince: new Date().toISOString(), status: 'running', lastSeq: 20 }
  rerender(<ProcessDuration timing={resumed} active />)
  expect(screen.getByLabelText('6秒')).toBeTruthy()
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByLabelText('7秒')).toBeTruthy()
  unmount()
  render(<ProcessDuration timing={resumed} active />)
  expect(document.querySelector('[data-process-duration]')?.textContent).toContain('本段已处理')
  expect(screen.getByLabelText('1秒')).toBeTruthy()
})

it('restores the same elapsed time after leaving and reentering a session', () => {
  const first = render(<ProcessDuration timing={timing} />)
  first.unmount()
  expect(vi.getTimerCount()).toBe(0)
  act(() => vi.advanceTimersByTime(120000))
  const second = render(<ProcessDuration timing={{ ...timing, activeSince: null, elapsedMs: 10000, status: 'paused' }} />)
  expect(document.querySelector('[data-process-duration]')?.textContent).toBe('已暂停 · 用时 10秒')
  second.unmount()
  render(<ProcessDuration timing={timing} />)
  expect(document.querySelector('[data-process-duration]')?.textContent).toBe('已处理 2分钟 5秒')
})

it('shows unknown without ticking for incomplete historical evidence', () => {
  render(<ProcessDuration timing={{ elapsedMs: null, activeSince: null, status: 'unknown', lastSeq: 0 }} />)
  expect(document.querySelector('[data-process-duration]')?.textContent).toBe('用时 未知')
  expect(vi.getTimerCount()).toBe(0)
})

it('retains the summary toggle, arrow and collapsed process content', () => {
  function Fixture() {
    const [expanded, setExpanded] = useState(false)
    return <AgentMessageParts parts={[
      { type: 'tool-call', callId: 'read', toolName: 'chapter_read', title: '读取章节', status: 'success' },
      { type: 'text', text: '保留最终回复' },
    ]} streaming={false} runActive={false} blockId="block" summaryCount={1}
      summaryTiming={{ ...timing, activeSince: null, elapsedMs: 152000, status: 'finished' }}
      summaryExpanded={expanded} onToggleSummary={() => setExpanded(value => !value)} />
  }
  const { container } = render(<Fixture />)
  const summary = screen.getByRole('button', { name: '查看 1 项操作' })
  expect(summary.textContent).toBe('用时 2分钟 32秒')
  expect(summary.getAttribute('aria-expanded')).toBe('false')
  expect(summary.querySelector('svg')).toBeTruthy()
  expect(container.querySelector('[data-agent-call-id="read"]')).toBeNull()
  expect(screen.getByText('保留最终回复')).toBeTruthy()
  fireEvent.click(summary)
  expect(summary.getAttribute('aria-expanded')).toBe('true')
  expect(container.querySelector('[data-agent-call-id="read"]')).toBeTruthy()
  fireEvent.click(summary)
  expect(summary.getAttribute('aria-expanded')).toBe('false')
})

it('reuses unchanged history timestamps through foreground refreshes and formats new values', () => {
  const format = vi.spyOn(Date.prototype, 'toLocaleString')
  const history = (last: number) => Array.from({ length: 100 }, (_, index) => (
    <MessageTime key={index} value={new Date(2026, 9, 18, 12, index === 99 ? last : index).toISOString()} label="发送时间" />
  ))
  try {
    const { rerender } = render(<>{history(10)}</>)
    format.mockClear()
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
    })
    rerender(<>{history(10)}</>)
    expect(format).not.toHaveBeenCalled()
    rerender(<>{history(11)}</>)
    expect(format).toHaveBeenCalledOnce()
  } finally {
    format.mockRestore()
  }
})

it('updates both user and assistant labels at midnight and across New Year with one calendar timer', () => {
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59))
  const value = new Date(2026, 11, 31, 23, 59).toISOString()
  render(<>
    <UserMessageActions createdAt={value} visible={false} copied={false} disabled={false} onCopy={vi.fn()} onDelete={vi.fn()} onRollback={vi.fn()} />
    <MessageTime value={value} label="完成时间" />
  </>)
  expect(screen.getAllByText('23:59')).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(1)
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getAllByText('2026/12/31/23:59')).toHaveLength(2)
  expect(screen.getByRole('group').className).toContain('group-hover/message:opacity-100')
})

it('updates today to month/day after an idle midnight and cleans up on unmount', () => {
  vi.setSystemTime(new Date(2026, 9, 18, 23, 59, 59))
  const { unmount } = render(<MessageTime value={new Date(2026, 9, 18, 15, 24).toISOString()} label="完成时间" />)
  expect(screen.getByText('15:24')).toBeTruthy()
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByText('10/18/15:24')).toBeTruthy()
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})


it('animates preparation without a clock until the first response and preserves unknown history', () => {
  const unknown: AgentRunTiming = { elapsedMs: null, activeSince: null, status: 'unknown', lastSeq: 0 }
  const { container, rerender } = render(<ProcessDuration timing={unknown} active />)
  expect(screen.getByRole('status').textContent).toBe('正在准备中...')
  expect(screen.getByRole('status').className).toContain('agent-processing-shimmer')
  expect(vi.getTimerCount()).toBe(0)
  act(() => vi.advanceTimersByTime(10000))
  expect(screen.getByRole('status').textContent).toBe('正在准备中...')
  expect(unknown.elapsedMs).toBeNull()
  vi.setSystemTime(new Date('2026-10-18T00:00:03Z'))
  rerender(<ProcessDuration timing={{ ...timing, elapsedMs: 56000 }} />)
  expect(screen.getByLabelText('59秒')).toBeTruthy()
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByLabelText('1分钟 0秒')).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
  expect(container.querySelectorAll('.tabular-nums').length).toBeGreaterThan(1)
  rerender(<ProcessDuration timing={unknown} />)
  expect(screen.getByText('未知')).toBeTruthy()
})

it.each([
  [0, '0秒', '1ch'], [5, '5秒', '1ch'], [59, '59秒', '0ch'], [60, '1分钟 0秒', '2ch'], [66, '1分钟 6秒', '2ch'],
  [536, '8分钟 56秒', '1ch'], [3599, '59分钟 59秒', '0ch'], [3600, '1小时 0分钟 0秒', '3ch'],
  [3726, '1小时 2分钟 6秒', '3ch'], [90006, '25小时 0分钟 6秒', '2ch'],
])('uses the same compact unit layout for running and finished %s seconds', (seconds, label, trailingPadding) => {
  const { container, rerender } = render(<ProcessDuration timing={{ elapsedMs: Number(seconds) * 1000, activeSince: new Date().toISOString(), status: 'running', lastSeq: 1 }} />)
  const duration = screen.getByLabelText(label)
  expect(container.textContent).toBe(`已处理 ${label}`)
  expect(duration.style.paddingInlineEnd).toBe(trailingPadding)
  expect(container.querySelector('[class*="6ch"]')).toBeNull()
  expect(duration.querySelectorAll('.tabular-nums')).toHaveLength(label.split(' ').length)
  expect(duration.querySelector('.text-right, [class*="2ch"]')).toBeNull()
  rerender(<ProcessDuration timing={{ elapsedMs: Number(seconds) * 1000, activeSince: null, status: 'finished', lastSeq: 2 }} />)
  expect(screen.getByLabelText(label).style.paddingInlineEnd).toBe(trailingPadding)
  expect(container.textContent).toBe(`用时 ${label}`)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([[9000, '9秒', '10秒'], [59000, '59秒', '1分钟 0秒'], [3599000, '59分钟 59秒', '1小时 0分钟 0秒']])('carries %s across digit and unit boundaries without remounting the seconds', (elapsedMs, before, after) => {
  render(<ProcessDuration timing={{ elapsedMs: Number(elapsedMs), activeSince: new Date().toISOString(), status: 'running', lastSeq: 1 }} />)
  const secondsSlot = Array.from(screen.getByLabelText(before).querySelectorAll('.tabular-nums')).at(-1)
  act(() => vi.advanceTimersByTime(1000))
  expect(Array.from(screen.getByLabelText(after).querySelectorAll('.tabular-nums')).at(-1)).toBe(secondsSlot)
})
