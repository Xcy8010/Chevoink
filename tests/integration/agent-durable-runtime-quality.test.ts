import { expectToolDenied } from '../support/expect-tool-denied.js'
import { commitWithAdvisoryReviewFacts } from '../support/advisory-review-commit.js'
import { initializeExecutionState, saveExecutionState, createToolFixtureCreditAccount, toolFixtureLedgerWhere } from '../support/native-tool-test-state.js'
import { persistCurrentContinuityReport, continuityOpinionsFromSourceQuotes } from '../support/current-continuity-report.js'
import { Prisma } from '@prisma/client'
import { createHash,randomUUID } from 'node:crypto'
import { describe,expect,it,vi } from 'vitest'
import { z } from 'zod'
import { applyQualityRepair,buildHumanityQualityContext,getQualityReport,persistHumanityQualityReport,qualityReviewContextHash } from '../../api/lib/agent/humanity-quality.js'
import { resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { hasFrozenRepairReport } from '../../api/lib/agent/runtime-auxiliary-model.js'
import { buildQualityEvidenceSources, renderQualityEvidenceSources, type QualityEvidenceSources } from '../../api/lib/agent/quality-evidence.js'
import { publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import * as runtimeOperations from '../../api/lib/agent/runtime-operations.js'
import * as toolCursor from '../../api/lib/agent/runtime-tool-cursor.js'
import { qualityWorkContextProjection } from '../../api/lib/agent/tools/durable-quality.js'
import { chapterReviewBatchTool } from '../../api/lib/agent/tools/durable-batch-review.js'
import * as batchReview from '../../api/lib/agent/tools/batch-review.js'
import { handleToolCall } from '../../api/lib/agent/loop.js'
import { creativeCritiqueTool } from '../../api/lib/agent/tools/skill-tools.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'

import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { commitChapterBridge,prepareStoryCompilation,recordStoryCompilerWrite,saveSceneTasks } from '../../api/lib/agent/story-compiler.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import { qualityAnalyzeTool } from '../../api/lib/agent/tools/humanity-quality-tools.js'
import { chapterReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { chapterBridgeCommitTool,chapterBridgeGetTool,continuityValidateTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'
import * as writingExperiments from '../../api/lib/agent/writing-experiments.js'
import * as aiService from '../../api/lib/ai-service.js'
import * as tokenPrices from '../../api/lib/billing/resolve-token-price.js'
import * as credits from '../../api/lib/credits.js'
import { getCreditWindow } from '../../api/lib/credits.js'
import { DataAccessError,prisma } from '../../api/lib/prisma.js'
import { available,claim,fixture,novelFixture } from '../support/agent-durable-runtime-fixture.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { freezeWritingScope } from '../../api/lib/agent/writing-scope.js'
import { initializeDurableTask } from '../../api/lib/agent/runtime-identity.js'
import { chapterCreateTool,chapterEditRangeTool,chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import * as reviewCompletion from '../../api/lib/agent/review-completion.js'
import * as humanityQuality from '../../api/lib/agent/humanity-quality.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { advanceDurableMemory } from '../../api/lib/agent/runtime-memory.js'
import { readLimitedWritingDelivery } from '../../api/lib/agent/writing-delivery-limitations.js'
import { readQualityFormatRecovery, claimQualityFormatRecovery } from '../../api/lib/agent/quality-format-recovery.js'
import { readQualityUnavailableProof } from '../../api/lib/agent/quality-unavailable-proof.js'
import { createDurableTestLifecycle, DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS } from '../support/durable-test-lifecycle.js'
import { startDurableTestCpuProfile } from '../support/durable-test-cpu.js'

// Native admission freezes this already-resolved identity, including high.
// Legacy loop/inline tools receive the same complete runtime directly.
const selectedRuntime: NonNullable<ToolContext['modelRuntime']> = { tier: 'speed', multiplierBps: 10000, provider: 'fixture', modelName: 'fixture',
  baseUrl: 'https://provider.invalid/v1', apiKey: 'fixture-not-real', reasoningEffort: 'high', reasoningEfforts: ['none', 'low', 'high'],
  reasoningParameterMode: 'native', thinkingEnabled: false, visionEnabled: false, contextWindowTokens: null }

describe.runIf(available)('chapter commit suggestions without an owned bridge', () => {
  it.each([false, true])('records the unprepared commit as not dispatched and reads the saved chapter (explicit ID: %s)', async explicit => fixture(async f => {
    const lease = await claim(f)
    const chapter = await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '保存的正文', wordCount: 5 } })
    const tools = [chapterBridgeCommitTool, chapterReadTool]
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
      creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
      toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })),
      protectedChapterIds: [], pinnedSkillVersions: [] },
    snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      successfulToolSignatures: [], messages: [{ role: 'user', content: '修改本章并核对。' },
        { role: 'assistant', content: null, toolCalls: [
          { id: 'no-bridge', name: 'chapter_bridge_commit', arguments: JSON.stringify(explicit ? { compilationId: randomUUID() } : {}) },
          { id: 'read-saved', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) },
        ] }] } })
    const attempts = await prisma.agentProviderAttempt.count({ where: { runId: f.runId } })
    const signal = new AbortController().signal
    expect(await executeDurableToolStep(lease, signal)).toMatchObject({ kind: 'context' })
    expect(await prisma.agentOperation.count({ where: { originRunId: f.runId, action: 'chapter_bridge_commit' } })).toBe(0)
    expect(await executeDurableToolStep(lease, signal)).toMatchObject({ kind: 'tool' })
    expect(await prisma.agentProviderAttempt.count({ where: { runId: f.runId } })).toBe(attempts)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ revision: chapter.revision, content: chapter.content })
    expect(await publishDurableEvents(f.userId, f.runId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool.deferred', callId: 'no-bridge', execution: 'not_dispatched' }),
    ]))
  }))
})

