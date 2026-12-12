import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectDurableToolEvidence } from '../../api/lib/agent/runtime-evidence.js'
import { formatDurableToolObservation, runtimeJson, type RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import * as requests from '../../api/lib/agent/original-request.js'
import * as scope from '../../api/lib/agent/writing-scope.js'

afterEach(() => vi.restoreAllMocks())
describe('terminal review progress in authenticated durable observations', () => {
  it.each(['new', 'repeat', 'failed', 'foreign', 'wrong-action', 'unobserved', 'followup', 'misplaced', 'child'] as const)('preserves finite report handling and ownership for %s', async scenario => {
    const spec = buildTaskSpec({ runId: 'root', novelId: 'novel', chapterId: 'chapter', prompt: '修改本章' })
    spec.scope.writing = { version: 1, kind: 'bounded', targets: [{ orderIndex: 5, chapterId: 'chapter' }], titleAndBodyOnly: false, repairAuthorized: true }
    const evidence = { taskId: 'root', userId: scenario === 'foreign' ? 'foreign' : 'owner', novelId: 'novel', chapterId: 'chapter', orderIndex: 5,
      contentHash: 'a'.repeat(64), phases: ['continuity', 'terminal'] }
    const rows = Array.from({ length: scenario === 'repeat' ? 3 : 1 }, (_, index) => {
      const id = `op-${index}`, action = scenario === 'wrong-action' ? 'plan_save' : 'continuity_validate'
      const input = runtimeJson({ input: { callId: `call-${index}`, normalization: { sourceRevision: index * 2 } } })
      const result = runtimeJson({ toolResult: { output: 'Complete review. Candidate still unknown.', summary: 'Complete terminal review',
        ...(scenario === 'failed' ? { outcome: 'failed' } : {}), reviewProgress: evidence } })
      const receipt = { runId: 'run', result: result.value, resultHash: result.hash }
      const observation = formatDurableToolObservation(action, 'Complete review. Candidate still unknown.', { operationId: id, resultHash: result.hash })
      return { sequence: BigInt(index + 1), eventKey: `effect:${id}`, payload: runtimeJson({ operationId: id, resultHash: result.hash }).value,
        operation: { id, action, inputSnapshot: input.value, inputHash: input.hash, effectReceipt: receipt }, observation }
    })
    let previous = '0'.repeat(64)
    const frames = rows.flatMap((row, index) => {
      const messages = [{ role: 'assistant', content: null, toolCalls: [{ id: `call-${index}`, name: row.operation.action, arguments: '{}' }] }]
      const observation = { role: 'tool', toolCallId: `call-${index}`, content: row.observation }
      const wrong = { ...observation, content: 'Different output' }
      const appended = scenario === 'followup' ? [observation, { role: 'assistant', content: '本轮已结束' }]
        : scenario === 'misplaced' ? [wrong, observation] : [scenario === 'unobserved' ? wrong : observation]
      return [1, 2].map(step => {
        const revision = index * 2 + step
        const snapshot = runtimeJson({ version: 1, turn: index, nextOperationSequence: index + 1, checkpointIndex: 0,
          successfulToolSignatures: [], phase: step === 1 ? 'awaiting_operation' : 'idle',
          pendingOperationId: step === 1 ? row.operation.id : null, messages: step === 1 ? messages : [...messages, ...appended] })
        const stamp = `${scenario}/${revision}`
        const event = { revision, snapshotHash: snapshot.hash, previousHash: previous }
        const header = { revision, stamp, hash: snapshot.hash, previous, predecessor: previous, event }
        previous = snapshot.hash
        return { header, body: { revision, stamp, body: JSON.stringify(snapshot.value) } }
      })
    })
    const tx = { $queryRaw: vi.fn().mockResolvedValueOnce(frames.map(f => f.header)).mockResolvedValueOnce(frames.map(f => f.body)),
      agentOperation: { findFirst: vi.fn().mockResolvedValue(null) }, agentExecutionOutbox: { findMany: vi.fn().mockResolvedValue(rows) },
      agentTaskRoot: { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'root', userId: 'owner', novelId: 'novel' }) } } as unknown as RuntimeTx
    vi.spyOn(requests, 'readOriginalTaskRequest').mockResolvedValue({ taskId: 'root', spec, prompt: '修改本章', sourceRunId: 'run', parentRunId: scenario === 'child' ? 'parent' : null })
    vi.spyOn(scope, 'effectiveWritingTaskSpec').mockResolvedValue(spec)
    const result = collectDurableToolEvidence(tx, 'root', rows.length * 2)
    if (['foreign', 'wrong-action', 'unobserved', 'misplaced'].includes(scenario)) await expect(result).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    else {
      const inspected = await result
      expect(inspected.progressSequence).toBe(scenario === 'failed' || scenario === 'child' ? '0' : '1')
      expect(inspected.effects).toHaveLength(rows.length)
      expect(inspected.effects.map(item => item.outcome)).toEqual(rows.map(() => scenario === 'failed' ? 'failed' : 'succeeded'))
      expect(rows.every(row => JSON.stringify(row.operation.effectReceipt.result).includes('unknown'))).toBe(true)
    }
  })
})
