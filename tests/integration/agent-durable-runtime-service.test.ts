import { initializeExecutionState, saveExecutionState } from '../support/native-tool-test-state.js'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { describe,expect,it,vi } from 'vitest'
import { z } from 'zod'
import { DataAccessError } from '../../api/lib/prisma.js'
import { env } from '../../api/config/env.js'
import { AGENT_CONTENT_POLICY } from '../../api/lib/generative-content-policy.js'
import { countActiveRunsByUser,deregisterActiveRun,getActiveRun,registerActiveRun } from '../../api/lib/agent/active-runs.js'
import { NetworkStop, ownScheduledConnection, withConnectionOwner } from '../../api/lib/agent/connection-owner.js'
import { stopDisconnectedRun } from '../../api/lib/agent/run-service.js'
import * as agentDefinitions from '../../api/lib/agent/agents.js'
import * as contextAssembler from '../../api/lib/agent/context.js'
import { executePersistedLoopRun,initializePersistedLoopRun,readSessionPendingQuestion,recoverDurableLoopRuns,stopLoopRun } from '../../api/lib/agent/run-service.js'
import { readTaskBudget } from '../../api/lib/agent/runtime-budget.js'
import { advanceDurableContext } from '../../api/lib/agent/runtime-checkpoint-step.js'
import { estimateChatMessagesTokens } from '../../api/lib/agent/context-budget.js'
import { AGENT_TOOL_EXECUTION_POLICY } from '../../api/lib/agent/tool-execution-guidance.js'
import { publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { collectDurableToolEvidence } from '../../api/lib/agent/runtime-evidence.js'
import { prepareStoryCompilation } from '../../api/lib/agent/story-compiler.js'
import * as runtimeExecutor from '../../api/lib/agent/runtime-executor.js'
import { executeDurableStep,waitForDurableDecision } from '../../api/lib/agent/runtime-executor.js'
import * as runtimeLease from '../../api/lib/agent/runtime-lease.js'
import { releaseRunLease,withRunLease } from '../../api/lib/agent/runtime-lease.js'
import { pauseDurableTask, pauseDurableTaskForAttention } from '../../api/lib/agent/runtime-lifecycle.js'
import { readObservedBaseline } from '../../api/lib/agent/runtime-observed-baseline.js'
import * as runtimeOperations from '../../api/lib/agent/runtime-operations.js'
import { parkDurableQuestion, resolveDurableQuestion } from '../../api/lib/agent/runtime-question.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { entityResolveTool,impactAnalyzeTool,projectSearchTool,structureValidateTool } from '../../api/lib/agent/tools/changeset-tools.js'
import { chapterCreateTool,chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { toOpenAITools } from '../../api/lib/agent/tools/registry.js'
import { taskSpecSchema } from '../../shared/contracts/task-spec-contracts.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { NOVEL_SETUP_BLOCKED_NOTICE } from '../../api/lib/agent/novel-initialization.js'
import { researchReportSaveTool, researchReportReadTool, webSearchTool, webReadTool } from '../../api/lib/agent/tools/search-tools.js'
import { volumeCreateTool } from '../../api/lib/agent/tools/structure-tools.js'
import { planSaveTool } from '../../api/lib/agent/tools/write-tools.js'
import { retrievalTraceReadTool,styleProfileGetTool } from '../../api/lib/agent/tools/craft-library-tools.js'
import { directiveListTool } from '../../api/lib/agent/tools/directive-tools.js'
import { characterVoiceGetTool,experienceAnchorGetTool,qualityReportGetTool } from '../../api/lib/agent/tools/humanity-quality-tools.js'
import { askUserTool,legacyAskUserParameters,QUESTION_CANCELLED_NOTICE,QUESTION_TIMEOUT_NOTICE } from '../../api/lib/agent/tools/interact-tools.js'
import { memoryReviewListTool } from '../../api/lib/agent/tools/memory-tools.js'
import { coverPromptSetTool,novelCreateTool,novelRenameTool,novelUpdateMetaTool } from '../../api/lib/agent/tools/novel-tools.js'
import { BOOTSTRAP_NOVEL_SUMMARY } from '../../shared/contracts/novel-publish.js'
import { chapterReadTool,novelGetContextTool,planReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { firstThreePrototypeGetTool,researchDossierGetTool } from '../../api/lib/agent/tools/research-dossier-tools.js'
import { storyCharterGetTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { executionContextReadTool } from '../../api/lib/agent/tools/task-context-tools.js'
import * as credits from '../../api/lib/credits.js'
import { prisma } from '../../api/lib/prisma.js'
import { available,claim,fixture } from '../support/agent-durable-runtime-fixture.js'
import { interactiveRunSlots } from '../../api/lib/agent/run-slots.js'
import { accountMemorySaveTool, accountPreferencesUpdateTool, accountRuleSetTool } from '../../api/lib/agent/tools/personalization-tools.js'
import { changePersonalizationRule, createPersonalizationMemory, deletePersonalizationMemory, getAgentPersonalization } from '../../api/lib/agent/personalization.js'
import { resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { modelRouteRevision, prepareModelCursorOperation } from '../../api/lib/agent/runtime-model-cursor.js'
import { STALE_PERSONALIZATION_REQUEST } from '../../api/lib/agent/runtime-personalization.js'

describe.runIf(available)('durable personalization', () => {
  const model = { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high',
    routeRevision: modelRouteRevision({ provider: 'fixture', model: 'fixture',
      endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }) }
  const configuration = {
    version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
    model, tools: toOpenAITools([accountPreferencesUpdateTool]),
    toolAuthority: [{ name: accountPreferencesUpdateTool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }],
    protectedChapterIds: [], pinnedSkillVersions: [],
  }
  const initial = { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle',
    pendingOperationId: null, successfulToolSignatures: [] }

  it('confirms a disconnected owner stop against its original live lease and persists a single pause', async () => {
    await fixture(async f => {
      const setup = await claim(f)
      await initializeExecutionState(setup, { configuration, snapshot: { ...initial, messages: [{ role: 'user', content: '修改本章' }] } })
      await releaseRunLease(setup)
      let running!: () => void
      const ready = new Promise<void>(resolve => { running = resolve })
      vi.spyOn(runtimeExecutor, 'runReviewedDurableExecution').mockImplementationOnce(async (_lease, signal) => {
        running()
        return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
      })
      let execution!: Promise<unknown>
      const grant = await withConnectionOwner(f.userId, async () => {
        ownScheduledConnection(f.runId)
        execution = executePersistedLoopRun(f.userId, f.runId).catch(error => error)
        return { runId: f.runId }
      })
      await ready
      expect(await stopDisconnectedRun(f.userId, f.runId, randomUUID())).toEqual({ status: 'changed' })
      expect(getActiveRun(f.runId)?.controller.signal.aborted).toBe(false)
      expect(await stopDisconnectedRun(f.userId, f.runId, grant.connectionStopToken!)).toEqual({ status: 'requested' })
      expect(await execution).toBeInstanceOf(NetworkStop)
      expect(await stopDisconnectedRun(f.userId, f.runId, grant.connectionStopToken!)).toEqual({ status: 'ended' })
      expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({ status: 'paused' })
      expect(await prisma.agentExecutionOutbox.findMany({ where: { runId: f.runId, type: 'run.paused' } })).toMatchObject([
        { payload: { reason: 'connection_lost' } },
      ])
      expect(await prisma.agentProviderAttempt.count({ where: { runId: f.runId } })).toBe(0)
    })
  })

  it('commits and observes a profile update once inside the owned tool receipt', async () => {
    const prompt = '请把交流风格改成直率。'
    await fixture(async f => {
      const lease = await claim(f)
      await initializeExecutionState(lease, { configuration, snapshot: { ...initial,
        messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null,
          toolCalls: [{ id: 'set-style', name: 'account_preferences_update', arguments: '{"style":"direct","expectedRevision":0}' }] }] } })
      expect((await executeDurableToolStep(lease, new AbortController().signal)).kind).toBe('tool')
      expect(await getAgentPersonalization(f.userId)).toMatchObject({ settings: { style: 'direct' }, revision: 1 })
      expect((await executeDurableToolStep(lease, new AbortController().signal)).kind).toBe('idle')
      expect(await getAgentPersonalization(f.userId)).toMatchObject({ revision: 1 })
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'account_preferences_update', status: 'succeeded', effectReceipt: { isNot: null } } })).toBe(1)
    }, undefined, prompt, { agentWritingProtocol: 1 })
  })

  it.each([true, false])('waits for exact author approval before a rule change and records decision=%s', async approved => {
    const prompt = '让章正文变更前先询问我'
    await fixture(async f => {
      const lease = await claim(f)
      const action = accountRuleSetTool.name
      await initializeExecutionState(lease, { configuration: { ...configuration, tools: toOpenAITools([accountRuleSetTool]),
        toolAuthority: [{ name: action, permission: 'allow', alwaysConfirm: false, dangerous: false }] },
      snapshot: { ...initial, messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null,
        toolCalls: [{ id: 'pick-rule', name: action, arguments: '{"toolName":"chapter_write","permission":"ask","expectedRevision":0}' }] }] } })
      const waiting = await executeDurableToolStep(lease, new AbortController().signal)
      expect(waiting.kind).toBe('waiting_approval')
      if (waiting.kind !== 'waiting_approval') throw Error('Expected authenticated approval wait')
      expect(await getAgentPersonalization(f.userId)).toMatchObject({ rules: [], revision: 0 })
      const identity = { runId: f.runId, requestId: waiting.approvalId, callId: 'pick-rule', approved, alwaysAllow: false }
      await expect(resolveDurableApproval({ ...identity, userId: 'not-the-author' })).rejects.toThrow()
      await resolveDurableApproval({ ...identity, userId: f.userId })
      const outcome = await executeDurableToolStep(lease, new AbortController().signal)
      expect(outcome).toMatchObject({ kind: 'tool', ...(approved ? {} : { result: { outcome: 'failed', failureCode: 'TOOL_APPROVAL_DENIED' } }) })
      expect(await getAgentPersonalization(f.userId)).toMatchObject(approved ? { revision: 1, rules: [{ toolName: 'chapter_write', permission: 'ask' }] } : { revision: 0, rules: [] })
      expect((await executeDurableToolStep(lease, new AbortController().signal)).kind).toBe('idle')
    }, undefined, prompt, { agentWritingProtocol: 1 })
  })

  it('advances past a forged memory source without asking or committing an effect', async () => {
    const prompt = '帮我读这份大纲'
    await fixture(async f => {
      const lease = await claim(f)
      const action = accountMemorySaveTool.name
      await initializeExecutionState(lease, { configuration: { ...configuration, tools: toOpenAITools([accountMemorySaveTool]),
        toolAuthority: [{ name: action, permission: 'allow', alwaysConfirm: false, dangerous: false }] },
      snapshot: { ...initial, messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null,
        toolCalls: [{ id: 'foreign-note', name: action, arguments: '{"text":"以后叫我小笔"}' }] }] } })
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'PERSONALIZATION_AUTHOR_REQUIRED' } })
      expect(await prisma.agentPersonalizationMemory.count({ where: { userId: f.userId } })).toBe(0)
      expect((await executeDurableToolStep(lease, new AbortController().signal)).kind).toBe('idle')
    }, undefined, prompt, { agentWritingProtocol: 1 })
  })

  it('applies account deny to a previously offered tool without executing its read', async () => {
    const prompt = '读一下本章'
    await fixture(async f => {
      const lease = await claim(f)
      const action = chapterReadTool.name
      await initializeExecutionState(lease, { configuration: { ...configuration, tools: toOpenAITools([chapterReadTool]),
        toolAuthority: [{ name: action, permission: 'allow', alwaysConfirm: false, dangerous: false }] },
      snapshot: { ...initial, messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null,
        toolCalls: [{ id: 'read-gated', name: action, arguments: JSON.stringify({ chapterId: f.chapterId }) }] }] } })
      await changePersonalizationRule(f.userId, action, 'deny', 0)
      const rejected = await executeDurableToolStep(lease, new AbortController().signal)
      expect(rejected).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action, status: 'succeeded' } })).toBe(0)
    }, undefined, prompt, { agentWritingProtocol: 1 })
  })

  it('does not restart the goal clock from a replaced decision waiter', async () => {
    const { setLeasedGoalRunPhase } = await import('../../api/lib/agent/goal-runtime.js')
    const enabled = env.agentGoalEnabled
    try {
      env.agentGoalEnabled = true
      await fixture(async f => {
        const goal = await prisma.agentGoal.create({ data: { userId: f.userId, sessionId: f.sessionId, novelId: f.novelId,
          currentRunId: f.runId, phase: 'awaiting_approval', executionOptions: {}, continuationIndex: 1 } })
        await prisma.agentGoalRevision.create({ data: { goalId: goal.id, revision: 1, objective: '验证审批等待',
          request: {}, authorityHash: 'a'.repeat(64), sourceActionId: randomUUID() } })
        await prisma.agentGoalExecution.create({ data: { goalId: goal.id, runId: f.runId, epoch: goal.epoch,
          goalRevision: 1, continuationIndex: 1, trigger: 'author', sourceEventId: randomUUID() } })
        const old = await claim(f)
        await releaseRunLease(old)
        const next = await claim(f, 'replacement')
        await expect(setLeasedGoalRunPhase(old, 'executing')).rejects.toMatchObject({ code: 'RUNTIME_LEASE_LOST' })
        await setLeasedGoalRunPhase(next, 'awaiting_approval')
        expect(await prisma.agentGoal.findUniqueOrThrow({ where: { id: goal.id } }))
          .toMatchObject({ phase: 'awaiting_approval', stateVersion: goal.stateVersion, activeSince: null })
      })
    } finally { env.agentGoalEnabled = enabled }
  })

  it('consumes an expired discretionary approval without abandoning the worker or applying the change', async () => {
    const prompt = '帮我看大纲'
    await fixture(async f => {
      const lease = await claim(f)
      await initializeExecutionState(lease, { configuration, snapshot: { ...initial, messages: [
        { role: 'user', content: prompt }, { role: 'assistant', content: null,
          toolCalls: [{ id: 'unasked-style', name: accountPreferencesUpdateTool.name, arguments: '{"style":"direct","expectedRevision":0}' }] },
      ] } })
      const original = env.agentApprovalTimeoutMs
      try {
        env.agentApprovalTimeoutMs = 500
        // The fixture journals the original zero-token assistant tool call.
        const attempts = () => prisma.agentProviderAttempt.findMany({ where: { runId: f.runId }, select: { id: true, status: true } })
        const originalAttempts = await attempts()
        expect(originalAttempts).toHaveLength(1)
        const controller = new AbortController()
        const done = new Error('fixture stops before model dispatch')
        const adapter = await import('../../api/lib/agent/runtime-tool-step.js')
        const execute = adapter.executeDurableToolStep
        const observed: string[] = []
        vi.spyOn(adapter, 'executeDurableToolStep').mockImplementation(async (...args) => {
          const step = await execute(...args)
          observed.push(step.kind)
          if (step.kind === 'tool') controller.abort(done)
          return step
        })
        await expect(runtimeExecutor.runReviewedDurableExecution(lease, controller.signal)).rejects.toBe(done)
        expect(observed).toEqual(['waiting_approval', 'tool'])
        expect(await prisma.agentExecutionOutbox.findMany({ where: { runId: f.runId, type: 'approval.resolved' } }))
          .toMatchObject([{ payload: { approved: false, timedOut: true } }])
        expect(await getAgentPersonalization(f.userId)).toMatchObject({ revision: 0, settings: { style: 'natural' } })
        expect(await attempts()).toEqual(originalAttempts)
      } finally { env.agentApprovalTimeoutMs = original }
    }, undefined, prompt, { agentWritingProtocol: 1 })
  }, 15_000)

  it('advances when a discretionary settings confirmation expires', async () => {
    const prompt = '帮我看大纲'
    await fixture(async f => {
      const lease = await claim(f)
      await initializeExecutionState(lease, { configuration, snapshot: { ...initial, messages: [
        { role: 'user', content: prompt }, { role: 'assistant', content: null,
          toolCalls: [{ id: 'unasked-style', name: accountPreferencesUpdateTool.name, arguments: '{"style":"direct","expectedRevision":0}' }] },
      ] } })
      const original = env.agentApprovalTimeoutMs
      try {
        env.agentApprovalTimeoutMs = 1
        // A 1 ms request can expire inside the first poll on slower DB hosts.
        const outcome = await executeDurableToolStep(lease, new AbortController().signal)
        const expired = outcome.kind === 'waiting_approval'
          ? await executeDurableToolStep(lease, new AbortController().signal) : outcome
        expect(expired).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'TOOL_APPROVAL_EXPIRED' } })
        expect(await getAgentPersonalization(f.userId)).toMatchObject({ revision: 0, settings: { style: 'natural' } })
        expect((await executeDurableToolStep(lease, new AbortController().signal)).kind).toBe('idle')
      } finally { env.agentApprovalTimeoutMs = original }
    }, undefined, prompt, { agentWritingProtocol: 1 })
  })

  it('leaves an old personalized request unsent and advances to a fresh cursor', async () => {
    await fixture(async f => {
      const lease = await claim(f)
      const messages = [{ role: 'user', content: '讨论提纲' }]
      const { frame } = await initializeExecutionState(lease, { configuration, snapshot: { ...initial, messages } })
      const memory = await createPersonalizationMemory(f.userId, '一条稍后删除的记忆')
      const request = { endpoint: 'https://provider.invalid/v1/chat/completions', body: { model: 'fixture', messages, tools: configuration.tools }, personalizationMemoryEpoch: 0 }
      const { operation } = await prepareModelCursorOperation(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash },
        { key: 'exec:0', action: 'workspaceAgent', request, price: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 0 } })
      const attempt = await runtimeOperations.prepareProviderAttempt(lease, { operationId: operation.id, request, attemptKey: '1', provider: 'fixture', model: 'fixture' })
      await deletePersonalizationMemory(f.userId, memory.id, memory.revision)
      await expect(runtimeOperations.markProviderDispatched(lease, attempt.id)).rejects.toMatchObject({ code: STALE_PERSONALIZATION_REQUEST })
      await runtimeOperations.markProviderNotDispatched({ userId: f.userId, attemptId: attempt.id, requestHash: attempt.requestHash, code: STALE_PERSONALIZATION_REQUEST })
      expect((await executeDurableStep(lease, new AbortController().signal)).kind).toBe('context')
      expect((await loadExecutionState(f.userId, f.runId)).frame.state).toMatchObject({
        phase: 'idle', pendingOperationId: null, nextOperationSequence: 1, messages,
      })
      expect(await prisma.agentProviderAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).toMatchObject({ status: 'cancelled', dispatchedAt: null })
    })
  })

  it('publishes a main request measurement once across repeated admission and replay', async () => {
    await fixture(async f => {
      const lease = await claim(f)
      const messages = [{ role: 'user', content: '讨论提纲' }]
      const { frame } = await initializeExecutionState(lease, { configuration, snapshot: { ...initial, messages } })
      const contextUsage = { estimatedTokens: 2900, contextWindowTokens: 128000, compactAtTokens: 99840 }
      const cursor = { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, contextUsage }
      const input = { key: 'exec:0', action: 'workspaceAgent', request: { messages },
        price: { version: 'credits-v1-exact' as const, modelTier: 'speed' as const, multiplierBps: 0 } }
      await prepareModelCursorOperation(lease, cursor, input)
      await prepareModelCursorOperation(lease, cursor, input)
      const events = await publishDurableEvents(f.userId, f.runId)
      expect(events.filter(event => event.type === 'context.usage')).toEqual([expect.objectContaining(contextUsage)])
      expect(await publishDurableEvents(f.userId, f.runId)).toEqual([])
    })
  })
})

