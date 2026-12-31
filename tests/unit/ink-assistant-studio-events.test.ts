import { EventEmitter } from 'node:events'
import type { Request, Response } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStreamEvent, AgentStreamEventBody } from '../../shared/contracts/agent-events.js'
import { closeConfigurationStreams, streamConfigurationChanges } from '../../api/lib/live-configuration.js'
import { observeStudioChanges, studioCommitted, studioEventsCommitted, studioMetadataCommitted } from '../../api/lib/agent/studio-events.js'
import { RunEventBus } from '../../api/lib/agent/events.js'
import { autoNameSession } from '../../api/lib/agent/session-title.js'

const db = vi.hoisted(() => ({ createMany: vi.fn(), transaction: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => ({
  prisma: { agentSession: db, agentRunEvent: db, $transaction: db.transaction },
}))
vi.mock('../../api/lib/auth-session.js', () => ({
  getSessionUserId: (req: { viewer: string | null }) => req.viewer,
  requireDeviceIdentity: (req: { viewer: string }) => ({ userId: req.viewer, deviceId: 'desktop', tokenVersion: 1 }),
  isDeviceSessionActive: async () => true,
}))
vi.mock('../../api/lib/agent/auxiliary-text-model.js', () => ({ auxiliaryTextModel: () => undefined }))
vi.mock('../../api/lib/ai-service.js', () => ({ generateTextCompletion: async () => '复查灯塔值班记录' }))

const scope = { userId: 'author', novelId: 'book', sessionId: 'thread' }
const hint = { novelId: scope.novelId, sessionId: scope.sessionId }
const event = (body: AgentStreamEventBody, seq = 1): AgentStreamEvent =>
  ({ runId: 'run', ts: new Date(0).toISOString(), seq, ...body })
const result = (toolName: string, ok = true): AgentStreamEventBody =>
  ({ type: 'tool.result', toolName, messageId: 'message', callId: 'call', ok, summary: '私密模型回执' })

function connect(viewer: string | null = scope.userId) {
  const response = Object.assign(new EventEmitter(), {
    write: vi.fn((_frame: string) => true), set: vi.fn(), end: vi.fn(), destroy: vi.fn(),
  })
  streamConfigurationChanges({ method: 'GET', viewer } as unknown as Request, response as unknown as Response, vi.fn())
  response.write.mockClear()
  const events = () => response.write.mock.calls.map(([frame]) => {
    expect(frame).toMatch(/^event: ink-studio\ndata: \{[^\n]+\}\n\n$/)
    return JSON.parse(frame.split('\n')[1].slice(6))
  })
  return { response, events }
}

beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers() })
afterEach(() => { closeConfigurationStreams(); vi.useRealTimers() })
const flushUpdates = () => vi.advanceTimersByTimeAsync(50)

