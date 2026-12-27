import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { emptyOutputCutoff } from '../../api/lib/agent/tool-turn-history.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { advanceDurableContinuation, advanceDurableToolStagnation } from '../../api/lib/agent/runtime-continuation.js'
import { DataAccessError } from '../../api/lib/prisma.js'
import { formatDurableToolObservation, runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { incompleteWriteGuidance } from '../../api/lib/agent/write-sections.js'
import { withManuscriptRunLease, type RunLeaseToken } from '../../api/lib/agent/runtime-lease.js'
import type { executionSnapshotSchema } from '../../api/lib/agent/runtime-state.js'

type Snapshot = z.infer<typeof executionSnapshotSchema>
type Frame = { revision: number; snapshotHash: string; previousHash: string | null; state: Snapshot }
type Event = { taskRootId: string; runId: string; eventKey: string; type: string; payload: Record<string, unknown> }
const mocks = vi.hoisted(() => ({ attempts: vi.fn(), frames: new Map<number, Frame>(), current: 0, events: [] as Event[], progress: '0', tier: 'speed',
  denied: null as Error | null, budget: vi.fn(), children: [] as unknown[] }))
vi.mock('../../api/lib/agent/runtime-lease.js', () => ({ withManuscriptRunLease: vi.fn(async (_token, work) => work({
  agentTaskRoot: { findUniqueOrThrow: async () => ({ novelId: 'novel' }) },
  agentOperation: { findFirst: async () => ({ id: 'provider', originRunId: 'run' }) },
  agentProviderAttempt: { findMany: mocks.attempts },
  agentExecutionOutbox: { findFirst: async ({ where }: { where: { type: string; runId?: string } }) =>
    [...mocks.events].reverse().find(event => event.type === where.type && (!where.runId || event.runId === where.runId)) ?? null,
    create: async ({ data }: { data: Event }) => { mocks.events.push(data); return data } },
  agentChildExecutionGrant: { findMany: async () => mocks.children },
})) }))
vi.mock('../../api/lib/agent/writing-scope.js', () => ({ readCompletedWritingDelivery: async () => null }))
vi.mock('../../api/lib/agent/writing-delivery-limitations.js', () => ({ readLimitedWritingDelivery: async () => null }))
vi.mock('../../api/lib/agent/tools/durable-todo.js', () => ({ readDurableTodoItems: async () => [] }))
vi.mock('../../api/lib/agent/runtime-budget.js', () => ({ assertProviderBudget: mocks.budget }))
vi.mock('../../api/lib/agent/runtime-evidence.js', () => ({ collectDurableToolEvidence: vi.fn(async () => ({ progressSequence: mocks.progress, effects: [] })) }))
vi.mock('../../api/lib/agent/runtime-state.js', () => ({
  readExecutionStateInTransaction: vi.fn(async () => ({ frame: mocks.frames.get(mocks.current),
    originalSpec: buildTaskSpec({ runId: 'run', novelId: 'novel', chapterId: 'c', prompt: '写当前章节细纲' }), configuration: { model: { tier: mocks.tier } } })),
  readExecutionFrame: vi.fn(async (_tx, _root, revision: number) => mocks.frames.get(revision)),
  saveExecutionStateInTransaction: vi.fn(async (_tx, _token, input: { expectedRevision: number; expectedHash: string; snapshot: Snapshot }) => {
    const frame = mocks.frames.get(mocks.current)!
    if (frame.revision !== input.expectedRevision || frame.snapshotHash !== input.expectedHash) throw Error('fixture CAS rejected')
    return append(input.snapshot)
  }),
}))
function append(state: Snapshot) {
  const previous = mocks.frames.get(mocks.current)
  const revision = previous ? mocks.current + 1 : 0
  const frame = { revision, snapshotHash: runtimeJson(state).hash, previousHash: previous?.snapshotHash ?? null, state: structuredClone(state) }
  mocks.frames.set(revision, frame); mocks.current = revision
  return frame
}
function observedBatch(index: number) {
  const previous = mocks.frames.get(mocks.current)?.state
  return append({ version: 1, turn: index, nextOperationSequence: index, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
    successfulToolSignatures: [], ...(previous?.stagnation ? { stagnation: previous.stagnation } : {}), messages: [{ role: 'user', content: '完成当前任务' },
      { role: 'assistant', content: null, toolCalls: [{ id: 'call' + index, name: 'chapter_read', arguments: '{"chapterId":"chapter"}' }] },
      { role: 'tool', toolCallId: 'call' + index, content: '同一保存正文，当前完整报告仍待处置。' }] })
}
const lease = { userId: 'user', runId: 'run', taskRootId: 'root' } as RunLeaseToken
function cutoff(index: number, repeated: boolean, chars = 1700) {
  const source = observedBatch(index)
  const calls = ['a', 'b'].map(id => ({ id: id + index, name: 'chapter_append', arguments: 'x'.repeat(chars), incomplete: true }))
  source.state.messages = [{ role: 'assistant', content: null, toolCalls: calls }, ...calls.map(call => ({
    role: 'tool' as const, toolCallId: call.id,
    content: formatDurableToolObservation(call.name, incompleteWriteGuidance(call.name, call.arguments.length, repeated)!),
  }))]
  source.snapshotHash = runtimeJson(source.state).hash
}
beforeEach(() => {
  mocks.tier = 'speed'
  mocks.frames.clear(); mocks.events = []; mocks.current = 0; mocks.progress = '0'; mocks.children = []; mocks.denied = null
  mocks.budget.mockReset(); mocks.budget.mockImplementation(async () => { if (mocks.denied) throw mocks.denied })
})
describe('native repeated observations preserve progress truth without a task-stop count', () => {
  it('counts each truncated plan round once across old and new receipts, without retrying a partial todo', async () => {
    for (const index of [1, 2, 3]) {
      const source = observedBatch(index)
      const calls = ['plan_save', 'todo_write', 'plan_save'].map((name, i) => ({
        id: 'cut-' + index + '-' + i, name, arguments: '{"content":"' + '稿'.repeat(8192), incomplete: true,
      }))
      source.state.messages = [{ role: 'assistant', content: null, toolCalls: calls }, ...calls.map(call => ({
        role: 'tool' as const, toolCallId: call.id, content: formatDurableToolObservation(call.name,
          incompleteWriteGuidance(call.name, call.arguments.length, index > 1, index === 1)!),
      }))]
      source.snapshotHash = runtimeJson(source.state).hash
      const result = await advanceDurableToolStagnation(lease)
      expect(result).toBeNull()
      expect(mocks.events.at(-1)?.payload.writeCutoffs).toMatchObject({ plan: index === 1 ? 1 : 2, chapter: 0 })
    }
  })
  it('keeps repeated cutoffs recoverable, counting a batch once and preserving reads and historic stops', async () => {
    cutoff(1, false)
    expect(await advanceDurableToolStagnation(lease)).toBeNull()
    observedBatch(2)
    expect(await advanceDurableToolStagnation(lease)).toBeNull()
    cutoff(3, true)
    expect(await advanceDurableToolStagnation(lease)).toBeNull()
    cutoff(4, true)
    expect(await advanceDurableToolStagnation(lease)).toBeNull()
    expect(await advanceDurableToolStagnation(lease)).toBeNull()
    expect(mocks.events).toHaveLength(4)
    // A historical paused decision is immutable. Reconstruct the old proof.
    const payload = mocks.events.at(-1)!.payload
    payload.writeCutoffs = { plan: 0, chapter: 3, chapterChars: 1700 }
    const applied = mocks.frames.get(mocks.current)!
    applied.state.stagnation!.payloadHash = runtimeJson(payload).hash
    applied.snapshotHash = runtimeJson(applied.state).hash
    expect(await advanceDurableToolStagnation(lease)).toMatchObject({ kind: 'needs_attention', reason: expect.stringContaining('章节') })
    expect(await advanceDurableToolStagnation(lease)).toMatchObject({ kind: 'needs_attention' })
    const resumed = { ...lease, runId: 'resumed' }
    expect(await advanceDurableToolStagnation(resumed)).toMatchObject({ kind: 'needs_attention' })
    mocks.events.push({ taskRootId: lease.taskRootId, runId: resumed.runId, eventKey: 'resume:pause', type: 'run.resume.queued', payload: {} })
    expect(await advanceDurableToolStagnation(resumed)).toBeNull()
    cutoff(5, false)
    expect(await advanceDurableToolStagnation(resumed)).toBeNull()
    expect(mocks.events.at(-1)?.payload.writeCutoffs).toEqual({ plan: 0, chapter: 1, chapterChars: 1700 })
  })
  it('continues progressively shorter sections that would otherwise stop before the next valid save', async () => {
    for (const [index, chars] of [2000, 1600, 1200, 960, 720].entries()) {
      cutoff(index + 1, index > 0, chars)
      expect(await advanceDurableToolStagnation(lease)).toBeNull()
    }
    expect(mocks.events.at(-1)?.payload.writeCutoffs).toEqual({ plan: 0, chapter: 1, chapterChars: 720 })
    for (const index of [6, 7]) {
      cutoff(index, true, 720)
      const result = await advanceDurableToolStagnation(lease)
      expect(result).toBeNull()
    }
  })
  it('continues smaller write attempts and bounds repeated or oscillating sizes across worker recovery', async () => {
    const sizes = [2000, 1200, 700, 1800, 700]
    for (const [index, chars] of sizes.entries()) {
      cutoff(index + 1, index > 0, chars)
      const decision = await advanceDurableToolStagnation(lease)
      expect(decision).toBeNull()
    }
    expect(mocks.events.at(-1)?.payload.writeCutoffs).toEqual({ plan: 0, chapter: 2, chapterChars: 700 })
    expect(mocks.events.at(-1)?.payload.progressSequence).toBe('0')
  })
  it.each(['speed', 'custom'])('checks the %s budget after a completed tool batch', async tier => {
    mocks.tier = tier
    observedBatch(1)
    await advanceDurableToolStagnation(lease)
    expect(mocks.budget).toHaveBeenCalledWith(expect.anything(), lease.taskRootId, true)
  })
  it('records ten actual unchanged batches and replays each once without attention or counter reset', async () => {
    for (let index = 1; index <= 10; index++) {
      const source = observedBatch(index), original = runtimeJson(source).hash
      await expect(advanceDurableToolStagnation(lease)).resolves.toBeNull()
      expect(mocks.events.at(-1)?.payload).toMatchObject({ sourceRevision: source.revision, progressSequence: '0', stagnantBatches: index })
      expect(runtimeJson(mocks.frames.get(source.revision)).hash).toBe(original)
      await expect(advanceDurableToolStagnation(lease)).resolves.toBeNull()
      expect(mocks.events).toHaveLength(index)
    }
    expect(mocks.frames.get(mocks.current)?.state.stagnation?.payloadHash).toBe(runtimeJson(mocks.events.at(-1)!.payload).hash)
  })
  it('records actual new progress after historical stagnation without changing old event evidence', async () => {
    observedBatch(1); await advanceDurableToolStagnation(lease)
    const original = runtimeJson(mocks.events[0]).hash
    observedBatch(2); mocks.progress = '12'
    await expect(advanceDurableToolStagnation(lease)).resolves.toBeNull()
    expect(mocks.events.at(-1)?.payload).toMatchObject({ progressSequence: '12', stagnantBatches: 0 })
    expect(runtimeJson(mocks.events[0]).hash).toBe(original)
  })
  it('rejects tampered historical counter evidence before recording any new observation', async () => {
    observedBatch(1); await advanceDurableToolStagnation(lease)
    mocks.events[0].payload.stagnantBatches = 0
    await expect(advanceDurableToolStagnation(lease)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    expect(mocks.events).toHaveLength(1)
  })
  it.each(['RUNTIME_BUDGET_EXCEEDED', 'RUNTIME_RECONCILIATION_REQUIRED'])('preserves actual %s admission before new audit work', async code => {
    observedBatch(1); mocks.denied = new DataAccessError(409, code, 'original budget or unknown result')
    await expect(advanceDurableToolStagnation(lease)).rejects.toMatchObject({ code })
    expect(mocks.events).toEqual([])
    expect(mocks.frames.size).toBe(1)
  })
})

it('passes execution cancellation to the isolated progress-proof retry', async () => {
  const { signal } = new AbortController()
  observedBatch(1)
  await advanceDurableToolStagnation(lease, signal)
  expect(withManuscriptRunLease).toHaveBeenLastCalledWith(lease, expect.any(Function), { stagnationProof: true, signal })
})

it('uses distinct recovery strategies for four settled 8192-token reasoning cutoffs, then bounds an exhausted strategy sequence', async () => {
  const result = { outcome: 'succeeded', result: { content: '', reasoning: 'x'.repeat(8192), finishReason: 'length', toolCalls: [],
    usage: { promptTokens: 60000, completionTokens: 8192, totalTokens: 68192, promptCacheHitTokens: null, promptCacheMissTokens: null } } }
  mocks.attempts.mockResolvedValue([{ result, resultHash: runtimeJson(result).hash }])
  let current = observedBatch(1)
  for (const expected of ['continued', 'continued', 'continued', 'continued', 'needs_attention']) {
    append({ ...current.state, phase: 'awaiting_operation', pendingOperationId: 'provider' })
    current = append({ ...current.state, messages: [...current.state.messages, { role: 'assistant', content: null, reasoning: result.result.reasoning }] })
    const step = await advanceDurableContinuation(lease)
    expect(step?.kind).toBe(expected)
    current = mocks.frames.get(mocks.current)!
    expect(emptyOutputCutoff(current.state.messages)).toBe(expected === 'continued')
  }
  expect((await advanceDurableContinuation({ ...lease }))?.kind).toBe('needs_attention')
  expect(mocks.events.map(event => event.type)).toEqual(Array(4).fill('execution.continuation'))
  expect(mocks.frames.get(mocks.current)).toBe(current)
})

it('continues a settled serialized tool attempt without creating a fake operation or replaying it', async () => {
  const content = '我会继续。\n\n```tool_call\n{"name":"chapter_create","arguments":{"title":"下一章"}}\n```'
  const result = { outcome: 'succeeded', result: { content, reasoning: '', finishReason: 'stop', toolCalls: [],
    usage: { promptTokens: 20, completionTokens: 3, totalTokens: 23, promptCacheHitTokens: null, promptCacheMissTokens: null } } }
  mocks.attempts.mockResolvedValue([{ result, resultHash: runtimeJson(result).hash }])
  let current = observedBatch(1)
  for (const [index, expected] of ['continued', 'continued', 'needs_attention'].entries()) {
    const candidate = index === 0 ? content : content.replace('下一章', '第十章')
    const receipt = { ...result, result: { ...result.result, content: candidate } }
    mocks.attempts.mockResolvedValue([{ result: receipt, resultHash: runtimeJson(receipt).hash }])
    append({ ...current.state, phase: 'awaiting_operation', pendingOperationId: 'provider' })
    current = append({ ...current.state, messages: [...current.state.messages, { role: 'assistant', content: candidate }] })
    const step = await advanceDurableContinuation(lease)
    expect(step?.kind).toBe(expected)
    current = mocks.frames.get(mocks.current)!
  }
  expect(mocks.events).toHaveLength(2)
  expect(mocks.events.map(event => event.payload.reason)).toEqual(['protocol_invocation', 'protocol_invocation'])
  expect(mocks.frames.get(3)?.state.messages.at(-1)?.content).toContain('尚未执行')
  expect(mocks.frames.get(2)?.state.messages.at(-1)?.content).toBe(content)
  expect(current.state.messages.filter(message => message.role === 'assistant' && message.toolCalls?.some(call => call.name === 'chapter_create'))).toEqual([])
})