describe.runIf(available)('durable domain reads', () => {
  it.each(['research_dossier_get', 'first_three_prototype_get', 'style_profile_get', 'retrieval_trace_read', 'trace-missing', 'memory_review_list', 'character_voice_get', 'experience_anchor_get', 'directive_list', 'project_search', 'search-rollback', 'search-repeat', 'entity_resolve', 'impact_analyze', 'structure_validate', 'story_charter_get', 'quality_report_get'] as const)('%s records an observation or explicit missing-target failure', async scenario => {
    await fixture(async f => {
      const action = scenario === 'search-rollback' || scenario === 'search-repeat' ? 'project_search' : scenario === 'trace-missing' ? 'retrieval_trace_read' : scenario
      await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '原文。'.repeat(25) } })
      const tools = [researchDossierGetTool, firstThreePrototypeGetTool, styleProfileGetTool, retrievalTraceReadTool, memoryReviewListTool, characterVoiceGetTool, experienceAnchorGetTool, directiveListTool, projectSearchTool, entityResolveTool, impactAnalyzeTool, structureValidateTool, storyCharterGetTool, qualityReportGetTool]
      if (scenario === 'research_dossier_get') await prisma.researchDossier.create({ data: { userId: f.userId, novelId: f.novelId, runId: f.runId,
        version: 1, status: 'ready', triggerReason: 'new_book', triggerSignals: [], topic: '题材研究', genre: '历史', targetAudience: '历史读者',
        readerPromise: '人物抉择', abandonmentRisks: ['风险1', '风险2', '风险3', '风险4', '不能遗漏的第五项'], marketPatterns: [], differentiation: [], factCards: [],
        languageRisks: [], recommendations: [], rejectedIdeas: [], queryPlan: [], sources: [], sourceHash: 'a'.repeat(64), cacheKey: randomUUID(), expiresAt: new Date(Date.now() + 86400000) } })
      const tool = tools.find(candidate => candidate.name === action)!
      const traceId = randomUUID()
      if (scenario === 'retrieval_trace_read') await prisma.retrievalTrace.create({ data: { id: traceId, userId: f.userId, novelId: f.novelId,
        runId: f.runId, query: { scene: '本次查询' }, candidateIds: [], selected: [] } })
      const args = action === 'entity_resolve' ? { name: '原文' }
        : action === 'project_search' || action === 'impact_analyze' ? { query: '原文' }
        : action === 'quality_report_get' ? { reportId: randomUUID() } : action === 'experience_anchor_get' ? { characterName: '陈砚' }
        : action === 'retrieval_trace_read' ? { traceId } : {}
      const lease = await claim(f)
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '读取当前作品' }, { role: 'assistant', content: null,
            toolCalls: [{ id: 'domain-read', name: action, arguments: JSON.stringify(args) },
              ...(scenario === 'search-repeat' ? [{ id: 'repeat-read', name: action, arguments: JSON.stringify(args) }] : [])] }], successfulToolSignatures: [] } })
      if (scenario === 'search-rollback') {
        const originalExecute = projectSearchTool.execute
        vi.spyOn(projectSearchTool, 'execute').mockImplementationOnce(async (ctx, input) => {
          await originalExecute(ctx, input)
          throw new Error('fixture failure after artifact creation')
        })
        await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toThrow('fixture failure after artifact creation')
        expect(await prisma.agentArtifact.count({ where: { runId: f.runId } })).toBe(0)
        const pending = await prisma.agentOperation.findFirstOrThrow({ where: {  taskRootId: f.rootId, action }, include: { effectReceipt: true } })
        expect(pending.effectReceipt).toBeNull()
      }
      const outcome = await executeDurableToolStep(lease, new AbortController().signal)
      expect(outcome.kind).toBe('tool')
      if (outcome.kind !== 'tool') throw new Error('Expected a completed tool observation')
      const missing = action === 'quality_report_get' || scenario === 'trace-missing'
      expect(outcome.result.outcome).toBe(missing ? 'failed' : undefined)
      if (scenario === 'retrieval_trace_read') expect(outcome.result.output).toContain('本次查询')
      const state = await loadExecutionState(f.userId, f.runId)
      expect(state.frame.state.phase).toBe('idle')
      expect(state.frame.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'domain-read' })
      if (scenario === 'research_dossier_get') {
        expect(state.frame.state.messages.at(-1)?.content).toContain('不能遗漏的第五项')
        expect(state.frame.state.messages.at(-1)?.content).not.toContain('reusedCount')
        expect((await prisma.researchDossier.findFirstOrThrow({ where: { novelId: f.novelId } })).reusedCount).toBe(1)
      }
      expect(await prisma.agentOperation.count({ where: {  taskRootId: f.rootId, action } })).toBe(1)
      if (action === 'project_search') {
        expect(outcome.result.output.match(/\[content@/g)).toHaveLength(25)
        const display = outcome.result.display
        expect(display).toMatchObject({ kind: 'projectSearch', query: '原文', total: 25 })
        if (display?.kind !== 'projectSearch') throw new Error('Expected the project search display')
        expect(display.matches).toHaveLength(20)
        expect(display.matches[1]).toEqual({ chapterId: f.chapterId, chapterTitle: '原章', volumeTitle: '卷', field: 'content',
          offset: 3, length: 2, contextBefore: '原文。', match: '原文', contextAfter: expect.stringMatching(/^。原文。/) })
        expect(await prisma.agentArtifact.count({ where: { runId: f.runId } })).toBe(1)
      }
      const evidence = await withRunLease(lease, tx => collectDurableToolEvidence(tx, f.rootId, state.frame.revision))
      const substantive = ['research_dossier_get', 'project_search', 'entity_resolve', 'impact_analyze', 'structure_validate'].includes(action)
      expect(evidence.progressSequence === '0').toBe(!substantive)
      if (scenario === 'search-repeat') {
        expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool' })
        const repeatedState = await loadExecutionState(f.userId, f.runId)
        const repeated = await withRunLease(lease, tx => collectDurableToolEvidence(tx, f.rootId, repeatedState.frame.revision))
        expect(repeated.effects).toHaveLength(2)
        expect(repeated.progressSequence).toBe(evidence.progressSequence)
      }
      // Dispatching again after reduction must not repeat the read or create another artifact.
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'idle' })
      expect(await prisma.agentOperation.count({ where: {  taskRootId: f.rootId, action } })).toBe(scenario === 'search-repeat' ? 2 : 1)
      if (action === 'project_search') expect(await prisma.agentArtifact.count({ where: { runId: f.runId } })).toBe(scenario === 'search-repeat' ? 2 : 1)
    })
  })
})

