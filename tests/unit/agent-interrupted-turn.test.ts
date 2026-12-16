import { appendModelRetryFrameInTransaction, readExecutionStateInTransaction } from '../../api/lib/agent/runtime-state.js'
import { assertProviderBudget, createTaskBudgetPolicy, readTaskBudgetInTransaction } from '../../api/lib/agent/runtime-budget.js'
import { describe, expect, it, vi } from 'vitest'
import type { AgentOperation } from '@prisma/client'
import { runtimeJsonHash, type RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { hasTurnContinuation, interruptedTurn, observeInterruptedTurn, ownModelOperation } from '../../api/lib/agent/runtime-interrupted-turn.js'

function fixture() {
  const inputSnapshot = { input: { billing: { version: 'credits-v1-exact', modelTier: 'custom', multiplierBps: 0 } } }
  const op = { id: 'op', originRunId: 'source', taskRootId: 'root', kind: 'provider', action: 'workspaceAgent',
    parentOperationId: null, status: 'dispatched', inputSnapshot, inputHash: runtimeJsonHash(inputSnapshot) } as AgentOperation
  const requestSnapshot = { request: { prompt: '模拟任务' } }
  const a = { id: 'attempt', status: op.status, runId: op.originRunId, requestSnapshot, requestHash: runtimeJsonHash(requestSnapshot),
    dispatchedAt: new Date(), completedAt: null, result: null, resultHash: null }
  const run = { taskRootId: 'root', status: 'paused', modelTier: 'custom', customModelId: 'model', startRequest: {} }
  const events = new Map<string, unknown>()
  const tx = {
    agentOperation: { findUnique: async () => op },
    agentProviderAttempt: { findMany: async () => [a] },
    agentRun: { findUnique: async () => run },
    agentExecutionOutbox: { findUnique: async ({ where }: { where: { eventKey: string } }) => events.get(where.eventKey) },
  } as unknown as RuntimeTx
  return { op, a, run, tx, events }
}

describe('interrupted custom turn', () => {
  it('continues only with a bound admission and preserves late usage reconciliation', async () => {
    const { op, a, tx, events } = fixture()
    const proof = await interruptedTurn(tx, op, 'model')
    expect(proof).toMatchObject({ attemptId: a.id, requestHash: a.requestHash })
    const check = () => hasTurnContinuation(tx, 'root', op.id, a.id)
    events.set('model-continue:attempt', { type: 'model.author_continued', taskRootId: 'root', operationId: op.id,
      sequence: 3n, runId: 'next', payload: { ...proof, pauseId: 'pause' } })
    expect(await check()).toBe(false)
    events.set('resume:pause', { type: 'run.resume.queued', taskRootId: 'root', runId: 'next', sequence: 4n })
    expect(await check()).toBe(true)
    const result = { outcome: 'succeeded', result: { content: '迟到回执' } }
    op.status = 'succeeded'
    Object.assign(a, { status: op.status, completedAt: new Date(), result, resultHash: runtimeJsonHash(result) })
    expect(await interruptedTurn(tx, op, 'model')).toBeNull()
    expect(await check()).toBe(true)
    a.requestHash = 'changed'
    expect(await check()).toBe(false)
  })
  it('never treats the summary, writes or paid routes as interrupted main turns', async () => {
    const { op, run, tx } = fixture()
    expect(await interruptedTurn(tx, op, 'another-model')).toBeNull()
    run.startRequest = { tokenBudget: 10000 }
    expect(await interruptedTurn(tx, op, 'model')).toBeNull()
    run.startRequest = {}
    for (const action of ['chapter_merge', 'agent_context_summary', 'generate_cover']) {
      expect(await interruptedTurn(tx, { ...op, action }, 'model')).toBeNull()
    }
    expect(ownModelOperation({ ...op, kind: 'tool' })).toBe(false)
    const inputSnapshot = { input: { billing: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 } } }
    expect(ownModelOperation({ ...op, inputSnapshot, inputHash: runtimeJsonHash(inputSnapshot) })).toBe(false)
  })
  it('rechecks the original receipt without dispatching and stops as soon as it arrives', async () => {
    const read = vi.fn().mockResolvedValueOnce('dispatched').mockResolvedValueOnce('succeeded')
    expect(await observeInterruptedTurn(new AbortController().signal, read)).toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
    const stopped = new AbortController()
    stopped.abort()
    await expect(observeInterruptedTurn(stopped.signal, read)).rejects.toThrow()
    expect(read).toHaveBeenCalledTimes(2)
  })
})

