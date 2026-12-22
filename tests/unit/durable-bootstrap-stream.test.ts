import { EventEmitter } from 'node:events'
import type { Response } from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../api/lib/agent/runtime-event-projection.js', () => ({ publishDurableEvents: vi.fn(async () => []), loadDurableEvents: vi.fn(), isDurablePauseResumed: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => ({ prisma: { agentRun: { findFirst: vi.fn(async () => null) }, agentRunEvent: { findUnique: vi.fn(async () => ({ id: 'cursor' })) } } }))
import { streamDurableRun } from '../../api/lib/agent/runtime-stream.js'
import { readAgentWait } from '../../api/lib/agent/runtime-wait.js'
vi.mock('../../api/lib/agent/runtime-wait.js', () => ({ readAgentWait: vi.fn(async () => null) }))
import { loadDurableEvents, isDurablePauseResumed, publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import type { AgentStreamEvent } from '../../shared/contracts/index.js'

class StreamResponse extends EventEmitter {
  writableEnded = false
  destroyed = false
  chunks: string[] = []
  writeHead = vi.fn()
  flushHeaders = vi.fn()
  write(chunk: string) { this.chunks.push(chunk); return true }
  end() { this.writableEnded = true }
  destroy() { this.destroyed = true }
}
const paused: AgentStreamEvent = { type: 'run.paused', reason: 'needs_input', runId: 'run', seq: 1, ts: '2026-10-23T00:00:00Z' }
const resumed: AgentStreamEvent = { type: 'run.started', agent: { type: 'orchestrator', title: 'Chevoink Agent', model: 'speed' }, mode: 'build', title: '恢复原任务',
  authorContinue: { eventId: 'original-resume-event', afterSeq: 1 }, runId: 'run', seq: 2, ts: '2026-10-23T00:00:01Z' }
afterEach(() => vi.clearAllMocks())

describe('same-run bootstrap stream resume', () => {
  it('sends only new prose on a cursorless channel, without duplicate snapshots or private fields', async () => {
    const response = new StreamResponse()
    for (const [content, targetId] of [['初'], ['初'], ['初雪'], ['初雪', 'a'], ['初雪天', 'a']]) {
      vi.mocked(readAgentWait).mockImplementationOnce(async (_db, _id, viewer) => {
        const snapshot = { callId: 'chapter', messageId: 'm', draft: { kind: 'chapter' as const, toolName: 'chapter_write', content, targetId },
          privateData: 'hidden' }
        viewer?.receive('snapshot', snapshot)
        return null
      })
    }
    vi.mocked(loadDurableEvents).mockImplementation(async (_user, _run, cursor) => {
      const seq = cursor + 1
      return seq === 6 ? [{ ...paused, seq }] : [{ ...resumed, seq, authorContinue: undefined }]
    })
    vi.mocked(isDurablePauseResumed).mockResolvedValue(false)
    await streamDurableRun('owner', 'run', 0, response as unknown as Response)
    const emitted = response.chunks.filter(chunk => chunk.startsWith('event: chapter.preview'))
    expect(emitted).toHaveLength(4)
    expect(emitted[0]).toContain('"content":"初"')
    expect(emitted[1]).toContain('"offset":1')
    expect(emitted[1]).toContain('"content":"雪"')
    expect(emitted[2]).toContain('"targetId":"a"')
    expect(emitted[2]).toContain('"offset":0')
    expect(emitted[2]).toContain('"content":"初雪"')
    expect(emitted[3]).toContain('"offset":2')
    expect(emitted[3]).toContain('"content":"天"')
    expect(response.chunks.join('')).not.toContain('hidden')
    expect(response.chunks.join('')).toContain('id: 6\nevent: run.paused')
  })
  it('does not restore a stale queue after lease takeover',async()=>{
    const {readAgentWait:read}=await vi.importActual<typeof import('../../api/lib/agent/runtime-wait.js')>('../../api/lib/agent/runtime-wait.js')
    const lease={epoch:2n,enabled:true,expiresAt:new Date(Date.now()+30000)}
    const db={agentExecutionOutbox:{findFirst:async()=>({payload:{reason:'server',epoch:'2'}})},agentRunLease:{findUnique:async()=>lease}}
    const wait=()=>read(db as unknown as Parameters<typeof read>[0],'run')
    expect(await wait()).toBe('server')
    lease.epoch++
    expect(await wait()).toBeNull()
  })
  it('restores a wait, suppresses duplicates and clears it without advancing the message cursor', async () => {
    const response = new StreamResponse()
    vi.mocked(readAgentWait).mockResolvedValueOnce('server').mockResolvedValueOnce('server')
      .mockResolvedValueOnce('model').mockResolvedValueOnce(null)
    vi.mocked(loadDurableEvents).mockImplementation(async (_user, _run, cursor) => {
      const seq = cursor + 1
      return seq === 5 ? [{ ...paused, seq }] : [{ ...resumed, seq, authorContinue: undefined }]
    })
    vi.mocked(isDurablePauseResumed).mockResolvedValue(false)
    await streamDurableRun('owner', 'run', 0, response as unknown as Response, 'session', false, true)
    expect(response.chunks[0]).toBe('event: agent_ping\ndata: 1\n\n')
    expect(response.chunks.filter(chunk => chunk.includes('event: agent_wait'))).toEqual(
      ['server', 'model', null].map(reason => 'event: agent_wait\ndata: ' + JSON.stringify({ runId: 'run', reason }) + '\n\n'))
    expect(response.chunks.join('')).toContain('id: 5\nevent: run.paused')
  })

  it('opens the authorized observation while projection is waiting, then delivers its original tail', async () => {
    let releaseProjection!: () => void
    vi.mocked(publishDurableEvents).mockImplementationOnce(() => new Promise(resolve => {
      releaseProjection = () => resolve([])
    }))
    vi.mocked(isDurablePauseResumed).mockResolvedValue(false)
    vi.mocked(loadDurableEvents).mockResolvedValue([paused])
    const response = new StreamResponse()
    const pending = streamDurableRun('owner', 'run', 0, response as unknown as Response, 'session')
    try {
      expect(response.flushHeaders).toHaveBeenCalledOnce()
      expect(response.chunks).toEqual([])
    } finally { releaseProjection(); await pending }
    expect(response.chunks.join('')).toContain('id: 1\nevent: run.paused')
  })
  it('shares concurrent projection work across devices while each reads its own cursor', async () => {
    vi.mocked(isDurablePauseResumed).mockResolvedValue(false)
    vi.mocked(loadDurableEvents).mockResolvedValue([paused])
    await Promise.all([0, 1].map(since => streamDurableRun('owner', 'run', since, new StreamResponse() as unknown as Response)))
    expect(publishDurableEvents).toHaveBeenCalledTimes(1)
    expect(loadDurableEvents).toHaveBeenCalledWith('owner', 'run', 0)
    expect(loadDurableEvents).toHaveBeenCalledWith('owner', 'run', 1)
  })
  it.each([0, 1])('preserves returned reasoning through durable live/replay SSE from cursor %i', async cursor => {
    const reasoning: AgentStreamEvent = { type: 'reasoning.delta', runId: 'run', seq: 2, ts: paused.ts, messageId: 'model-message', delta: '先比较人物动机。\\n再核对 chapter_read 和 chapterId=target。' }
    const end = { ...paused, seq: 3 }
    vi.mocked(isDurablePauseResumed).mockResolvedValue(false)
    vi.mocked(loadDurableEvents).mockResolvedValue([reasoning, end])
    const response = new StreamResponse()
    await streamDurableRun('owner', 'run', cursor, response as unknown as Response)
    const data = response.chunks.flatMap(chunk => chunk.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)) as AgentStreamEvent))
    expect(data[0]).toEqual({ ...reasoning, activity: true })
    expect(response.writableEnded).toBe(true)
    expect(reasoning.delta).toContain('\\n')
  })
  it.each([0, 1, 2])('keeps the stream open across a verified resumed pause from cursor %i', async cursor => {
    let initialized = false
    const started: AgentStreamEvent = { ...resumed, seq: 3, authorContinue: undefined }
    vi.mocked(isDurablePauseResumed).mockResolvedValue(true)
    vi.mocked(loadDurableEvents).mockImplementation(async (_user, _run, since, limit) => [paused, resumed, ...(initialized ? [started] : [])]
      .filter(event => event.seq > since).slice(0, limit ?? 200))
    const response = new StreamResponse()
    const pending = streamDurableRun('owner', 'run', cursor, response as unknown as Response)
    try {
      await vi.waitFor(() => expect(response.writeHead).toHaveBeenCalled())
      expect(response.writableEnded).toBe(false)
      expect(response.chunks.join('')).not.toContain('event: run.paused')
      initialized = true
      // node:timers/promises is a real stream polling delay, not a global fake
      // timer. Observe the actual next batch within the unchanged test deadline.
      await vi.waitFor(() => expect(response.chunks.join('')).toContain('id: 3\nevent: run.started'), { timeout: 2000, interval: 10 })
      expect(response.writableEnded).toBe(false)
    } finally { response.emit('close'); await pending }
  })
  it('still terminates an actual current pause without a valid recovery source', async () => {
    vi.mocked(isDurablePauseResumed).mockResolvedValue(false)
    vi.mocked(loadDurableEvents).mockResolvedValue([paused])
    const response = new StreamResponse()
    await streamDurableRun('owner', 'run', 0, response as unknown as Response)
    expect(response.chunks.join('')).toContain('event: run.paused')
    expect(response.writableEnded).toBe(true)
  })
})

it('delivers a multi-page cloud catch-up before the live tail without republishing each historical page', async()=>{
  const history:AgentStreamEvent[]=Array.from({length:201},(_,i)=>({type:'text.delta',runId:'run',seq:i+1,messageId:'m',delta:'字',ts:''}))
  history.push({...paused,seq:202})
  vi.mocked(isDurablePauseResumed).mockResolvedValue(false)
  vi.mocked(loadDurableEvents).mockImplementation(async(_user,_run,cursor)=>history.slice(cursor,cursor+200))
  const response = new StreamResponse()
  await streamDurableRun('owner','run',0,response as unknown as Response,'session',true)
  const frames=response.chunks.map(chunk=>JSON.parse(chunk.split('data: ')[1]))
  expect(frames.map(f=>f.done)).toEqual([false,true])
  expect(frames.flatMap(f=>f.events).map(e=>e.seq)).toEqual([200,201,202])
  expect(frames[0].events[0].delta).toBe('字'.repeat(200))
  expect(publishDurableEvents).toHaveBeenCalledTimes(1)
})