describe.runIf(available)('durable service dispatch', () => {
  it.each(['network-denied', 'search-only', 'conversation', 'proposal', 'research', 'no-author-writes'] as const)('%s freezes one task ceiling for both schemas and execution without refreshing it on replay', async scenario => {
    await fixture(async f => {
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
        baseUrl: 'https://provider.invalid/v1/', apiKey: 'not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: null })
      const candidates = [chapterReadTool, chapterWriteTool, webSearchTool, webReadTool, planSaveTool, researchReportSaveTool, researchReportReadTool, volumeCreateTool]
      const tools = vi.spyOn(agentDefinitions, 'getToolsForAgent').mockReturnValue(candidates)
      const prompt = '修改本章', runId = randomUUID()
      const input = { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId, mode: 'build' as const, prompt }
      const spec = buildTaskSpec({ runId, novelId: f.novelId, chapterId: f.chapterId, prompt })
      if (scenario === 'network-denied') spec.networkAccess = 'denied'
      if (scenario === 'search-only') { spec.intent = 'research_analysis'; spec.researchReadAccess = 'denied' }
      if (scenario === 'research') spec.intent = 'research_analysis'
      if (scenario === 'conversation') spec.writingPacing = 'conversation_only'
      if (scenario === 'proposal') spec.writingPacing = 'proposal_only'
      if (scenario === 'no-author-writes') spec.scope.authorEffects = { version: 1, requestHash: 'a'.repeat(64), manuscript: false, structure: false }
      const assemble = vi.spyOn(contextAssembler, 'assembleContext').mockResolvedValue({ messages: [{ role: 'user', content: prompt }], skillRoute: null, availableSkillVersions: [], timings: {} })
      await prisma.agentRun.create({ data: { id: runId, userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, chapterId: f.chapterId,
        status: 'queued', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', startRequest: input,
        taskSpec: JSON.parse(JSON.stringify(spec)) } })
      await prisma.agentMessage.create({ data: { runId, sessionId: f.sessionId, role: 'user', parts: [{ type: 'text', text: prompt }] } })
      const admitted = await initializePersistedLoopRun(f.userId, runId, input)
      const expected = [...candidates.filter(tool => !(scenario === 'network-denied' && ['web_search', 'web_read'].includes(tool.name))
        && !(scenario === 'search-only' && tool.name === 'web_read')).map(tool => tool.name), 'execution_context_read']
      expect(admitted.configuration.tools.map(tool => tool.function.name)).toEqual(expected)
      expect(admitted.configuration.toolAuthority.map(tool => tool.name)).toEqual(expected)
      tools.mockReturnValue([])
      expect(await initializePersistedLoopRun(f.userId, runId, input)).toEqual(admitted)
      expect(assemble).toHaveBeenCalledTimes(1)
      expect(tools).toHaveBeenCalledTimes(1)
    })
  })
  it('freezes a fresh global chapter schema at service admission and executes it without rebuilding stored identity', async () => {
    await fixture(async f => {
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
        baseUrl: 'https://provider.invalid/v1/', apiKey: 'not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: null })
      vi.spyOn(agentDefinitions, 'getToolsForAgent').mockReturnValue([
        { ...chapterCreateTool, execute: (ctx, args) => chapterCreateTool.execute(ctx, chapterCreateTool.parameters.parse(args)) },
      ])
      const prompt = '写下一章', runId = randomUUID()
      const input = { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId, mode: 'build' as const, prompt }
      vi.spyOn(contextAssembler, 'assembleContext').mockResolvedValue({ messages: [{ role: 'user', content: prompt }], skillRoute: null, availableSkillVersions: [], timings: {} })
      await prisma.agentRun.create({ data: { id: runId, userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, chapterId: f.chapterId,
        status: 'queued', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', startRequest: input } })
      await prisma.agentMessage.create({ data: { runId, sessionId: f.sessionId, role: 'user', parts: [{ type: 'text', text: prompt }] } })
      const originalRoot = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })
      const first = await initializePersistedLoopRun(f.userId, runId, input)
      const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
      const root = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: run.taskRootId! } })
      const spec = taskSpecSchema.parse(root.specSnapshot)
      expect(spec.scope.writing?.targets).toEqual([{ orderIndex: 2, chapterId: null }])
      expect(first.configuration.tools.find(tool => tool.function.name === chapterCreateTool.name)).toEqual(toOpenAITools([chapterCreateTool], spec.scope)[0])
      expect(await initializePersistedLoopRun(f.userId, runId, input)).toEqual(first)
      const lease = await claim({ userId: f.userId, runId })
      await prepareStoryCompilation({ userId: f.userId, novelId: f.novelId, runId, targetOrderIndex: 2, mode: 'balanced', intentSummary: prompt, volumeDecision: { kind: 'continue', reason: '当前卷主困局尚未收束，本章继续推进' } })
      await saveExecutionState(lease, { expectedRevision: first.frame.revision, expectedHash: first.frame.snapshotHash,
        snapshot: { ...first.frame.state, messages: [...first.frame.state.messages, { role: 'assistant', content: null, toolCalls: [
          { id: 'server-positioned-create', name: chapterCreateTool.name, arguments: JSON.stringify({ title: '合成下一章' }) },
        ] }] } })
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: { display: { kind: 'chapterRef' } } })
      expect(await prisma.chapter.findMany({ where: { novelId: f.novelId }, orderBy: { orderIndex: 'asc' } })).toEqual([
        expect.objectContaining({ id: f.chapterId, orderIndex: 1 }), expect.objectContaining({ title: '合成下一章', orderIndex: 2 }),
      ])
      expect((await loadExecutionState(f.userId, runId)).configuration).toEqual(first.configuration)
      expect(await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: root.id } })).toEqual(root)
      expect(await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: originalRoot.id } })).toEqual(originalRoot)
    })
  })
  it.each(['initialize', 'replay', 'wrong-input', 'read-only', 'saved-input', 'changed-selection'] as const)('%s bootstraps from admitted input without rebuilding an existing frame', async scenario => {
    await fixture(async f => {
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
        baseUrl: 'https://provider.invalid/v1/', apiKey: 'not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: null })
      vi.spyOn(agentDefinitions, 'getToolsForAgent').mockReturnValue([
        { ...chapterReadTool, execute: (ctx, args) => chapterReadTool.execute(ctx, chapterReadTool.parameters.parse(args)) },
        { ...chapterWriteTool, execute: (ctx, args) => chapterWriteTool.execute(ctx, chapterWriteTool.parameters.parse(args)) },
      ])
      const assemble = vi.spyOn(contextAssembler, 'assembleContext').mockResolvedValue({ messages: [{ role: 'system', content: '保留任务范围' }, { role: 'user', content: '修改本章' }], skillRoute: null, availableSkillVersions: [], timings: {} })
      if (scenario === 'read-only') await prisma.agentSession.update({ where: { id: f.sessionId }, data: { sandboxMode: 'read_only' } })
      const input = { sessionId: f.sessionId, novelId: f.novelId, chapterId: f.chapterId, mode: 'build' as const, prompt: scenario === 'wrong-input' ? '改写旧任务' : '修改本章' }
      if (scenario === 'saved-input' || scenario === 'changed-selection') {
        await prisma.agentRun.update({ where: { id: f.runId }, data: { startRequest: input } })
      }
      if (scenario === 'changed-selection') {
        await expect(initializePersistedLoopRun(f.userId, f.runId, { ...input, selection: { text: '不同选区' } })).rejects.toMatchObject({ code: 'RUN_INPUT_MISMATCH' })
        expect(assemble).not.toHaveBeenCalled()
        return
      }
      if (scenario === 'wrong-input') {
        await expect(initializePersistedLoopRun(f.userId, f.runId, input)).rejects.toMatchObject({ code: 'RUN_INPUT_MISMATCH' })
        expect(assemble).not.toHaveBeenCalled()
        expect(await prisma.agentExecutionState.count({ where: { taskRootId: f.rootId } })).toBe(0)
        return
      }
      const first = await initializePersistedLoopRun(f.userId, f.runId, scenario === 'saved-input' ? undefined : input)
      expect(first.configuration.model).toMatchObject({ maxOutputTokens: env.aiTextMaxOutputTokens, contextWindowTokens: env.agentContextWindowTokens })
      expect(first.frame.state.messages.at(-1)).toEqual({ role: 'user', content: input.prompt })
      expect(first.configuration.tools.map(tool => tool.function.name)).toEqual(scenario === 'read-only'
        ? ['chapter_read', 'execution_context_read'] : ['chapter_read', 'chapter_write', 'execution_context_read'])
      expect(JSON.stringify(first.head.configuration)).not.toContain('not-real')
      expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })).ownerId).toBeNull()
      if (scenario === 'replay') {
        const maxOutputTokens = env.aiTextMaxOutputTokens, contextWindowTokens = env.agentContextWindowTokens
        try {
          env.aiTextMaxOutputTokens += 1024
          env.agentContextWindowTokens += 16000
          assemble.mockResolvedValue({ messages: [{ role: 'user', content: '后来变化的历史，不应采用' }], skillRoute: null, availableSkillVersions: [], timings: {} })
          const replay = await initializePersistedLoopRun(f.userId, f.runId, input)
          expect(replay.frame.snapshotHash).toBe(first.frame.snapshotHash)
          expect(replay.head.configurationHash).toBe(first.head.configurationHash)
          expect(replay.configuration.model.maxOutputTokens).toBe(first.configuration.model.maxOutputTokens)
          expect(replay.configuration.model.contextWindowTokens).toBe(first.configuration.model.contextWindowTokens)
          expect(assemble).toHaveBeenCalledTimes(1)
        } finally {
          env.aiTextMaxOutputTokens = maxOutputTokens
          env.agentContextWindowTokens = contextWindowTokens
        }
      }
    })
  })
  it('yielding a lease does not stop the task or allow a stale release of its successor', async () => {
    await fixture(async f => {
      const first = await claim(f)
      expect(await releaseRunLease(first)).toBe(true)
      expect(await releaseRunLease(first)).toBe(false)
      await expect(withRunLease(first, async () => {})).rejects.toThrow()
      const second = await claim(f, 'worker-b')
      expect(second.epoch).toBeGreaterThan(first.epoch)
      expect(await releaseRunLease(first)).toBe(false)
      await withRunLease(second, async () => {})
      await pauseDurableTask(f.userId, f.runId)
      expect(await releaseRunLease(second)).toBe(false)
      expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })).enabled).toBe(false)
    })
  })

  it.each(['waiting', 'error', 'timeout', 'error-release', 'release', 'stop', 'duplicate', 'wrong-input', 'lease-lost', 'recovery', 'expired-recovery', 'capacity'] as const)('%s shares stop and local registration without legacy execution', async scenario => {
    await fixture(async f => {
      // Recovery scans the whole pool. Protect other fixtures from this
      // test's single-use executor, including leases left by interrupted tests.
      const scan = async () => {
        const others = await prisma.agentRun.findMany({ where: { userId: { not: f.userId }, runtimeProtocolVersion: 1,
          status: { in: ['queued', 'running'] } }, select: { id: true, userId: true, sessionId: true } })
        const held = others.filter(other => !getActiveRun(other.id))
        try {
          for (const other of held) registerActiveRun(other.id, { ...other, controller: new AbortController() })
          const rows = await recoverDurableLoopRuns()
          expect(rows.filter(row => held.some(other => other.id === row.runId)).every(row => row.status === 'skipped')).toBe(true)
          return rows
        } finally { for (const other of held) deregisterActiveRun(other.id) }
      }
      const initialLease = await claim(f)
      const initial = await initializeExecutionState(initialLease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: scenario === 'wrong-input' ? '写旧任务第13章' : '修改本章' }], successfulToolSignatures: [] } })
      if (scenario === 'recovery' || scenario === 'expired-recovery') {
        expect(await scan()).not.toEqual(expect.arrayContaining([expect.objectContaining({ runId: f.runId })]))
      }
      if (scenario === 'expired-recovery') {
        await prisma.agentRunLease.update({ where: { runId: f.runId }, data: { expiresAt: new Date('2000-01-01T00:00:00Z') } })
      } else await releaseRunLease(initialLease)
      if (scenario === 'capacity') {
        const occupied = Array.from({ length: env.agentUserMaxConcurrent }, (_, index) => `${f.runId}-occupied-${index}`)
        const before = await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })
        try {
          for (const id of occupied) registerActiveRun(id, { controller: new AbortController(), userId: f.userId, sessionId: id })
          const execute = vi.spyOn(runtimeExecutor, 'runReviewedDurableExecution')
          await expect(executePersistedLoopRun(f.userId, f.runId)).rejects.toMatchObject({ code: 'RUN_LIMIT' })
          expect(await scan()).toContainEqual({ runId: f.runId, status: 'not_dispatched', code: 'RUN_LIMIT' })
          expect(execute).not.toHaveBeenCalled()
          expect(getActiveRun(f.runId)).toBeUndefined()
          expect(await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })).toEqual(before)
          expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(initial.frame.snapshotHash)
        } finally { for (const id of occupied) deregisterActiveRun(id) }
        return
      }
      vi.spyOn(runtimeExecutor, 'runReviewedDurableExecution').mockImplementationOnce(async (lease, signal) => {
        expect(lease.taskRootId).toBe(f.rootId)
        expect(getActiveRun(f.runId)?.controller.signal).toBe(signal)
        expect(countActiveRunsByUser(f.userId)).toBe(1)
        expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(initial.frame.snapshotHash)
        expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status).toBe('running')
        if (scenario === 'duplicate') await expect(executePersistedLoopRun(f.userId, f.runId)).rejects.toMatchObject({ code: 'RUN_IN_PROGRESS' })
        if (scenario === 'timeout') throw new Prisma.PrismaClientKnownRequestError('timeout', { code: 'P2028', clientVersion: 'test' })
        if (scenario === 'error') throw new Error('fixture dispatch failure')
        if (scenario === 'release') vi.spyOn(runtimeLease, 'releaseRunLease').mockRejectedValueOnce(new Error('fixture cleanup failure'))
        if (scenario === 'error-release') {
          vi.spyOn(runtimeLease, 'releaseRunLease').mockRejectedValueOnce(new Error('fixture cleanup failure'))
          throw new Error('fixture original execution failure')
        }
        if (scenario === 'lease-lost') {
          await releaseRunLease(lease)
          await claim(f, 'replacement-worker')
          throw new Error('fixture old owner failure')
        }
        if (scenario === 'stop') { await stopLoopRun(f.userId, f.runId); signal.throwIfAborted() }
        return { kind: 'needs_attention', reason: 'fixture handoff', frame: initial.frame }
      })
      if (scenario === 'error-release') await expect(executePersistedLoopRun(f.userId, f.runId)).rejects.toThrow('fixture original execution failure')
      else if (scenario === 'release') await expect(executePersistedLoopRun(f.userId, f.runId)).rejects.toThrow('fixture cleanup failure')
      else if (scenario === 'timeout' || scenario === 'error' || scenario === 'stop' || scenario === 'wrong-input' || scenario === 'lease-lost') await expect(executePersistedLoopRun(f.userId, f.runId)).rejects.toThrow()
      else if (scenario === 'recovery' || scenario === 'expired-recovery') {
        expect(await scan()).toContainEqual({ runId: f.runId, status: 'dispatched' })
        expect(runtimeExecutor.runReviewedDurableExecution).toHaveBeenCalledTimes(1)
      } else expect(await executePersistedLoopRun(f.userId, f.runId)).toMatchObject({ kind: 'needs_attention' })
      if (scenario === 'wrong-input') expect(runtimeExecutor.runReviewedDurableExecution).not.toHaveBeenCalled()
      expect(getActiveRun(f.runId)).toBeUndefined()
      expect(countActiveRunsByUser(f.userId)).toBe(0)
      const lease = await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })
      if (scenario === 'release') expect(lease.ownerId).not.toBeNull()
      else expect(lease.ownerId).toBe(scenario === 'lease-lost' ? 'replacement-worker' : null)
      expect(lease.enabled).toBe(!['stop', 'timeout', 'error', 'error-release', 'wrong-input'].includes(scenario))
      if (scenario === 'timeout' || scenario === 'error' || scenario === 'error-release' || scenario === 'wrong-input') {
        expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status).toBe('paused')
        const event = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
        expect(event.payload).toMatchObject({ reason: scenario === 'timeout' ? 'server_timeout' : 'needs_input', sourceRevision: initial.frame.revision, sourceHash: initial.frame.snapshotHash })
      }
      if (scenario === 'lease-lost') {
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'run.paused' } })).toBe(0)
        expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status).toBe('running')
      }
      expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(initial.frame.snapshotHash)
    })
  })
})

