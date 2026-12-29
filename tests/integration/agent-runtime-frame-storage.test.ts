import { afterEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { formatDurableToolObservation, runtimeJsonHash, runtimeTransaction } from '../../api/lib/agent/runtime-common.js'
import { readDeviceEffectCursor } from '../../api/lib/agent/runtime-device-effects.js'
import { projectExecutionFrame } from '../../api/lib/agent/runtime-frame-events.js'
import { commitOperationEffect, prepareOperation } from '../../api/lib/agent/runtime-operations.js'
import { initializeExecutionState, loadExecutionState, readExecutionFrame, saveExecutionState } from '../../api/lib/agent/runtime-state.js'
import { verifyToolObservations } from '../../api/lib/agent/runtime-tool-observations.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

const configuration = { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
  model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
  tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] }
const action = 'chapter_read', callId = 'fixture-call'
const snapshot = { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
  messages: [{ role: 'user', content: '合成数据'.repeat(2500) },
    { role: 'assistant', content: null, toolCalls: [{ id: callId, name: action, arguments: '{}' }] }], successfulToolSignatures: [] }

afterEach(() => vi.unstubAllEnvs())
describe.runIf(available)('bounded execution frame recovery', () => {
  it('keeps SQL cursor fields, converges concurrent saves, projects receipts and rechecks warm checkpoint evidence', () => fixture(async f => {
    vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', '100')
    const lease = await claim(f)
    const initial = await initializeExecutionState(lease, { configuration, snapshot })
    const op = await prepareOperation(lease, { key: 'exec:0', kind: 'tool', action, input: { callId, args: { chapterId: f.chapterId } } })
    const pending = { ...snapshot, phase: 'awaiting_operation', pendingOperationId: op.id, nextOperationSequence: 1 }
    const request = { expectedRevision: 0, expectedHash: initial.frame.snapshotHash, snapshot: pending }
    const [a, b] = await Promise.all([saveExecutionState(lease, request), saveExecutionState(lease, request)])
    expect(a.snapshot).toEqual(pending)
    expect(b.snapshotHash).toBe(runtimeJsonHash(pending))
    await expect(saveExecutionState(lease, { ...request, snapshot: { ...pending, reportDraft: 'conflict' } }))
      .rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
    const [row] = await prisma.$queryRaw<Array<{ phase: string; op: string; base: string }>>`
      SELECT snapshot->>'phase' AS phase, snapshot->>'pendingOperationId' AS op, snapshot->'frameDelta'->>'baseRevision' AS base
      FROM agent_execution_frames WHERE task_root_id = ${f.rootId} AND revision = 1`
    expect(row).toEqual({ phase: 'awaiting_operation', op: op.id, base: '0' })
    expect(await readDeviceEffectCursor(lease)).toMatchObject({ revision: 1, snapshotHash: a.snapshotHash,
      turn: { phase: 'awaiting_operation', pendingOperationId: op.id, proposalIds: [callId] } })
    const output = '合成观察结果'
    const work = vi.fn(async () => ({ toolResult: { output, summary: output } }))
    const effect = await commitOperationEffect(lease, op.id, op.inputHash, work)
    const reduced = { ...pending, phase: 'idle', pendingOperationId: null, messages: [...pending.messages,
      { role: 'tool', toolCallId: callId, content: formatDurableToolObservation(action, output) }] }
    await saveExecutionState(lease, { expectedRevision: 1, expectedHash: a.snapshotHash, snapshot: reduced })
    expect((await loadExecutionState(f.userId, f.runId)).frame.snapshot).toEqual(reduced)
    expect((await saveExecutionState(lease, request)).snapshot).toEqual(pending)
    expect(await commitOperationEffect(lease, op.id, op.inputHash, work)).toEqual(effect)
    expect(work).toHaveBeenCalledOnce()
    expect(await prisma.agentExecutionFrame.count({ where: { taskRootId: f.rootId } })).toBe(3)
    expect(await prisma.agentProviderAttempt.count({ where: { runId: f.runId } })).toBe(0)
    const source = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { eventKey: 'state:' + f.rootId + ':2' } })
    expect(await runtimeTransaction(tx => projectExecutionFrame(tx, source))).toContainEqual(expect.objectContaining({ type: 'tool.result', callId }))
    const proof = () => runtimeTransaction(tx => verifyToolObservations(tx, f.rootId, [
      { sourceRevision: 0, operationId: op.id, callId, action, output, resultHash: effect.resultHash },
    ]))
    expect(await proof()).toEqual(new Set([op.id]))
    expect(await proof()).toEqual(new Set([op.id]))
    const where = { taskRootId_revision: { taskRootId: f.rootId, revision: 0 } }
    await prisma.agentExecutionFrame.update({ where, data: { snapshot: { ...snapshot, reportDraft: 'tampered' } } })
    await expect(proof()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    await expect(loadExecutionState(f.userId, f.runId)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    await expect(saveExecutionState(lease, request)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    expect(work).toHaveBeenCalledOnce()
  }), 30_000)

  it('supports mixed storage and disabled writes, with missing links and wrong origin receipts blocked', () => fixture(async f => {
    const lease = await claim(f)
    vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', '0')
    const initial = await initializeExecutionState(lease, { configuration, snapshot })
    let frame = initial.frame
    for (let revision = 1; revision <= 4; revision++) {
      vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', revision === 2 || revision === 3 ? '100' : '0')
      frame = await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
        snapshot: { ...snapshot, reportDraft: 'revision ' + revision } })
    }
    const frames = await prisma.agentExecutionFrame.findMany({ where: { taskRootId: f.rootId }, orderBy: { revision: 'asc' } })
    expect(frames.map(row => (row.snapshot as { frameDelta?: { baseRevision: number } }).frameDelta?.baseRevision))
      .toEqual([undefined, undefined, 1, 1, undefined])
    const read = () => runtimeTransaction(tx => readExecutionFrame(tx, f.rootId, 3))
    expect((await read()).state.reportDraft).toBe('revision 3')
    const where = { eventKey: 'state:' + f.rootId + ':1' }
    await prisma.agentExecutionOutbox.update({ where, data: { runId: 'other-run' } })
    await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    await prisma.agentExecutionOutbox.update({ where, data: { runId: f.runId } })
    await prisma.agentExecutionFrame.delete({ where: { taskRootId_revision: { taskRootId: f.rootId, revision: 2 } } })
    await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(frame.snapshotHash)
  }), 30_000)
})