describe.runIf(available)('native paid failed quality response and limited delivery proof', () => {
  const missingScenarios = ['missing-optional-receipt', 'missing-read-then-write', 'missing-required-receipt', 'missing-independent-prefix'] as const
  const reportedScenarios = ['continuity-complete', 'continuity-capped', 'response-outbox', 'settlement', 'usage-observation', 'charge-association', 'continuity-error', 'protocol-marker', 'critic-marker', 'unknown-work-version'] as const
  const checkQuality = (scenario: typeof missingScenarios[number] | typeof reportedScenarios[number]) => fixture(async f => {
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    const lease = await claim(f)
    const { compilation } = await prepareStoryCompilation({ ...f, mode: 'premium', intentSummary: '修改本章' })
    const compilationId = compilation.id
    const state = { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] }
    await saveSceneTasks({ ...f, compilationId, tasks: [1, 2, 3].map(n => ({ purpose: `推进场景${n}`, entryState: state, goal: '登山', obstacle: '夜色',
      choice: '交出钥匙', cost: '不能返回', turn: '上路', exitState: state, styleBudget: { description: 'low', dialogue: 'medium', rhetoric: 'low' } })) })
    const complete = scenario !== 'continuity-capped'
    if (!complete) {
      await prisma.storyCompilation.update({ where: { id: compilationId }, data: { validation: { checkRounds: 3 } } })
      await persistCurrentContinuityReport({ ...f, compilationId, expectedChapterRevision: 1, independentCheck: 'complete', opinions: snapshot => continuityOpinionsFromSourceQuotes([], snapshot) })
    }
    const tools = [chapterReadTool, chapterWriteTool, chapterBridgeGetTool, qualityAnalyzeTool]
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
      toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [],
        messages: [{ role: 'user', content: '修改本章' }, { role: 'assistant', content: null, toolCalls: [
          { id: 'read-current', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) },
          { id: 'save-body', name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content: '他把钥匙交给守门人，沿着山路向上走去。门已锁好，灯仍亮着。' }) },
          { id: 'bridge', name: 'chapter_bridge_get', arguments: JSON.stringify({ compilationId }) },
          { id: 'quality', name: 'quality_analyze', arguments: JSON.stringify({ compilationId }) },
          ...(scenario.startsWith('missing-') ? [{ id: 'independent-read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) }] : []),
          ...(scenario === 'missing-independent-prefix' ? [{ id: 'dependent-write', name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content: '依赖评审的改稿' }) }] : []),
        ] }] } })
    const step = () => executeDurableToolStep(lease, new AbortController().signal)
    await step()
    expect(await step()).toMatchObject({ kind: 'tool' })
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    expect(chapter.revision).toBe(2)
    expect(await advanceDurableMemory(lease)).not.toBeNull()
    if (complete) {
      await persistCurrentContinuityReport({ ...f, compilationId, expectedChapterRevision: chapter.revision, independentCheck: 'complete', opinions: snapshot => continuityOpinionsFromSourceQuotes(scenario === 'continuity-error' ? [{ signal: 'body', severity: 'error', evidence: '沿着山路向上走去', suggestion: '核对行动状态' }] : [], snapshot) })
    }
    const window = getCreditWindow()
    await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
    vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(selectedRuntime)
    vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
      rateCardId: 'failed-quality-proof-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
    const fetchMock = vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      expect(body.reasoning_effort).toBe('none')
      expect(body.thinking?.type).not.toBe('enabled')
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'broken JSON' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`)
    })
    vi.stubGlobal('fetch', fetchMock)
    await step()
    if (scenario.startsWith('missing-')) {
      fetchMock.mockRejectedValue(new Error('fixture lost the paid reply'))
      const { executeDurableStep, runReviewedDurableExecution } = await import('../../api/lib/agent/runtime-executor.js')
      const signal = new AbortController().signal
      expect(await executeDurableStep(lease, signal)).toMatchObject({ kind: 'context' })
      const attempt = await prisma.agentProviderAttempt.findFirstOrThrow({ where: { runId: f.runId, operation: { action: 'quality_critic' } }, include: { usageReceipt: true } })
      expect(attempt.status).toBe('unknown')
      expect(await executeDurableStep(lease, signal)).toMatchObject({ kind: 'tool' })
      const state = await loadExecutionState(f.userId, f.runId)
      expect(state.frame.state.messages.filter(msg => msg.role === 'tool' && msg.toolCallId === 'independent-read')).toHaveLength(1)
      if (scenario === 'missing-required-receipt' || scenario === 'missing-independent-prefix') {
        const required = scenario === 'missing-required-receipt'
        const reason = required ? 'review_retry_decision' : 'review_receipt_pending'
        const paused = await runReviewedDurableExecution(lease, signal)
        expect(paused).toMatchObject({ kind: 'needs_attention', pauseReason: reason })
        const events = await publishDurableEvents(f.userId, f.runId)
        expect(events).toContainEqual(expect.objectContaining({ type: 'run.paused', reason }))
        if (required) {
          const { listLoopSessionMessages } = await import('../../api/lib/agent/session-messages.js')
          expect((await listLoopSessionMessages(f.userId, f.sessionId)).interruption).toMatchObject({
            code: reason, message: expect.stringContaining('重新检查可能再次收费'),
          })
        }
      } else {
        const terminal = await runReviewedDurableExecution(lease, signal)
        expect(terminal).toMatchObject({ kind: 'completed' })
        expect('frame' in terminal && terminal.frame.state.messages.at(-1)?.content).toContain('质量检查未返回')
        const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })
        expect(run.usage).toMatchObject({ outcome: { kind: 'delivered_with_limitations' }, deliveryProof: { version: 3 } })
      }
      expect(await prisma.agentProviderAttempt.findMany({ where: { runId: f.runId, operation: { action: 'quality_critic' } }, include: { usageReceipt: true } })).toEqual([attempt])
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(chapter)
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
      expect(fetchMock).toHaveBeenCalledOnce()
      return
    }
    // Historical v4 operations never gain an extra paid format stage after
    // deployment. Freeze the old work before its original operation admission.
    const originalPrepare = toolCursor.prepareToolCursorOperation
    vi.spyOn(toolCursor, 'prepareToolCursorOperation').mockImplementationOnce(async (token, cursor, input, tx) => {
      const snapshot = JSON.parse(JSON.stringify(input.operationInput)) as { work: Record<string, unknown> }
      snapshot.work.version = 4
      snapshot.work.contextHash = runtimeJson(JSON.parse(JSON.stringify(qualityWorkContextProjection(await buildHumanityQualityContext(f.userId, f.novelId, f.chapterId, f.runId, tx), 4)))).hash
      freezeLegacySources(snapshot.work)
      snapshot.work.parserVersion = 1
      delete snapshot.work.repairSourceReferences
      delete snapshot.work.formatRecovery
      delete snapshot.work.deadlineAt
      await originalPrepare(token, cursor, { ...input, operationInput: runtimeJson(snapshot).value }, tx)
      throw new Error('fixture historical v4 admitted')
    })
    await expect(step()).rejects.toThrow('fixture historical v4 admitted')
    expect(await step()).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'QUALITY_REPORT_INCOMPLETE' } })
    const subject = { userId: f.userId, novelId: f.novelId, runId: f.runId }
    expect(await prisma.$transaction(tx => readLimitedWritingDelivery(tx, subject))).toBeNull()
    const report = await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: chapter.id }, include: { findings: true } })
    const proof = await prisma.$transaction(tx => readQualityUnavailableProof(tx, subject, [f.runId], report, chapter, f.rootId))
    const recovery = await prisma.$transaction(tx => readQualityFormatRecovery(tx, subject, { chapterId: chapter.id }))
    expect(recovery).toMatchObject({ chapterId: chapter.id, chapterRevision: 2, compilationId, reportId: report.id })
    if (scenario === 'continuity-capped') {
      // Three old attempts are audit history, not a current-version assessment.
      expect(proof).toMatchObject({ source: 'durable' })
    } else if (scenario === 'continuity-error') {
      // A current factual error keeps the repair obligation open even with an
      // authentic paid format failure. Prove that its paid witness is intact.
      expect(await prisma.$transaction(tx => readQualityUnavailableProof(tx, subject, [f.runId], report, chapter, f.rootId))).toMatchObject({ source: 'durable' })
      expect(proof).toMatchObject({ source: 'durable' })
    } else {
      expect(proof).toMatchObject({ source: 'durable', code: 'QUALITY_REPORT_INCOMPLETE' })
    }
    const critic = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'quality_critic' }, include: { attempts: { include: { usageReceipt: true } } } })
    const attempt = critic.attempts[0], usage = attempt.usageReceipt!
    if (scenario === 'response-outbox') await prisma.agentExecutionOutbox.update({ where: { eventKey: `result:${attempt.id}:${attempt.resultHash}` }, data: { payload: { attemptId: attempt.id, status: 'succeeded', resultHash: 'f'.repeat(64) } } })
    if (scenario === 'settlement') await prisma.agentProviderUsageReceipt.update({ where: { attemptId: attempt.id }, data: { settlementStatus: 'pending' } })
    if (scenario === 'usage-observation') await prisma.agentProviderUsageReceipt.update({ where: { attemptId: attempt.id }, data: { observationHash: 'f'.repeat(64) } })
    if (scenario === 'charge-association') await prisma.creditLedgerEntry.update({ where: { idempotencyKey: `operation:${critic.id}` }, data: { referenceId: randomUUID() } })
    if (scenario === 'protocol-marker') {
      report.deterministicMetrics = { ...report.deterministicMetrics as Prisma.JsonObject, criticPromptProtocol: 'humanity-context.v4' }
      await prisma.chapterQualityReport.update({ where: { id: report.id }, data: { deterministicMetrics: report.deterministicMetrics } })
    }
    if (scenario === 'critic-marker') {
      report.criticVersion = 'humanity-critic.v6'
      await prisma.chapterQualityReport.update({ where: { id: report.id }, data: { criticVersion: report.criticVersion } })
    }
    if (scenario === 'unknown-work-version') {
      const parent = await prisma.agentOperation.findUniqueOrThrow({ where: { id: critic.parentOperationId! } })
      const snapshot = JSON.parse(JSON.stringify(parent.inputSnapshot)) as { input: { work: { version: number } } }
      snapshot.input.work.version = 16
      const sealed = runtimeJson(snapshot)
      await prisma.agentOperation.update({ where: { id: parent.id }, data: { inputSnapshot: sealed.value, inputHash: sealed.hash } })
    }
    if (proof && ['response-outbox', 'settlement', 'usage-observation', 'charge-association', 'protocol-marker', 'critic-marker', 'unknown-work-version'].includes(scenario)) {
      expect(await prisma.$transaction(tx => readLimitedWritingDelivery(tx, subject))).toBeNull()
      expect(await prisma.$transaction(tx => readQualityUnavailableProof(tx, subject, [f.runId], report, chapter, f.rootId))).toBeNull()
      expect(await prisma.$transaction(tx => readQualityFormatRecovery(tx, subject, { chapterId: chapter.id }))).toBeNull()
      expect(await prisma.$transaction(tx => claimQualityFormatRecovery(tx, subject, recovery!))).toBe(false)
    } else {
      const claims = await Promise.all([0, 1].map(() => prisma.$transaction(tx => claimQualityFormatRecovery(tx, subject, recovery!))))
      expect(claims.sort()).toEqual([false, true])
      expect(await prisma.$transaction(tx => readQualityFormatRecovery(tx, subject, { chapterId: chapter.id }))).toBeNull()
      expect(await prisma.$transaction(tx => claimQualityFormatRecovery(tx, subject, recovery!))).toBe(false)
    }
    expect(usage).toMatchObject({ source: 'reported', settlementStatus: 'settled' })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(1)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toEqual(chapter)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).toMatchObject({ status: 'active' })
    expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId } })).committedAt).toBeNull()
    expect(await prisma.sceneTask.count({ where: { compilationId, status: 'completed' } })).toBe(0)
  }, undefined, scenario === 'missing-required-receipt' ? '修改本章，必须完成质量检查后才能交付。'
        : scenario === 'missing-read-then-write' ? '读一下开场，再续写本章。' : '修改本章')
  it.each(reportedScenarios)('%s requires the authentic saved body, response and settled payment chain', checkQuality)
  it.each(missingScenarios)('%s preserves the original paid attempt across delivery or a persisted decision', checkQuality, 30_000)
})

describe.runIf(available)('new-draft quality-first prepayment admission', () => {
  it.each(['legacy', 'durable', 'ready-durable', 'waived-durable', 'repair-timeout', 'repair-error'] as const)('%s keeps paid repair and current-version checks within the original request', async scenario => {
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    await fixture(async base => {
      // Admit a separate synthetic human request before creating its target.
      // The frozen null slot and real chapter_create binding authenticate the
      // new draft; the fixture's earlier chapter is never repair authority.
      const runId = randomUUID(), sourceMessageId = randomUUID()
      const prompt = scenario === 'waived-durable' ? '写第二章，不用连续性检查' : '写第二章'
      const subject = { userId: base.userId, novelId: base.novelId, runId }
      await prisma.agentRun.create({ data: { id: runId, userId: base.userId, novelId: base.novelId, sessionId: base.sessionId, mode: 'act', action: 'workspaceAgent',
        agentType: 'writingOrchestrator', engine: 'loop', status: 'queued', startRequest: { prompt } } })
      const spec = await prisma.$transaction(tx => freezeWritingScope(tx, subject, buildTaskSpec({ ...subject, prompt }), prompt))
      expect(spec.scope.writing?.targets).toEqual([{ orderIndex: 2, chapterId: null }])
      await prisma.agentRun.update({ where: { id: runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
      await prisma.agentMessage.create({ data: { id: sourceMessageId, runId, sessionId: base.sessionId, role: 'user', parts: [{ type: 'text', text: prompt }] } })
      const root = scenario === 'legacy' || scenario.startsWith('repair-') ? null : await initializeDurableTask({ userId: base.userId, runId, sourceMessageId })
      const ctx: ToolContext = { ...subject, sessionId: base.sessionId, chapterId: null, callId: 'create-new-draft', mode: 'build',
        creativeFreedom: 'balanced', qualityMode: 'premium', modelRuntime: selectedRuntime, signal: new AbortController().signal, emit: () => {} }
      const volumeDecision = { kind: 'continue' as const, reason: '本卷主困局尚未收束，先推进原目标。' }
      await prepareStoryCompilation({ ...subject, mode: 'balanced', intentSummary: prompt, volumeDecision })
      const created = await chapterCreateTool.execute(ctx, { title: '合成新稿', content: '他按住门把，停了一会。', position: 2 })
      const chapterId = created.observedState!.id
      const before = await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })
      const prepared = await prepareStoryCompilation({ ...subject, chapterId, mode: 'balanced', intentSummary: prompt, volumeDecision })
      const compilationId = prepared.compilation.id
      const state = { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] }
      await saveSceneTasks({ ...subject, compilationId, tasks: [{ purpose: '推进场景', entryState: state, goal: '开门', obstacle: '犹豫',
        choice: '按门把', cost: '等待', turn: '停住', exitState: state, styleBudget: { description: 'low', dialogue: 'medium', rhetoric: 'low' } }] })
      await recordStoryCompilerWrite({ ...subject, chapterId, chapterOrderIndex: 2, chapterRevision: before.revision })
      expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toBeNull()
      expect(await prisma.chapterQualityReport.count({ where: { chapterId } })).toBe(0)
      if (scenario === 'ready-durable' || scenario.startsWith('repair-')) await persistCurrentContinuityReport({ ...subject, compilationId, expectedChapterRevision: before.revision, independentCheck: 'complete', opinions: snapshot => continuityOpinionsFromSourceQuotes([], snapshot) })
      const finding = { signal: 'emotion_grounding', severity: 'advisory', quote: '停了一会', explanation: '合成动作可更明确', suggestion: '简化等待动作', confidence: 0.9 }
      if (scenario.startsWith('repair-')) {
        vi.spyOn(reviewCompletion, 'generateReviewCompletion').mockResolvedValue(JSON.stringify({ findings: [finding] }))
        const error = scenario === 'repair-timeout' ? new DOMException('internal review timeout', 'TimeoutError') : new Error('unknown transport result')
        const repair = vi.spyOn(aiService, 'generateTextCompletion').mockImplementation(async (_system, _prompt, options) => {
          await prisma.aiUsageLog.create({ data: { userId: base.userId, novelId: base.novelId, targetType: 'quality_report', targetId: options!.targetId,
            action: 'agent3HumanityRevision', providerType: 'text', providerMode: 'custom', modelName: 'synthetic-unknown', durationMs: 20,
            usageSource: 'unknown', billingStatus: 'pending_usage', requestTokens: null, responseTokens: null } })
          throw error
        })
        try {
          await expect(qualityAnalyzeTool.execute({ ...ctx, callId: 'unknown-revision' }, { compilationId })).rejects.toBe(error)
          expect(repair).toHaveBeenCalledOnce()
          expect(ctx.signal.aborted).toBe(false)
          expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toEqual(before)
          const report = await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId } })
          expect(report.deterministicMetrics).toMatchObject({ autoRepairAttempted: true })
          expect(await prisma.aiUsageLog.findMany({ where: { userId: base.userId } })).toEqual([expect.objectContaining({ usageSource: 'unknown', billingStatus: 'pending_usage' })])
          const unknownUsage = await prisma.aiUsageLog.findMany({ where: { userId: base.userId } })
          const unknownLedger = await prisma.creditLedgerEntry.findMany({ where: { userId: base.userId }, orderBy: { id: 'asc' } })
          expect(await chapterBridgeCommitTool.execute(ctx, { compilationId })).not.toHaveProperty('outcome', 'failed')
          expect(await prisma.aiUsageLog.findMany({ where: { userId: base.userId } })).toEqual(unknownUsage)
          expect(await prisma.creditLedgerEntry.findMany({ where: { userId: base.userId }, orderBy: { id: 'asc' } })).toEqual(unknownLedger)
          expect(repair).toHaveBeenCalledOnce()
        } finally { await prisma.aiUsageLog.deleteMany({ where: { userId: base.userId } }) }
        return
      }
      let repairRequests = 0
      if (scenario === 'legacy') {
        const reserve = vi.spyOn(humanityQuality, 'reserveQualityAutoRepair')
        const critic = vi.spyOn(reviewCompletion, 'generateReviewCompletion').mockResolvedValue(JSON.stringify({ findings: [finding] }))
        const repair = vi.spyOn(aiService, 'generateTextCompletion').mockImplementation(async (_system, material, options) => {
          const marker = '待修订证据（只有 evidence 可替换，before/after 不可改写）：\n'
          expect(material).toContain(marker)
          const candidates = z.array(z.object({ findingId: z.string().min(1), signal: z.literal('emotion_grounding'), evidence: z.literal('停了一会') }))
            .parse(JSON.parse(material.slice(material.indexOf(marker) + marker.length)))
          expect(candidates).toHaveLength(1)
          if (!options?.targetId) throw new Error('The repair request must identify its saved quality report')
          expect(options.action).toBe('agent3HumanityRevision')
          expect(options.modelRuntime).toMatchObject({ tier: selectedRuntime.tier, provider: selectedRuntime.provider,
            modelName: selectedRuntime.modelName, reasoningEffort: selectedRuntime.reasoningEffort, multiplierBps: selectedRuntime.multiplierBps })
          const original = await getQualityReport(base.userId, base.novelId, options.targetId)
          expect(original.findings).toContainEqual(expect.objectContaining({ id: candidates[0].findingId, evidenceExcerpt: '停了一会', startOffset: 6, endOffset: 10 }))
          return JSON.stringify({ patches: candidates.map(candidate => ({ findingId: candidate.findingId, replacement: '握紧手指' })) })
        })
        const result = await qualityAnalyzeTool.execute({ ...ctx, callId: 'quality-first' }, { compilationId })
        expect(result).toMatchObject({
          summary: expect.stringContaining('已检查，修订'),
          output: expect.stringContaining('用 chapter_read 核对修改处和相关前文'),
        })
        expect(result.outcome).toBeUndefined()
        expect(critic).toHaveBeenCalledOnce()
        expect(reserve).toHaveBeenCalledOnce()
        expect(repair).toHaveBeenCalledOnce()
      } else {
        const lease = await claim(subject)
        const tools = [chapterBridgeGetTool, qualityAnalyzeTool]
        await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
          model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
          tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
          toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
          snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
            messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
              { id: 'bridge', name: 'chapter_bridge_get', arguments: JSON.stringify({ compilationId }) },
              { id: 'quality-first', name: 'quality_analyze', arguments: JSON.stringify({ compilationId }) },
            ] }], successfulToolSignatures: [] } })
        const window = getCreditWindow()
        await createToolFixtureCreditAccount({ data: { userId: base.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
        vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(selectedRuntime)
        vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
          rateCardId: 'quality-first-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
        const fetchMock = vi.fn(async (_url: unknown, init: RequestInit) => {
          const body = JSON.parse(String(init.body))
          const repairing = body.messages[0].content.includes('局部质量修订编辑')
          if (repairing) repairRequests++
          const content = repairing ? '{"patches":[{"key":"emotion_grounding:6:10","replacement":"握紧手指"}]}' : JSON.stringify({ findings: [finding] })
          return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`)
        })
        vi.stubGlobal('fetch', fetchMock)
        await executeDurableToolStep(lease, new AbortController().signal)
        const result = await executeDurableToolStep(lease, new AbortController().signal)
        expect(result).toMatchObject({ kind: 'tool' })
        if (result.kind !== 'tool') throw new Error('Expected known quality result')
        expect(result.result.outcome).toBeUndefined()
        expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: root!.id, action: 'quality_analyze' } } })).toBe(1)
        expect((await loadExecutionState(base.userId, runId)).frame.state.pendingOperationId).toBeNull()
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(repairRequests).toBe(1)
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(base.userId, { userId: base.userId }) })).toBe(2)
      }
      const report = await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId }, include: { findings: true } })
      const repaired = ['legacy', 'durable', 'ready-durable', 'waived-durable'].includes(scenario)
      expect(report).toMatchObject({ status: repaired ? 'repaired' : 'passed', repairRound: repaired ? 1 : 0 })
      expect(report.deterministicMetrics).toMatchObject({ independentCheck: 'complete' })
      if (!repaired) {
        expect(report.deterministicMetrics).not.toHaveProperty('autoRepairAttempted')
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toEqual(before)
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toBeNull()
        expect(report.findings[0].disposition).toBe('pending')
      } else {
        expect(report.deterministicMetrics).toMatchObject({ autoRepairAttempted: true })
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).revision).toBe(before.revision + 1)
        // Quality may safely repair first. Its new body still requires the author's current-version checks before commit.
        await commitWithAdvisoryReviewFacts({ ...subject, compilationId, chapterSummary: '核对门把动作', exitState: state, lastUnfinishedAction: '',
          hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '停住' })
        expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId } })).committedAt).toBeInstanceOf(Date)
      }
    })
  })
})