describe('Studio committed changes on the authenticated configuration SSE', () => {
  it('shares one opaque event id across the author’s tabs and isolates unrelated viewers and closed streams', async () => {
    const first = connect(), second = connect(), other = connect('reader'), guest = connect(null)
    const extra = { ...scope, title: '私密题名', content: '私密正文' }
    studioCommitted(scope.userId, extra, 'one')
    await flushUpdates()
    studioCommitted(scope.userId, extra, 'one')
    await flushUpdates()
    const [payload] = first.events()
    expect(payload).toEqual({ id: expect.stringMatching(/^[\w-]{36}$/u), ...hint })
    expect(first.events()).toHaveLength(1)
    expect(first.events()).toEqual(second.events())
    first.response.emit('close')
    studioCommitted(scope.userId, extra, 'two')
    await flushUpdates()
    expect(second.events()[1].id).not.toBe(payload.id)
    expect(first.events()).toHaveLength(1)
    expect(other.events()).toEqual([])
    expect(guest.events()).toEqual([])
  })

  it('ignores unsupported identifiers and keeps unrelated listeners alive when a subscriber throws', async () => {
    const bad = connect(), good = connect()
    bad.response.write.mockImplementation(() => { throw new Error('disconnected') })
    studioCommitted('', hint)
    studioCommitted(scope.userId, { novelId: 'bad\nid' })
    studioCommitted(scope.userId, { novelId: 'book', sessionId: 'x'.repeat(65) })
    await flushUpdates()
    expect(good.events()).toHaveLength(0)
    const remove = observeStudioChanges(() => { throw new Error('disconnected in another subscriber') })
    try {
      studioMetadataCommitted(scope, 'novel_create', 'op')
      await flushUpdates()
      studioMetadataCommitted(scope, 'novel_create', 'op')
      studioMetadataCommitted(scope, 'session_rename', 'other')
      studioMetadataCommitted(scope, 'task_scope_bind', 'nothing')
    } finally { remove() }
    await flushUpdates()
    expect(bad.response.write).toHaveBeenCalledOnce()
    expect(good.events()).toEqual([{ ...hint, id: expect.any(String), library: true }, { ...hint, id: expect.any(String) }])
  })

  it('coalesces one projected batch and omits text, reads, failed changes and separately committed metadata', async () => {
    const tab = connect()
    const text = event({ type: 'text.delta', messageId: 'message', delta: '待保密的稿件' })
    const quiet = [text, event(result('chapter_read'), 2), event(result('novel_rename', false), 3)]
    studioEventsCommitted(scope, quiet)
    studioEventsCommitted(scope, [event(result('novel_rename'), 4)], true)
    await flushUpdates()
    expect(tab.events()).toHaveLength(0)
    const batch = [...quiet, event(result('skill_enable'), 5), event({ type: 'run.question_wait', waiting: true }, 6)]
    studioEventsCommitted(scope, batch, true)
    await flushUpdates()
    studioEventsCommitted(scope, batch, true)
    await flushUpdates()
    expect(tab.events()).toEqual([{ id: expect.any(String), ...hint, library: true, runId: 'run', throughSeq: 6 }])
    studioEventsCommitted(scope, [event({ type: 'permission.resolved', callId: 'private-call', approved: true }, 7)], true)
    await flushUpdates()
    expect(tab.events()[1]).toEqual({ id: expect.any(String), ...hint })
  })

  it('wakes an exact committed author-visible final without transmitting any text or replaying the event', async () => {
    const tab = connect()
    const final = event({ type: 'text.final', messageId: 'm', text: '私密正文只在受权GET读取', asReasoning: false }, 10)
    studioEventsCommitted(scope, [event({ type: 'text.final', messageId: 'm', text: '隐藏思考', asReasoning: true }, 8),
      event({ type: 'text.final', messageId: 'm', text: '', asReasoning: false }, 9)])
    await flushUpdates()
    expect(tab.events()).toEqual([])
    studioEventsCommitted(scope, [final])
    studioEventsCommitted(scope, [final])
    await flushUpdates()
    expect(tab.events()).toEqual([{ ...hint, id: expect.any(String), runId: 'run', throughSeq: 10 }])
    expect(JSON.stringify(tab.events())).not.toMatch(/私密正文|隐藏思考/)
  })

  it('advances all three viewers through the entire same-source final and completion exactly once', () => {
    const viewers = [vi.fn(), vi.fn(), vi.fn()]
    const close = viewers.map(listener => observeStudioChanges(listener))
    const final = event({ type: 'text.final', messageId: 'm', text: '已提交', asReasoning: false }, 11)
    const finished = event({ type: 'run.finished', status: 'succeeded', outputSummary: '已完成',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, artifacts: [] }, 12)
    const sources = new Map([[11, 'finish'], [12, 'finish']])
    try {
      studioEventsCommitted(scope, [final, finished], true, sources)
      studioEventsCommitted(scope, [finished, final], true, sources)
      for (const viewer of viewers) expect(viewer).toHaveBeenCalledExactlyOnceWith(scope.userId, { ...hint, runId: 'run', throughSeq: 12 })
    } finally {
      for (const stop of close) stop()
    }
  })

  it('does not publish a legacy event until the journal write succeeds', async () => {
    const tab = connect()
    let finish!: () => void
    db.createMany.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const bus = new RunEventBus('run', 0, scope)
    bus.emit(result('novel_rename'))
    await flushUpdates()
    expect(tab.events()).toEqual([])
    finish()
    await bus.persist()
    await flushUpdates()
    expect(tab.events()).toEqual([{ id: expect.any(String), ...hint, library: true }])
    db.transaction.mockRejectedValueOnce(new Error('commit failed'))
    await expect(bus.commitTerminal({ type: 'run.paused', reason: 'needs_input' }, async () => true)).rejects.toThrow('commit failed')
    await flushUpdates()
    expect(tab.events()).toHaveLength(1)
  })

  it('publishes one terminal commit even when the run stream is published twice', async () => {
    const tab = connect()
    db.transaction.mockResolvedValueOnce('saved')
    const bus = new RunEventBus('run', 0, scope)
    const saved = await bus.commitTerminal({ type: 'run.paused', reason: 'model_stalled' }, async () => 'saved')
    saved.publish()
    await flushUpdates()
    saved.publish()
    await flushUpdates()
    expect(tab.events()).toEqual([{ id: expect.any(String), ...hint }])
  })

  it('requires a successful automatic title CAS and never transmits the title', async () => {
    const tab = connect()
    db.findFirst.mockResolvedValue({ id: scope.sessionId, title: '新任务' })
    db.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 })
    const input = { ...scope, prompt: '复查灯塔值班记录' }
    await autoNameSession(input)
    await flushUpdates()
    expect(tab.events()).toEqual([])
    await autoNameSession(input)
    await flushUpdates()
    expect(tab.events()).toEqual([{ id: expect.any(String), ...hint }])
  })
})
