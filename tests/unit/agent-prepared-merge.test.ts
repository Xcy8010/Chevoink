import { beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { runtimeJsonHash } from '../../api/lib/agent/runtime-common.js'
import { sameToolParameterContract } from '../../api/lib/agent/runtime-tool-contract.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import type { RunLeaseToken } from '../../api/lib/agent/runtime-lease.js'
import { chapterMergeTool } from '../../api/lib/agent/tools/structure-tools.js'
import { toOpenAIParameters } from '../../api/lib/agent/tool-schema.js'

const db = vi.hoisted(() => ({ current: vi.fn(), source: vi.fn(), lease: vi.fn(), apply: vi.fn(), reduce: vi.fn() }))
vi.mock('../../api/lib/agent/runtime-state.js', async original => ({ ...await original<object>(),
  readExecutionStateInTransaction: db.current, readExecutionFrame: db.source }))
vi.mock('../../api/lib/agent/runtime-lease.js', async original => ({ ...await original<object>(), withRunLease: db.lease }))
vi.mock('../../api/lib/agent/goal-fence.js', async original => ({ ...await original<object>(), readGoalExecution: async () => null }))
vi.mock('../../api/lib/agent/runtime-observed-baseline.js', async original => ({ ...await original<object>(),
  readObservedBaseline: async (_tx: unknown, _root: string, _rev: number, target: object) => ({ ...target, hash: 'baseline' }) }))
vi.mock('../../api/lib/agent/tools/durable-structure.js', () => ({ executeDurableStructure: db.apply }))
vi.mock('../../api/lib/agent/runtime-reducer.js', async original => ({ ...await original<object>(), reduceExecutionReceipt: db.reduce }))

const lease = { userId: 'user', taskRootId: 'root', runId: 'retry' } as RunLeaseToken
const args = { targetChapterId: 'c49', sourceChapterId: 'c50', separator: '\n\n', expectedTargetRevision: 2, expectedSourceRevision: 3 }
const historical = () => toOpenAIParameters(z.object({
  targetChapterId: z.string().min(1), sourceChapterId: z.string().min(1), separator: z.string().max(16).default('\n\n'),
  expectedTargetRevision: z.number().int().positive().optional(), expectedSourceRevision: z.number().int().positive().optional(),
}))

function prepare(parameters = historical(), status = 'prepared') {
  const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt: '合并第二卷的短章' })
  const name = 'chapter_merge'
  const source = { phase: 'idle', pendingOperationId: null, turn: 10, nextOperationSequence: 29,
    messages: [{ role: 'assistant', content: null, toolCalls: [{ id: 'merge', name, arguments: JSON.stringify(args) }] }] }
  const state = { ...source, phase: 'awaiting_operation', pendingOperationId: 'pending', nextOperationSequence: 30 }
  db.source.mockResolvedValue({ revision: 58, snapshotHash: runtimeJsonHash(source), state: source })
  db.current.mockResolvedValue({ frame: { revision: 59, snapshotHash: runtimeJsonHash(state), state },
    configuration: { tools: [{ type: 'function', function: { name, description: '旧版说明', parameters } }],
      toolAuthority: [{ name, permission: 'allow' }], protectedChapterIds: [], model: { tier: 'speed' } } })
  const tx = { agentTaskRoot: { findUniqueOrThrow: async () => ({ id: 'root', novelId: 'novel', specSnapshot: spec }) },
    agentOperation: { findUniqueOrThrow: async () => ({ id: 'pending', kind: 'tool', operationKey: 'exec:29', action: name, status }) } }
  db.lease.mockImplementation(async (_token, work) => work(tx))
  return executeDurableToolStep(lease, new AbortController().signal)
}
beforeEach(() => { vi.clearAllMocks() })

it('resumes a prepared merge at frame 59 when only the revision field descriptions changed', async () => {
  const old = historical()
  const before = runtimeJsonHash(old)
  expect(before).not.toBe(runtimeJsonHash(toOpenAIParameters(chapterMergeTool.parameters)))
  await expect(prepare(old)).resolves.toMatchObject({ kind: 'tool' })
  expect(db.apply).toHaveBeenCalledOnce()
  expect(db.apply).toHaveBeenCalledWith(expect.objectContaining({ durableStructure: expect.objectContaining({
    operationKey: 'exec:29', cursor: expect.objectContaining({ expectedRevision: 58 }), expectedHash: 'baseline',
  }) }), expect.objectContaining({ name: 'chapter_merge' }), args)
  expect(runtimeJsonHash(old)).toBe(before)
})

it('never accepts a different required field set as a copy change', async () => {
  await expect(prepare({ ...historical(), required: ['targetChapterId'] })).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
  expect(db.apply).not.toHaveBeenCalled()
})

it.each(['succeeded', 'failed'])('reduces the existing %s receipt without calling the merge adapter', async status => {
  await expect(prepare(historical(), status)).resolves.toMatchObject({ kind: 'recovered' })
  expect(db.reduce).toHaveBeenCalledWith(lease, expect.objectContaining({ expectedRevision: 59, operationId: 'pending' }))
  expect(db.apply).not.toHaveBeenCalled()
})

it('ignores notes only at schema nodes, preserving fields named description, literals and nested constraints', () => {
  const schema = (child: object) => ({ properties: { description: { items: { anyOf: [child] } } } })
  const base = schema({ type: 'integer', minimum: 1, description: 'old' })
  expect(sameToolParameterContract(base, schema({ minimum: 1, type: 'integer', description: 'new' }))).toBe(true)
  expect(sameToolParameterContract(base, { properties: {} })).toBe(false)
  expect(sameToolParameterContract(base, schema({ type: 'integer', minimum: 2 }))).toBe(false)
  for (const key of ['const', 'default', 'enum', 'examples']) {
    expect(sameToolParameterContract({ [key]: { description: 'a' } }, { [key]: { description: 'b' } })).toBe(false)
  }
})
