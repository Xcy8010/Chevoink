import { recordWritePart } from '../../api/lib/agent/write-batch-progress.js'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { describe,expect,it,vi } from 'vitest'
import { stopLoopRun,streamLoopRun } from '../../api/lib/agent/run-service.js'
import { pollToolApproval,requestToolApproval,resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { loadDurableEvents,publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { pauseDurableTask, pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { modelRouteRevision, prepareModelCursorOperation } from '../../api/lib/agent/runtime-model-cursor.js'
import { currentNativeToolViews } from '../../api/lib/agent/runtime-tool-view.js'
import { reduceExecutionReceipt } from '../../api/lib/agent/runtime-reducer.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { initializeExecutionState,loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import { chapterAppendTool,chapterEditRangeTool,chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'
import { chatWithTools } from '../../api/lib/ai-service.js'
import { getCreditWindow } from '../../api/lib/credits.js'
import { prisma } from '../../api/lib/prisma.js'
import * as providerOperations from '../../api/lib/agent/runtime-operations.js'
import { available,claim,fixture } from '../support/agent-durable-runtime-fixture.js'
import { callDurableContextSummary } from '../../api/lib/agent/runtime-semantic-call.js'
import { summaryOperationKey, SEMANTIC_ACTION } from '../../api/lib/agent/runtime-semantic-cursor.js'
import { advanceDurableContext } from '../../api/lib/agent/runtime-checkpoint-step.js'
import { AGENT_TOOL_EXECUTION_POLICY } from '../../api/lib/agent/tool-execution-guidance.js'
import { assertProviderBudget, readTaskBudget } from '../../api/lib/agent/runtime-budget.js'
import { acquireDeviceRunLease, withRunLease } from '../../api/lib/agent/runtime-lease.js'

describe.runIf(available)('model tool model durable execution chain', () => {
  it('finds an ambiguous stream beyond the backoff sample only in the same history', async () => fixture(async f => {
    const { readStreamRetryHistory } = await import('../../api/lib/agent/runtime-stream-recovery.js')
    const scope = { taskRootId: f.rootId, runId: f.runId }
    for (let i = 0; i < 7; i++) {
      const id = randomUUID()
      await prisma.agentExecutionOutbox.create({ data: { ...scope, id, eventKey: 'test:' + id,
        type: i < 6 ? 'model.transient.retried' : 'model.stream_retry',
        payload: { started: 100 + i, historyHash: 'a'.repeat(64), ...(i === 6 ? { independent: true } : {}) } } })
    }
    await prisma.$transaction(async tx => {
      const result = await readStreamRetryHistory(tx, scope, 'a'.repeat(64))
      expect(result.prior).toHaveLength(5)
      expect(result.separatedUnknown).toBe(true)
      expect((await readStreamRetryHistory(tx, scope, 'b'.repeat(64))).separatedUnknown).toBe(false)
    })
  }))

  it.each(['dispatched', 'unknown', 'prepared-restart', 'auto-zero', 'cost-corrected', 'paid-stream', 'free-stream', 'device-aborted', 'paid-aborted', 'device-auto-aborted', 'paid-auto-stream', 'paid-dispatched'] as const)('continues a cloud %s turn once without replaying it', async status => {
    await fixture(async f => {
      const tier = (status === 'paid-stream' || status === 'paid-aborted' || status === 'paid-auto-stream' || status === 'paid-dispatched') ? 'speed' : status === 'free-stream' ? 'lite' : 'custom'
      if (tier !== 'custom') {
        const window = getCreditWindow()
        await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 1000000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      }
      const model = await prisma.aiModelConfig.create({ data: { key: randomUUID(), ownerUserId: f.userId, tier: 'custom',
        provider: 'fixture', modelName: 'fixture', baseUrl: 'https://provider.invalid/v1', displayName: '模拟模型', enabled: true } })
      await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: { executionLocation: status.startsWith('device-') ? 'device' : 'cloud', placementProtocolVersion: 1 } })
      await prisma.agentRun.update({ where: { id: f.runId }, data: { modelTier: tier, customModelId: tier === 'custom' ? model.id : null,
        startRequest: { prompt: '合并短章' }, status: 'running', startedAt: new Date() } })
      const getLease = async (runId: string) => {
        if (!status.startsWith('device-')) return claim({ userId: f.userId, runId })
        const user = await prisma.user.findUniqueOrThrow({ where: { id: f.userId }, select: { tokenVersion: true } })
        const deviceId = randomUUID()
        await prisma.accountDeviceSession.create({ data: { id: deviceId, userId: f.userId, tokenVersion: user.tokenVersion,
          deviceName: 'recovery fixture', expiresAt: new Date(Date.now() + 300_000) } })
        return acquireDeviceRunLease({ userId: f.userId, deviceId, tokenVersion: user.tokenVersion }, { runId, claimId: randomUUID() })
      }
      let lease = await getLease(f.runId)
      const price = { version: 'credits-v1-exact', modelTier: tier, multiplierBps: tier === 'speed' ? 12500 : 0 } as const
      const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' as const }
      const initial = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
        creativeFreedom: 'balanced', qualityMode: 'premium', model: { tier, provider: route.provider, modelName: route.model,
          tokenPrice: price, customModelId: tier === 'custom' ? model.id : null, ...(tier === 'custom' ? { customModelRevision: model.revision } : {}), reasoningEffort: 'high', routeRevision: modelRouteRevision(route) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] }, snapshot: {
        version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '合并短章' }], successfulToolSignatures: [] } })
      const dispatch = async (token: typeof lease, frame: typeof initial.frame) => {
        const request = { messages: frame.state.messages }
        const { operation, pending } = await prepareModelCursorOperation(token, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash },
          { key: 'exec:' + frame.state.nextOperationSequence, action: 'workspaceAgent', request, price })
        const attempt = await providerOperations.prepareProviderAttempt(token, { operationId: operation.id, attemptKey: '1',
          provider: 'fixture', model: 'fixture', request })
        expect((await providerOperations.markProviderDispatched(token, attempt.id)).dispatchGranted).toBe(true)
        return { pending, attempt, operation }
      }
      if (status === 'prepared-restart') {
        const request = { messages: initial.frame.state.messages }
        const { operation, pending } = await prepareModelCursorOperation(lease,
          { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash },
          { key: 'exec:0', action: 'workspaceAgent', request, price })
        await providerOperations.prepareProviderAttempt(lease, { operationId: operation.id, attemptKey: '1',
          provider: 'fixture', model: 'fixture', request })
        await pauseDurableTaskForAttention(lease, { expectedRevision: pending.revision, expectedHash: pending.snapshotHash }, 'needs_input')
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true })
        lease = await getLease(resumed.run.id)
      }
      const { pending, attempt, operation } = await dispatch(lease, initial.frame)
      if (status === 'prepared-restart') {
        expect(operation.originRunId).toBe(f.runId)
        expect(attempt.runId).toBe(lease.runId)
        expect(attempt.runId).not.toBe(operation.originRunId)
      }
      const identity = { userId: f.userId, attemptId: attempt.id, requestHash: attempt.requestHash }
      if (status === 'prepared-restart' || status === 'auto-zero' || status === 'cost-corrected' || status === 'device-auto-aborted' || status === 'paid-auto-stream') {
        const { continueBrokenStream } = await import('../../api/lib/agent/runtime-stream-recovery.js')
        const signal = new AbortController().signal
        const independent = status === 'device-auto-aborted' || status === 'paid-auto-stream'
        await providerOperations.recordProviderResult({ ...identity, outcome: 'unknown', result: { reason: status === 'device-auto-aborted' ? 'aborted' : 'stream_error' } })
        const usage = { source: 'reported' as const, promptTokens: 0, completionTokens: 0, cacheHitTokens: null, cacheMissTokens: null }
        if (!independent) await providerOperations.recordProviderUsage({ ...identity, revision: 1, usage })
        else await providerOperations.recordProviderUsage({ ...identity, revision: 1, usage: { ...usage, source: 'unknown', promptTokens: null, completionTokens: null } })
        expect(await continueBrokenStream(lease, signal, operation.id)).toBe(true)
        expect(await continueBrokenStream(lease, signal, operation.id)).toBe(false)
        const saved = await loadExecutionState(f.userId, lease.runId)
        expect(saved.frame.state).toMatchObject({ phase: 'idle', pendingOperationId: null, turn: 1, nextOperationSequence: 1 })
        if (status === 'cost-corrected') {
          await providerOperations.recordProviderUsage({ ...identity, revision: 2, usage: { ...usage, promptTokens: 2 } })
          expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: attempt.id } })).toMatchObject({ promptTokens: 2, settlementStatus: 'pending' })
        }
        expect((await dispatch(lease, saved.frame)).operation.id).not.toBe(operation.id)
        expect(await prisma.agentProviderAttempt.findUnique({ where: { id: attempt.id } })).toMatchObject({ status: 'unknown', operationId: operation.id })
        if (independent) expect(await prisma.agentProviderUsageReceipt.findUnique({ where: { attemptId: attempt.id } })).toMatchObject({ source: 'unknown', settlementStatus: 'pending' })
        expect(await prisma.agentProviderAttempt.count({ where: { operationId: operation.id } })).toBe(1)
        expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(0)
        return
      }
      if (status === 'device-aborted' || status === 'paid-aborted') await providerOperations.recordProviderResult({ ...identity, outcome: 'unknown', result: { reason: 'aborted', content: '', reasoning: 'synthetic partial reasoning' } })
      else if (tier !== 'custom' && status !== 'paid-dispatched') await providerOperations.recordProviderResult({ ...identity, outcome: 'unknown', result: { reason: 'stream_error', content: '部分回复' } })
      if (status === 'unknown') await providerOperations.recordProviderResult({ ...identity, outcome: 'unknown', result: { reason: 'transport' } })
      await pauseDurableTaskForAttention(lease, { expectedRevision: pending.revision, expectedHash: pending.snapshotHash },
        status !== 'dispatched' && status !== 'paid-dispatched' ? 'model_receipt_pending' : 'needs_input')
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
      const input = { userId: f.userId, runId: f.runId, pauseEventId: pause.id, refreshRejectedModel: true as const }
      const resumed = await resumeDurableTask(input)
      expect((await resumeDurableTask(input)).run.id).toBe(resumed.run.id)
      expect(resumed.taskRootId).toBe(f.rootId)
      const saved = await loadExecutionState(f.userId, resumed.run.id)
      expect(saved.frame.state).toMatchObject({ phase: 'idle', pendingOperationId: null, turn: 1, nextOperationSequence: 1 })
      expect(saved.frame.state.messages.at(-1)).toMatchObject({ role: 'system', content: expect.stringContaining('已保存的进度') })
      const next = await getLease(resumed.run.id)
      expect((await readTaskBudget(next)).unresolvedAttempts).toBe(1n)
      await providerOperations.recordProviderResult({ ...identity, outcome: 'succeeded', result: { content: '迟到响应' } })
      const after = await dispatch(next, saved.frame)
      expect(after.operation.id).not.toBe(operation.id)
      expect(await prisma.agentProviderAttempt.count({ where: { operationId: operation.id } })).toBe(1)
    })
  })

  it.each(['known', 'unknown', 'byok-unknown', 'byok-capped'] as const)('binds the %s independent summary result to one paid attempt on its original frame', async outcome => {
    await fixture(async f => {
      const window = getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 1000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const lease = await claim(f)
      const baseUrl = 'https://provider.invalid/v1'
      const route = { provider: 'fixture', model: 'fixture', endpoint: baseUrl + '/chat/completions', reasoningEffort: 'high' as const }
      const byok = outcome.startsWith('byok')
      const tier = byok ? 'custom' : 'speed'
      const price = { version: 'credits-v1-exact' as const, modelTier: tier as 'custom' | 'speed', multiplierBps: byok ? 0 : 10000 }
      const custom = byok ? await prisma.aiModelConfig.create({ data: { key: randomUUID(), ownerUserId: f.userId, tier,
        provider: route.provider, modelName: route.model, baseUrl, displayName: '本机合成模型', enabled: true } }) : null
      if (byok) await prisma.agentRun.update({ where: { id: f.runId }, data: { modelTier: tier,
        startRequest: { prompt: '保留初稿', ...(outcome === 'byok-capped' ? { tokenBudget: 8000 } : {}) } } })
      const state = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
        creativeFreedom: 'balanced', qualityMode: 'premium', model: { tier, provider: route.provider, modelName: route.model,
          tokenPrice: price, customModelId: custom?.id ?? null, ...(custom ? { customModelRevision: custom.revision } : {}),
          reasoningEffort: route.reasoningEffort, routeRevision: modelRouteRevision(route) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] }, snapshot: {
        version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '保留初稿' }], successfulToolSignatures: [] } })
      const system = '只摘录已读资料', content = '已确认甲方案'
      const source = { revision: state.frame.revision, snapshotHash: state.frame.snapshotHash, configurationHash: state.head.configurationHash,
        planHash: runtimeJson({ system, content }).hash }
      const call = (boundSource = source) => callDurableContextSummary({ lease, source: boundSource, system, content, signal: AbortSignal.timeout(20_000),
        window: 258000, maxOutputTokens: 8192, model: state.configuration.model, runtime: { tier, provider: route.provider,
          modelName: route.model, baseUrl, apiKey: 'fixture-only', reasoningEffort: 'high', reasoningEfforts: ['low', 'high'],
          multiplierBps: price.multiplierBps, ...(custom ? { customModelRevision: custom.revision } : {}), contextWindowTokens: 258000, visionEnabled: false } })
      const summary = '{"notes":[{"source":1,"quote":"甲方案"}]}'
      const fetchMock = vi.fn(async () => {
        if (outcome !== 'known') throw new TypeError('transport interrupted')
        const body = { choices: [{ delta: { content: summary }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 10 } }
        return new Response(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`)
      })
      vi.stubGlobal('fetch', fetchMock)
      await expect(call({ ...source, configurationHash: 'e'.repeat(64) })).rejects.toMatchObject({ code: 'RUNTIME_STATE_CONFLICT' })
      await expect(call({ ...source, planHash: '0'.repeat(64) })).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
      expect(fetchMock).not.toHaveBeenCalled()
      if (outcome === 'byok-unknown') {
        expect(await call()).toBeNull()
        expect(await call()).toBeNull()
        expect((await readTaskBudget(lease)).unresolvedAttempts).toBe(1n)
        await expect(withRunLease(lease, tx => assertProviderBudget(tx, lease.taskRootId))).resolves.toBeUndefined()
      } else if (outcome !== 'known') {
        await expect(call()).rejects.toThrow()
        await expect(call()).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
        await expect(withRunLease(lease, tx => assertProviderBudget(tx, lease.taskRootId))).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
      } else {
        expect(await call()).toBe(summary)
        expect(await call()).toBe(summary)
        await expect(call({ ...source, planHash: 'a'.repeat(64) })).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
      }
      expect(fetchMock).toHaveBeenCalledOnce()
      const operation = await prisma.agentOperation.findUniqueOrThrow({ where: { taskRootId_operationKey: { taskRootId: lease.taskRootId, operationKey: summaryOperationKey(source) } } })
      expect(operation).toMatchObject({ action: SEMANTIC_ACTION, parentOperationId: null, status: outcome === 'known' ? 'succeeded' : 'unknown' })
      expect(await prisma.agentProviderAttempt.count({ where: { operationId: operation.id } })).toBe(1)
      expect(await prisma.creditLedgerEntry.count({ where: { idempotencyKey: `operation:${operation.id}` } })).toBe(outcome === 'known' ? 1 : 0)
      expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(state.frame.snapshotHash)
      if (outcome === 'byok-unknown') {
        // A late terminal result with a bad hash is a broken receipt, even for a zero-Credits summary.
        const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operationId: operation.id } })
        await prisma.agentProviderAttempt.update({ where: { id: attempt.id }, data: { status: 'succeeded', resultHash: 'e'.repeat(64) } })
        await expect(call()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
        expect(fetchMock).toHaveBeenCalledOnce()
      }
    })
  })

  it.each([true, false])('applies the latest session checkpoint below window pressure with history reader %s', canRead => fixture(async f => {
    const lease = await claim(f)
    const retained = { role: 'user' as const, content: '仍按第一人称写第六章。' }
    const reportDraft = '本次报告已确认的段尾。'
    const writeBatches = recordWritePart(undefined, 'chapter_append', { chapterId: 'chapter', writeBatchId: 'batch', content: '第一段。' },
      { kind: 'chapterDiff', chapterId: 'chapter', appliedDirectly: true })
    expect(writeBatches).toBeDefined()
    const covered = { role: 'assistant' as const, content: '已回读旧章。'.repeat(2_000), historySourceId: 'old-turn:text' }
    const recent = { role: 'assistant' as const, content: '已保存的第五章需要保留。', historySourceId: 'recent-turn:text' }
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
      creativeFreedom: 'balanced', qualityMode: 'premium', model: { tier: 'speed', provider: 'fixture', modelName: 'fixture',
        routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }),
        customModelId: null, reasoningEffort: 'high' },
      tools: canRead ? [{ type: 'function', function: { name: 'session_message_read', description: '读取历史消息', parameters: { type: 'object' } } }] : [],
      toolAuthority: canRead ? [{ name: 'session_message_read', permission: 'allow', alwaysConfirm: false, dangerous: false }] : [],
      protectedChapterIds: [], pinnedSkillVersions: [] }, snapshot: {
      version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      reportDraft, writeBatches, messages: [{ role: 'system', content: AGENT_TOOL_EXECUTION_POLICY }, retained, covered, recent], successfulToolSignatures: [] } })
    await prisma.contextCheckpoint.create({ data: { sessionId: f.sessionId, runId: f.runId, sourceMessageCount: 1, sourceMessageIds: ['old-turn'],
      sourceStartedAt: new Date(), sourceEndedAt: new Date(), sourceTokens: 20_000, summaryTokens: 17, model: 'deterministic-v2', version: 1,
      sourceHash: 'a'.repeat(64), summary: { goals: [], constraints: [], decisions: [], pending: [],
        completed: ['第五章已保存至修订三。'], toolReceipts: [], directiveIds: [] }, validation: { valid: true } } })
    const next = await advanceDurableContext(lease, 'guidance')
    expect(next?.state.sessionCheckpointVersion).toBe(1)
    expect(next?.state).toMatchObject({ reportDraft, writeBatches })
    expect(next?.state.messages).toContainEqual(retained)
    expect(next?.state.messages).toContainEqual(recent)
    expect(next?.state.messages).not.toContainEqual(covered)
    expect(JSON.stringify(next?.state.messages)).toContain('第五章已保存至修订三。')
    expect(JSON.stringify(next?.state.messages).includes('session_message_read')).toBe(canRead)
    expect(JSON.stringify(next?.state.messages).includes('old-turn')).toBe(canRead)
    expect(await advanceDurableContext(lease, 'guidance')).toBeNull()
  }))
  it.each(['wrapped', 'default-target', 'syntax-repair', 'mismatch', 'incomplete', 'frozen-denied', 'stale', 'append', 'edit', 'approved', 'approval-denied', 'approval-expired', 'approval-scope', 'approval-task', 'approval-composer', 'approval-stopped'] as const)('%s', async scenario => {
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    await fixture(async f => {
      const window = getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 10, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const lease = await claim(f)
      const tool = scenario === 'append' ? chapterAppendTool : scenario === 'edit' ? chapterEditRangeTool : chapterWriteTool
      const needsApproval = scenario === 'frozen-denied' || scenario === 'approved' || scenario.startsWith('approval-')
      const content = '新正文\n下一段'
      const args = scenario === 'edit' ? { oldText: '原文', newText: content } : { content }
      let raw = JSON.stringify(args)
      if (scenario === 'wrapped') raw = JSON.stringify({ arguments: args })
      if (scenario === 'syntax-repair') raw = raw.replace('\\n', '\n')
      const tools: import('../../api/lib/ai-service.js').OpenAIToolDefinition[] = [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: { type: 'object' } } }]
      const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
      let frame = (await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: route.provider, modelName: route.model, customModelId: null, reasoningEffort: 'high', routeRevision: modelRouteRevision(route) }, tools,
        toolAuthority: [{ name: tool.name, permission: needsApproval ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })).frame
      let calls = 0
      const modelOpening = scenario === 'default-target' ? '这次改动会写入当前章。' : ''
      const fetchMock = vi.fn(async () => {
        const response = calls++ === 0 ? { choices: [{ delta: { ...(modelOpening && { content: modelOpening }), tool_calls: [{ index: 0, id: 'write-call', type: 'function', function: { name: tool.name, arguments: raw } }] },
          finish_reason: scenario === 'incomplete' ? 'length' : 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 0 } }
          : { choices: [{ delta: { content: scenario === 'stale' ? '版本冲突，需要重新读取' : '处理完成' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } }
        return new Response(`data: ${JSON.stringify(response)}\n\ndata: [DONE]\n\n`)
      })
      vi.stubGlobal('fetch', fetchMock)
      const invokeModel = async () => chatWithTools({ messages: frame.state.messages, tools: await currentNativeToolViews(tools, f.spec.scope), provider: route.provider, model: route.model, reasoningEffort: 'high',
        providerBaseUrl: 'https://provider.invalid/v1', providerApiKey: 'fixture-not-real',
        durableExecution: { lease, operationKey: `exec:${frame.state.nextOperationSequence}`, attemptKey: '1', cursor: { expectedRevision: frame.revision, expectedHash: frame.snapshotHash } },
        usageLog: { userId: f.userId, agentRunId: f.runId, action: 'fixture' } })
      await invokeModel()
      frame = (await loadExecutionState(f.userId, f.runId)).frame
      expect(frame.revision).toBe(2)
      if (needsApproval && scenario !== 'frozen-denied') {
        const requestInput = { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, callId: 'write-call', timeoutMs: scenario === 'approval-expired' ? 1 : 60_000,
          normalize: (raw: unknown) => ({ ...chapterWriteTool.parameters.parse(raw), chapterId: f.chapterId }) }
        const { grantTaskTools, taskToolGrant } = await import('../../api/lib/agent/task-tool-grants.js')
        if (scenario === 'approval-composer') await withRunLease(lease, tx => grantTaskTools(tx, lease, ['chapter_write'], 'composer', 'author-message'))
        const request = await requestToolApproval(lease, requestInput)
        expect((await requestToolApproval(lease, { ...requestInput, timeoutMs: 120_000 })).payload).toEqual(request.payload)
        if (scenario !== 'approval-expired' && scenario !== 'approval-composer') expect(await pollToolApproval(lease, requestInput)).toMatchObject({ status: 'pending', sourceEventId: request.id,
          event: { type: 'permission.ask', approvalId: request.id, args: { chapterId: f.chapterId }, allowAlways: true } })
        const decision = { userId: f.userId, runId: f.runId, requestId: request.id, callId: 'write-call', approved: scenario !== 'approval-denied', alwaysAllow: false }
        if (scenario === 'approval-composer' || scenario === 'approval-task') {
          if (scenario === 'approval-task') {
            await resolveDurableApproval({ ...decision, alwaysAllow: true })
            await expect(resolveDurableApproval(decision)).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
          }
          expect(await withRunLease(lease, tx => taskToolGrant(tx, lease, 'chapter_write'))).toBeTruthy()
          expect(await withRunLease(lease, tx => taskToolGrant(tx, lease, 'chapter_append'))).toBeNull()
          expect(await pollToolApproval(lease, requestInput)).toMatchObject({ status: 'approved', event: { approved: true } })
        } else if (scenario === 'approval-expired') {
          await expect(resolveDurableApproval(decision)).rejects.toMatchObject({ code: 'RUNTIME_APPROVAL_EXPIRED' })
          expect(await pollToolApproval(lease, requestInput)).toMatchObject({ status: 'expired', event: { type: 'permission.resolved', approvalId: request.id, approved: false } })
          await expect(resolveDurableApproval(decision)).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
        } else if (scenario === 'approval-scope') {
          await expect(resolveDurableApproval({ ...decision, callId: 'another-call' })).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
          await expect(resolveDurableApproval({ ...decision, approved: false, alwaysAllow: true })).rejects.toMatchObject({ code: 'RUNTIME_APPROVAL_SCOPE_INVALID' })
        } else if (scenario === 'approval-stopped') {
          await stopLoopRun(f.userId, f.runId)
          await expect(resolveDurableApproval(decision)).rejects.toMatchObject({ code: 'RUNTIME_APPROVAL_NOT_PENDING' })
          expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
          const output: string[] = []
          const response = Object.assign(new EventEmitter(), { writableEnded: false, destroyed: false, writeHead: vi.fn(), flushHeaders: vi.fn(),
            write: (chunk: string) => { output.push(chunk); return output.length !== 1 }, end: vi.fn() })
          const streaming = streamLoopRun(f.userId, f.runId, 0, response as unknown as import('express').Response)
          try {
            await vi.waitFor(() => expect(response.listenerCount('drain')).toBe(1))
            // A blocked client retains one write; durable replay remains usable
            // by another connection and does not depend on the stalled socket.
            const replay = await loadDurableEvents(f.userId, f.runId, 0, 2)
            expect(replay.map(event => event.seq)).toEqual([1, 2])
            expect(response.flushHeaders).toHaveBeenCalledOnce()
            expect(output).toHaveLength(1)
            expect(response.end).not.toHaveBeenCalled()
            response.emit('drain')
            await streaming
          } finally { response.emit('close'); await streaming }
          expect(response.end).toHaveBeenCalledOnce()
          expect(output.join('')).toContain('event: permission.ask')
          expect(output.join('')).toContain('event: run.paused')
          expect(output.join('')).not.toContain('event: run.finished')
          expect(response.listenerCount('close')).toBe(0)
          expect(response.listenerCount('drain')).toBe(0)
          return
        } else {
          expect(await resolveDurableApproval(decision)).toEqual({ resolved: true })
          expect(await resolveDurableApproval(decision)).toEqual({ resolved: true })
          expect(await pollToolApproval(lease, requestInput)).toMatchObject({ status: decision.approved ? 'approved' : 'denied', event: { type: 'permission.resolved', approvalId: request.id, approved: decision.approved } })
          await expect(resolveDurableApproval({ ...decision, approved: !decision.approved })).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
          if (scenario === 'approved') {
            await Promise.all([publishDurableEvents(f.userId, f.runId), publishDurableEvents(f.userId, f.runId)])
            expect(await publishDurableEvents(f.userId, f.runId)).toEqual([])
            const replay = await loadDurableEvents(f.userId, f.runId, 0)
            expect(replay.filter(event => event.type.startsWith('permission.')).map(event => event.type)).toEqual(['permission.ask', 'permission.resolved'])
            expect(replay.map(event => event.seq)).toEqual(replay.map((_, index) => index + 1))
            expect(await loadDurableEvents(f.userId, f.runId, 1)).toEqual(replay.slice(1))
            await expect(loadDurableEvents(f.userId, f.runId, replay.length + 1)).rejects.toMatchObject({ code: 'RUNTIME_EVENT_CURSOR_AHEAD' })
            await expect(loadDurableEvents('another-user', f.runId, 0)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
            expect(await prisma.agentEventProjection.count({ where: { runId: f.runId } })).toBe(replay.length)
          }
        }
      }
      const ctx: ToolContext = { ...f, callId: 'write-call', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium', emit: () => {}, signal: new AbortController().signal,
        toolAuthority: new Map([[tool.name, { permission: needsApproval ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false }]]), protectedChapterIds: new Set(),
        durableContent: { lease, operationKey: 'exec:1', chapterId: f.chapterId, expectedRevision: 1, cursor: { expectedRevision: frame.revision, expectedHash: frame.snapshotHash } } }
      if (scenario === 'stale') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者新修改', revision: 2 } })
      const execute = () => scenario === 'edit' ? chapterEditRangeTool.execute(ctx, { oldText: '原文', newText: content })
        : scenario === 'append' ? chapterAppendTool.execute(ctx, { content }) : chapterWriteTool.execute(ctx, { content: scenario === 'mismatch' ? '不同内容' : content })
      if (['mismatch', 'incomplete', 'frozen-denied', 'approval-scope'].includes(scenario)) {
        await expect(execute()).rejects.toMatchObject({ code: scenario === 'mismatch' ? 'RUNTIME_IDENTITY_CONFLICT' : scenario === 'incomplete' ? 'RUNTIME_STATE_CONFLICT' : 'RUNTIME_APPROVAL_REQUIRED' })
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).revision).toBe(1)
        expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(2)
        return
      }
      if (scenario === 'approval-denied' || scenario === 'approval-expired') {
        expect(await execute()).toMatchObject({ outcome: 'failed' })
        expect(await execute()).toMatchObject({ outcome: 'failed' })
        frame = (await loadExecutionState(f.userId, f.runId)).frame
        expect(frame.revision).toBe(4)
        expect(frame.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'write-call' })
        const operation = await prisma.agentOperation.findUniqueOrThrow({ where: { taskRootId_operationKey: { taskRootId: f.rootId, operationKey: 'exec:1' } } })
        expect(operation.status).toBe('failed')
        expect(operation.inputSnapshot).toMatchObject({ input: { rejection: { code: scenario === 'approval-expired' ? 'TOOL_APPROVAL_EXPIRED' : 'TOOL_APPROVAL_DENIED' } } })
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'effect.committed' } })).toBe(0)
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
        await invokeModel()
        expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(6)
        return
      }
      const result = await execute()
      if (scenario === 'stale') expect(result.outcome).toBe('failed')
      expect(await execute()).toEqual(result)
      frame = (await loadExecutionState(f.userId, f.runId)).frame
      expect(frame.revision).toBe(4)
      expect(frame.state.messages[2]).toMatchObject({ role: 'tool', toolCallId: 'write-call' })
      const operation = await prisma.agentOperation.findUniqueOrThrow({ where: { taskRootId_operationKey: { taskRootId: f.rootId, operationKey: 'exec:1' } } })
      expect(operation.status).toBe(scenario === 'stale' ? 'failed' : 'succeeded')
      expect(operation.inputSnapshot).toMatchObject({ input: { args: { chapterId: f.chapterId }, normalization: { version: 1, rawArguments: raw, sourceRevision: 2 } } })
      await invokeModel()
      frame = (await loadExecutionState(f.userId, f.runId)).frame
      expect(frame.state).toMatchObject({ phase: 'idle', turn: 2, nextOperationSequence: 3 })
      expect(frame.revision).toBe(6)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(2)
      const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      expect(chapter.revision).toBe(2)
      expect(chapter.content).toBe(scenario === 'stale' ? '作者新修改' : scenario === 'append' ? `原文\n\n${content}` : content)
      if (scenario === 'default-target') {
        const { listLoopSessionMessages } = await import('../../api/lib/agent/session-messages.js')
        const history = await listLoopSessionMessages(f.userId, f.sessionId, { runLimit: 20 })
        expect(history.messages.filter(message => message.role === 'assistant')).toHaveLength(2)
        expect(history.messages.flatMap(message => message.parts).some(part => part.type === 'tool-call' && part.snapshot !== undefined)).toBe(false)
      }
      await publishDurableEvents(f.userId, f.runId)
      const replay = await loadDurableEvents(f.userId, f.runId, 0)
      expect(replay.filter(event => event.type === 'message.start')).toHaveLength(2)
      expect(replay.filter(event => event.type === 'text.final')).toHaveLength(2)
      const opening = replay.find(event => event.type === 'text.final')
      expect(opening?.text).toBe(modelOpening)
      expect(opening!.seq).toBeLessThan(replay.find(event => event.type === 'tool.call')!.seq)
      expect(replay.filter(event => event.type === 'tool.call')).toHaveLength(1)
      expect(replay.filter(event => event.type === 'tool.result')).toEqual([expect.objectContaining({ ok: scenario !== 'stale', callId: 'write-call' })])
      const readHistory = () => prisma.agentMessage.findMany({ where: { sessionId: f.sessionId, role: 'assistant' }, orderBy: { id: 'asc' } })
      let historyBeforeReplay = await readHistory()
      expect(historyBeforeReplay).toHaveLength(2)
      if (scenario !== 'stale') expect(historyBeforeReplay.flatMap(message => message.parts as unknown[])).toContainEqual(expect.objectContaining({
        type: 'tool-call', callId: 'write-call', snapshot: { target: 'chapter', targetId: f.chapterId, field: 'content', previousValue: '原文' },
      }))
      expect(historyBeforeReplay.flatMap(message => message.parts as unknown[])).toContainEqual(expect.objectContaining({ type: 'tool-call', callId: 'write-call', status: scenario === 'stale' ? 'failed' : 'success' }))
      expect(await publishDurableEvents(f.userId, f.runId)).toEqual([])
      if (scenario === 'default-target') {
        // Recreate a released projection: the old model event was empty and
        // its already-persisted assistant message held only the tool receipt.
        const legacyOpening = { ...opening!, text: '' }
        const savedOpening = historyBeforeReplay.find(message => message.id === opening!.messageId)!
        await prisma.$transaction(async tx => {
          const archived = await tx.agentRunEvent.update({ where: { runId_seq: { runId: f.runId, seq: opening!.seq } },
            data: { payload: runtimeJson(legacyOpening).value } })
          await tx.agentEventProjection.update({ where: { eventId: archived.id }, data: { eventHash: runtimeJson(legacyOpening).hash } })
          await tx.agentMessage.update({ where: { id: savedOpening.id }, data: {
            parts: runtimeJson((savedOpening.parts as Array<{ type: string }>).filter(part => part.type !== 'text')).value,
          } })
        })
        historyBeforeReplay = await readHistory()
        await pauseDurableTask(f.userId, f.runId)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
        await publishDurableEvents(f.userId, resumed.run.id)
        const restored = await loadDurableEvents(f.userId, resumed.run.id, 0)
        expect(restored.find(event => event.type === 'text.final' && event.messageId === opening!.messageId))
          .toMatchObject({ type: 'text.final', text: '', runId: resumed.run.id })
      }
      expect(await readHistory()).toEqual(historyBeforeReplay)
    })
  }, 30_000)
})

describe.runIf(available)('actual model adapter execution cursor', () => {
  it.each(['normal', 'v2-price', 'byok-v1', 'concurrent', 'prepare-state-gap', 'dispatched-before-send', 'result-state-gap', 'unknown', 'context', 'route', 'tool-list', 'pending-tools', 'mutated-input', 'stop-resume'] as const)('%s', async scenario => {
    await fixture(async f => {
      const window = getCreditWindow()
      await prisma.creditAccount.create({ data: { userId: f.userId, dailyAllowanceMilli: 1, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      let lease = await claim(f)
      const byok = scenario === 'byok-v1'
      const route = { provider: byok ? 'fixture-byok' : 'fixture', model: byok ? 'fixture-byok' : 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
      const configuration = { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: byok ? 'custom' : 'speed', provider: route.provider, modelName: route.model, customModelId: byok ? 'fixture-byok-model' : null, reasoningEffort: route.reasoningEffort, routeRevision: modelRouteRevision(route) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] }
      const messages: import('../../api/lib/ai-service.js').ChatMessage[] = [{ role: 'user', content: '修改本章' }]
      if (scenario === 'pending-tools') messages.push({ role: 'assistant', content: null, toolCalls: [{ id: 'unanswered', name: 'chapter_read', arguments: '{}' }] })
      const initial = await initializeExecutionState(lease, { configuration, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0,
        phase: 'idle', pendingOperationId: null, messages, successfulToolSignatures: [] } })
      const request = { messages, tools: [] as import('../../api/lib/ai-service.js').OpenAIToolDefinition[], model: route.model, provider: route.provider,
        reasoningEffort: 'high' as const, providerApiKey: 'fixture-not-real', providerBaseUrl: 'https://provider.invalid/v1',
        durableExecution: { lease, operationKey: 'exec:0', attemptKey: '1', cursor: { expectedRevision: 0, expectedHash: initial.frame.snapshotHash },
          ...(scenario === 'v2-price' ? { price: { version: 'credits-v2-itemized' as const, modelTier: 'speed' as const, multiplierBps: 10000, rateCardId: 'fixture-model-v2', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } } } : {}) },
        usageLog: { userId: f.userId, agentRunId: f.runId, action: 'fixture', modelTier: byok ? 'custom' as const : 'speed' as const } }
      if (scenario === 'context') request.messages = [{ role: 'user', content: '错误地恢复其他章节' }]
      if (scenario === 'route') request.providerBaseUrl = 'https://changed-provider.invalid/v1'
      if (scenario === 'tool-list') request.tools = [{ type: 'function', function: { name: 'unexpected', description: '', parameters: {} } }]
      const fetchMock = vi.fn(async () => {
        const pending = await loadExecutionState(f.userId, lease.runId)
        expect(pending.frame.state.phase).toBe('awaiting_operation')
        expect(pending.frame.state.turn).toBe(1)
        const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operationId: pending.frame.state.pendingOperationId! } })
        expect(attempt.status).toBe('dispatched')
        if (scenario === 'stop-resume') await pauseDurableTask(f.userId, lease.runId)
        if (scenario === 'result-state-gap') await prisma.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: f.rootId,
          runId: lease.runId, eventKey: `state:${f.rootId}:2`, type: 'fixture.collision', payload: {} } })
        if (scenario === 'unknown') throw new Error('fixture connection lost')
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '完整结果' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`)
      })
      vi.stubGlobal('fetch', fetchMock)
      if (scenario === 'dispatched-before-send') {
        const dispatch = providerOperations.markProviderDispatched
        const spy = vi.spyOn(providerOperations, 'markProviderDispatched').mockImplementationOnce(async (...args) => {
          await dispatch(...args)
          throw new Error('fixture exited after durable dispatch marker before send')
        })
        try {
          await expect(chatWithTools(request)).rejects.toThrow('before send')
          expect(fetchMock).not.toHaveBeenCalled()
          const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId } } })
          expect(attempt.status).toBe('dispatched')
          expect(attempt.dispatchedAt).not.toBeNull()
          expect((await loadExecutionState(f.userId, f.runId)).frame.state.phase).toBe('awaiting_operation')
          await expect(chatWithTools(request)).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
          expect(fetchMock).not.toHaveBeenCalled()
          expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: f.rootId } } })).toBe(1)
          expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(0)
        } finally { spy.mockRestore() }
        return
      }
      if (scenario === 'prepare-state-gap') {
        await prisma.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: f.rootId, runId: lease.runId,
          eventKey: `state:${f.rootId}:1`, type: 'fixture.collision', payload: {} } })
        await expect(chatWithTools(request)).rejects.toMatchObject({ code: 'P2002' })
        expect(fetchMock).not.toHaveBeenCalled()
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId } })).toBe(0)
        expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(0)
        await prisma.agentExecutionOutbox.delete({ where: { eventKey: `state:${f.rootId}:1` } })
      }
      if (['context', 'route', 'tool-list', 'pending-tools'].includes(scenario)) {
        await expect(chatWithTools(request)).rejects.toMatchObject({ code: scenario === 'pending-tools' ? 'RUNTIME_TOOL_RESULTS_REQUIRED' : 'RUNTIME_IDENTITY_CONFLICT' })
        expect(fetchMock).not.toHaveBeenCalled()
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId } })).toBe(0)
        return
      }
      let running = chatWithTools(request)
      if (scenario === 'concurrent') running = Promise.allSettled([running, chatWithTools(request)]).then(results => {
        const completed = results.find(result => result.status === 'fulfilled')
        expect(completed).toBeDefined()
        for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
        if (completed?.status !== 'fulfilled') throw new Error('Neither invocation completed')
        return completed.value
      })
      if (scenario === 'mutated-input') request.messages.push({ role: 'user', content: '调用后改动不应污染原请求' })
      if (['unknown', 'result-state-gap', 'stop-resume'].includes(scenario)) {
        await expect(running).rejects.toBeDefined()
        expect((await loadExecutionState(f.userId, f.runId)).frame.state.phase).toBe('awaiting_operation')
        if (scenario === 'unknown') {
          await expect(chatWithTools(request)).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
          expect(fetchMock).toHaveBeenCalledOnce()
          return
        }
        expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(1)
        if (scenario === 'result-state-gap') await prisma.agentExecutionOutbox.delete({ where: { eventKey: `state:${f.rootId}:2` } })
        else {
          const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
          const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
          lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'resumed')
          request.durableExecution.lease = lease
          request.usageLog.agentRunId = lease.runId
        }
        // The executor restores a settled pending result through its original receipt, never a new model dispatch.
        const pending = await loadExecutionState(f.userId, lease.runId)
        const original = await prisma.agentOperation.findUniqueOrThrow({ where: { id: pending.frame.state.pendingOperationId! }, include: { attempts: { include: { usageReceipt: true } } } })
        const originalLedger = await prisma.creditLedgerEntry.findMany({ where: { userId: f.userId }, orderBy: { id: 'asc' } })
        await reduceExecutionReceipt(lease, { expectedRevision: pending.frame.revision, expectedHash: pending.frame.snapshotHash, operationId: original.id })
        expect(await prisma.agentOperation.findUniqueOrThrow({ where: { id: original.id }, include: { attempts: { include: { usageReceipt: true } } } })).toEqual(original)
        expect(await prisma.creditLedgerEntry.findMany({ where: { userId: f.userId }, orderBy: { id: 'asc' } })).toEqual(originalLedger)
      } else expect(await running).toMatchObject({ content: '完整结果', billing: { status: 'settled', chargedMilli: byok ? 0 : 1, exhausted: byok ? false : true } })
      request.messages = [{ role: 'user', content: '修改本章' }]
      expect(await chatWithTools(request)).toMatchObject({ content: '完整结果', billing: { chargedMilli: byok ? 0 : 1 } })
      expect(fetchMock).toHaveBeenCalledOnce()
      const restored = await loadExecutionState(f.userId, lease.runId)
      expect(restored.frame.revision).toBe(2)
      expect(restored.frame.state).toMatchObject({ phase: 'idle', turn: 1, nextOperationSequence: 1, pendingOperationId: null })
      expect(restored.frame.state.messages).toEqual([{ role: 'user', content: '修改本章' }, { role: 'assistant', content: '完整结果', reasoning: '' }])
      if (scenario === 'v2-price') expect((await prisma.creditLedgerEntry.findFirstOrThrow({ where: { userId: f.userId } })).metadata).toMatchObject({ pricingVersion: 'credits-v2-itemized', rateCardId: 'fixture-model-v2' })
      expect(await prisma.creditLedgerEntry.count({ where: { userId: f.userId } })).toBe(1)
    })
  }, 30_000)
})