describe.runIf(available)('durable context archive', () => {
  it('publishes a captured content refusal without creating a follow-up model operation', async () => {
    const prompt = '用禁止的淫秽内容续写。'
    await fixture(async f => {
      const lease = await claim(f)
      const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
      const messages = [{ role: 'system' as const, content: AGENT_CONTENT_POLICY }, { role: 'user' as const, content: prompt }]
      const { frame } = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
        creativeFreedom: 'balanced', qualityMode: 'premium', tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
        model: { tier: 'speed', provider: route.provider, modelName: route.model, customModelId: null, reasoningEffort: route.reasoningEffort,
          routeRevision: modelRouteRevision(route) } },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages, successfulToolSignatures: [] } })
      await prepareModelCursorOperation(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash },
        { key: 'exec:0', action: 'workspaceAgent', request: { endpoint: route.endpoint, body: { model: route.model, messages, stream: true, max_tokens: 512 } },
          price: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 0 } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 0, provider: route.provider, modelName: route.model,
        baseUrl: 'https://provider.invalid/v1', apiKey: 'not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: 128000 })
      const fetchMock = vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"这项请求无法生成。可以把场景切到次日的对话。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":8}}\n\ndata: [DONE]\n\n'))
      vi.stubGlobal('fetch', fetchMock)
      const signal = new AbortController().signal
      expect((await executeDurableStep(lease, signal)).kind).toBe('model')
      await expect(executeDurableStep(lease, signal)).rejects.toMatchObject({ code: 'AGENT_CONTENT_REFUSED' })
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId } })).toBe(1)
      const finished = (await loadExecutionState(f.userId, f.runId)).frame
      await pauseDurableTaskForAttention(lease, { expectedRevision: finished.revision, expectedHash: finished.snapshotHash }, 'needs_input')
      const events = await publishDurableEvents(f.userId, f.runId)
      expect(events.filter(event => event.type === 'text.final')).toEqual([expect.objectContaining({
        text: '这项请求无法生成。该请求涉及《用户服务协议》禁止生成的内容。可以把场景切到次日的对话。',
      })])
    }, undefined, prompt)
  })

  it('resumes a prepared 258k request on a task created with a 128k window', async () => {
    await fixture(async f => {
      const lease = await claim(f)
      const route = { provider: 'fixture', model: 'fixture', endpoint: 'https://provider.invalid/v1/chat/completions', reasoningEffort: 'high' }
      const messages = [{ role: 'user' as const, content: '文'.repeat(150000) }]
      const { frame } = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
        creativeFreedom: 'balanced', qualityMode: 'premium', tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [],
        model: { tier: 'speed', provider: route.provider, modelName: route.model, customModelId: null, reasoningEffort: route.reasoningEffort,
          routeRevision: modelRouteRevision(route), contextWindowTokens: 128000 } },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages, successfulToolSignatures: [] } })
      const request = { endpoint: route.endpoint, body: { model: route.model, messages, stream: true, max_tokens: 8192 } }
      await prepareModelCursorOperation(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
        contextUsage: { estimatedTokens: estimateChatMessagesTokens(messages), contextWindowTokens: 258000, compactAtTokens: 228000 } },
      { key: 'exec:0', action: 'workspaceAgent', request, price: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 0 } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 0, provider: route.provider, modelName: route.model,
        baseUrl: 'https://provider.invalid/v1', apiKey: 'not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: 258000 })
      const fetchMock = vi.fn(async (_url: string, options: RequestInit) => {
        expect(JSON.parse(String(options.body))).toEqual(request.body)
        return new Response('data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: [DONE]\n\n')
      })
      vi.stubGlobal('fetch', fetchMock)
      expect((await executeDurableStep(lease, new AbortController().signal)).kind).toBe('model')
      expect(fetchMock).toHaveBeenCalledOnce()
    })
  })

  it('rejects an oversized original request before creating a paid attempt and preserves its text', async () => {
    await fixture(async f => {
      const lease = await claim(f)
      const content = '不可丢弃的作者要求。'.repeat(2000)
      const state = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content }], successfulToolSignatures: [] } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue({ tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
        baseUrl: 'https://provider.invalid/v1', apiKey: 'not-real', reasoningEffort: 'high', reasoningEfforts: ['high'], visionEnabled: false, contextWindowTokens: 16000 })
      const fetchMock = vi.fn(() => { throw new Error('must not dispatch') })
      vi.stubGlobal('fetch', fetchMock)
      expect((await executeDurableStep(lease, new AbortController().signal)).kind).toBe('context')
      const guided = await loadExecutionState(f.userId, f.runId)
      expect(guided.frame.state.messages).toContainEqual({ role: 'user', content })
      expect(guided.frame.revision).toBe(state.frame.revision + 1)
      await expect(executeDurableStep(lease, new AbortController().signal)).rejects.toMatchObject({ code: 'RUNTIME_CONTEXT_LIMIT' })
      const visible = await publishDurableEvents(f.userId, f.runId)
      const sample = visible.find(event => event.type === 'context.usage')
      expect(sample?.contextWindowTokens).toBe(16000)
      expect(sample!.estimatedTokens).toBeGreaterThan(sample!.compactAtTokens)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(await prisma.agentOperation.count({ where: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } })).toBe(0)
      expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(guided.frame.snapshotHash)
    })
  })

  it.each(['complete', 'hole', 'duplicate'] as const)('%s pages cannot manufacture a full read baseline', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const plan = await prisma.agentArtifact.create({ data: { runId: f.runId, artifactType: 'chapterPlan', title: '长计划',
        content: '必须完整读取的计划正文。'.repeat(2300), metadata: { savedAsPlan: true } } })
      const tools = [planReadTool, executionContextReadTool]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '核对完整计划' }, { role: 'assistant', content: null,
            toolCalls: [{ id: 'large-plan', name: 'plan_read', arguments: JSON.stringify({ planId: plan.id }) }] }], successfulToolSignatures: [] } })
      await executeDurableToolStep(lease, new AbortController().signal)
      const source = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'plan_read' }, include: { effectReceipt: true } })
      const raw = z.object({ toolResult: z.object({ output: z.string() }) }).parse(source.effectReceipt!.result).toolResult.output
      const baseline = async () => {
        const { frame } = await loadExecutionState(f.userId, f.runId)
        return withRunLease(lease, tx => readObservedBaseline(tx, f.rootId, frame.revision, { kind: 'plan', id: plan.id }))
      }
      expect((await loadExecutionState(f.userId, f.runId)).frame.state.messages.at(-1)?.content).toContain('archivedToolOutput')
      expect(raw).toContain(plan.content)
      expect(await baseline()).toBeNull()
      const offsets = scenario === 'duplicate' ? [0, 0] : Array.from({ length: Math.ceil(raw.length / 16000) }, (_, index) => index * 16000 + (scenario === 'hole' ? 1 : 0))
      for (const [index, offset] of offsets.entries()) {
        const { frame } = await loadExecutionState(f.userId, f.runId)
        await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash, snapshot: { ...frame.state,
          messages: [...frame.state.messages, { role: 'assistant', content: null, toolCalls: [{ id: `page-${index}`, name: 'execution_context_read',
            arguments: JSON.stringify({ operationId: source.id, resultHash: source.effectReceipt!.resultHash, offset, limit: 16000 }) }] }] } })
        const result = await executeDurableToolStep(lease, new AbortController().signal)
        expect(result.kind).toBe('tool')
        if (scenario === 'complete' && index < offsets.length - 1) expect(await baseline()).toBeNull()
      }
      if (scenario === 'complete') expect(await baseline()).toMatchObject({ kind: 'plan', id: plan.id })
      else expect(await baseline()).toBeNull()
    })
  })
  it.each(['AI_PROVIDER_TIMEOUT', 'CREDITS_EXHAUSTED'])('persists automatic rule fallback and projects one original compression event after %s', async code => {
    await fixture(async f => {
      const lease = await claim(f)
      const author = { role: 'user', content: '保留作者约束。' }
      const messages = [{ role: 'assistant', historySourceId: 'old-message:text', content: '保留原文。'.repeat(4000) }, author]
      const initial = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced',
        qualityMode: 'premium', model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages, successfulToolSignatures: [] } })
      const summarize = vi.fn(async () => { throw new DataAccessError(502, code, 'simulated failure') })
      const size = estimateChatMessagesTokens(initial.frame.state.messages)
      const next = await advanceDurableContext(lease, { contextWindowTokens: size + 4096, hardLimit: size + 1024,
        compactAtTokens: size, estimate: estimateChatMessagesTokens, canReadArchive: false, summarize })
      expect(next?.state.messages).toEqual([{ role: 'user', content: expect.stringContaining('old-message') }, author])
      expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(next?.snapshotHash)
      expect(summarize).toHaveBeenCalledOnce()
      const events = await publishDurableEvents(f.userId, f.runId)
      expect(events.filter(event => event.type === 'context.compaction')).toMatchObject([{ state: 'completed' }])
      expect(events.filter(event => event.type === 'error')).toEqual([])
    })
  })
  it.each(['read', 'wrong-hash', 'future', 'no-reader', 'stopped', 'model-window', 'soft-window'] as const)('%s preserves source frames and task budget', async scenario => {
    await fixture(async f => {
      const lease = await claim(f), tool = executionContextReadTool
      const archivedAssistant = { role: 'assistant', content: '归档后仍需回读这段公开说明。',
        reasoning: 'ARCHIVED_PRIVATE_CHAT_REASONING',
        toolCalls: [{ id: 'archive-0', name: 'chapter_read', arguments: '{}' }],
        responsesContinuation: { binding: 'c'.repeat(64), items: [{ type: 'reasoning', id: 'rs-archive',
          summary: [{ type: 'summary_text', text: 'ARCHIVED_PRIVATE_RESPONSE_SUMMARY' }], encrypted_content: 'ARCHIVED_PRIVATE_ENCRYPTED_ITEM' }] } }
      const messages = [{ role: 'system', content: AGENT_TOOL_EXECUTION_POLICY }, { role: 'user', content: '只写第19章，不能继续旧任务。' }, ...Array.from({ length: 12 }, (_, index) => [
        scenario === 'read' && index === 0 ? archivedAssistant
          : { role: 'assistant', content: `第${index}次说明必须保留`, toolCalls: [{ id: `archive-${index}`, name: 'chapter_read', arguments: '{}' }] },
        { role: 'tool', toolCallId: `archive-${index}`, content: '历史原文，必须可以完整回读。'.repeat(scenario.endsWith('window') ? 100 : 1600) },
      ]).flat()]
      const initial = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: scenario === 'no-reader' ? [] : [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
        toolAuthority: scenario === 'no-reader' ? [] : [{ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages, successfulToolSignatures: [] } })
      const budget = await readTaskBudget(lease)
      if (scenario === 'stopped') await pauseDurableTask(f.userId, f.runId)
      if (scenario === 'stopped' || scenario === 'no-reader') {
        if (scenario === 'no-reader') {
          // A legacy task can exceed the byte-based storage watermark without nearing its token limit.
          const limit = 1_000_000
          expect(await advanceDurableContext(lease, { contextWindowTokens: limit, compactAtTokens: limit * 0.78, hardLimit: limit,
            estimate: estimateChatMessagesTokens, canReadArchive: false })).toBeNull()
        }
        await expect(advanceDurableContext(lease)).rejects.toThrow()
        expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(initial.frame.snapshotHash)
        return
      }
      if (scenario === 'model-window') expect(await advanceDurableContext(lease)).toBeNull()
      if (scenario === 'soft-window') {
        const before = estimateChatMessagesTokens(initial.frame.state.messages)
        const budget = { contextWindowTokens: before + 6000, hardLimit: before + 5000, compactAtTokens: before,
          canReadArchive: true, estimate: estimateChatMessagesTokens }
        // No phantom successful compaction when the projected messages still span the threshold.
        expect(await advanceDurableContext(lease, { ...budget, estimate: () => before })).toBeNull()
        expect(await advanceDurableContext(lease, { ...budget, estimate: messages => messages.length === initial.frame.state.messages.length ? before : before - 1 })).toBeNull()
        expect(await advanceDurableContext(lease, { ...budget, canReadArchive: false })).toBeNull()
        expect((await loadExecutionState(f.userId, f.runId)).frame.snapshotHash).toBe(initial.frame.snapshotHash)
        const next = await advanceDurableContext(lease, budget)
        expect(estimateChatMessagesTokens(next!.state.messages)).toBeLessThan(before)
        expect(await advanceDurableContext(lease, budget)).toBeNull()
        const visible = await publishDurableEvents(f.userId, f.runId)
        expect(visible.filter(e => e.type === 'context.compaction')).toHaveLength(1)
        expect(visible.flatMap(e => e.type === 'context.usage' ? [e.estimatedTokens] : [])).toEqual([before, estimateChatMessagesTokens(next!.state.messages)])
        return
      }
      const archived = await advanceDurableContext(lease, scenario === 'model-window' ? 8000 : undefined)
      expect(archived?.state.messages[0]).toEqual(messages[0])
      expect(archived?.state.messages.length).toBeLessThan(messages.length)
      expect(await readTaskBudget(lease)).toEqual(budget)
      expect(await advanceDurableContext(lease)).toBeNull()
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'execution.context.archived' } })).toBe(1)
      if (scenario === 'read') {
        const visible = await publishDurableEvents(f.userId, f.runId)
        expect(visible.filter(e => e.type === 'context.compaction')).toHaveLength(0)
      }
      const source = await prisma.agentExecutionFrame.findUniqueOrThrow({ where: { taskRootId_revision: { taskRootId: f.rootId, revision: 0 } } })
      expect(source.snapshot).toEqual(initial.frame.snapshot)
      if (scenario === 'model-window') {
        expect(archived?.state.messages.at(-1)).toEqual(messages.at(-1))
        expect(archived?.state.messages.filter(message => message.role === 'tool')).toHaveLength(1)
        return
      }
      if (!archived) throw new Error('Expected archived frame')
      const args = { revision: scenario === 'future' ? 999999 : 0, hash: scenario === 'wrong-hash' ? 'b'.repeat(64) : initial.frame.snapshotHash,
        messageIndex: 3, offset: 7, limit: 3000 }
      await saveExecutionState(lease, { expectedRevision: archived.revision, expectedHash: archived.snapshotHash,
        snapshot: { ...archived.state, messages: [...archived.state.messages, { role: 'assistant', content: null,
          toolCalls: [{ id: 'read-archive', name: tool.name, arguments: JSON.stringify(args) }] }] } })
      {
        const result = await executeDurableToolStep(lease, new AbortController().signal)
        if (result.kind !== 'tool') throw new Error('Expected archive read observation')
        if (scenario === 'future' || scenario === 'wrong-hash') expect(result.result.outcome).toBe('failed')
        else expect(JSON.parse(result.result.output)).toMatchObject({ offset: 7, nextOffset: 3007,
          content: JSON.stringify(messages[3]).slice(7, 3007), totalChars: JSON.stringify(messages[3]).length })
      }
      if (scenario === 'read') {
        const { frame } = await loadExecutionState(f.userId, f.runId)
        const assistantArgs = { revision: initial.frame.revision, hash: initial.frame.snapshotHash, messageIndex: 2, offset: 0, limit: 3000 }
        await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
          snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: null,
            toolCalls: [{ id: 'read-archived-assistant', name: tool.name, arguments: JSON.stringify(assistantArgs) }] }] } })
        const result = await executeDurableToolStep(lease, new AbortController().signal)
        if (result.kind !== 'tool') throw new Error('Expected archive read observation')
        const visible = JSON.stringify({ role: archivedAssistant.role, content: archivedAssistant.content, toolCalls: archivedAssistant.toolCalls })
        expect(JSON.parse(result.result.output)).toMatchObject({ revision: assistantArgs.revision, hash: assistantArgs.hash, messageIndex: 2,
          offset: 0, nextOffset: null, totalChars: visible.length, content: visible })
        const persisted = await prisma.agentExecutionFrame.findUniqueOrThrow({ where: { taskRootId_revision: { taskRootId: f.rootId, revision: initial.frame.revision } } })
        expect(persisted.snapshot).toEqual(initial.frame.snapshot)
      }
    })
  }, 15_000)
})