describe.runIf(available)('quality report integrity and atomic repair', () => {
  it.each(['complete', 'unavailable', 'unlocated', 'ambiguous', 'report-rollback', 'stale-source', 'repair', 'repair-rollback', 'no-op', 'empty', 'concurrent', 'wrong-compilation', 'tool-fallback', 'foreign-run', 'legacy-report', 'hash-mismatch', 'outer-transaction', 'outer-rollback', 'evidence-corrected', 'evidence-partial', 'evidence-unresolved', 'evidence-ambiguous', 'evidence-credit-failure', 'quality-provider-failure', 'quality-timeout-fallback', 'continuity-provider-failure'] as const)('%s cannot promote unverified reports or partially repair', async scenario => {
    await fixture(async f => {
      const compilation = await prepareStoryCompilation({ ...f, chapterId: f.chapterId, mode: 'balanced', intentSummary: '质量检查' })
      const compilationId = compilation.compilation.id
      const state = { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] }
      await saveSceneTasks({ ...f, compilationId, tasks: [{ purpose: '推进', entryState: state, goal: '找线索', obstacle: '锁门', choice: '绕路', cost: '时间', turn: '脚印', exitState: state, styleBudget: { description: 'low', dialogue: 'medium', rhetoric: 'low' } }] })
      await recordStoryCompilerWrite({ ...f, chapterId: f.chapterId, chapterOrderIndex: 1, chapterRevision: 1 })
      await persistCurrentContinuityReport({ ...f, compilationId, opinions: snapshot => continuityOpinionsFromSourceQuotes([], snapshot), expectedChapterRevision: 1, independentCheck: 'complete' })
      const ctx: ToolContext = { ...f, callId: 'quality', mode: 'build', creativeFreedom: 'stable', qualityMode: 'balanced', modelRuntime: selectedRuntime, signal: new AbortController().signal, emit: () => {} }
      if (scenario === 'quality-provider-failure' || scenario === 'continuity-provider-failure') {
        const error = new DataAccessError(402, 'CREDITS_EXHAUSTED', 'fixture credit gate')
        const model = vi.spyOn(aiService, 'generateTextCompletion').mockRejectedValue(error)
        // An explicit focus requests an independent check instead of reusing the fixture's valid baseline.
        const action = scenario === 'quality-provider-failure'
          ? qualityAnalyzeTool.execute(ctx, { chapterId: f.chapterId, compilationId })
          : continuityValidateTool.execute(ctx, { compilationId, focus: '额外检查' })
        await expect(action).rejects.toBe(error)
        expect(model).toHaveBeenCalledTimes(1)
        expect(await prisma.chapterQualityReport.count({ where: { chapterId: f.chapterId } })).toBe(0)
        return
      }
      if (scenario === 'quality-timeout-fallback') {
        // 每次调用硬超时(env.aiTextTimeoutMs)触发时 AbortSignal.timeout 抛 TimeoutError(非 DataAccessError)：
        // critic 不能让整次检查失败，而应降级为确定性兜底并交付报告(count=1)，根治“挂起→分析不出”。
        const timeout = new DOMException('The operation timed out.', 'TimeoutError')
        const model = vi.spyOn(aiService, 'generateTextCompletion').mockRejectedValue(timeout)
        expect(await qualityAnalyzeTool.execute(ctx, { chapterId: f.chapterId, compilationId })).toMatchObject({ outcome: 'failed' })
        expect(model).toHaveBeenCalledTimes(1)
        expect((await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId } })).status).toBe('failed')
        return
      }
      if (scenario.startsWith('evidence-')) {
        if (scenario === 'evidence-ambiguous') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '原文原文' } })
        const before = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
        const finding = { signal: 'emotion_grounding', severity: 'warning', quote: '原...文', explanation: '缺少动作', suggestion: '局部调整', confidence: 0.9 }
        // 可绑定意见照常保存；报告完整不代表已处理意见，不能直接提交。
        const partial = { signal: 'reader_pull', severity: 'warning', quote: '这段引用不在正文里', explanation: '缺少拉力', suggestion: '补充动作', confidence: 0.8 }
        const model = vi.spyOn(aiService, 'generateTextCompletion').mockResolvedValueOnce(JSON.stringify({ findings: scenario === 'evidence-partial' ? [finding, partial] : [finding] }))
        if (scenario === 'evidence-credit-failure') model.mockRejectedValueOnce(new DataAccessError(402, 'CREDITS_EXHAUSTED', 'fixture credit gate'))
        else model.mockResolvedValueOnce(JSON.stringify({ corrections: scenario === 'evidence-unresolved' ? [] : [{ index: 0, quote: '原文' }] }))
        const action = qualityAnalyzeTool.execute(ctx, { chapterId: f.chapterId, compilationId })
        if (scenario === 'evidence-credit-failure') await expect(action).rejects.toMatchObject({ code: 'CREDITS_EXHAUSTED' })
        else if (scenario === 'evidence-corrected' || scenario === 'evidence-partial') expect(await action).not.toHaveProperty('outcome')
        else expect(await action).toMatchObject({ outcome: 'failed', summary: '质量证据定位未完成' })
        expect(model).toHaveBeenCalledTimes(2)
        expect(model.mock.calls[1][2].action).toBe('agent3HumanityEvidenceCorrection')
        const saved = await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId }, include: { findings: true } })
        expect(saved.status).toBe(scenario === 'evidence-corrected' || scenario === 'evidence-partial' ? 'needs_repair' : 'failed')
        if (scenario === 'evidence-corrected') expect(saved.findings[0]).toMatchObject({ evidenceExcerpt: '原文', explanation: finding.explanation, suggestion: finding.suggestion })
        if (scenario === 'evidence-partial') {
          expect(saved.deterministicMetrics).toMatchObject({ independentCheck: 'complete', unlocatedFindings: 1, criticFindingCount: 2, droppedFindings: 0 })
          expect(saved.findings.filter(item => item.source === 'critic')).toEqual([expect.objectContaining({ evidenceExcerpt: '原文', explanation: finding.explanation })])
          await commitWithAdvisoryReviewFacts({ userId: f.userId, novelId: f.novelId, compilationId, chapterSummary: '摘要', exitState: state, lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '脚印', requireQuality: true, qualityReportId: saved.id })
        }
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: before.content, revision: before.revision })
        return
      }
      if (scenario === 'tool-fallback') {
        const model = vi.spyOn(aiService, 'generateTextCompletion').mockResolvedValueOnce('{}').mockResolvedValueOnce('{"findings":[]}')
        expect(await qualityAnalyzeTool.execute(ctx, { chapterId: f.chapterId, compilationId })).toMatchObject({ outcome: 'failed' })
        expect((await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId } })).status).toBe('failed')
        // A mocked return without settled usage/call evidence cannot authorize
        // an additional payment merely because the next fixture reply is valid.
        expect(await qualityAnalyzeTool.execute(ctx, { chapterId: f.chapterId, compilationId })).toMatchObject({ outcome: 'failed' })
        expect(model).toHaveBeenCalledTimes(1)
        return
      }
      const repairs = ['repair', 'repair-rollback', 'no-op', 'empty', 'concurrent', 'outer-transaction', 'outer-rollback'].includes(scenario)
      if (scenario === 'ambiguous') {
        await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '原文原文' } })
        await persistCurrentContinuityReport({ ...f, compilationId, opinions: snapshot => continuityOpinionsFromSourceQuotes([], snapshot), expectedChapterRevision: 1, independentCheck: 'complete' })
      }
      const input = { ...f, compilationId, chapterId: f.chapterId, chapterRevision: 1, mode: 'balanced' as const, deterministicMetrics: {}, deterministicFindings: [],
        criticComplete: scenario !== 'unavailable', criticFindings: repairs || scenario === 'unlocated' || scenario === 'ambiguous'
          ? [{ signal: 'emotion_grounding' as const, severity: 'warning' as const, quote: scenario === 'unlocated' ? '不在正文里' : '原文', explanation: '缺少具体动作', suggestion: '局部调整', confidence: 0.9 }] : [] }
      if (scenario === 'report-rollback') {
        await expect(prisma.$transaction(async tx => { await persistHumanityQualityReport(input, tx); throw new Error('fixture report rollback') })).rejects.toThrow('fixture report rollback')
        expect(await prisma.chapterQualityReport.count({ where: { chapterId: f.chapterId } })).toBe(0)
        return
      }
      if (scenario === 'stale-source') {
        await expect(prisma.$transaction(async tx => {
          await tx.chapter.update({ where: { id: f.chapterId }, data: { revision: { increment: 1 }, content: '新正文' } })
          await persistHumanityQualityReport(input, tx)
        })).rejects.toMatchObject({ code: 'QUALITY_SOURCE_STALE' })
        expect(await prisma.chapterQualityReport.count({ where: { chapterId: f.chapterId } })).toBe(0)
        return
      }
      if (scenario === 'wrong-compilation') {
        const model = vi.spyOn(aiService, 'generateTextCompletion').mockResolvedValue('{"findings":[]}')
        expect(await qualityAnalyzeTool.execute(ctx, { chapterId: f.chapterId, compilationId: randomUUID() })).toMatchObject({ outcome: 'failed' })
        expect(model).not.toHaveBeenCalled()
        await expectToolDenied(chapterBridgeCommitTool.execute(ctx, { compilationId: randomUUID() }), { code: 'COMPILATION_NOT_FOUND' })
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).status).toBe('active')
        return
      }
      if (scenario === 'foreign-run') {
        const other = await prisma.agentRun.create({ data: { userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'queued', engine: 'loop' } })
        expect((await buildHumanityQualityContext(f.userId, f.novelId, f.chapterId, other.id)).compilation).toBeNull()
        await expect(persistHumanityQualityReport({ ...input, runId: other.id })).rejects.toMatchObject({ code: 'QUALITY_COMPILATION_SCOPE_INVALID' })
        await expectToolDenied(chapterBridgeCommitTool.execute({ ...ctx, runId: other.id }, { compilationId }), { code: 'COMPILATION_NOT_FOUND' })
        return
      }
      if (scenario === 'outer-transaction' || scenario === 'outer-rollback') {
        const write = prisma.$transaction(async tx => {
          const report = await persistHumanityQualityReport(input, tx)
          await applyQualityRepair({ ...f, reportId: report.id, replacements: [{ findingId: report.findings[0].id, replacement: '安全改写'.repeat(30) }] }, tx)
          if (scenario === 'outer-rollback') throw new Error('outer effect receipt failed')
        })
        if (scenario === 'outer-rollback') await expect(write).rejects.toThrow('outer effect receipt failed')
        else await write
        const expected = scenario === 'outer-rollback' ? 0 : 1
        expect(await prisma.chapterQualityReport.count({ where: { chapterId: f.chapterId } })).toBe(expected)
        expect(await prisma.agentArtifact.count({ where: { runId: f.runId, artifactType: 'rewriteSelection' } })).toBe(expected)
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).revision).toBe(1 + expected)
        expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId } })).targetRevision).toBe(1 + expected)
        if (!expected) expect(await prisma.leakageCheck.count({ where: { runId: f.runId } })).toBe(0)
        return
      }
      const report = await persistHumanityQualityReport(input)
      const terminal = { userId: f.userId, novelId: f.novelId, compilationId, chapterSummary: '摘要', exitState: state, lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '脚印', requireQuality: true, qualityReportId: report.id }
      if (scenario === 'legacy-report' || scenario === 'hash-mismatch') {
        if (scenario === 'legacy-report') await prisma.chapterQualityReport.update({ where: { id: report.id }, data: { deterministicMetrics: {} } })
        else {
          await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '内容变化但旧版本号未更新' } })
          // Isolate the quality hash gate: continuity has checked the changed body, while quality still covers the old body.
          await persistCurrentContinuityReport({ ...f, compilationId, opinions: snapshot => continuityOpinionsFromSourceQuotes([], snapshot), expectedChapterRevision: 1, independentCheck: 'complete' })
          expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toMatchObject({
            checkedRevision: 1, checkedContent: '内容变化但旧版本号未更新', independentCheck: 'complete',
            continuityReport: { complete: true, revision: 1, contentHash: createHash('sha256').update('内容变化但旧版本号未更新').digest('hex') } })
        }
        await commitWithAdvisoryReviewFacts(terminal)
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).status).toBe('completed')
        expect((await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: report.id } })).deterministicMetrics).toEqual(
          scenario === 'legacy-report' ? {} : report.deterministicMetrics)
        return
      }
      if (['unavailable', 'unlocated', 'ambiguous'].includes(scenario)) {
        expect(report.status).toBe('failed')
        if (scenario === 'ambiguous') expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toMatchObject({
          checkedRevision: 1, checkedContent: '原文原文', independentCheck: 'complete',
          continuityReport: { complete: true, revision: 1, contentHash: createHash('sha256').update('原文原文').digest('hex') } })
        await commitWithAdvisoryReviewFacts(terminal)
        expect((await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: report.id } })).status).toBe('failed')
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).status).toBe('completed')
        return
      }
      if (scenario === 'complete') {
        expect(report.status).toBe('passed')
        expect(await commitChapterBridge(terminal)).toMatchObject({ compilationId, chapterRevision: 1 })
        return
      }
      const replacement = { findingId: report.findings[0].id, replacement: scenario === 'no-op' ? '原文' : '新文' }
      const repairInput = { userId: f.userId, novelId: f.novelId, runId: f.runId, reportId: report.id, replacements: scenario === 'empty' ? [] : [replacement] }
      if (['repair-rollback', 'no-op', 'empty'].includes(scenario)) {
        if (scenario === 'repair-rollback') {
          vi.spyOn(writingExperiments, 'recordWritingSignal').mockRejectedValueOnce(new Error('fixture quality rollback after effects'))
          await expect(applyQualityRepair(repairInput)).rejects.toThrow('fixture quality rollback after effects')
          expect(await prisma.agentArtifact.count({ where: { runId: f.runId, artifactType: 'rewriteSelection' } })).toBe(0)
        } else await expect(applyQualityRepair(repairInput)).rejects.toMatchObject({ code: 'QUALITY_REPAIR_NO_CHANGE' })
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
        expect(await getQualityReport(f.userId, f.novelId, report.id)).toMatchObject({ repairRound: 0, chapterRevision: 1, findings: [{ disposition: 'pending' }] })
        expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId } })).targetRevision).toBe(1)
        return
      }
      if (scenario === 'concurrent') {
        const results = await Promise.allSettled([applyQualityRepair(repairInput), applyQualityRepair(repairInput)])
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
        expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
      } else await applyQualityRepair(repairInput)
      expect(await getQualityReport(f.userId, f.novelId, report.id)).toMatchObject({ repairRound: 1, chapterRevision: 2, status: 'repaired' })
      expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toMatchObject({ checkedRevision: 1 })
      expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId } })).targetRevision).toBe(2)
      expect(await prisma.agentArtifact.count({ where: { runId: f.runId, artifactType: 'rewriteSelection' } })).toBe(1)
      await commitWithAdvisoryReviewFacts(terminal)
      expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toMatchObject({ checkedRevision: 1 })
      await persistCurrentContinuityReport({ ...f, compilationId, opinions: snapshot => continuityOpinionsFromSourceQuotes([], snapshot), expectedChapterRevision: 2, independentCheck: 'complete' })
      await commitWithAdvisoryReviewFacts(terminal)
      await persistHumanityQualityReport({ ...f, compilationId, chapterRevision: 2, mode: 'balanced', criticComplete: true,
        deterministicMetrics: {}, deterministicFindings: [], criticFindings: [] })
      expect(await commitChapterBridge(terminal)).toMatchObject({ compilationId, chapterRevision: 2 })
    })
  })
})

