import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { formatDurableToolObservation, runtimeJson, runtimeTransaction } from '../../api/lib/agent/runtime-common.js'
import * as projection from '../../api/lib/agent/runtime-event-projection.js'
import { listLoopSessionMessages } from '../../api/lib/agent/session-messages.js'
import { loadDurableEvents, publishCommittedHistory, publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { prepareOperation } from '../../api/lib/agent/runtime-operations.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { initializeExecutionState, saveExecutionState } from '../../api/lib/agent/runtime-state.js'
import { withLeaseHeartbeat } from '../../api/lib/agent/runtime-heartbeat.js'
import { collectDurableToolEvidence, warmToolEvidence } from '../../api/lib/agent/runtime-evidence.js'
import { available, claim, fixture } from '../support/agent-durable-runtime-fixture.js'

async function seedPairs(taskRootId: string, runId: string, count: number, heavy: boolean) {
  const messages = Array.from({ length: heavy ? 427 : 2 }, (_, i) => ({
    role: 'user' as const, content: heavy ? randomBytes(330).toString('base64') + '山风过江，明月照见远方的渡口。'.repeat(34) : String(i),
  }))
  let previousHash: string | null = null
  const action = 'chapter_read'
  const width = 10
  for (let offset = 0; offset < count; offset += width) {
    const operations = [], receipts = [], frames = [], events = []
    for (let index = offset; index < Math.min(count, offset + width); index++) {
      const sourceRevision = index * 2, operationId = randomUUID(), callId = randomUUID()
      const input = runtimeJson({ input: { callId, normalization: { sourceRevision } } })
      const output = '观察 ' + index
      const result = runtimeJson({ toolResult: { output, summary: output } })
      operations.push({ id: operationId, taskRootId, originRunId: runId, operationKey: 'exec:' + index, status: 'succeeded',
        kind: 'tool', action, inputSnapshot: input.value, inputHash: input.hash })
      receipts.push({ operationId, runId, ownerEpoch: 1n, result: result.value, resultHash: result.hash })
      events.push({ id: randomUUID(), taskRootId, runId, operationId, eventKey: 'effect:' + operationId, type: 'effect.committed',
        payload: { operationId, resultHash: result.hash } })
      for (const step of (index ? [1, 2] : [0, 1, 2])) {
        const revision = sourceRevision + step
        const snapshot = runtimeJson({ version: 1, turn: index, nextOperationSequence: index + 1, checkpointIndex: 0, successfulToolSignatures: [],
          phase: step === 1 ? 'awaiting_operation' : 'idle', pendingOperationId: step === 1 ? operationId : null,
          messages: step === 2 ? [...messages, { role: 'tool', toolCallId: callId, content: formatDurableToolObservation(action, output) }] : messages })
        frames.push({ taskRootId, revision, originRunId: runId, previousHash, snapshotHash: snapshot.hash, snapshot: snapshot.value })
        events.push({ id: randomUUID(), taskRootId, runId, eventKey: 'state:' + taskRootId + ':' + revision, type: 'execution.state.saved',
          payload: { revision, previousHash, snapshotHash: snapshot.hash } })
        previousHash = snapshot.hash
      }
    }
    await prisma.agentOperation.createMany({ data: operations })
    await prisma.agentEffectReceipt.createMany({ data: receipts })
    await prisma.agentExecutionFrame.createMany({ data: frames })
    await prisma.agentExecutionOutbox.createMany({ data: events })
  }
}

describe.runIf(available)('historical tool proof', () => {
  it('replays the original frames once, crosses the paused revision and delivers a fresh event to the new run', () => fixture(async f => {
    const lease = await claim(f)
    const initial = await initializeExecutionState(lease, { configuration: {
      version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
        routeRevision: 'a'.repeat(64), tokenPrice: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 } },
      tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
    }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
    const historical = process.env.LOCAL_LONG_PROOF === '1' ? 1111 : 102
    // Synthetic idle checkpoints. Normal execution and resume both use the real leased API.
    const frames = Array.from({ length: historical }, (_, index) => ({
      taskRootId: f.rootId, revision: index + 1, originRunId: f.runId, previousHash: initial.frame.snapshotHash,
      snapshotHash: initial.frame.snapshotHash, snapshot: initial.frame.snapshot!,
    }))
    await prisma.agentExecutionFrame.createMany({ data: frames })
    await prisma.agentExecutionOutbox.createMany({ data: frames.map(({ revision, snapshotHash, previousHash }) => ({
      id: randomUUID(), taskRootId: f.rootId, runId: f.runId, eventKey: 'state:' + f.rootId + ':' + revision,
      type: 'execution.state.saved', payload: { revision, snapshotHash, previousHash },
    })) })
    await prisma.agentExecutionState.update({ where: { taskRootId: f.rootId }, data: { revision: historical } })
    await pauseDurableTaskForAttention(lease, { expectedRevision: historical, expectedHash: initial.frame.snapshotHash }, 'server_timeout')
    const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
    const lag = vi.spyOn(projection, 'publishCommittedHistory').mockResolvedValueOnce(false)
    try {
      expect(await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })).toMatchObject({
        resumeRunId: f.runId, interruption: { code: 'server_timeout', message: '服务器处理任务超时，请重试。' },
      })
      expect(await prisma.agentRunEvent.count({ where: { runId: f.runId } })).toBe(0)
    } finally { lag.mockRestore() }
    await publishCommittedHistory(f.userId, f.runId)
    const { run } = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
    const next = await claim({ userId: f.userId, runId: run.id })
    const op = await prepareOperation(next, { key: 'exec:0', kind: 'provider', action: 'workspaceAgent', input: {} })
    const fresh = await saveExecutionState(next, { expectedRevision: historical, expectedHash: initial.frame.snapshotHash,
      snapshot: { ...initial.frame.state, turn: 1, nextOperationSequence: 1, phase: 'awaiting_operation', pendingOperationId: op.id } })
    expect(fresh.revision).toBe(historical + 1)
    await pauseDurableTaskForAttention(next, { expectedRevision: fresh.revision, expectedHash: fresh.snapshotHash }, 'server_timeout')
    const start = performance.now()
    const events = []
    for (let page = 0; page < 30; page++) {
      await publishDurableEvents(f.userId, run.id, 200)
      const batch = await loadDurableEvents(f.userId, run.id, events.length)
      events.push(...batch)
      if (!batch.length || batch.at(-1)?.type === 'run.paused') break
    }
    if (historical > 1000) console.info('AGENT_PROOF replay', events.length, Math.round(performance.now() - start))
    expect(events.filter(event => event.type === 'run.started')).toHaveLength(1)
    expect(events.filter(event => event.type === 'run.paused')).toHaveLength(1)
    expect(events.every((event, index) => event.runId === run.id && event.seq === index + 1)).toBe(true)
    expect(events.slice(-2)).toMatchObject([{ type: 'execution.progress', revision: historical + 1, stage: 'model' },
      { type: 'run.paused', reason: 'server_timeout' }])
    expect(await publishDurableEvents(f.userId, run.id)).toEqual([])
    expect(await prisma.agentProviderAttempt.count({ where: { operationId: op.id } })).toBe(0)
  }), 90_000)

  it('checks the complete history and rejects a changed earlier frame on the next read', async () => {
    await fixture(async f => {
      const heavy = process.env.LOCAL_LONG_PROOF === '1'
      const count = heavy ? 275 : 27
      try {
        await seedPairs(f.rootId, f.runId, count, heavy)
        const lease = await claim(f)
        await expect(warmToolEvidence(lease, count * 2, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
        const startWarm = performance.now()
        await withLeaseHeartbeat(lease, undefined, signal => warmToolEvidence(lease, count * 2, signal))
        if (heavy) console.info('AGENT_PROOF warm verification', Math.round(performance.now() - startWarm))
        const read = () => runtimeTransaction(tx => collectDurableToolEvidence(tx, f.rootId, count * 2))
        for (const pass of ['first', 'repeat']) {
          const start = performance.now()
          try { expect((await read()).effects).toHaveLength(count) }
          finally { if (heavy) console.info('AGENT_PROOF', pass, Math.round(performance.now() - start)) }
        }
        const state = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, eventKey: 'state:' + f.rootId + ':2' } })
        await prisma.agentExecutionOutbox.update({ where: { id: state.id }, data: { payload: { revision: 2 } } })
        await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
        await prisma.agentExecutionOutbox.update({ where: { id: state.id }, data: { payload: state.payload! } })
        await expect(read().then(data => data.effects)).resolves.toHaveLength(count)
        const where = { taskRootId_revision: { taskRootId: f.rootId, revision: 2 } }
        const saved = await prisma.agentExecutionFrame.findUniqueOrThrow({ where })
        await prisma.agentExecutionFrame.update({ where, data: { snapshot: { ...saved.snapshot as object, turn: 1 } } })
        await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
      } finally {
        // Keep deletion of the optional large snapshots outside the short fixture teardown transaction.
        if (heavy) await prisma.agentExecutionFrame.deleteMany({ where: { taskRootId: f.rootId } })
      }
    })
  }, process.env.LOCAL_LONG_PROOF === '1' ? 420_000 : 20_000)
})