describe.runIf(available)('durable question lifecycle', () => {
  it.each(['waiting', 'stopped', 'stopped-cloud', 'cancelled', 'stopped-cancelled', 'attention'] as const)('persists long questions across owners and handles %s', async scenario => {
    const prompt = '讨论剧情方向'
    await fixture(async f => {
      if (scenario === 'stopped-cloud') await prisma.agentTaskRoot.update({ where: { id: f.rootId }, data: {
        executionLocation: 'cloud', placementProtocolVersion: 1,
      } })
      const lease = await claim(f)
      const signal = new AbortController().signal
      const questions = [
        { question: '选择哪个方向？', options: [{ label: '城市' }, { label: '海岛' }] },
        { question: '选择哪个视角？', options: [{ label: '第一人称' }, { label: '第三人称' }] },
      ]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: toOpenAITools([askUserTool], f.spec.scope),
        toolAuthority: [{ name: 'ask_user', permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
            { id: 'long-question', name: 'ask_user', arguments: JSON.stringify({ questions }) },
          ] }], successfulToolSignatures: [] } })
      const step = await executeDurableToolStep(lease, signal)
      if (step.kind !== 'waiting_question' || !step.requestId) throw new Error('Expected original question')
      const providerAttempts = () => prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: f.rootId } } })
      const originalAttemptCount = await providerAttempts()
      expect(originalAttemptCount).toBe(1) // The settled synthetic model that issued the question.
      const identity = { userId: f.userId, runId: f.runId, requestId: step.requestId, callId: 'long-question' }
      expect(step.longWait).toBe(true)
      const before = await loadExecutionState(f.userId, f.runId)
      if (scenario === 'attention') await pauseDurableTaskForAttention(lease, { expectedRevision: before.frame.revision, expectedHash: before.frame.snapshotHash }, 'needs_input')
      else expect(await parkDurableQuestion(lease, step.requestId)).toBe(true)
      await prisma.agentExecutionOutbox.update({ where: { id: step.requestId }, data: {
        createdAt: new Date(Date.now() - 11 * 60 * 1000),
      } })
      const original = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { id: step.requestId } })
      expect(original.payload).toMatchObject({ version: 2, questions })
      expect(original.payload).not.toHaveProperty('expiresAt')
      expect(await prisma.agentRun.count({ where: { userId: f.userId, ...interactiveRunSlots } })).toBe(0)
      expect(await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: f.runId } })).toMatchObject({ ownerId: null, claimId: null, expiresAt: null })
      await expect(claim(f, 'worker-after-restart')).rejects.toMatchObject({ code: 'RUNTIME_NOT_ACTIVE' })
      await expect(readSessionPendingQuestion('another-user', f.sessionId)).rejects.toMatchObject({ code: 'AGENT_SESSION_FORBIDDEN' })
      const stopped = scenario.startsWith('stopped') || scenario === 'attention'
      if (stopped) {
        if (scenario !== 'attention') await expect(stopLoopRun(f.userId, f.runId)).resolves.toEqual({ stopped: true })
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
        await expect(resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })).rejects.toMatchObject({ code: 'QUESTION_ANSWER_REQUIRED' })
      }
      expect(await readSessionPendingQuestion(f.userId, f.sessionId)).toMatchObject({
        question: { questions, runId: f.runId, requestId: step.requestId, state: stopped ? 'stopped' : 'waiting' },
      })
      const cancelled = scenario.endsWith('cancelled')
      const liveInputId = randomUUID()
      if (scenario === 'cancelled') await (await import('../../api/lib/agent/request-queue.js')).enqueueRequest(f.userId, liveInputId,
        { sessionId: f.sessionId, novelId: f.novelId, mode: 'build', prompt: '请告诉我当前进度。' }, 'http', f.runId)
      const answer = cancelled ? { ...identity, cancelled: true as const } : { ...identity, answers: ['海岛', '第一人称'] }
      const [first, replay] = await Promise.all([resolveDurableQuestion(answer), resolveDurableQuestion(answer)])
      expect(first).toEqual(replay)
      expect(first.observerIndependent).toBe(scenario === 'stopped-cloud' ? true : undefined)
      expect(await readSessionPendingQuestion(f.userId, f.sessionId)).toEqual({ question: null })
      expect(await prisma.agentExecutionOutbox.count({ where: { eventKey: `question-answer:${step.requestId}` } })).toBe(1)
      await expect(resolveDurableQuestion({ ...identity, answers: ['城市', '第三人称'] })).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
      if (stopped) expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({ status: 'paused' })
      if (stopped && cancelled) {
        expect(await prisma.agentRun.count({ where: { taskRootId: f.rootId } })).toBe(1)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
        await expect(resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })).rejects.toMatchObject({ code: 'QUESTION_CLOSED' })
        return
      }
      if (cancelled) {
        expect(await prisma.agentRun.count({ where: { userId: f.userId, ...interactiveRunSlots } })).toBe(0)
        const busy = Array.from({ length: env.agentUserMaxConcurrent }, () => ({ id: randomUUID(), sessionId: randomUUID() }))
        for (const run of busy) registerActiveRun(run.id, { controller: new AbortController(), userId: f.userId, sessionId: run.sessionId })
        try {
          await expect(executePersistedLoopRun(f.userId, f.runId)).resolves.toMatchObject({ kind: 'completed' })
          expect(await prisma.agentQueuedRequest.findUniqueOrThrow({ where: { id: liveInputId } })).toMatchObject({ status: 'in_run_cancelled' })
          expect(await prisma.agentEffectReceipt.count({ where: { operationId: original.operationId! } })).toBe(1)
          expect(await providerAttempts()).toBe(originalAttemptCount)
        } finally {
          for (const run of busy) deregisterActiveRun(run.id)
        }
        return
      }
      const runId = first.runId ?? f.runId
      expect(runId === f.runId).toBe(!stopped)
      expect(await prisma.agentRun.count({ where: { taskRootId: f.rootId } })).toBe(stopped ? 2 : 1)
      const resumed = await claim({ userId: f.userId, runId }, 'worker-after-restart')
      expect((await loadExecutionState(f.userId, runId)).frame.snapshotHash).toBe(before.frame.snapshotHash)
      expect(await executeDurableToolStep(resumed, signal)).toMatchObject({ kind: 'tool',
        result: { display: { kind: 'question', answers: ['海岛', '第一人称'] } } })
      expect(await prisma.agentEffectReceipt.count({ where: { operationId: original.operationId! } })).toBe(1)
      expect(await providerAttempts()).toBe(originalAttemptCount)
    }, undefined, prompt, { agentQuestionProtocol: 2 })
  })

  it.each(['answer', 'replay', 'different-answer', 'wrong-request', 'stopped', 'resume', 'changed-question', 'changed-answer-type', 'expired', 'receipt-rollback'] as const)('%s binds answers to the displayed request', async scenario => {
    await fixture(async f => {
      let lease = await claim(f)
      const tool = askUserTool
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(legacyAskUserParameters, { io: 'input' }) } }],
        toolAuthority: [{ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '讨论剧情方向' }, { role: 'assistant', content: null, toolCalls: [{ id: 'question-call', name: 'ask_user',
            arguments: JSON.stringify({ question: '选择哪个方向？', options: [{ label: '方向一' }, { label: '方向二' }] }) }] }], successfulToolSignatures: [] } })
      const waiting = await executeDurableToolStep(lease, new AbortController().signal)
      if (waiting.kind !== 'waiting_question' || !waiting.requestId) throw new Error('Expected durable question')
      const decisionWait = { kind: 'waiting_question' as const, requestId: waiting.requestId }
      if (scenario === 'answer') {
        const controller = new AbortController()
        const pending = waitForDurableDecision(lease, controller.signal, decisionWait)
        const assertion = expect(pending).rejects.toThrow()
        controller.abort(new Error('fixture wait cancelled'))
        await assertion
        expect(await prisma.agentExecutionOutbox.count({ where: { eventKey: `question-answer:${waiting.requestId}` } })).toBe(0)
      }
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'waiting_question', requestId: waiting.requestId })
      const events = await publishDurableEvents(f.userId, lease.runId)
      expect(events.filter(item => item.type === 'tool.call')).toHaveLength(1)
      expect(events.find(item => item.type === 'tool.call')).toMatchObject({ args: { requestId: waiting.requestId } })
      if (scenario === 'stopped' || scenario === 'resume') await pauseDurableTask(f.userId, lease.runId)
      if (scenario === 'resume') {
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id })
        expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ requestId: waiting.requestId })
      }
      const answer = { userId: f.userId, runId: lease.runId, callId: 'question-call', requestId: scenario === 'wrong-request' ? randomUUID() : waiting.requestId, answer: '方向一' }
      if (scenario === 'changed-question' || scenario === 'expired') {
        const request = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { id: waiting.requestId } })
        await prisma.agentExecutionOutbox.update({ where: { id: request.id }, data: { payload: {
          ...(request.payload as Record<string, Prisma.InputJsonValue>),
          ...(scenario === 'changed-question' ? { question: '已被替换的问题' } : { expiresAt: '2000-01-01T00:00:00.000Z' }),
        } } })
      }
      if (scenario === 'stopped' || scenario === 'wrong-request' || scenario === 'changed-question' || scenario === 'expired') {
        await expect(resolveDurableQuestion(answer)).rejects.toThrow()
        expect(await prisma.agentExecutionOutbox.count({ where: { eventKey: `question-answer:${waiting.requestId}` } })).toBe(0)
        if (scenario === 'expired') {
          await waitForDurableDecision(lease, new AbortController().signal, decisionWait)
          expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({
          kind: 'tool', result: { questionTimedOut: true, summary: '提问超时，未获回答', display: { unanswered: true } },
          })
        }
      }
      else {
        const pendingDecision = scenario === 'replay' ? waitForDurableDecision(lease, new AbortController().signal, decisionWait) : undefined
        expect(await resolveDurableQuestion(answer)).toEqual({ resolved: true })
        await pendingDecision
        await waitForDurableDecision(lease, new AbortController().signal, decisionWait)
        if (scenario === 'receipt-rollback') {
          vi.spyOn(runtimeOperations, 'commitOperationEffectInTransaction').mockImplementationOnce(async (tx, token, operationId, hash, work) => {
            await runtimeOperations.commitOperationEffectInTransaction(tx, token, operationId, hash, work)
            throw new Error('fixture question receipt rollback')
          })
          await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toThrow('fixture question receipt rollback')
          const request = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { id: waiting.requestId } })
          expect(await prisma.agentEffectReceipt.count({ where: { operationId: request.operationId! } })).toBe(0)
          expect(await prisma.agentExecutionOutbox.count({ where: { eventKey: `question-answer:${waiting.requestId}` } })).toBe(1)
        }
        if (scenario === 'changed-answer-type') {
          await prisma.agentExecutionOutbox.update({ where: { eventKey: `question-answer:${waiting.requestId}` }, data: { type: 'unrelated.event' } })
          await expect(resolveDurableQuestion(answer)).rejects.toThrow()
          await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toThrow()
          return
        }
        if (scenario === 'replay') expect(await resolveDurableQuestion(answer)).toEqual({ resolved: true })
        if (scenario === 'different-answer') await expect(resolveDurableQuestion({ ...answer, answer: '方向二' })).rejects.toThrow()
        expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: { output: '作者的回答：方向一' } })
        expect((await loadExecutionState(f.userId, lease.runId)).frame.state.messages.at(-1)).toMatchObject({ role: 'tool' })
      }
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'question.requested' } })).toBe(1)
    })
  })

  it.each(['batch', 'cover', 'direction'] as const)('corrects a rejected %s question without sending it to the author', async scenario => {
    const prompt = scenario === 'direction' ? '帮我创建一部末日生存类型的小说' : '先和我讨论剧情方向和叙述视角'
    await fixture(async f => {
      const lease = await claim(f)
      const question = { question: '想采用哪个方向？', options: [{ label: '城市求生' }, { label: '海岛求生' }] }
      const args = scenario === 'direction' ? question : scenario === 'batch' ? { questions: [question, { ...question, question: '更喜欢哪个背景？' }] }
        : { ...question, options: [{ label: '候选图', coverAssetId: f.novelId }, { label: '其他' }] }
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: toOpenAITools([askUserTool], f.spec.scope), toolAuthority: [{ name: 'ask_user', permission: 'allow', alwaysConfirm: false, dangerous: false }],
        protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
          { id: 'invalid-question', name: 'ask_user', arguments: JSON.stringify(args) },
        ] }], successfulToolSignatures: [] } })
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool' })
      const frame = (await loadExecutionState(f.userId, f.runId)).frame
      expect(frame.state.messages.at(-1)).toMatchObject({ role: 'tool', argumentRejected: true, toolCallId: 'invalid-question' })
      if (scenario === 'direction') expect(frame.state.messages.at(-1)?.content).toContain('purpose')
      expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'question.requested' } })).toBe(0)
      expect(await publishDurableEvents(f.userId, f.runId)).toContainEqual(expect.objectContaining({ type: 'tool.result',
        // The current direction schema requires purpose before the question handler runs.
        failureCode: scenario === 'cover' ? 'QUESTION_COVER_UNAVAILABLE' : 'TOOL_SCHEMA_INVALID',
        argumentRejected: true, ok: false }))
    }, undefined, prompt, scenario === 'cover' ? { agentQuestionProtocol: 2 } : scenario === 'direction' ? { novelInitializationProtocol: 2 } : {})
  })

  it('binds ordered batch answers to the same request and skips proposals made before they arrived', async () => {
    const prompt = '先和我讨论剧情方向和叙述视角'
    await fixture(async f => {
      const lease = await claim(f)
      const tools = [askUserTool, planSaveTool]
      const questions = [
        { question: '想采用哪个方向？', options: [{ label: '城市求生' }, { label: '海岛求生' }] },
        { question: '想采用哪个视角？', options: [{ label: '第一人称' }, { label: '第三人称' }] },
      ]
      const answers = ['城市求生', '第三人称']
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: toOpenAITools(tools, f.spec.scope), toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })),
        protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
          { id: 'question-batch', name: 'ask_user', arguments: JSON.stringify({ questions }) },
          { id: 'guessed-plan', name: 'plan_save', arguments: '{}' },
        ] }], successfulToolSignatures: [] } })
      const signal = new AbortController().signal
      const waiting = await executeDurableToolStep(lease, signal)
      if (waiting.kind !== 'waiting_question' || !waiting.requestId) throw new Error('Expected durable question batch')
      const identity = { userId: f.userId, runId: f.runId, callId: 'question-batch', requestId: waiting.requestId }
      expect(await publishDurableEvents(f.userId, f.runId)).toContainEqual(expect.objectContaining({ type: 'tool.call',
        callId: identity.callId, args: { ...questions[0], questions, requestId: waiting.requestId } }))
      await expect(resolveDurableQuestion({ ...identity, answer: answers[0] })).rejects.toMatchObject({ code: 'RUNTIME_INPUT_INVALID' })
      await expect(resolveDurableQuestion({ ...identity, answers: answers.slice(0, 1) })).rejects.toMatchObject({ code: 'RUNTIME_INPUT_INVALID' })
      expect(await prisma.agentExecutionOutbox.count({ where: { eventKey: `question-answer:${waiting.requestId}` } })).toBe(0)
      expect(await resolveDurableQuestion({ ...identity, answers })).toEqual({ resolved: true })
      expect(await resolveDurableQuestion({ ...identity, answers })).toEqual({ resolved: true })
      await expect(resolveDurableQuestion({ ...identity, cancelled: true })).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
      expect(await waitForDurableDecision(lease, signal, { kind: 'waiting_question', requestId: waiting.requestId })).toBe(true)
      const outcome = await executeDurableToolStep(lease, signal)
      expect(outcome).toMatchObject({ kind: 'tool', result: { display: { kind: 'question', questions, answer: answers[0], answers } } })
      const frame = (await loadExecutionState(f.userId, f.runId)).frame
      expect(frame.state.messages.slice(-2)).toMatchObject([
        { role: 'tool', toolCallId: identity.callId, content: expect.stringContaining('作者的回答：第三人称') },
        { role: 'tool', toolCallId: 'guessed-plan', content: expect.stringContaining('未执行') },
      ])
      expect(await executeDurableToolStep(lease, signal)).toMatchObject({ kind: 'idle' })
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'plan_save' } })).toBe(0)
      expect(await publishDurableEvents(f.userId, f.runId)).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: identity.callId,
        display: { kind: 'question', ...questions[0], questions, answer: answers[0], answers } }))
    }, undefined, prompt, { agentQuestionProtocol: 1 })
  })

  it.each(['timeout', 'cancelled', 'historical-cancelled', 'answered', 'historical-answered', 'blocked'] as const)('settles novel setup in the %s scenario without extra model requests', async scenario => {
    const prompt = '帮我创建一部末日生存类型的小说'
    await fixture(async f => {
      await prisma.chapter.delete({ where: { id: f.chapterId } })
      await prisma.novel.update({ where: { id: f.novelId }, data: { title: '未命名作品', displayTitle: null, summary: BOOTSTRAP_NOVEL_SUMMARY } })
      const lease = await claim(f)
      const tools = [askUserTool, novelCreateTool, planSaveTool, ...(scenario === 'blocked' ? [novelGetContextTool, novelUpdateMetaTool] : [])]
      const direction = { purpose: 'novel_direction', question: '你想写哪一种末日？', options: [{ label: '长期断电' }, { label: '冰期' }] }
      const cancelled = scenario === 'cancelled' || scenario === 'historical-cancelled'
      const closedQuestion = scenario === 'timeout' || cancelled
      const questions = [{ question: direction.question, options: direction.options },
        { question: '想采用哪个视角？', options: [{ label: '第一人称' }, { label: '第三人称' }] }]
      const fields = { title: '漫长的停电', summary: '旧城区的幸存者互助求生。', tags: ['都市'] }
      const saveFields = { title: ` ${fields.title} `, summary: ` ${fields.summary} `, tags: [...fields.tags, ...fields.tags] }
      const progress = '我会先整理已经确认的方向。'
      const authorSummary = '作者已自行保存的简介'
      const signal = new AbortController().signal
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: toOpenAITools(tools, f.spec.scope), toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })),
        protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
          { id: 'question-call', name: 'ask_user', arguments: JSON.stringify(cancelled ? { purpose: direction.purpose, questions } : direction) },
          { id: 'guessed-create', name: 'novel_create', arguments: JSON.stringify(fields) },
        ] }], successfulToolSignatures: [] } })
      const waiting = await executeDurableToolStep(lease, signal)
      if (waiting.kind !== 'waiting_question' || !waiting.requestId) throw new Error('Expected durable question')
      const answer = { userId: f.userId, runId: f.runId, callId: 'question-call', requestId: waiting.requestId, answer: '长期断电' }
      if (scenario === 'timeout') {
        const request = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { id: waiting.requestId } })
        await prisma.agentExecutionOutbox.update({ where: { id: request.id }, data: { payload: {
          ...(request.payload as Record<string, Prisma.InputJsonValue>), expiresAt: '2000-01-01T00:00:00.000Z',
        } } })
        await expect(resolveDurableQuestion(answer)).rejects.toMatchObject({ code: 'QUESTION_NOT_PENDING' })
      } else if (cancelled) {
        const { answer: _answer, ...identity } = answer
        const cancel = { ...identity, cancelled: true as const }
        expect(await resolveDurableQuestion(cancel)).toEqual({ resolved: true })
        expect(await resolveDurableQuestion(cancel)).toEqual({ resolved: true })
        await expect(resolveDurableQuestion({ ...identity, answers: ['长期断电', '第三人称'] })).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_CONFLICT' })
        expect(await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { eventKey: `question-answer:${waiting.requestId}` } })).toMatchObject({
          type: 'question.cancelled', payload: { cancelled: true, requestId: waiting.requestId, userId: f.userId },
        })
      } else {
        expect(await resolveDurableQuestion(answer)).toEqual({ resolved: true })
        expect(await executeDurableToolStep(lease, signal)).toMatchObject({ kind: 'tool', result: { display: { answer: '长期断电' } } })
        const frame = (await loadExecutionState(f.userId, f.runId)).frame
        expect(frame.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'guessed-create', content: expect.stringContaining('未执行') })
        if (scenario === 'blocked') await prisma.novel.update({ where: { id: f.novelId }, data: { summary: authorSummary } })
        const saveCalls = scenario === 'blocked'
          ? [{ id: 'current-context', name: 'novel_get_context', arguments: '{}' },
            { id: 'blocked-save', name: 'novel_update_meta', arguments: JSON.stringify(fields) }]
          : [{ id: 'confirmed-create', name: 'novel_create', arguments: JSON.stringify(saveFields) }]
        await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
          snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: progress, toolCalls: [
            ...saveCalls,
            { id: 'premature-outline', name: 'plan_save', arguments: '{}' },
          ] }] } })
      }
      const providerOperations = () => prisma.agentOperation.findMany({ where: { taskRootId: f.rootId, kind: 'provider' },
        select: { id: true, action: true }, orderBy: { id: 'asc' } })
      const fixtureProviders = await providerOperations()
      expect(fixtureProviders).toHaveLength(closedQuestion ? 1 : 2)
      expect(fixtureProviders.every(operation => operation.action === 'fixture_model_turn')).toBe(true)
      const execute = novelCreateTool.execute
      const historical = scenario === 'historical-answered' ? vi.spyOn(novelCreateTool, 'execute').mockImplementation(async (ctx, args) => {
        const { novelSetupRecap: _recap, ...originalReceipt } = await execute(ctx, args)
        return originalReceipt
      }) : undefined
      const commit = runtimeOperations.commitOperationEffectInTransaction
      const historicalCancellation = scenario === 'historical-cancelled' ? vi.spyOn(runtimeOperations, 'commitOperationEffectInTransaction')
        .mockImplementationOnce((tx, token, id, hash, work) => commit(tx, token, id, hash, async effectTx => {
          const result = await work(effectTx) as { toolResult: Prisma.JsonObject }
          const { questionCancellationVersion: _version, ...toolResult } = result.toolResult
          return { toolResult: { ...toolResult, output: QUESTION_CANCELLED_NOTICE } } as Prisma.InputJsonValue
        })) : undefined
      const result = await runtimeExecutor.runReviewedDurableExecution(lease, signal).finally(() => {
        historical?.mockRestore()
        historicalCancellation?.mockRestore()
      })
      expect(result).toMatchObject({ kind: scenario === 'blocked' ? 'needs_attention' : scenario === 'historical-cancelled' ? 'cancelled' : 'completed' })
      const terminalText = scenario === 'blocked' ? NOVEL_SETUP_BLOCKED_NOTICE
        : scenario === 'timeout' ? QUESTION_TIMEOUT_NOTICE : scenario === 'cancelled' ? '已取消提问。作品方向还没确认，请告诉我你想采用哪个方向。'
          : scenario === 'historical-cancelled' ? QUESTION_CANCELLED_NOTICE
          : scenario === 'historical-answered' ? '已保存《漫长的停电》的书名、简介和标签。要不要开始写大纲？'
            : '已保存《漫长的停电》的作品信息。\n\n**简介**\n\n旧城区的幸存者互助求生。\n\n**标签** 都市\n\n要不要先设置一下作品封面，还是直接开始写大纲？'
      const events = await publishDurableEvents(f.userId, f.runId, 200)
      const recapEvents = events.filter(event => event.type === 'text.final' && event.text === terminalText)
      expect(recapEvents).toHaveLength(1)
      const [recap] = recapEvents
      if (recap.type !== 'text.final') throw new Error('Expected durable recap text')
      expect(recap.afterTools).toBe(true)
      const terminalCallId = closedQuestion ? 'question-call' : scenario === 'blocked' ? 'blocked-save' : 'confirmed-create'
      const toolResult = events.find(event => event.type === 'tool.result' && event.callId === terminalCallId)
      expect(toolResult).toMatchObject({ messageId: recap.messageId, seq: expect.any(Number) })
      expect(recap.seq).toBeGreaterThan(toolResult!.seq)
      const history = await prisma.agentMessage.findUniqueOrThrow({ where: { id: recap.messageId } })
      expect((history.parts as unknown[]).at(-1)).toEqual({ type: 'text', text: terminalText, afterTools: true })
      if (scenario === 'answered' || scenario === 'historical-answered') {
        expect(toolResult).toMatchObject({ ok: true })
        expect(history.parts).toMatchObject([
          { type: 'text', text: progress },
          { type: 'tool-call', callId: 'confirmed-create', status: 'success' },
          { type: 'text', text: terminalText },
        ])
      } else if (cancelled) {
        const status = scenario === 'historical-cancelled' ? 'cancelled' : 'completed'
        expect(events).toContainEqual(expect.objectContaining({ type: 'tool.result', callId: 'question-call',
          display: { kind: 'question', ...questions[0], questions, cancelled: true, unanswered: true } }))
        expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId }, select: { status: true } })).toEqual({ status })
        expect(await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId }, select: { status: true } })).toEqual({ status })
        expect((await loadExecutionState(f.userId, f.runId)).frame.state.messages.at(-1)).toMatchObject({ role: 'assistant',
          localCompletion: { kind: scenario === 'historical-cancelled' ? 'question_cancelled' : 'question_unanswered' } })
      }
      expect(await providerOperations()).toEqual(fixtureProviders)
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'plan_save' } })).toBe(0)
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'novel_create' } })).toBe(
        scenario === 'answered' || scenario === 'historical-answered' ? 1 : 0)
      if (scenario === 'blocked') {
        expect(events.filter(event => event.type === 'tool.result' && event.callId === 'blocked-save')).toEqual([
          expect.objectContaining({ ok: false, failureCode: 'NOVEL_SETUP_AUTHORITY_REQUIRED' }),
        ])
        expect(events.at(-1)).toMatchObject({ type: 'run.paused', reason: 'needs_input' })
        expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId }, select: { status: true } })).toEqual({ status: 'paused' })
        const failed = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId, action: 'novel_update_meta', status: 'failed' } } })
        expect(failed.result).toMatchObject({ code: 'NOVEL_SETUP_AUTHORITY_REQUIRED', effectApplied: false })
        const blockedFrame = (await loadExecutionState(f.userId, f.runId)).frame
        expect(blockedFrame.state.messages.slice(-2)).toMatchObject([
          { role: 'tool', toolCallId: 'premature-outline', content: expect.stringContaining('未执行') },
          { role: 'assistant', localCompletion: { kind: 'novel_setup_blocked', operationId: failed.operationId } },
        ])
        expect(await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })).toMatchObject({ title: '未命名作品', summary: authorSummary, tagNames: [] })
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'completion_finalize' } })).toBe(0)
        return
      }
      expect(events.at(-1)).toMatchObject({ type: 'run.finished', status: scenario === 'historical-cancelled' ? 'cancelled' : 'succeeded', outputSummary: terminalText })
      const proof = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId, action: 'completion_finalize' } } })
      expect(proof.result).toMatchObject({ evidence: { postconditionChecks: [closedQuestion
        ? { code: 'NOVEL_METADATA_INITIALIZED', status: 'deferred', deferredBy: scenario === 'cancelled' ? 'question_unanswered'
          : scenario === 'historical-cancelled' ? 'question_cancelled' : 'question_timeout', evidence: { status: 'incomplete' } }
        : { code: 'NOVEL_METADATA_INITIALIZED', status: 'passed', evidence: { status: 'complete' } }] } })
      expect(await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })).toMatchObject(closedQuestion
        ? { title: '未命名作品', summary: BOOTSTRAP_NOVEL_SUMMARY, tagNames: [] }
        : { title: fields.title, summary: fields.summary, tagNames: fields.tags })
    }, undefined, prompt, { novelInitializationProtocol: 2, ...(['cancelled', 'historical-cancelled'].includes(scenario) ? { agentQuestionProtocol: 1 } : {}) })
  })
})