describe.runIf(available)('durable quality actual tool chain', () => {
  const scenarios = ['retain', 'mixed-retain', 'no-op-repair', 'format-35', 'complete-35', 'source-id', 'invalid-source-id', 'success', 'repair', 'evidence-corrected', 'evidence-unresolved', 'format', 'truncated', 'format-retry', 'unknown', 'stale-chapter', 'stale-compiler', 'rollback-resume', 'late-resume', 'protected', 'missing', 'long', 'repair-stale', 'stale-source', 'approval-denied', 'standalone', 'context-change', 'full-chain', 'original-request', 'original-request-resume', 'legacy-quality-resume', 'legacy-quality-stale', 'v9-quality-resume', 'v2-quality-resume', 'v2-quality-stale', 'json-noise', 'duplicate-keys', 'mixed-source', 'v4-parser-noise', 'format-valid', 'format-valid-repair', 'format-recovery-unknown', 'format-recovery-stale', 'format-recovery-rollback', 'format-expired', 'old-format-full-chain', 'v9-format-full-chain', 'format-reprepare', 'synthetic-mechanical', 'synthetic-partial', 'v5-parser-mechanical', 'v6-parser-mechanical', 'v7-parser-mechanical'] as const
  for (const scenario of scenarios) it(`${scenario} preserves paid results and atomic business effects`, {
    timeout: ['old-format-full-chain', 'v9-format-full-chain'].includes(scenario) ? DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS : undefined,
  }, async ({ signal }) => {
    const lifecycle = createDurableTestLifecycle(signal, ['old-format-full-chain', 'v9-format-full-chain'].includes(scenario)
      ? entry => console.info('[durable-quality-stage]', JSON.stringify(entry)) : undefined)
    // Profiling remains an explicit diagnostic, outside normal CI timing.
    // The collected CI samples include ~177ms in inspector.post alone; leaving
    // that observer enabled on every run can make cleanup cross the deadline.
    const stopCpu = scenario === 'v9-format-full-chain' && process.env.CHEVOINK_TEST_CPU_PROFILE === '1'
      ? await startDurableTestCpuProfile() : undefined
    const active = lifecycle.active
    const verification = <T>(work: () => PromiseLike<T>) => lifecycle.phase('verification', work)
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    const authorRequest = '改写当前章为都市异能爽文第一章。主角陆望，31岁，夜班设备维护员。1800字，低谷仅一段；觉醒后识别旧镜头的价值；停在买主报价前；只输出标题与正文。'
    const retaining = scenario === 'retain' || scenario === 'mixed-retain'
    const legacyFullChain = scenario === 'old-format-full-chain' || scenario === 'v9-format-full-chain'
    const noOpRepair = scenario === 'no-op-repair'
    const checkingOriginal = scenario === 'original-request' || scenario === 'original-request-resume'
    const oldWorkVersion = scenario === 'legacy-quality-resume' || scenario === 'legacy-quality-stale' ? 1 : scenario === 'v2-quality-resume' || scenario === 'v2-quality-stale' ? 2 : scenario === 'v4-parser-noise' ? 4 : scenario === 'v9-quality-resume' ? 9 : null
    const legacyWork = oldWorkVersion !== null
    try { await fixture(async f => {
      let lease = await lifecycle.phase('lease', () => claim(f))
      const before = retaining || noOpRepair ? 'He waited. She turned.' : scenario === 'long' ? '开头锚点' + '长正文'.repeat(6000) + '末尾锚点' : '原文'
      await lifecycle.phase('chapter.seed', () => prisma.chapter.update({ where: { id: f.chapterId }, data: { content: before, wordCount: before.length } }))
      let sourceId: string | undefined
      if (scenario === 'stale-source') {
        const current = await prisma.chapter.update({ where: { id: f.chapterId }, data: { orderIndex: 2, orderInVolume: 2 } })
        sourceId = (await prisma.chapter.create({ data: { authorId: f.userId, novelId: f.novelId, volumeId: current.volumeId, title: '前章', content: '前文', wordCount: 2, orderIndex: 1, orderInVolume: 1 } })).id
      }
      const compilation = await lifecycle.phase('compiler.prepare', () => prepareStoryCompilation({ ...f, chapterId: f.chapterId, mode: 'balanced', intentSummary: '检查本章' }))
      const compilationId = compilation.compilation.id
      const state = { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] }
      if (!legacyFullChain) await lifecycle.phase('compiler.tasks', () => saveSceneTasks({ ...f, compilationId, tasks: [{ purpose: '推进场景', entryState: state, goal: '寻找线索', obstacle: '门已上锁', choice: '绕路', cost: '耗费时间', turn: '发现脚印', exitState: state,
        styleBudget: { description: 'low', dialogue: 'medium', rhetoric: 'low' } }] }))
      if (['old-format-full-chain', 'v9-format-full-chain'].includes(scenario)) {
        await lifecycle.phase('baseline', async () => {
          await active(() => recordStoryCompilerWrite({ ...f, chapterId: f.chapterId, chapterOrderIndex: 1, chapterRevision: 1 }))
          await active(() => persistCurrentContinuityReport({ ...f, compilationId, expectedChapterRevision: 1, independentCheck: 'complete', opinions: snapshot => continuityOpinionsFromSourceQuotes([], snapshot) }))
        })
      }
      const tools = [chapterBridgeGetTool, chapterReadTool, qualityAnalyzeTool, continuityValidateTool, chapterBridgeCommitTool]
      const calls = [{ id: 'bridge', name: 'chapter_bridge_get', arguments: JSON.stringify({ compilationId }) }, { id: 'check', name: 'quality_analyze', arguments: JSON.stringify({ compilationId }) }]
      // Quality reads its own current owned body and compiler binding. The
      // historical full chain needs no preliminary bridge/scene stage.
      if (legacyFullChain) calls.shift()
      if (scenario === 'retain' || noOpRepair || scenario === 'success' || scenario === 'repair' || scenario === 'context-change' || scenario === 'format' || scenario === 'v9-quality-resume') calls.push({ id: 'cached', name: 'quality_analyze', arguments: JSON.stringify({ compilationId }) })
      if (scenario === 'standalone') {
        await prisma.storyCompilation.delete({ where: { id: compilationId } })
        calls[0] = { id: 'read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) }
        calls[1].arguments = JSON.stringify({ chapterId: f.chapterId })
      }
      if (scenario === 'full-chain') {
        calls.splice(1, 0, { id: 'continuity-first', name: 'continuity_validate', arguments: JSON.stringify({ compilationId }) }, { id: 'continuity-recheck', name: 'continuity_validate', arguments: JSON.stringify({ compilationId }) })
        calls.push({ id: 'continuity', name: 'continuity_validate', arguments: JSON.stringify({ compilationId }) }, { id: 'commit', name: 'chapter_bridge_commit', arguments: JSON.stringify({ compilationId }) })
      }
      if (scenario === 'missing') calls.shift()
      await lifecycle.phase('runtime.seed', () => initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: scenario === 'approval-denied' && tool.name === 'quality_analyze' ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: ['complete-35', 'format-35', 'protected', 'source-id', 'invalid-source-id'].includes(scenario) ? [f.chapterId] : [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '完整检查本章' }, { role: 'assistant', content: null, toolCalls: calls }], successfulToolSignatures: [] } }))
      const window = getCreditWindow()
      await lifecycle.phase('credit.seed', () => createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } }))
      const runtime = vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(selectedRuntime)
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
        rateCardId: 'quality-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      const repairing = ['repair', 'evidence-corrected', 'format-retry', 'rollback-resume', 'repair-stale', 'format-valid-repair', 'format-recovery-rollback'].includes(scenario)
      let requests = 0
      let admittedLegacy: { id: string; inputHash: string; inputSnapshot: Prisma.JsonValue } | undefined
      const fetchMock = vi.fn(async (_url: unknown, init: RequestInit) => {
        lifecycle.mockRequest()
        requests++
        const body = JSON.parse(String(init.body))
        if (['json-noise', 'duplicate-keys', 'mixed-source', 'v4-parser-noise', 'synthetic-mechanical', 'synthetic-partial', 'v5-parser-mechanical'].includes(scenario) || scenario.startsWith('format')) {
          expect(body.reasoning_effort).toBe('none')
          expect(body.thinking?.type).not.toBe('enabled')
        }
        expect(body.max_tokens).toBe(16_384)
        expect(body.tools).toBeUndefined()
        expect(body.messages.map((item: { role: string }) => item.role)).toEqual(['system', 'user'])
        if (scenario === 'repair' && requests === 2) {
          const material = body.messages[1].content as string, marker = '待修订证据（只有 evidence 可替换，before/after 不可改写）：\n'
          expect(material.split(`当前完整正文（只读语境；只有请求的 evidence 可改）：${JSON.stringify(before)}`)).toHaveLength(2)
          const candidates = z.array(z.object({ key: z.string(), evidence: z.string(), explanation: z.string(), suggestion: z.string(),
            start: z.number().int(), end: z.number().int() }).strict()).parse(JSON.parse(material.slice(material.indexOf(marker) + marker.length)))
          expect(candidates).toHaveLength(1)
          expect(candidates[0]).toMatchObject({ evidence: before, start: 0, end: before.length })
          expect(before.slice(candidates[0].start, candidates[0].end)).toBe(candidates[0].evidence)
        }
        if (checkingOriginal) {
          expect(body.messages[1].content).toContain(JSON.stringify(authorRequest))
          expect(body.messages[1].content).toContain('首章收益与情绪强度')
          expect(body.messages[0].content).toContain('不能授权改文')
        }
        if (legacyWork && requests === 1) expect(body.messages[1].content).toBe('合成升级前冻结的完整正文与点评输入')
        if (scenario === 'v9-quality-resume' && requests === 2) {
          expect(body.messages[1].content).toContain(before)
          expect(body.messages[0].content).toContain('同句与跨句都检查')
        }
        if ((scenario === 'legacy-quality-stale' || scenario === 'v2-quality-stale')) await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '用户新文', revision: { increment: 1 } } })
        if (scenario === 'long') { expect(body.messages[1].content).toContain('开头锚点'); expect(body.messages[1].content).toContain('末尾锚点'); expect(body.messages[1].content).toContain(before) }
        if (scenario === 'unknown') throw new Error('fixture unknown critic')
        if (scenario === 'format-recovery-unknown' && requests === 2) throw new Error('fixture unknown format recovery')
        if (scenario === 'format-recovery-stale' && requests === 2) await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '用户新文', revision: { increment: 1 } } })
        if (scenario === 'stale-chapter' || scenario === 'repair-stale' && requests === 1) await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '用户新文', revision: { increment: 1 } } })
        if (sourceId) await prisma.chapter.update({ where: { id: sourceId }, data: { content: '新的前文', revision: { increment: 1 } } })
        if (scenario === 'stale-compiler') await prisma.storyCompilation.update({ where: { id: compilationId }, data: { preparedContext: { changed: true } } })
        if (scenario === 'late-resume') await pauseDurableTask(f.userId, lease.runId)
        const recovering = ['format-valid', 'format-valid-repair', 'format-recovery-unknown', 'format-recovery-stale', 'format-recovery-rollback'].includes(scenario)
        const content = retaining || noOpRepair ? requests === 1 ? JSON.stringify({ findings: [
          { signal: 'emotion_grounding', severity: 'warning', quote: 'He waited.', explanation: 'The waiting needs a concrete action.', suggestion: 'Consider a local action.', confidence: 0.9 },
          { signal: 'emotion_grounding', severity: 'warning', quote: 'She turned.', explanation: 'The turn needs a motive.', suggestion: 'Consider the surrounding motive.', confidence: 0.9 },
        ] }) : noOpRepair ? JSON.stringify({ patches: [
          { key: 'emotion_grounding:0:10', replacement: 'He waited.' },
          { key: 'emotion_grounding:11:22', replacement: 'She turned.' },
        ] }) : JSON.stringify({ patches: scenario === 'mixed-retain' ? [{ key: 'emotion_grounding:0:10', replacement: 'He moved.' }] : [],
          retainedFindings: (scenario === 'mixed-retain' ? ['emotion_grounding:11:22'] : ['emotion_grounding:0:10', 'emotion_grounding:11:22'])
            .map(key => ({ key, reason: 'The current surrounding action already supports this fact.' })) })
          : scenario === 'format-35' && requests === 1 ? '{"findings":[{"sentence_homology","severity":"advisory"}]}'
          : scenario === 'v9-quality-resume' ? '{"findings":[]}'
          : scenario === 'complete-35' || scenario === 'format-35' ? JSON.stringify({ findings: Array.from({ length: 35 }, (_, index) => ({ signal: 'emotion_grounding', severity: 'advisory', quote: '原文', explanation: `独立意见${index}`, suggestion: `真实建议${index}`, confidence: 0.9 })) })
          : scenario === 'synthetic-mechanical' || scenario === 'v5-parser-mechanical' || scenario === 'v6-parser-mechanical' || scenario === 'v7-parser-mechanical' ? '说明：[仅合成文字噪声\n{"findings":[],}\n备注：[非报告文字'
          : scenario === 'synthetic-partial' ? JSON.stringify({ findings: [{ signal: 'emotion_grounding', severity: 'advisory', quote: '原文', explanation: '真实意见', suggestion: '保留待审' }, null] })
          : ['old-format-full-chain', 'v9-format-full-chain'].includes(scenario) ? requests === 1 ? 'broken JSON'
          : requests === 2 ? JSON.stringify({ findings: [{ signal: 'emotion_grounding', severity: 'warning', quote: '原文', explanation: '缺少具体动作', suggestion: '落实动作', confidence: 0.9 }] })
            : requests === 3 ? '{"patches":[{"key":"emotion_grounding:0:2","replacement":"新文"}]}' : '{"findings":[]}'
          : recovering ? requests === 1 ? 'broken JSON'
          : requests === 2 ? JSON.stringify({ findings: repairing ? [{ signal: 'emotion_grounding', severity: 'warning', quote: '原文', explanation: '缺少动作', suggestion: '改成新文', confidence: 0.9 }] : [] })
            : '{"patches":[{"key":"emotion_grounding:0:2","replacement":"新文"}]}'
          : scenario === 'json-noise' || scenario === 'v4-parser-noise' ? '{"note":"before"}\n```json\n{"findings":[]}\n```\n{"note":"after"}'
          : scenario === 'duplicate-keys' ? '{"findings":[null],"findings":[]}'
            : scenario === 'mixed-source' ? JSON.stringify({ findings: [body.messages[1].content.match(/q[a-f0-9]{12}(?:[a-f0-9]{52})?/)[0], 'q' + '0'.repeat(64)].map(sourceId => ({ sourceId, signal: 'emotion_grounding', severity: 'advisory', explanation: '真实意见', suggestion: '保留待审' })) })
              : scenario === 'source-id' || scenario === 'invalid-source-id' ? JSON.stringify({ findings: [{ sourceId: scenario === 'source-id' ? body.messages[1].content.match(/q[a-f0-9]{12}(?:[a-f0-9]{52})?/)[0] : 'q' + '0'.repeat(64), signal: 'emotion_grounding', severity: 'advisory', explanation: '需要具体动作', suggestion: '保留人物声音' }] }) : scenario === 'evidence-corrected' || scenario === 'evidence-unresolved'
          ? requests === 1
            ? JSON.stringify({ findings: [{ signal: 'emotion_grounding', severity: 'advisory', quote: '错误引用', explanation: '需要更具体动作', suggestion: '保留待审', confidence: 0.9 }] })
            : requests === 2 ? JSON.stringify({ corrections: [{ index: 0, quote: scenario === 'evidence-corrected' ? '原文' : '仍不存在' }] })
              : '{"patches":[{"key":"emotion_grounding:0:2","replacement":"新文"}]}'
          : scenario === 'full-chain' ? (() => {
            const system = String(body.messages[0].content)
            if (system.includes('对照本章和前文的小说原文')) {
              const evidence = z.array(z.tuple([z.string().regex(/^q[a-f0-9]{12}$/u), z.string()]))
              const material = z.object({ 本章: evidence, 前文: z.array(evidence) }).parse(JSON.parse(body.messages[1].content))
              const sourceId = material.本章.find(([, text]) => text === before)?.[0]
              expect(sourceId).toBeTruthy()
              return JSON.stringify({ findings: [{ signal: 'body', severity: 'warning', explanation: '原文承接不足', suggestion: '局部澄清', evidence: [{ sourceId }] }],
                patches: [{ oldText: '原文', newText: '禁止使用critic补丁' }] })
            }
            if (system.includes('只替换列出的本章原文片段')) {
              const material = JSON.parse(body.messages[1].content)
              return JSON.stringify({ patches: [], retainedFindings: material.findings.map((finding: { findingId: string }) => ({ findingId: finding.findingId, reason: '保留当前动作与原始作者意图，未获得更安全的替换。' })) })
            }
            if (system.includes('局部质量修订编辑')) return JSON.stringify({ patches: [], retainedFindings: [{ key: 'emotion_grounding:0:2', reason: '当前动作支持作者原意，保留原文并待审。' }] })
            return JSON.stringify({ findings: [{ signal: 'emotion_grounding', severity: 'advisory', quote: '原文', explanation: '需要具体动作', suggestion: '局部落实', confidence: 0.9 }],
              patches: [{ key: 'emotion_grounding:0:2', replacement: '禁止使用critic补丁' }] })
          })() : scenario === 'context-change' || scenario === 'repair' && requests === 3 ? '{"findings":[]}' : scenario === 'format' || scenario === 'format-reprepare' || scenario === 'format-retry' && requests === 2 ? 'broken JSON'
          : requests === 1 ? JSON.stringify({ findings: repairing || scenario === 'protected' ? [{ signal: 'emotion_grounding', severity: 'warning', quote: '原文', explanation: '缺少动作', suggestion: '改成新文', confidence: 0.9 }] : [] })
          : '{"patches":[{"key":"emotion_grounding:0:2","replacement":"新文"}]}'
        lifecycle.assertActive()
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: scenario === 'truncated' ? 'length' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`)
      })
      vi.stubGlobal('fetch', fetchMock)
      const step = () => lifecycle.phase('step', () => executeDurableToolStep(lease, signal))
      if (scenario !== 'missing' && !legacyFullChain) await step()
      if (scenario === 'v5-parser-mechanical' || scenario === 'v6-parser-mechanical' || scenario === 'v7-parser-mechanical') {
        const originalPrepare = toolCursor.prepareToolCursorOperation
        vi.spyOn(toolCursor, 'prepareToolCursorOperation').mockImplementationOnce(async (token, cursor, input, tx) => {
          const snapshot = JSON.parse(JSON.stringify(input.operationInput)) as { work: Record<string, unknown> }
          snapshot.work.version = scenario === 'v7-parser-mechanical' ? 7 : scenario === 'v6-parser-mechanical' ? 6 : 5
          freezeLegacySources(snapshot.work, scenario === 'v7-parser-mechanical' ? 6 : 5)
          snapshot.work.parserVersion = scenario === 'v5-parser-mechanical' ? 1 : 2
          if (scenario === 'v5-parser-mechanical') delete snapshot.work.repairSourceReferences
          const prepared = await originalPrepare(token, cursor, { ...input, operationInput: runtimeJson(snapshot).value }, tx)
          admittedLegacy = { id: prepared.operation.id, inputHash: prepared.operation.inputHash, inputSnapshot: prepared.operation.inputSnapshot }
          throw new Error('fixture historical v5 admitted')
        })
        await expect(step()).rejects.toThrow('fixture historical v5 admitted')
      }
      if (['old-format-full-chain', 'v9-format-full-chain'].includes(scenario)) {
        const originalPrepare = toolCursor.prepareToolCursorOperation
        vi.spyOn(toolCursor, 'prepareToolCursorOperation').mockImplementationOnce(async (token, cursor, input, tx) => {
          lifecycle.assertActive()
          const snapshot = JSON.parse(JSON.stringify(input.operationInput)) as { work: Record<string, unknown> }
          snapshot.work.version = 4
          freezeLegacySources(snapshot.work)
          snapshot.work.parserVersion = 1
          delete snapshot.work.repairSourceReferences
          delete snapshot.work.formatRecovery
          delete snapshot.work.deadlineAt
          const prepared = await active(() => originalPrepare(token, cursor, { ...input, operationInput: runtimeJson(snapshot).value }, tx))
          admittedLegacy = { id: prepared.operation.id, inputHash: prepared.operation.inputHash, inputSnapshot: prepared.operation.inputSnapshot }
          throw new Error('fixture historical v4 admitted')
        })
        await expect(step()).rejects.toThrow('fixture historical v4 admitted')
        expect(await step()).toMatchObject({ result: { outcome: 'failed', failureCode: 'QUALITY_REPORT_INCOMPLETE' } })
        const oldReport = await verification(() => prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId } }))
        const historicalRecovery = await verification(() => prisma.$transaction(tx => readQualityFormatRecovery(tx, { ...f, runId: lease.runId }, { chapterId: f.chapterId })))
        expect(historicalRecovery).toMatchObject({ reportId: oldReport.id, chapterRevision: 1 })
        const append = (next: Array<{ id: string; name: string; arguments: string }>) => lifecycle.phase('append', async () => {
          const frame = (await active(() => loadExecutionState(f.userId, lease.runId))).frame
          await active(() => saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
            snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: null, toolCalls: next }] } }))
        })
        await append([{ id: 'restore-quality', name: 'quality_analyze', arguments: JSON.stringify({ compilationId }) }])
        if (scenario === 'v9-format-full-chain') {
          const originalPrepare = toolCursor.prepareToolCursorOperation
          let frozenRecovery: { id: string; inputHash: string; inputSnapshot: Prisma.JsonValue } | undefined
          vi.spyOn(toolCursor, 'prepareToolCursorOperation').mockImplementationOnce(async (token, cursor, input, tx) => {
            lifecycle.assertActive()
            const snapshot = JSON.parse(JSON.stringify(input.operationInput)) as { work: Record<string, unknown> }
            // Freeze the real old recovery proof explicitly: a current new
            // ordinary call now starts fresh after a settled failure.
            snapshot.work.formatRecovery = historicalRecovery
            expect(snapshot.work.formatRecovery).toMatchObject({ contextHash: qualityReviewContextHash(await verification(() => buildHumanityQualityContext(f.userId, f.novelId, f.chapterId, f.runId)), 'humanity-context.v2') })
            snapshot.work.version = 9
            freezeLegacySources(snapshot.work, 6)
            snapshot.work.criticSystem = '合成升级前冻结的完整审校规则。只输出 findings JSON。'
            snapshot.work.repairSystem = '合成升级前冻结的局改规则。只替换 evidence。'
            const prepared = await active(() => originalPrepare(token, cursor, { ...input, operationInput: runtimeJson(snapshot).value }, tx))
            frozenRecovery = { id: prepared.operation.id, inputHash: prepared.operation.inputHash, inputSnapshot: prepared.operation.inputSnapshot }
            return prepared
          })
          const originalEffect = runtimeOperations.commitOperationEffect
          vi.spyOn(runtimeOperations, 'commitOperationEffect').mockImplementationOnce((token, id, digest, work) => originalEffect(token, id, digest, async tx => {
            await active(() => work(tx)); throw new Error('fixture paid v9 recovery interrupted before effect')
          }))
          await expect(step()).rejects.toThrow('fixture paid v9 recovery interrupted before effect')
          const paidCount = fetchMock.mock.calls.length
          const sourceAfterPayment = await verification(() => prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: oldReport.id } }))
          expect(sourceAfterPayment.deterministicMetrics).toMatchObject({ formatRecovery: { operationId: frozenRecovery!.id, contextHash: qualityReviewContextHash(await verification(() => buildHumanityQualityContext(f.userId, f.novelId, f.chapterId, f.runId)), 'humanity-context.v2') } })
          expect(await step()).toMatchObject({ result: { summary: expect.stringContaining('自动修订') } })
          expect(fetchMock).toHaveBeenCalledTimes(paidCount)
          expect(await verification(() => prisma.agentOperation.findUniqueOrThrow({ where: { id: frozenRecovery!.id }, select: { id: true, inputHash: true, inputSnapshot: true } }))).toEqual(frozenRecovery)
          const sourceAfterReplay = await verification(() => prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: oldReport.id } }))
          expect(sourceAfterReplay.deterministicMetrics).toEqual(sourceAfterPayment.deterministicMetrics)
        } else {
          expect(await step()).toMatchObject({ result: { summary: expect.stringContaining('自动修订') } })
        }
        const recovered = await verification(() => prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId, status: 'repaired' }, include: { findings: true } }))
        expect(recovered).toMatchObject({ chapterRevision: 2, repairRound: 1, deterministicMetrics: scenario === 'old-format-full-chain'
          ? { independentCheck: 'complete', autoRepairAttempted: true } : { formatRecovery: { reportId: oldReport.id, state: 'completed' } } })
        if (scenario === 'old-format-full-chain') {
          expect(recovered.deterministicMetrics).not.toHaveProperty('formatRecovery')
          expect(await verification(() => prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: oldReport.id } }))).toEqual(oldReport)
        }
        expect(recovered.findings[0].disposition).toBe('repaired')
        expect(await verification(() => prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } }))).toMatchObject({ content: '新文', revision: 2 })
        await commitWithAdvisoryReviewFacts({ ...f, compilationId, chapterSummary: '本章新终态', exitState: state, lastUnfinishedAction: '', hookDecision: '',
          delayedHookReason: '', openingStructure: '动作', endingStructure: '动作', requireQuality: true, qualityReportId: recovered.id })
        expect(await lifecycle.phase('memory', () => advanceDurableMemory(lease))).not.toBeNull()
        await append([{ id: 'current-continuity', name: 'continuity_validate', arguments: JSON.stringify({ compilationId }) },
          { id: 'current-quality', name: 'quality_analyze', arguments: JSON.stringify({ compilationId }) },
          { id: 'current-commit', name: 'chapter_bridge_commit', arguments: JSON.stringify({ compilationId }) }])
        expect(await step()).toMatchObject({ result: { summary: expect.stringContaining('连续性检查') } })
        const currentQuality = await step()
        expect(currentQuality).toMatchObject({ kind: 'tool', result: { summary: '人类感质量检查' } })
        if (currentQuality.kind !== 'tool') throw new Error('Expected current quality result')
        expect(currentQuality.result.outcome).toBeUndefined()
        const committed = await step()
        expect(committed).toMatchObject({ kind: 'tool', result: { summary: '章节已提交' } })
        if (committed.kind !== 'tool') throw Error('Expected actual current chapter commit')
        expect(committed.result.outcome).toBeUndefined()
        expect(await verification(() => prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId }, include: { bridge: true } })))
          .toMatchObject({ status: 'completed', bridge: { targetRevision: 2, committedAt: expect.any(Date) } })
        expect(await verification(() => prisma.agentOperation.findUniqueOrThrow({ where: { id: admittedLegacy!.id }, select: { id: true, inputHash: true, inputSnapshot: true } }))).toEqual(admittedLegacy)
        expect(fetchMock).toHaveBeenCalledTimes(5)
        expect(await verification(async () => prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) }))).toBe(5)
        const repair = await verification(() => prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'quality_repair' } }))
        if (scenario === 'old-format-full-chain') {
          expect(repair.parentOperationId).not.toBe(admittedLegacy!.id)
          expect(await verification(() => prisma.agentOperation.count({ where: { parentOperationId: repair.parentOperationId, action: 'quality_critic' } }))).toBe(1)
          expect(await verification(() => prisma.agentOperation.count({ where: { parentOperationId: repair.parentOperationId, action: 'quality_format_recovery' } }))).toBe(0)
        } else {
          const format = await verification(() => prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'quality_format_recovery' } }))
          expect(repair.parentOperationId).toBe(format.parentOperationId)
          expect(await verification(() => prisma.agentOperation.count({ where: { parentOperationId: format.parentOperationId, action: 'quality_critic' } }))).toBe(0)
        }
        return
      }
      if (scenario === 'format-expired') {
        const originalPrepare = toolCursor.prepareToolCursorOperation
        vi.spyOn(toolCursor, 'prepareToolCursorOperation').mockImplementationOnce(async (token, cursor, input, tx) => {
          const snapshot = JSON.parse(JSON.stringify(input.operationInput)) as { work: Record<string, unknown> }
          snapshot.work.deadlineAt = Date.now() - 1
          await originalPrepare(token, cursor, { ...input, operationInput: runtimeJson(snapshot).value }, tx)
          throw new Error('fixture expired work admitted')
        })
        await expect(step()).rejects.toThrow('fixture expired work admitted')
      }
      if (legacyWork) {
        // Admit a real v1 operation before provider dispatch, rather than edit
        // an already paid operation's immutable inputs or identity.
        const originalPrepare = toolCursor.prepareToolCursorOperation
        vi.spyOn(toolCursor, 'prepareToolCursorOperation').mockImplementationOnce(async (token, cursor, input, tx) => {
          const snapshot = JSON.parse(JSON.stringify(input.operationInput)) as { work: Record<string, unknown> }
          const legacy = qualityWorkContextProjection(await buildHumanityQualityContext(f.userId, f.novelId, f.chapterId, f.runId), oldWorkVersion!)
          if (oldWorkVersion! >= 4) freezeLegacySources(snapshot.work, oldWorkVersion! >= 7 ? 6 : 5)
          snapshot.work = { ...snapshot.work, version: oldWorkVersion, contextHash: runtimeJson(JSON.parse(JSON.stringify(legacy))).hash,
            criticInput: '合成升级前冻结的完整正文与点评输入', criticSystem: '合成升级前的只读点评规则；只输出 findings JSON。' }
          delete snapshot.work.repairContextComplete
          if (oldWorkVersion! < 9) {
            delete snapshot.work.parserVersion
            delete snapshot.work.repairSourceReferences
            delete snapshot.work.formatRecovery
            delete snapshot.work.deadlineAt
          }
          const prepared = await originalPrepare(token, cursor, { ...input, operationInput: runtimeJson(snapshot).value }, tx)
          admittedLegacy = { id: prepared.operation.id, inputHash: prepared.operation.inputHash, inputSnapshot: prepared.operation.inputSnapshot }
          throw new Error('fixture pre-upgrade admission interrupted')
        })
        await expect(step()).rejects.toThrow('fixture pre-upgrade admission interrupted')
      }
      if (scenario === 'approval-denied') {
        const waiting = await step()
        if (waiting.kind !== 'waiting_approval') throw new Error('Expected approval')
        await resolveDurableApproval({ userId: f.userId, runId: f.runId, requestId: waiting.approvalId, callId: 'check', approved: false, alwaysAllow: false })
        runtime.mockRejectedValue(new Error('Denied tool must not resolve model configuration'))
        expect(await step()).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
        expect(fetchMock).not.toHaveBeenCalled()
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toBeNull()
        return
      }
      if (scenario === 'rollback-resume' || scenario === 'original-request-resume' || scenario === 'legacy-quality-resume' || scenario === 'v2-quality-resume' || scenario === 'format-recovery-rollback') {
        const original = runtimeOperations.commitOperationEffect
        vi.spyOn(runtimeOperations, 'commitOperationEffect').mockImplementationOnce((token, id, digest, work) => original(token, id, digest, async tx => { await work(tx); throw new Error('fixture quality rollback') }))
        await expect(step()).rejects.toThrow('fixture quality rollback')
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe(before)
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toBeNull()
        expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: f.rootId, action: 'quality_analyze' } } })).toBe(0)
        await pauseDurableTask(f.userId, lease.runId)
      }
      if (scenario === 'late-resume') await expect(step()).rejects.toMatchObject({ code: 'RUNTIME_NOT_ACTIVE' })
      if (scenario === 'late-resume' || scenario === 'rollback-resume' || scenario === 'original-request-resume' || scenario === 'legacy-quality-resume' || scenario === 'v2-quality-resume' || scenario === 'format-recovery-rollback') {
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'quality-resume')
        runtime.mockRejectedValue(new Error('Must replay without resolving current model configuration'))
      }
      if (scenario === 'unknown' || scenario === 'format-recovery-unknown') {
        await expect(step()).rejects.toThrow(scenario === 'unknown' ? 'fixture unknown critic' : 'fixture unknown format recovery')
        await expect(step()).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
        expect(fetchMock).toHaveBeenCalledTimes(scenario === 'unknown' ? 1 : 2)
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).validation).toBeNull()
        return
      }
      if (scenario === 'full-chain') {
        expect(await step()).toMatchObject({ result: { summary: expect.stringContaining('连续性检查') } })
        expect(await step()).toMatchObject({ result: { summary: expect.stringContaining('连续性检查') } })
      }
      const result = await step()
      if (retaining || noOpRepair) {
        expect(result.kind).toBe('tool')
        if (result.kind !== 'tool') throw new Error('Expected quality result')
        const mixed = scenario === 'mixed-retain'
        const report = await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId }, include: { findings: { orderBy: { startOffset: 'asc' } } } })
        expect(report).toMatchObject({ status: mixed ? 'repaired' : 'needs_repair', chapterRevision: mixed ? 2 : 1, repairRound: mixed ? 1 : 0 })
        expect(report.findings.map(item => item.disposition)).toEqual(mixed ? ['repaired', 'pending'] : ['pending', 'pending'])
        expect(report.findings.every(item => item.authorFeedback === null)).toBe(true)
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ revision: mixed ? 2 : 1, content: mixed ? 'He moved. She turned.' : before })
        if (retaining) expect(result.result.output).toContain('The current surrounding action already supports this fact.')
        expect(result.result.output).toContain('The turn needs a motive.')
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_critic' } })).toBe(1)
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_repair_retry' } })).toBe(0)
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(2)
        if (noOpRepair) {
          expect(await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'quality_analyze' } }))
            .toMatchObject({ inputSnapshot: { input: { work: { version: 15 } } } })
          expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_repair' } })).toBe(1)
          expect(await prisma.chapterQualityReport.count({ where: { chapterId: f.chapterId, status: 'passed' } })).toBe(0)
          expect(result.result.snapshot).toBeUndefined()
          expect(result.result.display?.kind).not.toBe('chapterDiff')
        }
        if (!mixed) {
          await step()
          expect(await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: report.id }, include: { findings: { orderBy: { startOffset: 'asc' } } } })).toEqual(report)
        }
        expect(fetchMock).toHaveBeenCalledTimes(2)
        return
      }
      if (scenario === 'format-reprepare') {
        expect(result).toMatchObject({ result: { outcome: 'failed', failureCode: 'QUALITY_REPORT_INCOMPLETE' } })
        expect(fetchMock).toHaveBeenCalledTimes(2)
        await prisma.storyCompilation.update({ where: { id: compilationId }, data: { status: 'abandoned' } })
        const next = await prepareStoryCompilation({ ...f, chapterId: f.chapterId, mode: 'balanced', intentSummary: '重新准备相同正文' })
        expect(next.compilation.id).not.toBe(compilationId)
        const frame = (await loadExecutionState(f.userId, lease.runId)).frame
        await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
          snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: null, toolCalls: [
            { id: 'new-comp-bridge', name: 'chapter_bridge_get', arguments: JSON.stringify({ compilationId: next.compilation.id }) },
            { id: 'new-comp-quality', name: 'quality_analyze', arguments: JSON.stringify({ compilationId: next.compilation.id }) },
          ] }] } })
        await step()
        expect(await step()).toMatchObject({ result: { outcome: 'failed', failureCode: 'QUALITY_REPORT_INCOMPLETE' } })
        expect(fetchMock).toHaveBeenCalledTimes(3)
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(3)
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_format_recovery' } })).toBe(1)
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: before, revision: 1 })
        return
      }
      const failed = ['invalid-source-id', 'evidence-unresolved', 'format', 'truncated', 'stale-chapter', 'stale-compiler', 'repair-stale', 'stale-source', 'legacy-quality-stale', 'v2-quality-stale', 'duplicate-keys', 'mixed-source', 'v4-parser-noise', 'format-recovery-stale', 'format-expired', 'synthetic-partial', 'v5-parser-mechanical'].includes(scenario)
      const userEdited = ['stale-chapter', 'repair-stale', 'legacy-quality-stale', 'v2-quality-stale', 'format-recovery-stale'].includes(scenario)
      const repairedOnDisk = ['repair', 'evidence-corrected', 'format-retry', 'rollback-resume', 'format-valid-repair', 'format-recovery-rollback'].includes(scenario)
      expect(result).toMatchObject({ kind: 'tool', result: failed ? { outcome: 'failed' } : { summary: expect.stringContaining('质量检查') } })
      if (scenario === 'v9-quality-resume') {
        const bundle = await buildHumanityQualityContext(f.userId, f.novelId, f.chapterId, f.runId)
        const oldReport = await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId } })
        expect(oldReport.deterministicMetrics).toMatchObject({ criticPromptProtocol: 'humanity-context.v2', qualityContextHash: qualityReviewContextHash(bundle, 'humanity-context.v2') })
        const freshCheck = await step()
        expect(freshCheck).toMatchObject({ result: { summary: '人类感质量检查' } })
        if (freshCheck.kind !== 'tool') throw new Error('Expected fresh current quality check')
        expect(freshCheck.result.outcome).toBeUndefined()
        expect(requests).toBe(2)
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_critic' } })).toBe(2)
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: { in: ['quality_format_recovery', 'quality_repair', 'quality_repair_retry'] } } })).toBe(0)
        const nextReports = await prisma.chapterQualityReport.findMany({ where: { chapterId: f.chapterId }, orderBy: { createdAt: 'asc' } })
        expect(nextReports).toHaveLength(2)
        expect(nextReports[1]).toMatchObject({ status: 'passed', criticVersion: 'humanity-critic.v6', deterministicMetrics: { criticPromptProtocol: 'humanity-context.v8', qualityContextHash: qualityReviewContextHash(bundle) } })
        expect(await prisma.agentOperation.findUniqueOrThrow({ where: { id: admittedLegacy!.id }, select: { id: true, inputHash: true, inputSnapshot: true } })).toEqual(admittedLegacy)
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: before, revision: 1 })
        return
      }
      if (scenario === 'context-change') { await prisma.novel.update({ where: { id: f.novelId }, data: { categoryName: '新的题材边界' } }); expect(await step()).toMatchObject({ result: { summary: '人类感质量检查' } }) }
      if (scenario === 'success') expect(await step()).toMatchObject({ result: { summary: expect.stringContaining('复用') } })
      if (scenario === 'format') expect(await step()).toMatchObject({ result: { outcome: 'failed' } })
      if (scenario === 'repair') {
        expect(await step()).toMatchObject({ result: { summary: '人类感质量检查' } })
        expect(await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId, status: 'passed' } }))
          .toMatchObject({ chapterRevision: 2, deterministicMetrics: { independentCheck: 'complete', contentHash: createHash('sha256').update('新文').digest('hex') } })
      }
      if (scenario === 'full-chain') {
        expect(await step()).toMatchObject({ result: { summary: expect.stringContaining('连续性检查') } })
        expect(await step()).toMatchObject({ result: { summary: '章节已提交' } })
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).status).toBe('completed')
        expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novelId } })).toBeGreaterThan(0)
      }
      const expectedRequests = scenario === 'format-expired' ? 0
        : scenario === 'full-chain' ? 4
        : ['evidence-corrected', 'format-retry', 'repair', 'format-valid-repair', 'format-recovery-rollback', 'format'].includes(scenario) ? 3
        : ['format-35', 'invalid-source-id', 'mixed-source', 'context-change', 'evidence-unresolved', 'rollback-resume', 'format', 'duplicate-keys', 'format-valid', 'format-recovery-stale', 'synthetic-partial', 'v5-parser-mechanical'].includes(scenario) ? 2 : 1
      expect(fetchMock).toHaveBeenCalledTimes(expectedRequests)
      if (scenario === 'invalid-source-id' || scenario === 'mixed-source') {
        expect(result).toMatchObject({ result: { outcome: 'failed', failureCode: 'QUALITY_EVIDENCE_UNLOCATED' } })
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_evidence_correction' } })).toBe(1)
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_format_recovery' } })).toBe(0)
      }
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(expectedRequests)
      const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      expect(chapter.content).toBe(userEdited ? '用户新文' : repairedOnDisk ? '新文' : before)
      expect(chapter.revision).toBe(userEdited || repairedOnDisk ? 2 : 1)
      if (scenario === 'standalone') {
        expect(await prisma.chapterQualityReport.count({ where: { chapterId: f.chapterId, compilationId: null } })).toBe(1)
        return
      }
      const saved = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })
      const reports = await prisma.chapterQualityReport.findMany({ where: { chapterId: f.chapterId }, include: { findings: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
      if (scenario === 'complete-35' || scenario === 'format-35') {
        expect(reports[0].deterministicMetrics).toMatchObject({ independentCheck: 'complete', criticFindingCount: 35, droppedFindings: 0, criticResponse: { parserVersion: 3, classification: 'complete', findingCount: 35 } })
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_format_recovery' } })).toBe(scenario === 'format-35' ? 1 : 0)
        const opinions = reports[0].findings.filter(item => item.source === 'critic')
        expect(opinions).toHaveLength(1)
        expect(opinions[0].disposition).toBe('pending')
        for (let index = 0; index < 35; index++) {
          expect(opinions[0].explanation).toContain(`${index + 1}. 独立意见${index}`)
          expect(opinions[0].suggestion).toContain(`${index + 1}. 真实建议${index}`)
        }
        expect(reports[0].deterministicMetrics).toMatchObject({ criticResponse: { rawResponse: { complete: true, encoding: 'json-string' } } })
        expect(result).not.toHaveProperty('result.outcome', 'failed')
        const { reportDisplay } = await import('../../api/lib/agent/tools/humanity-quality-tools.js')
        const { readChapterReviewReadiness } = await import('../../api/lib/agent/chapter-review-guard.js')
        expect(reportDisplay(await getQualityReport(f.userId, f.novelId, reports[0].id)).findings[0].suggestion).toContain('35. 真实建议34')
        await persistCurrentContinuityReport({ ...f, compilationId, opinions: snapshot => continuityOpinionsFromSourceQuotes([], snapshot), expectedChapterRevision: chapter.revision, independentCheck: 'complete' })
        const ready = await prisma.$transaction(tx => readChapterReviewReadiness(tx, { userId: f.userId, novelId: f.novelId, runId: f.runId }, compilationId))
        expect(ready).toMatchObject({ ready: true, quality: 'complete', continuity: 'complete' })
        expect(ready?.requiredDecisions).toEqual([{ source: 'quality', reportId: reports[0].id, findingId: opinions[0].id }])
        await expect(commitChapterBridge({ ...f, compilationId, chapterSummary: '保留原文与全部已核对意见', exitState: state,
          lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '动作',
          requireQuality: true, qualityReportId: reports[0].id,
          retainedFindings: [{ source: 'quality', reportId: reports[0].id, findingId: opinions[0].id, reason: '逐项核对全部35条建议，原文承载本次作者意图，明确留置。' }] }))
          .resolves.toMatchObject({ compilationId, chapterRevision: chapter.revision })
        expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ revision: chapter.revision, content: before })
        expect((await getQualityReport(f.userId, f.novelId, reports[0].id)).findings[0].disposition).toBe('pending')
      }
      if (['json-noise', 'duplicate-keys', 'mixed-source'].includes(scenario)) {
        const operation = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'quality_analyze', kind: 'tool' } })
        expect(operation.inputSnapshot).toMatchObject({ input: { work: { parserVersion: 3 } } })
        expect(reports[0].deterministicMetrics).toMatchObject({ independentCheck: scenario === 'json-noise' ? 'complete' : 'unavailable',
          criticResponse: { version: 1, operationId: operation.id,
            classification: scenario === 'json-noise' ? 'complete' : scenario === 'duplicate-keys' ? 'duplicate_keys' : 'source_invalid' } })
        if (scenario === 'mixed-source') {
          expect(reports[0].findings.filter(item => item.source === 'critic')).toHaveLength(1)
          expect(reports[0].deterministicMetrics).toMatchObject({ criticFindingCount: 2, unlocatedFindings: 1, droppedFindings: 0,
            criticResponse: { evidenceCorrection: { returned: true, contentHash: expect.any(String) } } })
        }
        expect(reports[0].deterministicMetrics).not.toHaveProperty('rawResponse')
      }
      if (['synthetic-mechanical', 'synthetic-partial', 'v5-parser-mechanical'].includes(scenario)) {
        const operation = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'quality_analyze', kind: 'tool' } })
        expect(operation.inputSnapshot).toMatchObject({ input: { work: { version: scenario === 'v5-parser-mechanical' ? 5 : 15, parserVersion: scenario === 'v5-parser-mechanical' ? 1 : 3 } } })
        expect(reports[0].deterministicMetrics).toMatchObject({ independentCheck: scenario === 'synthetic-mechanical' ? 'complete' : 'unavailable',
          criticResponse: { classification: scenario === 'synthetic-mechanical' ? 'complete' : scenario === 'synthetic-partial' ? 'findings_invalid' : 'incomplete_json' } })
        if (scenario === 'synthetic-partial') expect(reports[0].findings.filter(item => item.source === 'critic')).toHaveLength(1)
        if (scenario === 'synthetic-mechanical') expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_format_recovery' } })).toBe(0)
        if (scenario === 'v5-parser-mechanical') expect(reports[0].deterministicMetrics).not.toHaveProperty('criticResponse.rawResponse')
        expect(result).not.toHaveProperty('result.display.criticResponse')
        expect(JSON.stringify(result)).not.toContain('仅合成文字噪声')
      }
      if (scenario === 'v4-parser-noise') {
        expect(reports[0]).toMatchObject({ status: 'failed', criticVersion: 'humanity-critic.v5' })
        expect(reports[0].deterministicMetrics).not.toHaveProperty('criticResponse')
      }
      if (['stale-chapter', 'stale-compiler', 'repair-stale', 'stale-source', 'legacy-quality-stale', 'v2-quality-stale', 'format-recovery-stale', 'format-expired'].includes(scenario)) expect(reports).toHaveLength(0)
      else {
        expect(reports).toHaveLength(scenario === 'context-change' || scenario === 'repair' ? 2 : 1)
        expect(reports[0]).toMatchObject({ chapterRevision: repairedOnDisk ? 2 : 1, repairRound: repairedOnDisk ? 1 : 0, status: failed ? 'failed' : repairedOnDisk ? 'repaired' : scenario === 'protected' ? 'needs_repair' : 'passed' })
        const frozenMechanicalWork = ['v5-parser-mechanical', 'v6-parser-mechanical', 'v7-parser-mechanical'].includes(scenario)
        expect(reports[0].criticVersion).toBe(oldWorkVersion === 1 ? 'humanity-critic.v2' : oldWorkVersion === 2 ? 'humanity-critic.v3'
          : oldWorkVersion !== null || frozenMechanicalWork ? 'humanity-critic.v5' : 'humanity-critic.v6')
      }
      if (['format', 'format-valid', 'format-valid-repair', 'format-recovery-rollback'].includes(scenario)) {
        expect(reports[0].deterministicMetrics).toMatchObject({ formatRecovery: { version: 1, state: scenario === 'format' ? 'failed' : 'completed',
          initialDiagnostic: { classification: 'json_invalid', rawResponse: { encoding: 'json-string', content: JSON.stringify('broken JSON'), complete: true } } } })
        expect(JSON.stringify(result)).not.toContain('rawResponse')
        expect(await prisma.$transaction(tx => readQualityFormatRecovery(tx, { userId: f.userId, novelId: f.novelId, runId: lease.runId }, { chapterId: f.chapterId }))).toBeNull()
        const recoveryBinding = (reports[0].deterministicMetrics as { formatRecovery?: { operationId?: string } }).formatRecovery
        expect(recoveryBinding?.operationId).toEqual(expect.any(String))
        if (!recoveryBinding?.operationId) throw new Error('Expected the exact report-owned format recovery operation')
        // A deliberate second blocked call also records rejected work. Bind
        // this assertion to the report's actual checked input, never DB order.
        const savedWork = await prisma.agentOperation.findFirstOrThrow({ where: { id: recoveryBinding.operationId, taskRootId: f.rootId, action: 'quality_analyze', kind: 'tool' } })
        expect(savedWork.inputSnapshot).toMatchObject({ input: { work: { version: 15, parserVersion: 3, repairContext: expect.any(String), repairContextComplete: true } } })
        expect(reports[0].deterministicMetrics).toMatchObject({ criticPromptProtocol: 'humanity-context.v8' })
        const recoveryOp = await prisma.agentOperation.findFirstOrThrow({ where: { parentOperationId: savedWork.id, action: 'quality_format_recovery' }, include: { attempts: { include: { usageReceipt: true } } } })
        expect(recoveryOp.attempts).toHaveLength(1)
        expect(recoveryOp.attempts[0].usageReceipt).toMatchObject({ source: 'reported', settlementStatus: 'settled' })
      }
      if (admittedLegacy) {
        expect(await prisma.agentOperation.findUniqueOrThrow({ where: { id: admittedLegacy.id }, select: { id: true, inputHash: true, inputSnapshot: true } })).toEqual(admittedLegacy)
        expect(fetchMock).toHaveBeenCalledTimes(scenario === 'v5-parser-mechanical' ? 2 : 1)
      }
      if (scenario === 'evidence-corrected' || scenario === 'full-chain') {
        expect(reports[0].findings).toMatchObject([{ severity: 'advisory', evidenceExcerpt: '原文', disposition: repairedOnDisk ? 'repaired' : 'pending' }])
        expect(reports[0].deterministicMetrics).toMatchObject({ independentCheck: 'complete', contentHash: createHash('sha256').update(before).digest('hex') })
      }
      if (repairedOnDisk) {
        expect(saved.stage).toBe(scenario === 'repair' ? 'check' : 'repair')
        expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId } })).targetRevision).toBe(2)
      }
      const events = await publishDurableEvents(f.userId, lease.runId)
      expect(events.filter(event => event.type === 'tool.result' && event.toolName === 'quality_analyze')).toMatchObject(scenario === 'format' ? [{ ok: false }, { ok: false }] : ['success', 'repair', 'context-change'].includes(scenario) ? [{ ok: true }, { ok: true }] : [{ ok: !failed }])
    }, undefined, checkingOriginal ? authorRequest : '修改本章', { lifecycle }) }
    finally {
      if (stopCpu) {
        try { console.info('[durable-quality-cpu]', JSON.stringify(await stopCpu())) }
        catch { console.warn('::warning title=CPU sampler unavailable::Original test assertions and deadline retained; local inspector did not return a profile.') }
      }
    }
  })
})

describe.runIf(available)('frozen cached quality repair authorization', () => {
  it('binds v4 source identity and preserves old versions without spending a provider attempt', async () => fixture(async f => {
    const lease = await claim(f)
    const report = await persistHumanityQualityReport({ ...f, chapterId: f.chapterId, chapterRevision: 1, mode: 'premium',
      deterministicMetrics: {}, deterministicFindings: [], criticComplete: true,
      criticFindings: [{ signal: 'emotion_grounding', severity: 'advisory', quote: '原文', explanation: '合成建议', suggestion: '局部核对', confidence: 0.9 }] })
    const cached = await getQualityReport(f.userId, f.novelId, report.id)
    const sources = buildQualityEvidenceSources({ userId: f.userId, novelId: f.novelId, chapterId: f.chapterId, chapterRevision: 1 }, '原文', 5)
    const work = { kind: 'check', version: 4, repair: true, compiler: null, chapter: { id: f.chapterId, revision: 1, content: '原文' },
      cached: { id: report.id, hash: runtimeJson(JSON.parse(JSON.stringify(cached))).hash }, sources }
    const check = (candidate: unknown, step: 'quality_repair' | 'quality_repair_retry' | 'continuity_repair' = 'quality_repair') =>
      prisma.$transaction(tx => hasFrozenRepairReport(tx, lease, { input: { work: candidate } }, step))
    expect(await check(work)).toBe(true)
    for (const version of [1, 2, 3]) expect(await check({ ...work, version, sources: undefined })).toBe(true)
    const currentSources = buildQualityEvidenceSources({ userId: f.userId, novelId: f.novelId, chapterId: f.chapterId, chapterRevision: 1 }, '原文')
    for (const version of [9, 10, 11, 12, 13, 14, 15]) expect(await check({ ...work, version, sources: currentSources })).toBe(true)
    expect(await check({ ...work, version: 16, sources: currentSources })).toBe(false)
    expect(await check({ ...work, sources: { ...sources, identity: { ...sources.identity, userId: randomUUID() } } })).toBe(false)
    expect(await check({ ...work, sources: { ...sources, identity: { ...sources.identity, chapterRevision: 2 } } })).toBe(false)
    expect(await check({ ...work, chapter: { ...work.chapter, content: '另文' } })).toBe(false)
    expect(await check(work, 'quality_repair_retry')).toBe(false)
    expect(await check(work, 'continuity_repair')).toBe(false)
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
    expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
  }))
})

describe.runIf(available).each(['continuity', 'quality'] as const)('真实报告复用与严谨模式自动修订 %s', family => {
  it.each(['apply', 'empty', 'stable', 'bold', 'protected', 'cancelled', 'stale', 'rollback-resume'] as const)('%s 保留正文、真实版本和原付费回执', async scenario => {
    await fixture(async f => {
      let lease = await claim(f)
      const { compilation } = await prepareStoryCompilation({ ...f, chapterId: f.chapterId, mode: 'balanced', intentSummary: '落实检查意见' })
      const compilationId = compilation.id
      const state = { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] }
      let originalReportId: string | undefined
      await saveSceneTasks({ ...f, compilationId, tasks: [{ purpose: '推进', entryState: state, goal: '找线索', obstacle: '门锁', choice: '绕路', cost: '时间', turn: '发现脚印', exitState: state,
        styleBudget: { description: 'low', dialogue: 'medium', rhetoric: 'low' } }] })
      if (family === 'continuity') {
          await persistCurrentContinuityReport({ ...f, compilationId, opinions: snapshot => continuityOpinionsFromSourceQuotes(['body', 'object', 'knowledge'].map(signal => ({ signal: signal as 'body' | 'object' | 'knowledge', severity: 'warning', evidence: '原文承接风险', suggestion: '局部澄清', sourceEvidence: [{ source: 'current' as const, quote: '原文' }] })), snapshot), expectedChapterRevision: 1, independentCheck: 'complete' })
      } else {
        const report = await persistHumanityQualityReport({ ...f, compilationId, chapterId: f.chapterId, chapterRevision: 1, mode: 'premium', deterministicMetrics: {}, deterministicFindings: [], criticComplete: true,
          criticFindings: [{ signal: 'emotion_grounding', severity: 'advisory', quote: '原文', explanation: '缺少动作', suggestion: '局部改动', confidence: 0.9 }] })
        originalReportId = report.id
        const bundle = await buildHumanityQualityContext(f.userId, f.novelId, f.chapterId, f.runId)
        await prisma.chapterQualityReport.update({ where: { id: report.id }, data: { deterministicMetrics: { ...report.deterministicMetrics as Prisma.JsonObject, qualityContextHash: qualityReviewContextHash(bundle) } } })
      }
      const tool = family === 'continuity' ? continuityValidateTool : qualityAnalyzeTool
      const tools = [chapterBridgeGetTool, tool]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: scenario === 'stable' || scenario === 'bold' ? scenario : 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(item => ({ type: 'function', function: { name: item.name, description: item.description, parameters: z.toJSONSchema(item.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(item => ({ name: item.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: ['complete-35', 'format-35', 'protected', 'source-id', 'invalid-source-id'].includes(scenario) ? [f.chapterId] : [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '落实本章检查意见' }, { role: 'assistant', content: null, toolCalls: [
            { id: 'bridge', name: 'chapter_bridge_get', arguments: JSON.stringify({ compilationId }) },
            { id: 'repair', name: tool.name, arguments: JSON.stringify({ compilationId }) },
            { id: 'again', name: tool.name, arguments: JSON.stringify({ compilationId }) },
          ] }], successfulToolSignatures: [] } })
      const window = getCreditWindow()
      await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      const runtime = vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(selectedRuntime)
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
        rateCardId: 'cached-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      const signal = new AbortController()
      const repaired = scenario === 'apply' || scenario === 'rollback-resume'
      const fetchMock = vi.fn(async (_url: unknown, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        if (family === 'continuity') {
          const material = JSON.parse(body.messages[1].content)
          const repairing = Array.isArray(material.findings)
          if (repairing) {
            expect(material).not.toHaveProperty('current')
            expect(material.writingContext.split('当前完整正文（只读语境；只有请求的 evidence 可改）："原文"')).toHaveLength(2)
            expect(material.findings[0].original).toBe('原文')
          } else expect(body.messages[1].content).toContain(scenario === 'stale' ? '作者新文' : repaired ? '新文' : '原文')
          const content = repairing ? JSON.stringify({ patches: repaired ? [{ findingId: material.findings[0].findingId, replacement: '新文' }] : [] }) : '{"findings":[]}'
          return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`)
        }
        // 复查请求逐字携带作者新正文；修订请求逐字携带待修订的证据 key。
        if (scenario === 'stale') expect(body.messages[1].content).toContain('作者新文')
        else if (family === 'quality' && repaired && fetchMock.mock.calls.length === 2) expect(body.messages[1].content).toContain('新文')
        else expect(body.messages[1].content).toContain('emotion_grounding:0:2')
        if (scenario === 'cancelled') signal.abort()
        const content = scenario === 'stale' || family === 'quality' && repaired && fetchMock.mock.calls.length === 2 ? '{"findings":[]}'
          : repaired ? '{"patches":[{"key":"emotion_grounding:0:2","replacement":"新文"}]}' : '{"patches":[]}'
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`)
      })
      vi.stubGlobal('fetch', fetchMock)
      const step = () => executeDurableToolStep(lease, signal.signal)
      await step()
      if (scenario === 'cancelled') signal.abort()
      if (scenario === 'stale') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者新文', revision: { increment: 1 } } })
      if (scenario === 'rollback-resume') {
        const original = runtimeOperations.commitOperationEffect
        vi.spyOn(runtimeOperations, 'commitOperationEffect').mockImplementationOnce((token, id, digest, work) => original(token, id, digest, async tx => { await work(tx); throw new Error('缓存修订回滚') }))
        await expect(step()).rejects.toThrow('缓存修订回滚')
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).revision).toBe(1)
        await pauseDurableTask(f.userId, lease.runId)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'cached-resume')
        runtime.mockRejectedValue(new Error('恢复不能解析新路由'))
      }
      if (scenario === 'cancelled') {
        await expect(step()).rejects.toBeDefined()
        expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe('原文')
        return
      }
      const result = await step()
      if (scenario === 'stale') expect(result).toMatchObject({ result: { summary: expect.stringContaining('检查') } })
      else {
        expect(result.kind).toBe('tool')
        if (result.kind === 'tool') {
          if (family === 'continuity' && scenario === 'empty') expect(result.result).toMatchObject({ outcome: 'failed', failureCode: 'CONTINUITY_REPAIR_FAILED' })
          else expect(result.result.outcome).not.toBe('failed')
        }
        if (scenario === 'rollback-resume') {
          // Original repair replay resolved no new route. The next distinct
          // check of r2 legitimately admits a new paid critic operation.
          runtime.mockResolvedValue(selectedRuntime)
        }
        const replayed = await step()
        if (family === 'continuity' && scenario === 'empty') expect(replayed).toMatchObject({ result: { outcome: 'failed', failureCode: 'CONTINUITY_REPAIR_FAILED' } })
      }
      // 严谨模式下质量通道在同一次检查内自动修订一次；回滚续跑重放不重复计费。
      const repairedBody = repaired
      const requests = family === 'continuity' ? repaired ? 2 : scenario === 'empty' || scenario === 'stale' ? 1 : 0
        : scenario === 'empty' || repaired ? 2 : scenario === 'stale' ? 1 : 0
      expect(fetchMock).toHaveBeenCalledTimes(requests)
      expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(requests)
      const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      expect(chapter.content).toBe(scenario === 'stale' ? '作者新文' : repairedBody ? '新文' : '原文')
      expect(chapter.revision).toBe(scenario === 'stale' || repairedBody ? 2 : 1)
      if (family === 'quality') {
        expect(originalReportId).toBeDefined()
        const report = await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: originalReportId } })
        expect(report.chapterRevision).toBe(repairedBody ? 2 : 1)
        expect(report.repairRound).toBe(repairedBody ? 1 : 0)
        expect(await prisma.chapterQualityReport.count({ where: { chapterId: f.chapterId } })).toBe(scenario === 'stale' || repairedBody ? 2 : 1)
        if (scenario === 'stale') expect(await prisma.chapterQualityReport.findFirstOrThrow({ where: { chapterId: f.chapterId, chapterRevision: 2 } })).toMatchObject({
          repairRound: 0, deterministicMetrics: { independentCheck: 'complete', contentHash: createHash('sha256').update('作者新文').digest('hex') } })
        if (repairedBody || scenario === 'empty') expect(report.deterministicMetrics).toMatchObject({ autoRepairAttempted: true })
        else expect(report.deterministicMetrics).not.toHaveProperty('autoRepairAttempted', true)
      } else {
        const saved = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })
        expect(saved.validation).toMatchObject({ checkedRevision: scenario === 'stale' || repairedBody ? 2 : 1 })
        if (scenario === 'stale' || repairedBody) expect(saved.validation).toMatchObject({ independentCheck: 'complete', continuityReport: { complete: true, contentHash: createHash('sha256').update(scenario === 'stale' ? '作者新文' : '新文').digest('hex'), findings: [] } })
        expect(saved.validation).not.toHaveProperty('autoRepairRounds')
        const reports = await prisma.agentArtifact.findMany({ where: { runId: f.runId, artifactType: 'continuityReview' } })
        const original = reports.find(row => (row.metadata as { continuityReport?: { revision: number } }).continuityReport?.revision === 1)
        expect(original?.metadata).toMatchObject({ continuityReport: { findings: expect.arrayContaining([expect.objectContaining({ signal: 'body', evidence: '原文' }), expect.objectContaining({ signal: 'object', evidence: '原文' }), expect.objectContaining({ signal: 'knowledge', evidence: '原文' })]) } })
      }
    })
  })
})

describe.runIf(available)('既有章节独立检查', () => {
  it('uses one settled request per batch family and reuses current reports for saved chapters without compilation', async () => {
    const skillId = `custom.${randomUUID()}`
    await novelFixture(async f => {
      const first = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      const second = await prisma.chapter.create({ data: { authorId: f.userId, novelId: f.novelId, volumeId: first.volumeId,
        title: '第二章', content: '风把窗纸吹得作响。\n风把窗纸吹得作响。', wordCount: 18, orderIndex: 2, orderInVolume: 2 } })
      const chapterIds = [first.id, second.id]
      const instruction = '在周宁的视角中核对人物称谓，信中直接引文按原文保留。'
      await prisma.agentSkillDefinition.create({ data: { id: skillId, ownerUserId: f.userId, name: '称谓复核', description: instruction,
        source: 'user', visibility: 'private', license: 'Proprietary-Author-Owned', status: 'active', defaultVersion: '0.1.0',
        versions: { create: { version: '0.1.0', status: 'active', instructions: { critique: instruction }, contentHash: 'a'.repeat(64),
          manifest: { intents: ['review'], modes: ['build', 'review'], phases: ['critique'], triggerPhrases: ['称谓复核'] } } },
        installations: { create: { userId: f.userId, scope: 'novel', scopeId: f.novelId, lockedVersion: '0.1.0' } },
      } })
      const families = ['continuity', 'quality', 'custom'] as const
      const tools = [chapterReviewBatchTool, continuityValidateTool, qualityAnalyzeTool, creativeCritiqueTool, chapterEditRangeTool, chapterReadTool]
      const readBack = [first, second].flatMap((chapter, index) => [
        { id: `read-original-${index}`, name: 'chapter_read', arguments: JSON.stringify({ chapterId: chapter.id }) },
        { id: `edit-${index}`, name: 'chapter_edit_range', arguments: JSON.stringify({ chapterId: chapter.id, oldText: chapter.content, newText: '雨拍在屋檐上。' }) },
        { id: `read-${index}`, name: 'chapter_read', arguments: JSON.stringify({ chapterId: chapter.id }) },
      ])
      const argsFor = (reviewType: typeof families[number]) => ({ chapterIds, reviewType,
        ...(reviewType === 'custom' ? { skillIds: [skillId] } : {}) })
      const lease = await claim(f)
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(item => ({ type: 'function', function: { name: item.name, description: item.description, parameters: z.toJSONSchema(item.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(item => ({ name: item.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [],
        pinnedSkillVersions: [{ id: skillId, version: '0.1.0' }] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '复查这两章' }, { role: 'assistant', content: null,
            toolCalls: [...[...families, ...families].map((reviewType, index) => ({ id: `batch-${index}`, name: chapterReviewBatchTool.name,
              arguments: JSON.stringify(argsFor(reviewType)) })), ...readBack,
            { id: 'batch-unknown-timeout', name: chapterReviewBatchTool.name,
              arguments: JSON.stringify({ ...argsFor('continuity'), focus: '供应商超时合成样本' }) }] }], successfulToolSignatures: [] } })
      const window = getCreditWindow()
      await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(selectedRuntime)
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
        rateCardId: 'batch-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      const model = vi.fn(async (_url: unknown, init: RequestInit) => {
        const messages = JSON.parse(String(init.body)).messages
        if (messages[1].content.includes('供应商超时合成样本')) return Response.json({ error: { message: 'Gateway timeout' } }, { status: 504 })
        const targets = JSON.parse(messages[1].content).targets as Array<{ chapterId: string; anchors?: Array<{ id: string; text: string }> }>
        expect(targets).toHaveLength(2)
        if (messages[0].content.includes('按选定技能审阅')) expect(messages[0].content).toContain(instruction)
        const signal = messages[0].content.includes('中文网文质量编辑') ? 'explanation_echo' : 'object'
        const anchor = targets[1].anchors?.find(entry => entry.text === '风把窗纸吹得作响。')
        expect(anchor).toBeDefined()
        const reply = JSON.stringify({ chapters: targets.map(({ chapterId }, index) => ({ chapterId, findings: index === 0 ? [] : [{
          signal, severity: 'warning', sourceId: anchor!.id,
          explanation: '该句在本章重复。', suggestion: '保留有剧情作用的一处。',
        }] })) })
        if (!JSON.parse(String(init.body)).stream) return Response.json({
          choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 9 },
        })
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 9 } })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      })
      vi.stubGlobal('fetch', model)
      const projection = vi.spyOn(batchReview, 'saveBatchReview')
      projection.mockRejectedValueOnce(new Error('本地投影中断'))
      await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toThrow('本地投影中断')
      expect(model).toHaveBeenCalledTimes(1)
      for (const reviewType of [...families, ...families]) {
        expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: {
          display: { kind: 'reviewBatch', reviewType, chapters: [{ chapterId: first.id, status: 'complete' },
            { chapterId: second.id, status: 'complete', findings: expect.arrayContaining([expect.objectContaining({ evidence: '风把窗纸吹得作响。' })]) }] },
        } })
      }
      expect(model).toHaveBeenCalledTimes(3)
      expect(await prisma.agentProviderUsageReceipt.count({ where: { settlementStatus: 'settled',
        attempt: { operation: { taskRootId: f.rootId, operationKey: { startsWith: 'aux:', endsWith: ':chapter_review_batch' } } } } })).toBe(3)
      const context: ToolContext = { ...f, callId: 'legacy-batch', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium',
        toolAuthority: new Map(tools.map(tool => [tool.name, { permission: 'allow', alwaysConfirm: false, dangerous: false }])),
        modelRuntime: selectedRuntime, emit: () => {}, signal: new AbortController().signal }
      const legacyToolCall = (callId: string, args: ReturnType<typeof argsFor> & { focus?: string }) =>
        handleToolCall({ id: callId, name: chapterReviewBatchTool.name, arguments: JSON.stringify(args) }, tools,
          { ...context, callId }, { emit: context.emit }, f.sourceMessageId, f.runId)
      projection.mockRejectedValueOnce(new Error('旧执行器本地投影中断'))
      const interrupted = await legacyToolCall('legacy-batch', argsFor('custom'))
      expect(interrupted).toMatchObject({ failureCode: 'BATCH_REVIEW_PROJECTION_PENDING', part: { status: 'failed' } })
      expect(interrupted.observation).toContain('读取原回包继续整理')
      expect(interrupted.observation).not.toContain('换用其他工具')
      expect(model).toHaveBeenCalledTimes(4)
      projection.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('合成序列化冲突', { code: 'P2034', clientVersion: 'fixture' }))
      const retried = await legacyToolCall('legacy-local-retry', { ...argsFor('custom'), focus: '同一请求本地事务恢复' })
      expect(retried.part).toMatchObject({ status: 'success', display: { kind: 'reviewBatch', chapters: chapterIds.map(chapterId => ({ chapterId, status: 'complete' })) } })
      expect(model).toHaveBeenCalledTimes(5)
      const affected = { ...argsFor('custom'), focus: '断在结算之后的合成样本' }
      const saveJournal = vi.spyOn(batchReview, 'saveBatchReviewObservation').mockRejectedValueOnce(new Error('已结算，原响应尚未写入'))
      await expect(chapterReviewBatchTool.execute({ ...context, callId: 'legacy-journal-missing' }, affected))
        .rejects.toThrow('已结算，原响应尚未写入')
      expect(saveJournal).toHaveBeenCalledOnce()
      expect(model).toHaveBeenCalledTimes(6)
      expect(await chapterReviewBatchTool.execute({ ...context, callId: 'legacy-journal-recover' }, affected)).toMatchObject({
        display: { kind: 'reviewBatch', chapters: chapterIds.map(chapterId => ({
          chapterId, status: 'incomplete', detail: '原复查请求已结算，本地没有可恢复的报告。',
        })) },
      })
      expect(model).toHaveBeenCalledTimes(6)
      for (const callId of ['legacy-recover', 'legacy-cache']) expect(await chapterReviewBatchTool.execute({ ...context, callId }, argsFor('custom'))).toMatchObject({
        display: { kind: 'reviewBatch', chapters: chapterIds.map(chapterId => ({ chapterId, status: 'complete' })) },
      })
      expect(model).toHaveBeenCalledTimes(6)
      expect(await prisma.storyCompilation.count({ where: { novelId: f.novelId } })).toBe(0)
      expect(await prisma.chapter.findMany({ where: { novelId: f.novelId }, orderBy: { orderIndex: 'asc' } })).toEqual([first, second])
      for (const chapter of [first, second]) {
        expect(await executeDurableToolStep(lease, context.signal)).toMatchObject({ kind: 'tool', result: { display: {
          kind: 'chapterRef', chapterId: chapter.id, revision: chapter.revision,
        } } })
        expect(await executeDurableToolStep(lease, context.signal)).toMatchObject({ kind: 'tool', result: { display: { kind: 'chapterDiff', chapterId: chapter.id } } })
        expect(await executeDurableToolStep(lease, context.signal)).toMatchObject({ kind: 'tool', result: { display: {
          kind: 'chapterRef', chapterId: chapter.id, revision: chapter.revision + 1,
        } } })
      }
      expect(model).toHaveBeenCalledTimes(6)
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(executeDurableToolStep(lease, context.signal)).rejects.toMatchObject({ code: 'RUNTIME_RECONCILIATION_REQUIRED' })
        expect(model).toHaveBeenCalledTimes(7)
      }
    }).finally(async () => {
      await prisma.agentSkillDefinition.deleteMany({ where: { id: skillId } })
    })
  }, DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each(['continuity_validate', 'quality_analyze'] as const)('无需准备编译即可独立执行 %s，并复用当前报告', async name => {
    await fixture(async f => {
      const lease = await claim(f)
      const tool = name === 'continuity_validate' ? continuityValidateTool : qualityAnalyzeTool
      const tools = [chapterReadTool, tool, chapterEditRangeTool]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(item => ({ type: 'function', function: { name: item.name, description: item.description, parameters: z.toJSONSchema(item.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(item => ({ name: item.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '只检查已有章' }, { role: 'assistant', content: null, toolCalls: [
            { id: 'read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) },
            { id: 'check', name, arguments: JSON.stringify({ chapterId: f.chapterId }) },
            { id: 'cached', name, arguments: JSON.stringify({ chapterId: f.chapterId }) },
            { id: 'edit', name: 'chapter_edit_range', arguments: JSON.stringify({ chapterId: f.chapterId, oldText: '原文', newText: '灯还亮着。' }) },
            { id: 'read-revised', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) },
          ] }], successfulToolSignatures: [] } })
      const window = getCreditWindow()
      await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(selectedRuntime)
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
        rateCardId: 'standalone-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      const fetchMock = vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '{"findings":[]}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`))
      vi.stubGlobal('fetch', fetchMock)
      const before = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      const step = () => executeDurableToolStep(lease, new AbortController().signal)
      await step()
      for (let i = 0; i < 2; i++) {
        const result = await step()
        expect(result).toMatchObject({ kind: 'tool' })
        if (result.kind === 'tool') expect(result.result.outcome).not.toBe('failed')
      }
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(before)
      expect(await prisma.storyCompilation.count({ where: { novelId: f.novelId } })).toBe(0)
      expect(await prisma.chapterBridge.count({ where: { novelId: f.novelId } })).toBe(0)
      if (name === 'continuity_validate') {
        expect(await prisma.agentArtifact.count({ where: { runId: f.runId, artifactType: 'continuityReview' } })).toBe(1)
        const ctx: ToolContext = { ...f, callId: 'legacy-cache', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium', modelRuntime: selectedRuntime, emit: () => {}, signal: new AbortController().signal }
        expect((await continuityValidateTool.execute(ctx, { chapterId: f.chapterId })).outcome).not.toBe('failed')
        expect(fetchMock).toHaveBeenCalledOnce()
      }
      expect(await step()).toMatchObject({ kind: 'tool', result: { display: { kind: 'chapterDiff', chapterId: f.chapterId } } })
      expect(await step()).toMatchObject({ kind: 'tool', result: { display: {
        kind: 'chapterRef', chapterId: f.chapterId, revision: before.revision + 1,
      } } })
      expect(fetchMock).toHaveBeenCalledOnce()
    }, undefined, '检查并修改当前已有章节')
  }, DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS)

  it.each(['unread', 'wrong-id', 'stale', 'cancelled', 'format'] as const)('独立连续性检查 %s 不保存伪通过报告或修改正文', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const tools = [chapterReadTool, continuityValidateTool]
      const signal = new AbortController()
      const calls = [{ id: 'read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) },
        { id: 'check', name: 'continuity_validate', arguments: JSON.stringify({ chapterId: scenario === 'wrong-id' ? randomUUID() : f.chapterId }) }]
      if (scenario === 'unread') calls.shift()
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '只检查已有章' }, { role: 'assistant', content: null, toolCalls: calls }], successfulToolSignatures: [] } })
      const window = getCreditWindow()
      await createToolFixtureCreditAccount({ data: { userId: f.userId, dailyAllowanceMilli: 10000, periodStartedAt: window.startedAt, periodEndsAt: window.endsAt } })
      vi.spyOn(credits, 'getModelTierRuntime').mockResolvedValue(selectedRuntime)
      vi.spyOn(tokenPrices, 'resolveDurableTokenPrice').mockResolvedValue({ version: 'credits-v2-itemized', modelTier: 'speed', multiplierBps: 10000,
        rateCardId: 'standalone-fixture', rates: { inputNano: 100000, cacheNano: 100000, outputNano: 1000000 } })
      const fetchMock = vi.fn(async () => {
        if (scenario === 'stale') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者的新正文', revision: { increment: 1 } } })
        if (scenario === 'cancelled') signal.abort()
        return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: scenario === 'format' ? '无法提供结构化报告' : '{"findings":[]}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`)
      })
      vi.stubGlobal('fetch', fetchMock)
      if (scenario !== 'unread') await executeDurableToolStep(lease, signal.signal)
      const check = executeDurableToolStep(lease, signal.signal)
      if (scenario === 'cancelled') {
        await expect(check).rejects.toBeDefined()
        // Cancellation returns before the already-dispatched receipt settles.
        // Do not cascade-delete the fixture owner while accounting holds its row.
        const critic = await prisma.agentOperation.findFirstOrThrow({
          where: { taskRootId: f.rootId, operationKey: { endsWith: ':continuity_critic' } }, select: { operationKey: true },
        })
        const { waitForDurableReviewReceipt } = await import('../../api/lib/agent/runtime-auxiliary-call.js')
        await waitForDurableReviewReceipt(lease, critic.operationKey, new AbortController().signal)
      }
      else if (scenario === 'unread') { const reviewed = await check; expect(reviewed).toMatchObject({ kind: 'tool' }); if (reviewed.kind === 'tool') expect(reviewed.result.outcome).not.toBe('failed') }
      else expect(await check).toMatchObject({ kind: 'tool', result: { outcome: 'failed', ...(scenario === 'format' ? { failureCode: 'CONTINUITY_REPORT_INCOMPLETE' } : scenario === 'stale' ? { failureCode: 'CONTINUITY_INPUT_STALE' } : {}) } })
      const requests = scenario === 'wrong-id' ? 0 : scenario === 'format' ? 2 : 1
      expect(fetchMock).toHaveBeenCalledTimes(requests)
      expect((await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).content).toBe(scenario === 'stale' ? '作者的新正文' : '原文')
      const diagnostics = await prisma.agentArtifact.findMany({ where: { runId: f.runId, artifactType: 'continuityReview' } })
      expect(diagnostics).toHaveLength(scenario === 'wrong-id' ? 0 : 1)
      if (scenario !== 'wrong-id') expect(diagnostics[0].metadata).toHaveProperty('continuityReport.complete', scenario === 'unread' || scenario === 'stale')
      if (scenario === 'format') {
        expect(diagnostics[0].metadata).toMatchObject({ requestClosed: true, continuityReport: { complete: false, billingKnown: true,
          rawResponses: ['无法提供结构化报告', '无法提供结构化报告'] } })
        expect(diagnostics[0].metadata).not.toHaveProperty('fullReassessmentKey')
        expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId }, status: 'succeeded' } })).toBe(2)
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(2)
      }
      expect(await prisma.storyCompilation.count({ where: { novelId: f.novelId } })).toBe(0)
    }, undefined, '检查当前既有章节')
  })
})


// Reconstruct the historical table and prompt at admission; changing only the
// work version would manufacture an impossible old work with new references.
function freezeLegacySources(work: Record<string, unknown>, protocol: 5 | 6 = 5) {
  delete work.repairContextComplete
  const sources = work.sources as QualityEvidenceSources
  const old = buildQualityEvidenceSources(sources.identity, sources.entries.map(entry => entry.text).join(''), protocol)
  work.criticInput = String(work.criticInput).replace(renderQualityEvidenceSources(sources), renderQualityEvidenceSources(old))
  work.sources = old
}