it('keeps the original frame, signatures and unknown charge when the process exits after dispatch', async () => {
  const { op, a, tx, events } = fixture()
  const configuration = { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
    model: { tier: 'custom', provider: 'fixture', modelName: 'fixture', customModelId: 'model', customModelRevision: 1,
      tokenPrice: { version: 'credits-v1-exact', modelTier: 'custom', multiplierBps: 0 }, reasoningEffort: 'high', routeRevision: 'e'.repeat(64) },
    tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] }
  const inputHash = runtimeJsonHash({ spec: {}, request: {} })
  const head = { revision: 1, configuration, configurationHash: runtimeJsonHash({ configuration, inputHash }) }
  const snapshot = { version: 1, phase: 'awaiting_operation', pendingOperationId: op.id, turn: 74, nextOperationSequence: 204,
    checkpointIndex: 0, messages: [{ role: 'user', content: '合并短章' }], successfulToolSignatures: ['saved-merge'] }
  const previousHash = 'a'.repeat(64), snapshotHash = runtimeJsonHash(snapshot)
  const frames = new Map<number, unknown>([[0, { snapshotHash: previousHash }], [1, { revision: 1, snapshot, snapshotHash, previousHash }]])
  events.set('state:root:1', { taskRootId: 'root', type: 'execution.state.saved', payload: { revision: 1, previousHash, snapshotHash } })
  const policy = createTaskBudgetPolicy()
  Object.assign(tx, {
    agentExecutionState: { findUnique: () => head, updateMany: () => { head.revision++; return { count: 1 } } },
    agentTaskRoot: { findUniqueOrThrow: () => ({ id: 'root', specSnapshot: {}, requestSnapshot: {}, inputHash }) },
    agentExecutionFrame: { findFirst: () => frames.get(head.revision),
      findUnique: ({ where }: { where: { taskRootId_revision: { revision: number } } }) => frames.get(where.taskRootId_revision.revision),
      create: ({ data }: { data: { revision: number } }) => frames.set(data.revision, data) },
    agentTaskBudget: { findUnique: () => ({ policy: policy.value, policyHash: policy.hash, checkpointCount: 0, compactionCount: 0, tokenLimit: policy.initialTokens }) },
    agentRuntimeCheckpoint: { findMany: () => [] },
    agentChildExecutionGrant: { findMany: () => [], findFirst: () => null },
  })
  Object.assign(a, { operation: op, usageReceipt: null })
  Object.assign(tx.agentExecutionOutbox, { create: ({ data }: { data: { eventKey: string } }) => events.set(data.eventKey, data) })
  const { frame } = await readExecutionStateInTransaction(tx, 'root')
  const scope = { taskRootId: 'root', runId: 'next' }
  await expect(appendModelRetryFrameInTransaction(tx, scope, frame)).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
  const proof = await interruptedTurn(tx, op, 'model')
  events.set('model-continue:attempt', { ...scope, type: 'model.author_continued', operationId: op.id, sequence: 3n, payload: { ...proof, pauseId: 'pause' } })
  const saved = await appendModelRetryFrameInTransaction(tx, scope, frame, a.id)
  expect(saved.state).toMatchObject({ ...snapshot, phase: 'idle', pendingOperationId: null, messages: [...snapshot.messages,
    { role: 'system', content: expect.stringContaining('已保存的进度') }] })
  expect(a.status).toBe('dispatched')
  await expect(assertProviderBudget(tx, 'root', true)).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
  events.set('resume:pause', { ...scope, type: 'run.resume.queued', sequence: 4n })
  await expect(assertProviderBudget(tx, 'root', true)).resolves.toBeUndefined()
  await expect(assertProviderBudget(tx, 'root')).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
  expect(await readTaskBudgetInTransaction(tx, 'root')).toMatchObject({ unresolvedAttempts: 1n, continuedOperations: ['op'] })
})
