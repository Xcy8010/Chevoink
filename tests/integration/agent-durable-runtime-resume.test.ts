import { z } from 'zod'
import { prepareFixtureModelReceipt } from '../support/native-tool-test-state.js'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { describe,expect,it,vi } from 'vitest'
import { env } from '../../api/config/env.js'
import { deregisterActiveRun,getActiveRun,registerActiveRun } from '../../api/lib/agent/active-runs.js'
import { continueLoopRun,deleteAgentSessionData,listAgentSessionsData,stopLoopRun } from '../../api/lib/agent/run-service.js'
import { withConnectionOwner } from '../../api/lib/agent/connection-owner.js'
import { readTaskBudget } from '../../api/lib/agent/runtime-budget.js'
import * as runtimeExecutor from '../../api/lib/agent/runtime-executor.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { attachRunToDurableTask,initializeDurableTask } from '../../api/lib/agent/runtime-identity.js'
import { revokeRunLease,withRunLease } from '../../api/lib/agent/runtime-lease.js'
import { pauseDurableTask, pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { commitOperationEffect,markProviderDispatched,markProviderNotDispatched,prepareOperation,prepareProviderAttempt,recordProviderResult } from '../../api/lib/agent/runtime-operations.js'
import * as reducer from '../../api/lib/agent/runtime-reducer.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { initializeExecutionState,loadExecutionState,saveExecutionState } from '../../api/lib/agent/runtime-state.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'
import * as credits from '../../api/lib/credits.js'
import { prisma } from '../../api/lib/prisma.js'
import { available,claim,fixture } from '../support/agent-durable-runtime-fixture.js'
import { listContextRefs } from '../../api/lib/agent/context-refs.js'
import { enqueueRequest, listQueuedRequests } from '../../api/lib/agent/request-queue.js'
import { listLoopSessionMessages } from '../../api/lib/agent/session-messages.js'
import { changePersonalizationRule } from '../../api/lib/agent/personalization.js'

describe.runIf(available)('explicit durable resume admission', () => {
  it('hands off an undelivered amendment once and defers outstanding tools before spending or writing', () => fixture(async f => {
    const token = await claim(f)
    await initializeExecutionState(token, { configuration: {
      version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'original-model', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
    }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      messages: [{ role: 'user', content: '修改本章' }, { role: 'assistant', content: null, toolCalls: [
        { id: 'image', name: 'cover_generate', arguments: '{}' }, { id: 'write', name: 'chapter_write', arguments: '{}' },
      ] }], successfulToolSignatures: [] } })
    const pause = async (runId: string) => {
      await pauseDurableTask(f.userId, runId)
      const event = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId, type: 'run.paused' } })
      return { userId: f.userId, runId, pauseEventId: event.id }
    }
    const id = randomUUID(), prompt = '只给建议，不要生图，也不要写入'
    const first = await resumeDurableTask({ ...await pause(f.runId), refreshRejectedModel: true, authorInput: {
      clientRequestId: id, sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt, resumeRunId: f.runId } })
    await claim({ userId: f.userId, runId: first.run.id })
    const second = await resumeDurableTask(await pause(first.run.id))
    const lease = await claim({ userId: f.userId, runId: second.run.id })
    for (let step = 0; step < 3; step++) {
      expect((await runtimeExecutor.executeDurableStep(lease, new AbortController().signal)).kind).toBe('context')
    }
    const { frame } = await loadExecutionState(f.userId, second.run.id)
    expect(frame.state.messages.filter(m => m.role === 'tool').map(m => m.toolCallId)).toEqual(['image', 'write'])
    expect(frame.state.messages.at(-1)).toMatchObject({ role: 'user', historySourceId: 'live-' + id })
    expect(await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'in_run_consumed', payload: { targetRunId: first.run.id, deliveryRunId: second.run.id } })
    expect(await prisma.agentMessage.count({ where: { id: 'live-' + id, runId: first.run.id } })).toBe(1)
    expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId } })).toBe(0)
  }), 30000)

  it('returns to model dispatch instead of replaying an attempt that ran out of credits before dispatch', () => fixture(async f => {
    const lease = await claim(f)
    const initial = await initializeExecutionState(lease, { configuration: {
      version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
        routeRevision: 'a'.repeat(64), tokenPrice: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 } },
      tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
    }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
    const operation = await prepareOperation(lease, { key: 'exec:0', kind: 'provider', action: 'workspaceAgent', input: {} })
    const frame = await saveExecutionState(lease, { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash,
      snapshot: { ...initial.frame.state, turn: 1, nextOperationSequence: 1, phase: 'awaiting_operation', pendingOperationId: operation.id } })
    const attempt = await prepareProviderAttempt(lease, { operationId: operation.id, attemptKey: '1', provider: 'fixture', model: 'fixture', request: {} })
    await markProviderNotDispatched({ userId: f.userId, attemptId: attempt.id, requestHash: attempt.requestHash, code: 'CREDITS_EXHAUSTED' })
    await pauseDurableTaskForAttention(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }, 'needs_input')
    const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
    const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true })
    expect(resumed.taskRootId).toBe(f.rootId)
    expect((await loadExecutionState(f.userId, resumed.run.id)).frame.state).toMatchObject({ phase: 'idle', pendingOperationId: null, nextOperationSequence: 1 })
    expect(await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).toMatchObject({ status: 'cancelled', dispatchedAt: null })
  }))

  it.each([
    { status: 400, laterRequest: false },
    { status: 401, laterRequest: false },
    { status: 402, laterRequest: false },
    { status: 429, laterRequest: false },
    { status: 429, laterRequest: true },
    { status: 503, laterRequest: false },
    { status: 503, laterRequest: true },
    { status: 503, laterRequest: false, lateReceipt: true },
  ])('binds historical provider $status to the paused model request ($laterRequest / $lateReceipt)', async ({ status, laterRequest, lateReceipt }) => {
    await fixture(async f => {
      const lease = await claim(f)
      const initial = await initializeExecutionState(lease, { configuration: {
        version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'medium', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
      }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
      const operation = await prepareOperation(lease, { key: 'exec:0', kind: 'provider', action: 'workspaceAgent', input: {} })
      const frame = await saveExecutionState(lease, { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash,
        snapshot: { ...initial.frame.state, turn: 1, nextOperationSequence: 1, phase: 'awaiting_operation', pendingOperationId: operation.id } })
      const attempt = await prepareProviderAttempt(lease, { operationId: operation.id, attemptKey: '1', provider: 'fixture', model: 'fixture', request: {} })
      await markProviderDispatched(lease, attempt.id)
      const recordFailure = () => recordProviderResult({ userId: f.userId, attemptId: attempt.id, requestHash: attempt.requestHash,
        outcome: 'failed', result: { httpStatus: status, ...(status === 402 ? { code: 'AI_PROVIDER_QUOTA_EXCEEDED' } : {}) } })
      if (!lateReceipt) await recordFailure()
      const pending = laterRequest ? await prepareOperation(lease, { key: 'exec:1', kind: 'provider', action: 'workspaceAgent', input: {} }) : null
      const pausedFrame = pending ? await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
        snapshot: { ...frame.state, turn: 2, nextOperationSequence: 2, pendingOperationId: pending.id } }) : frame
      await pauseDurableTaskForAttention(lease, { expectedRevision: pausedFrame.revision, expectedHash: pausedFrame.snapshotHash }, 'needs_input')
      if (status === 402) {
        // Old releases could record an invalid provider usage response with no usage row at all.
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
        expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: attempt.id } })).toBeNull()
        await expect(resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true }))
          .rejects.toMatchObject({ code: 'AI_PROVIDER_QUOTA_USAGE_PENDING' })
        expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
        return
      }
      if (lateReceipt) await recordFailure()
      registerActiveRun(f.runId, { userId: f.userId, sessionId: f.sessionId, controller: new AbortController() })
      try {
        const { listLoopSessionMessages } = await import('../../api/lib/agent/session-messages.js')
        const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
        const expected = {
          400: { code: 'provider_request_rejected', message: expect.stringContaining('400') },
          401: { code: 'AI_PROVIDER_AUTH_ERROR', message: '供应商模型认证失败，请联系管理员或稍后重试。' },
          429: { code: 'AI_PROVIDER_RATE_LIMIT', message: '模型供应商过于繁忙，请稍后重试' },
          503: { code: 'provider_service_receipt_pending', message: '模型供应商服务出现故障或临时维护，请稍后重试' },
        }[status]
        expect(history).toMatchObject({ activeRunId: null, resumeRunId: f.runId,
          interruption: laterRequest || lateReceipt ? { code: 'needs_input' } : expected })
        if (lateReceipt) {
          const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
          await expect(resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true }))
            .rejects.toMatchObject({ code: 'AI_PROVIDER_SERVICE_UNAVAILABLE' })
          expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
        }
        if (laterRequest || lateReceipt) return
        await prisma.agentProviderAttempt.update({ where: { id: attempt.id }, data: { resultHash: 'a'.repeat(64) } })
        expect((await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })).interruption?.code).toBe('needs_input')
        const quota = runtimeJson({ outcome: 'failed', result: { httpStatus: 429, code: 'AI_PROVIDER_QUOTA_EXCEEDED' } })
        await prisma.agentProviderAttempt.update({ where: { id: attempt.id }, data: { result: quota.value, resultHash: quota.hash } })
        expect((await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })).interruption?.code).toBe('needs_input')
      } finally {
        deregisterActiveRun(f.runId)
      }
    })
  })

  it.each(['origin', 'retry', 'legacy'] as const)('clears the interruption when deleting %s history while preserving other authored work', async target => {
    await fixture(async f => {
      const { deleteLoopSessionMessage, listLoopSessionMessages } = await import('../../api/lib/agent/session-messages.js')
      const lease = await claim(f)
      const initial = await initializeExecutionState(lease, { configuration: {
        version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'medium', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
      }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
      await pauseDurableTaskForAttention(lease, { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash }, 'provider_auth_error')
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
      const { run: retry } = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
      const retryLease = await claim({ userId: f.userId, runId: retry.id })
      await pauseDurableTaskForAttention(retryLease, { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash }, 'provider_auth_error')
      expect(await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 10 })).toMatchObject({
        resumeRunId: retry.id, interruption: { code: 'AI_PROVIDER_AUTH_ERROR' },
      })

      const note = await prisma.agentMessage.create({ data: { runId: retry.id, sessionId: f.sessionId, role: 'user',
        parts: [{ type: 'text', text: '追加要求' }] } })
      const survivingRunId = target === 'retry' ? f.runId : retry.id
      const plan = await prisma.agentArtifact.create({ data: { runId: survivingRunId, artifactType: 'chapterPlan',
        title: '已经保存的细纲', content: '细纲内容', metadata: { savedAsPlan: true } } })
      if (target === 'legacy') await prisma.agentRun.delete({ where: { id: f.runId } })
      else {
        const removed = await deleteLoopSessionMessage(f.userId, f.sessionId, target === 'retry' ? note.id : f.sourceMessageId)
        expect(new Set(removed.dismissedRunIds)).toEqual(new Set([f.runId, retry.id]))
      }
      const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 10 })
      expect(history.resumeRunId).toBeNull()
      expect(history.interruption).toBeUndefined()
      expect(history.messages.some(message => message.id === f.sourceMessageId)).toBe(target === 'retry')
      expect(history.messages.some(message => message.id === note.id)).toBe(target !== 'retry')
      expect(await prisma.agentArtifact.findUnique({ where: { id: plan.id } })).toMatchObject({ runId: survivingRunId, content: '细纲内容' })
      const survivingPause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: survivingRunId, type: 'run.paused' } })
      await expect(resumeDurableTask({ userId: f.userId, runId: survivingRunId, pauseEventId: survivingPause.id, refreshRejectedModel: true }))
        .rejects.toMatchObject({ code: 'RUN_HISTORY_DELETED' })
      expect(await prisma.agentRun.count({ where: { sessionId: f.sessionId } })).toBe(1)
      expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: f.rootId } } })).toBe(0)
    })
  })

  it('returns committed conversation when one event projection cannot be verified', async () => {
    await fixture(async f => {
      const lease = await claim(f)
      await initializeExecutionState(lease, { configuration: {
        version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
      }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
      const source = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'execution.state.saved' } })
      await prisma.agentExecutionOutbox.update({ where: { id: source.id }, data: { payload: {} } })
      const { listLoopSessionMessages } = await import('../../api/lib/agent/session-messages.js')
      const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 10 })
      expect(history.messages).toContainEqual(expect.objectContaining({ id: f.sourceMessageId, parts: [{ type: 'text', text: '修改本章' }] }))
      expect(await prisma.agentEventProjection.count({ where: { sourceId: source.id } })).toBe(0)
      await expect(listLoopSessionMessages('another-user', f.sessionId, { runLimit: 10 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })
  })

  it('lists saved runs with default labels and reads committed messages while the execution root is locked', async () => {
    await fixture(async f => {
      const { listLoopSessionMessages } = await import('../../api/lib/agent/session-messages.js')
      await prisma.agentSession.update({ where: { id: f.sessionId }, data: { title: '旧作品 写作会话', lastRunAt: null } })
      const empty = await prisma.agentSession.create({ data: { userId: f.userId, novelId: f.novelId, title: '新任务' } })
      const listed = await listAgentSessionsData(f.userId, f.novelId)
      expect(listed.items).toMatchObject([{ id: f.sessionId, hasAgentHistory: true }])
      expect((await listAgentSessionsData(f.userId, f.novelId, { ids: [empty.id], includeEmpty: true })).items)
        .toMatchObject([{ id: empty.id, hasAgentHistory: false }])
      expect(await listAgentSessionsData('another-user', f.novelId, { ids: [empty.id], includeEmpty: true })).toEqual({ items: [] })
      expect(await listAgentSessionsData(f.userId, 'another-work', { ids: [empty.id], includeEmpty: true })).toEqual({ items: [] })
      await prisma.agentSession.update({ where: { id: empty.id }, data: { status: 'archived' } })
      expect(await listAgentSessionsData(f.userId, f.novelId, { ids: [empty.id], includeEmpty: true })).toEqual({ items: [] })

      const lease = await claim(f)
      await initializeExecutionState(lease, { configuration: {
        version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
      }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
      const pending = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'execution.state.saved' } })
      let entered!: () => void
      let release!: () => void
      const locked = new Promise<void>(resolve => { entered = resolve })
      const finish = new Promise<void>(resolve => { release = resolve })
      const lock = prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM agent_task_roots WHERE id = ${f.rootId} FOR UPDATE`
        entered()
        await finish
      }, { timeout: 15_000 })
      try {
        await Promise.race([locked, lock])
        const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 10 })
        expect(history.messages).toContainEqual(expect.objectContaining({
          id: f.sourceMessageId, parts: [{ type: 'text', text: '修改本章' }],
        }))
        expect(history.activeRunId).toBe(f.runId)
        expect(history.historySyncPending).toBe(true)
        expect(await prisma.agentEventProjection.count({ where: { sourceId: pending.id } })).toBe(0)
      } finally {
        release()
        await lock
      }
      const recovered = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 10 })
      expect(recovered.historySyncPending).toBeUndefined()
      expect(recovered.messages.some(message => message.id === f.sourceMessageId)).toBe(true)
      expect(await prisma.agentEventProjection.count({ where: { sourceId: pending.id } })).toBe(1)
    })
  })

  it('checks session ownership before cancellation and revokes an owned task before deletion', async () => {
    await fixture(async f => {
      const lease = await claim(f)
      const controller = new AbortController()
      registerActiveRun(f.runId, { userId: f.userId, sessionId: f.sessionId, controller })
      try {
        await expect(deleteAgentSessionData('another-user', f.sessionId)).rejects.toMatchObject({ status: 403, code: 'AGENT_SESSION_FORBIDDEN' })
        expect(controller.signal.aborted).toBe(false)
        await withRunLease(lease, async () => {})
        await expect(deleteAgentSessionData(f.userId, f.sessionId)).resolves.toMatchObject({ deleted: true })
        expect(controller.signal.aborted).toBe(true)
        expect(await prisma.agentSession.findUnique({ where: { id: f.sessionId } })).toBeNull()
        await expect(withRunLease(lease, async () => {})).rejects.toThrow()
      } finally { deregisterActiveRun(f.runId) }
    })
  })

  it.each(['legacy', 'cloud'] as const)('dispatches the saved %s root from continue without another executor', async (placement) => {
    await fixture(async f => {
      if (placement === 'cloud') await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: {
        executionLocation: 'cloud', placementProtocolVersion: 1,
      } })
      const token = await claim(f)
      const original = await initializeExecutionState(token, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'original-model', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) }, tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
      expect(await stopLoopRun(f.userId, f.runId)).toEqual({ stopped: true })
      const creditGate = vi.spyOn(credits, 'assertCreditAccess').mockRejectedValue(new Error('fixture exhausted balance'))
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      const execute = vi.spyOn(runtimeExecutor, 'runReviewedDurableExecution').mockImplementation(async lease => {
        expect(lease.taskRootId).toBe(f.rootId)
        expect((await loadExecutionState(f.userId, lease.runId)).frame).toEqual(original.frame)
        await wait
        return { kind: 'needs_attention', reason: 'fixture exit', frame: original.frame }
      })
      let resumedId: string | undefined
      try {
        const first = await withConnectionOwner(f.userId, () => continueLoopRun(f.userId, f.runId))
        resumedId = first.runId
        expect(first.runId).not.toBe(f.runId)
        if (placement === 'cloud') {
          expect(first.observerIndependent).toBe(true)
          expect(first.connectionStopToken).toBeUndefined()
        } else {
          expect(first.observerIndependent).toBeUndefined()
          expect(first.connectionStopToken).toEqual(expect.any(String))
        }
        expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: first.runId } })).toMatchObject({ taskRootId: f.rootId })
        expect(getActiveRun(first.runId)).toBeDefined()
        await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
        const replay = await continueLoopRun(f.userId, f.runId)
        expect(replay.runId).toBe(first.runId)
        expect(replay.observerIndependent).toBe(first.observerIndependent)
        expect(execute).toHaveBeenCalledOnce()
        expect(creditGate).not.toHaveBeenCalled()
        expect(await prisma.agentRun.count({ where: { taskRootId: f.rootId } })).toBe(2)
        expect(await prisma.agentMessage.count({ where: { runId: first.runId, role: 'user' } })).toBe(0)
        expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: f.rootId } } })).toBe(0)
      } finally {
        release()
        if (resumedId) await vi.waitFor(() => expect(getActiveRun(resumedId!)).toBeUndefined(), { timeout: 5000 })
      }
    })
  }, 30_000)

  it('serializes two paused roots against the same account concurrency limit', async () => {
    await fixture(async f => {
      const previousLimit = env.agentUserMaxConcurrent
      try {
        env.agentUserMaxConcurrent = 1
        const session = await prisma.agentSession.create({ data: { userId: f.userId, novelId: f.novelId, title: '第二个任务根' } })
        const runId = randomUUID(), sourceMessageId = randomUUID()
        const spec = buildTaskSpec({ runId, novelId: f.novelId, chapterId: f.chapterId, prompt: '只检查本章' })
        await prisma.agentRun.create({ data: { id: runId, userId: f.userId, novelId: f.novelId, sessionId: session.id, chapterId: f.chapterId,
          mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', taskSpec: JSON.parse(JSON.stringify(spec)) } })
        await prisma.agentMessage.create({ data: { id: sourceMessageId, runId, sessionId: session.id, role: 'user', parts: [{ type: 'text', text: '只检查本章' }] } })
        await initializeDurableTask({ userId: f.userId, runId, sourceMessageId })
        const requests: Array<{ userId: string; runId: string; pauseEventId: string }> = []
        for (const target of [f.runId, runId]) {
          const token = await claim({ userId: f.userId, runId: target })
          await initializeExecutionState(token, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
            model: { tier: 'speed', provider: 'fixture', modelName: 'original-model', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) }, tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
          snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
            messages: [{ role: 'user', content: target === f.runId ? '修改本章' : '只检查本章' }], successfulToolSignatures: [] } })
          await pauseDurableTask(f.userId, target)
          const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: target, type: 'run.paused' } })
          requests.push({ userId: f.userId, runId: target, pauseEventId: pause.id })
        }
        const results = await Promise.allSettled(requests.map(request => resumeDurableTask(request)))
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
        const rejected = results.find(result => result.status === 'rejected')
        expect(rejected?.status === 'rejected' ? rejected.reason : null).toMatchObject({ code: 'RUN_LIMIT' })
        expect(await prisma.agentRun.count({ where: { userId: f.userId, status: 'queued' } })).toBe(1)
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRoot: { userId: f.userId }, type: 'run.resume.queued' } })).toBe(1)
      } finally { env.agentUserMaxConcurrent = previousLimit }
    })
  }, 30_000)

  it.each(['replay', 'restop', 'stale', 'scope', 'missing-state', 'corrupt-state', 'incomplete-fence', 'limit', 'corrupt-resume', 'pending'] as const)('%s', async scenario => {
    await fixture(async f => {
      const token = await claim(f)
      const configuration = { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'original-model', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) }, tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] }
      const snapshot = { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] }
      let original = scenario === 'missing-state' ? null : await initializeExecutionState(token, { configuration, snapshot })
      if (scenario === 'pending' && original) {
        const operation = await prepareOperation(token, { key: 'exec:0', kind: 'provider', action: 'chat', input: {} })
        await saveExecutionState(token, { expectedRevision: 0, expectedHash: original.frame.snapshotHash,
          snapshot: { ...snapshot, phase: 'awaiting_operation', pendingOperationId: operation.id, turn: 1, nextOperationSequence: 1 } })
        const attempt = await prepareProviderAttempt(token, { operationId: operation.id, attemptKey: '1', provider: 'fixture', model: 'fixture', request: {} })
        await markProviderDispatched(token, attempt.id)
        original = await loadExecutionState(f.userId, f.runId)
      }
      const originalBudget = await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: f.rootId } })
      const originalRoot = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })
      const startRequest = { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId, mode: 'build', prompt: '修改本章',
        selection: { text: '原选区', start: 0, end: 3 }, pinnedSkillIds: ['original-skill'], qualityMode: 'premium' }
      await prisma.agentRun.update({ where: { id: f.runId }, data: { startRequest } })
      await pauseDurableTask(f.userId, f.runId)
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
      const request = { userId: f.userId, runId: f.runId, pauseEventId: pause.id }
      const previousLimit = env.agentUserMaxConcurrent
      if (scenario === 'replay') {
        await prisma.agentMessage.create({ data: { id: randomUUID(), runId: f.runId, sessionId: f.sessionId, role: 'assistant',
          parts: [{ type: 'tool-call', callId: 'interrupted-history', toolName: 'chapter_read', title: '读取章节', args: {}, status: 'running' }] } })
        const { listLoopSessionMessages } = await import('../../api/lib/agent/session-messages.js')
        const stopped = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 20 })
        expect(stopped).toMatchObject({ activeRunId: null, resumeRunId: f.runId })
        expect(stopped.messages.flatMap(message => message.parts)).toContainEqual(expect.objectContaining({ callId: 'interrupted-history', status: 'failed', summary: '已停止' }))
      }
      try {
        if (scenario === 'stale' || scenario === 'limit') {
          const sessionId = scenario === 'limit' ? (await prisma.agentSession.create({ data: { userId: f.userId, novelId: f.novelId, title: '并发任务' } })).id : f.sessionId
          await prisma.agentRun.create({ data: { userId: f.userId, novelId: f.novelId, sessionId, mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'queued' } })
          if (scenario === 'limit') env.agentUserMaxConcurrent = 1
        }
        if (scenario === 'corrupt-state') await prisma.agentExecutionState.update({ where: { taskRootId: f.rootId }, data: { configurationHash: 'b'.repeat(64) } })
        if (scenario === 'incomplete-fence') await prisma.agentRunLease.update({ where: { runId: f.runId }, data: { enabled: true } })
        const errors: Record<string, string> = { stale: 'STALE_RESUME_TARGET', scope: 'RUNTIME_SCOPE_MISMATCH', 'missing-state': 'RUNTIME_STATE_REQUIRED',
          'corrupt-state': 'RUNTIME_RECEIPT_INVALID', 'incomplete-fence': 'RUNTIME_STATE_CONFLICT', limit: 'RUN_LIMIT' }
        if (errors[scenario]) {
          await expect(resumeDurableTask(scenario === 'scope' ? { ...request, userId: 'other-user' } : request)).rejects.toMatchObject({ code: errors[scenario] })
          expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).status).toBe('paused')
          expect(await prisma.agentRun.count({ where: { taskRootId: f.rootId } })).toBe(1)
          return
        }
        const [a, b] = await Promise.all([resumeDurableTask(request), resumeDurableTask(request)])
        expect(a.run.id).toBe(b.run.id)
        expect(a.replay === b.replay).toBe(false)
        expect(a.run.id).not.toBe(f.runId)
        expect(a.run.status).toBe('queued')
        if (scenario === 'replay') {
          const { listLoopSessionMessages } = await import('../../api/lib/agent/session-messages.js')
          const waiting = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 1 })
          const latest = await prisma.agentRunEvent.findFirst({ where: { runId: a.run.id }, orderBy: { seq: 'desc' }, select: { seq: true } })
          expect(waiting).toMatchObject({ activeRunId: a.run.id, activeRunLastSeq: latest?.seq ?? 0, resumeRunId: null })
          expect(waiting.messages.some(message => message.id === f.sourceMessageId)).toBe(true)
          const { deleteLoopSessionMessage, rollbackLoopSessionFromMessage } = await import('../../api/lib/agent/session-messages.js')
          await expect(deleteLoopSessionMessage(f.userId, f.sessionId, f.sourceMessageId)).rejects.toMatchObject({ code: 'RUN_IN_PROGRESS' })
          await expect(rollbackLoopSessionFromMessage(f.userId, f.sessionId, f.sourceMessageId)).rejects.toMatchObject({ code: 'RUN_IN_PROGRESS' })
          expect(waiting.messages.flatMap(message => message.parts)).toContainEqual(expect.objectContaining({ callId: 'interrupted-history', status: 'running' }))
        }
        expect(a.run.startRequest).toEqual(startRequest)
        expect(await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: a.run.id } })).toMatchObject({ enabled: true, ownerId: null, expiresAt: null })
        expect(await prisma.agentRun.count({ where: { taskRootId: f.rootId } })).toBe(2)
        expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: f.rootId } })).toEqual(originalBudget)
        const restored = await loadExecutionState(f.userId, a.run.id)
        expect(restored.frame).toEqual(original!.frame)
        expect(restored.originalRequest).toEqual(original!.originalRequest)
        expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).createdAt).toEqual(originalRoot.createdAt)
        await expect(withRunLease(token, async () => 'stale write')).rejects.toMatchObject({ code: 'RUNTIME_NOT_ACTIVE' })
        const resumed = await claim({ userId: f.userId, runId: a.run.id }, 'explicitly-resumed')
        if (scenario === 'pending') expect((await readTaskBudget(resumed)).unresolvedAttempts).toBe(1n)
        if (scenario === 'corrupt-resume') {
          const event = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { eventKey: `resume:${pause.id}` } })
          await prisma.agentExecutionOutbox.update({ where: { id: event.id }, data: { payload: { ...(event.payload as Record<string, Prisma.InputJsonValue>), snapshotHash: 'f'.repeat(64) } } })
          await expect(resumeDurableTask(request)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
        } else if (scenario === 'restop') {
          await pauseDurableTask(f.userId, a.run.id)
          await expect(resumeDurableTask(request)).rejects.toMatchObject({ code: 'STALE_RESUME_TARGET' })
          const secondPause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' }, orderBy: { sequence: 'desc' } })
          const next = await resumeDurableTask({ userId: f.userId, runId: a.run.id, pauseEventId: secondPause.id })
          expect(next.run.id).not.toBe(a.run.id)
          expect((await loadExecutionState(f.userId, next.run.id)).frame.snapshotHash).toBe(original!.frame.snapshotHash)
        } else expect((await resumeDurableTask(request)).run.id).toBe(a.run.id)
      } finally { env.agentUserMaxConcurrent = previousLimit }
    })
  }, 30_000)
})

describe.runIf(available)('receipt context reduction', () => {
  const { reduceExecutionReceipt } = reducer
  it.each(['replay', 'unknown', 'corrupt', 'missing-event', 'wrong-cursor', 'tool', 'new-run', 'wrong-call', 'wrong-args', 'incomplete', 'autosave', 'revoke'] as const)('%s', async scenario => {
    await fixture(async f => {
      let token = await claim(f)
      const live = scenario === 'autosave' || scenario === 'revoke'
      const tools = live ? [chapterWriteTool] : []
      const configuration = { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'original-model', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) }, tools: tools.map(tool => ({
          type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] }
      const snapshot = { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] }
      const args = { chapterId: f.chapterId, content: '新正文' }
      const toolCase = live || ['tool', 'new-run', 'wrong-call', 'wrong-args', 'incomplete'].includes(scenario)
      const result = { content: '现在写入', reasoning: '已核对原任务', finishReason: toolCase ? 'tool_calls' : 'stop',
        toolCalls: toolCase ? [{ id: 'call-1', name: 'chapter_write', arguments: JSON.stringify(args), ...(scenario === 'incomplete' ? { incomplete: true } : {}) }] : [],
        usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10, promptCacheHitTokens: 0, promptCacheMissTokens: 10 } }
      const initial = (await initializeExecutionState(token, { configuration, snapshot })).frame
      // The live-input step verifies both the original model tool view and
      // the normalized write receipt. Leave low-level corruption cases intact.
      const prepare = async () => {
        if (live) return prepareFixtureModelReceipt(token, { role: 'assistant', content: result.content,
          reasoning: result.reasoning, toolCalls: result.toolCalls })
        const op = await prepareOperation(token, { key: 'exec:0', kind: 'provider', action: 'chat', input: {} })
        const pending = await saveExecutionState(token, { expectedRevision: initial.revision, expectedHash: initial.snapshotHash,
          snapshot: { ...initial.state, phase: 'awaiting_operation', pendingOperationId: op.id, turn: 1, nextOperationSequence: 1 } })
        const attempt = await prepareProviderAttempt(token, { operationId: op.id, attemptKey: '1', provider: 'fixture', model: 'fixture', request: {} })
        await markProviderDispatched(token, attempt.id)
        await recordProviderResult({ userId: f.userId, attemptId: attempt.id, requestHash: attempt.requestHash,
          outcome: scenario === 'unknown' ? 'unknown' : 'succeeded', result })
        if (scenario === 'corrupt') await prisma.agentProviderAttempt.update({ where: { id: attempt.id }, data: { result: { content: '篡改' } } })
        return { operation: op, pending }
      }
      const { operation: op, pending } = await prepare()
      const cursor = { expectedRevision: pending.revision, expectedHash: pending.snapshotHash, operationId: op.id }
      if (scenario === 'missing-event') await prisma.agentExecutionOutbox.deleteMany({ where: { operationId: op.id, type: 'provider.result.recorded' } })
      if (['unknown', 'corrupt', 'missing-event', 'wrong-cursor'].includes(scenario)) {
        await expect(reduceExecutionReceipt(token, scenario === 'wrong-cursor' ? { ...cursor, operationId: randomUUID() } : cursor)).rejects.toMatchObject({ code:
          scenario === 'unknown' ? 'RUNTIME_RECONCILIATION_REQUIRED' : scenario === 'wrong-cursor' ? 'RUNTIME_STATE_CONFLICT' : 'RUNTIME_RECEIPT_INVALID' })
        expect((await loadExecutionState(f.userId, f.runId)).head.revision).toBe(1)
        return
      }
      const [a, b] = await Promise.all([reduceExecutionReceipt(token, cursor), reduceExecutionReceipt(token, cursor)])
      expect(a.snapshotHash).toBe(b.snapshotHash)
      expect(a.state.messages).toHaveLength(2)
      expect(a.state.messages[0]).toEqual(snapshot.messages[0])
      expect(a.state.messages[1]).toMatchObject({ role: 'assistant', content: result.content, reasoning: result.reasoning })
      expect(a.state.phase).toBe('idle') // stop is not task-completion proof
      if (!toolCase) return
      const executeWrite = async () => {
        vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
        const ctx: ToolContext = { ...f, callId: 'call-1', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium', emit: () => {}, signal: new AbortController().signal,
          toolAuthority: new Map([['chapter_write', { permission: 'allow', alwaysConfirm: false, dangerous: false }]]), protectedChapterIds: new Set(),
          durableContent: { lease: token, operationKey: 'exec:1', chapterId: f.chapterId, expectedRevision: 1,
            ...(live && { cursor: { expectedRevision: a.revision, expectedHash: a.snapshotHash } }) } }
        return chapterWriteTool.execute(ctx, args)
      }
      if (live) {
        // The cursor writer normally commits AND reduces before returning.
        // Interrupt only the first reduction, leaving the real effect durable.
        const interruption = new Error('fixture interruption before chapter receipt reduction')
        const reduction = vi.spyOn(reducer, 'reduceExecutionReceipt').mockRejectedValueOnce(interruption)
        try {
          await expect(executeWrite()).rejects.toBe(interruption)
          expect(reduction).toHaveBeenCalledOnce()
        } finally { reduction.mockRestore() }
        const pendingWrite = await loadExecutionState(f.userId, f.runId)
        expect(pendingWrite.frame.state.phase).toBe('awaiting_operation')
        const operation = await prisma.agentOperation.findUniqueOrThrow({ where: { id: pendingWrite.frame.state.pendingOperationId! },
          include: { effectReceipt: true } })
        expect(operation).toMatchObject({ taskRootId: f.rootId, action: 'chapter_write', status: 'succeeded',
          effectReceipt: { operationId: operation.id, result: { toolResult: { display: { chapterId: f.chapterId, after: args.content, revision: 2 } } } } })
        const effectCount = () => prisma.agentExecutionOutbox.count({ where: { operationId: operation.id, type: 'effect.committed' } })
        const ledger = () => prisma.creditLedgerEntry.findMany({ where: { userId: f.userId }, orderBy: { id: 'asc' } })
        const originalCharges = await ledger()
        expect(originalCharges).toMatchObject([{ referenceId: op.id, deltaMilli: 0, dailyDeltaMilli: 0, packDeltaMilli: 0, bonusDeltaMilli: 0 }])
        expect(await effectCount()).toBe(1)
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ revision: 2, content: args.content })
        expect(operation.inputSnapshot).toMatchObject({ input: { callId: 'call-1', normalization: {
          sourceRevision: a.revision, sourceSnapshotHash: a.snapshotHash, rawArguments: JSON.stringify(args),
        } } })
        const { userId, sessionId, novelId, chapterId, runId } = f
        // The live reference picker requires a verified Studio account.
        await prisma.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } })
        const ref = (await listContextRefs(userId, { novelId, kind: 'chapter', page: 1, q: '' })).items.find(item => item.id === chapterId)!
        const bad = randomUUID(), good = randomUUID()
        const input = { novelId, sessionId, mode: 'build' as const, prompt: '只核对此引用', clientRequestId: bad,
          contextRefs: [{ kind: 'chapter' as const, id: chapterId, novelId, version: ref.version, offset: 0 }] }
        const replay = () => enqueueRequest(userId, bad, input, 'http', runId)
        const accepted = await replay()
        if (scenario === 'autosave') {
          await prisma.chapter.update({ where: { id: chapterId }, data: { revision: { increment: 1 }, content: '不能自动替换的新版' } })
        } else await changePersonalizationRule(userId, 'chapter_read', 'deny', 0)
        await enqueueRequest(userId, good, { novelId, sessionId, mode: 'build', prompt: '先说说进度', clientRequestId: good }, 'http', runId)
        await pauseDurableTask(userId, runId)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId, runId, pauseEventId: pause.id })
        const lease = await claim({ userId, runId: resumed.run.id })
        const step = () => runtimeExecutor.executeDurableStep(lease, new AbortController().signal)
        expect((await loadExecutionState(userId, resumed.run.id)).frame.state)
          .toMatchObject({ phase: 'awaiting_operation', pendingOperationId: operation.id })
        expect((await step()).kind).toBe('recovered')
        const recovered = (await loadExecutionState(userId, resumed.run.id)).frame.state
        expect(recovered).toMatchObject({ phase: 'idle', pendingOperationId: null })
        expect(recovered.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'call-1' })
        expect(await prisma.agentQueuedRequest.count({ where: { userId, sessionId, status: 'in_run' } })).toBe(2)
        expect((await step()).kind).toBe('context')
        const { frame: delivered } = await loadExecutionState(userId, resumed.run.id)
        expect(delivered.state.messages.filter(m => m.role === 'tool' && m.toolCallId === 'call-1')).toHaveLength(1)
        expect(delivered.state.messages.at(-1)).toMatchObject({ role: 'user', historySourceId: 'live-' + good })
        expect(JSON.stringify(delivered.state.messages)).not.toMatch(/只核对此引用|不能自动替换的新版/u)
        expect(await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id: bad } })).toMatchObject({
          status: 'in_run_cancelled', error: scenario === 'autosave' ? 'CONTEXT_REF_CHANGED' : 'CONTEXT_REF_PRIVATE',
          payload: { targetRunId: runId, deliveryRunId: resumed.run.id },
        })
        expect(await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id: good } })).toMatchObject({ status: 'in_run_consumed' })
        expect(await replay()).toEqual(accepted)
        expect(await listQueuedRequests(userId, sessionId)).toMatchObject({ liveInputMessageId: 'live-' + good, liveInputRevision: 1 })
        const history = await listLoopSessionMessages(userId, sessionId, { runLimit: 10 })
        expect(history.messages.find(m => m.id === 'live-' + bad)?.contextLabels?.[0].name).toContain('补充未送达')
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId } })).toBe(2)
        expect(await prisma.agentProviderAttempt.count({ where: { operationId: op.id } })).toBe(1)
        expect(await effectCount()).toBe(1)
        expect(await prisma.agentEffectReceipt.findUniqueOrThrow({ where: { operationId: operation.id } })).toEqual(operation.effectReceipt)
        expect(await ledger()).toEqual(originalCharges)
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toMatchObject(scenario === 'autosave'
          ? { revision: 3, content: '不能自动替换的新版' } : { revision: 2, content: args.content })
        return
      }
      const write = await prepareOperation(token, { key: 'exec:1', kind: 'tool', action: 'chapter_write', input: {
        callId: scenario === 'wrong-call' ? 'old-call' : 'call-1', novelId: f.novelId, chapterId: f.chapterId, expectedRevision: 1,
        args: scenario === 'wrong-args' ? { ...args, content: '不同正文' } : args } })
      const frame = await saveExecutionState(token, { expectedRevision: a.revision, expectedHash: a.snapshotHash,
        snapshot: { ...a.state, phase: 'awaiting_operation', pendingOperationId: write.id, nextOperationSequence: 2 } })
      let output = '正文已落库'
      if (scenario === 'tool' || scenario === 'new-run') output = (await executeWrite()).output
      else await commitOperationEffect(token, write.id, write.inputHash, async () => ({ toolResult: { output } }))
      if (scenario === 'new-run') {
        const resumedRun = await prisma.agentRun.create({ data: { id: randomUUID(), userId: f.userId, novelId: f.novelId, sessionId: f.sessionId,
          status: 'queued', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', taskSpec: JSON.parse(JSON.stringify(f.spec)) } })
        await attachRunToDurableTask({ userId: f.userId, runId: resumedRun.id, taskRootId: f.rootId })
        await revokeRunLease(f.userId, f.runId)
        token = await claim({ userId: f.userId, runId: resumedRun.id }, 'resumed-owner')
      }
      const toolCursor = { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, operationId: write.id }
      if (scenario !== 'tool' && scenario !== 'new-run') {
        await expect(reduceExecutionReceipt(token, toolCursor)).rejects.toMatchObject({ code: 'RUNTIME_STATE_CONFLICT' })
        expect((await loadExecutionState(f.userId, f.runId)).head.revision).toBe(3)
        return
      }
      const reduced = await reduceExecutionReceipt(token, toolCursor)
      expect(reduced.state.messages).toHaveLength(3)
      expect(reduced.state.messages[2]).toEqual({ role: 'tool', toolCallId: 'call-1', content: `<tool_output tool="chapter_write">\n${output}\n</tool_output>` })
      expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).revision).toBe(2)
      expect((await reduceExecutionReceipt(token, toolCursor)).snapshotHash).toBe(reduced.snapshotHash)
      expect((await reduceExecutionReceipt(token, cursor)).revision).toBe(2)
      expect((await loadExecutionState(f.userId, f.runId)).head.revision).toBe(4)
      expect(await prisma.agentProviderAttempt.count({ where: { operationId: op.id } })).toBe(1)
    })
  }, 30_000) // Multiple real PG transactions, including cross-run recovery and CAS retries.
})