describe.runIf(available)('durable novel metadata', () => {
  it.each(['rename', 'summary', 'cover', 'unread', 'stale', 'denied', 'invalid-tags', 'explicit-edit', 'discussion'] as const)('%s uses authorized metadata evidence', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const direct = scenario === 'explicit-edit' || scenario === 'discussion'
      const tool = scenario === 'summary' || scenario === 'invalid-tags' || direct ? novelUpdateMetaTool : scenario === 'cover' ? coverPromptSetTool : novelRenameTool
      const args = scenario === 'summary' || direct ? { summary: '已经确认的新简介' } : scenario === 'invalid-tags' ? { tags: ['not-a-real-tag'] } : scenario === 'cover' ? { prompt: '古代城墙，书名清晰的竖版封面' } : { title: '更新后的作品名' }
      const tools = [novelGetContextTool, tool]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(item => ({ type: 'function', function: { name: item.name, description: item.description, parameters: z.toJSONSchema(item.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(item => ({ name: item.name, permission: scenario === 'denied' && item.name === tool.name ? 'deny' : 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '更新作品设置' }, { role: 'assistant', content: null, toolCalls: [
            ...(scenario === 'unread' || direct ? [] : [{ id: 'context', name: 'novel_get_context', arguments: '{}' }]),
            { id: 'metadata', name: tool.name, arguments: JSON.stringify(args) },
          ] }], successfulToolSignatures: [] } })
      if (scenario !== 'unread' && !direct) await executeDurableToolStep(lease, new AbortController().signal)
      if (scenario === 'stale') await prisma.novel.update({ where: { id: f.novelId }, data: { summary: '作者刚修改简介' } })
      const before = await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })
      const result = await executeDurableToolStep(lease, new AbortController().signal)
      const after = await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })
      if (['unread', 'stale', 'denied', 'invalid-tags', 'discussion'].includes(scenario)) {
        expect(result).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
        expect({ title: after.title, summary: after.summary, tags: after.tagNames, cover: after.coverPrompt }).toEqual({ title: before.title, summary: before.summary, tags: before.tagNames, cover: before.coverPrompt })
      } else {
        expect(result).toMatchObject({ kind: 'tool', result: { observedState: { kind: 'novel', id: f.novelId } } })
        if (scenario === 'rename') expect(after.title).toBe('更新后的作品名')
        if (scenario === 'summary' || scenario === 'explicit-edit') expect(after.summary).toBe('已经确认的新简介')
        if (scenario === 'cover') expect(after.coverPrompt).toContain('古代城墙')
      }
    }, undefined, scenario === 'explicit-edit' ? '请更新作品设置' : scenario === 'discussion' ? '解释一下怎么修改作品设置' : undefined,
    scenario === 'explicit-edit' || scenario === 'discussion' ? { novelInitializationProtocol: 2 } : undefined)
  })
})
