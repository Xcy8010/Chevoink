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
    agentExecutionOutbox: { findFirst: async () => null, findUnique: async ({ where }: { where: { eventKey: string } }) => events.get(where.eventKey) },
  } as unknown as RuntimeTx
  return { op, a, run, tx, events }
}

describe('interrupted custom turn', () => {
  it.each([false, true])('continues only with a bound admission and preserves late usage reconciliation (user stop: %s)', async authorStopped => {
    const { op, a, tx, events } = fixture()
    if (authorStopped) {
      op.status = a.status = 'unknown'
      const result = { outcome: 'unknown', result: { reason: 'aborted' } }
      Object.assign(a, { result, resultHash: runtimeJsonHash(result) })
    }
    const proof = await interruptedTurn(tx, op, 'model', false, authorStopped)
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
  it('rejects a dispatched attempt under another run without a bound resume receipt', async () => {
    const { op, a, tx } = fixture()
    a.runId = 'unrelated'
    expect(await interruptedTurn(tx, op, 'model')).toBeNull()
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
  it.each(['aborted', 'stream_error', 'provider_refusal'])('requires the verified abort receipt for a user-stopped %s turn', async reason => {
    const { op, a, tx } = fixture()
    expect(await interruptedTurn(tx, op, 'model', false, true)).toBeNull()
    op.status = a.status = 'unknown'
    const result = { outcome: 'unknown', result: { reason } }
    Object.assign(a, { result, resultHash: runtimeJsonHash(result) })
    if (reason === 'aborted') {
      // Device or transport cancellation is not an author stop. It has the
      // same immutable aborted receipt and must also be resumable.
      expect(await interruptedTurn(tx, op, 'model')).toMatchObject({ attemptId: a.id })
      expect(await interruptedTurn(tx, op, 'model', false, true)).toMatchObject({ attemptId: a.id })
      expect(await interruptedTurn(tx, op, 'model', true, true)).toMatchObject({ attemptId: a.id })
    } else {
      expect(await interruptedTurn(tx, op, 'model', false, true)).toBeNull()
      expect(await interruptedTurn(tx, op, 'model', true, true)).toBeNull()
    }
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

it.each(['speed', 'lite', 'custom'] as const)('moves only a failed %s text turn forward and leaves its signed request intact', async tier => {
  const { op, run, a, tx, events } = fixture()
  const price = tier === 'speed' ? { version: 'credits-v2-itemized', modelTier: tier, multiplierBps: 12500, rateCardId: 'fixture',
    rates: { inputNano: 900, outputNano: 1500, cacheNano: 100 } } : { version: 'credits-v1-exact', modelTier: tier, multiplierBps: 0 }
  op.inputSnapshot = { input: { billing: price } }
  op.inputHash = runtimeJsonHash(op.inputSnapshot)
  op.status = a.status = 'unknown'
  const result = { outcome: 'unknown', result: { reason: 'stream_error', content: '未完成' } }
  Object.assign(a, { result, resultHash: runtimeJsonHash(result) })
  Object.assign(run, { modelTier: tier, customModelId: tier === 'custom' ? 'model' : null })
  const modelId = tier === 'custom' ? 'model' : tier
  const proof = await interruptedTurn(tx, op, modelId)
  expect(proof).toMatchObject({ requestHash: a.requestHash, attemptId: a.id })
  expect(await interruptedTurn(tx, op, 'other')).toBeNull()
  events.set('model-continue:attempt', { type: 'model.stream_continued', taskRootId: 'root', operationId: op.id,
    sequence: 3n, runId: op.originRunId, payload: proof })
  expect(await hasTurnContinuation(tx, 'root', op.id, a.id)).toBe(true)
  expect(a.status).toBe('unknown')
  a.requestHash = 'tampered'
  expect(await hasTurnContinuation(tx, 'root', op.id, a.id)).toBe(false)
})

it('keeps recovery history stable without expiring the original stream during a long outage', async () => {
  const { withinStreamWindow } = await import('../../api/lib/agent/runtime-stream-recovery.js')
  const { recoveryHistory, resumeGuidance } = await import('../../api/lib/agent/runtime-interrupted-turn.js')
  const messages = [{ role: 'user', content: '继续' }]
  expect(recoveryHistory(messages)).toBe(recoveryHistory([...messages, { role: 'system', content: resumeGuidance }]))
  expect(recoveryHistory(messages)).not.toBe(recoveryHistory([...messages, { role: 'user', content: resumeGuidance }]))
  expect(withinStreamWindow(1, 45000)).toBe(true)
  expect(withinStreamWindow(1, 45001)).toBe(true)
  expect(withinStreamWindow(1, 3600000)).toBe(true)
  expect(withinStreamWindow(2, 1)).toBe(false)
})

it('recognizes only the authenticated non-dispatch history of a replaced auxiliary attempt', async () => {
  const { effectiveProviderAttempts } = await import('../../api/lib/agent/runtime-operations.js')
  const requestSnapshot = { request: { model: 'fixture' } }
  const requestHash = runtimeJsonHash(requestSnapshot)
  const result = { outcome: 'cancelled', result: { code: 'RUNTIME_RECONCILIATION_REQUIRED', dispatched: false } }
  const resultHash = runtimeJsonHash(result)
  const prior = { id: 'old', operationId: 'child', runId: 'run', status: 'cancelled', attemptKey: '1', requestSnapshot, requestHash,
    result, resultHash, dispatchedAt: null as Date | null, completedAt: new Date(), usageReceipt: null as unknown }
  const next = { ...prior, id: 'new', attemptKey: '2', status: 'succeeded', dispatchedAt: new Date() }
  const event = { eventKey: 'provider.not_dispatched:old', operationId: 'child', taskRootId: 'root', runId: 'run', type: 'provider.not_dispatched',
    payload: { attemptId: prior.id, requestHash, code: result.result.code, resultHash } }
  expect(effectiveProviderAttempts([next, prior], [event], 'root')).toEqual([next])
  expect(effectiveProviderAttempts([next, prior], [{ ...event, runId: 'other' }], 'root')).toHaveLength(2)
  expect(effectiveProviderAttempts([next, prior], [{ ...event, taskRootId: 'other' }], 'root')).toHaveLength(2)
  expect(effectiveProviderAttempts([next, prior], [{ ...event, operationId: 'other' }], 'root')).toHaveLength(2)
  expect(effectiveProviderAttempts([next, prior], [], 'root')).toHaveLength(2)
  expect(effectiveProviderAttempts([next, { ...prior, dispatchedAt: new Date() }], [event], 'root')).toHaveLength(2)
  expect(effectiveProviderAttempts([next, { ...prior, usageReceipt: {} }], [event], 'root')).toHaveLength(2)
  expect(effectiveProviderAttempts([next, { ...prior, requestHash: 'changed' }], [event], 'root')).toHaveLength(2)
  expect(effectiveProviderAttempts([next], [event], 'root')).toHaveLength(0)
})