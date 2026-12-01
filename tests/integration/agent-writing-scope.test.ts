import { assertOriginalAuthorContext } from '../support/original-author-context.js'
import { expectToolDenied } from '../support/expect-tool-denied.js'
import { commitWithAdvisoryReviewFacts } from '../support/advisory-review-commit.js'
import { initializeExecutionState, saveExecutionState, toolFixtureLedgerWhere } from '../support/native-tool-test-state.js'
import * as reviewGuard from '../../api/lib/agent/chapter-review-guard.js'
import { qualityReportGetTool } from '../../api/lib/agent/tools/humanity-quality-tools.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import * as compiler from '../../api/lib/agent/story-compiler.js'
import { continuityDecisionBinding } from '../../api/lib/agent/chapter-review-guard.js'
import type { Prisma } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { verifyTestDatabase } from '../support/database-preflight.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { assertWritingTarget, freezeWritingScope, readWritingScope, readNewDraftRevision, readNewDraftWritingAuthority, readCompletedWritingDelivery } from '../../api/lib/agent/writing-scope.js'
import { chapterAppendTool, chapterCreateTool, chapterWriteTool, chapterEditRangeTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { chapterReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { storyCompilerPrepareTool, sceneTaskBuildTool, chapterBridgeCommitTool, chapterBridgeGetTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { normalizeToolInput } from '../../api/lib/agent/tools/input-validation.js'
import { originalToolParameterSchemas } from '../../api/lib/agent/tool-schema.js'
import { lockNovelActiveScope } from '../../api/lib/data/novel-write-lock.js'
import type { ToolContext, ToolResult } from '../../api/lib/agent/tools/types.js'
import * as executionReducer from '../../api/lib/agent/runtime-reducer.js'
import * as runtimeOperations from '../../api/lib/agent/runtime-operations.js'
import { collectDurableToolEvidence } from '../../api/lib/agent/runtime-evidence.js'
import { initializeDurableTask } from '../../api/lib/agent/runtime-identity.js'
import { acquireRunLease } from '../../api/lib/agent/runtime-lease.js'

import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { toOpenAITools } from '../../api/lib/agent/tools/registry.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { z } from 'zod'
import { readChapterReviewReadiness } from '../../api/lib/agent/chapter-review-guard.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { clearRunBaselines, getChapterBaseline, getCreatedChapter } from '../../api/lib/agent/baseline.js'
import { restoreLegacyChapterWrites } from '../../api/lib/agent/chapter-write-target.js'
import { getTaskRunIds } from '../../api/lib/agent/task-lineage.js'
import { handleToolCall } from '../../api/lib/agent/loop.js'
import type { AgentStreamEventBody } from '../../shared/contracts/agent-events.js'
import { enableAgentWritingScope } from '../../api/lib/agent/agent-writing-scope.js'
import * as volumeData from '../../api/lib/data/volume.js'
import { prepareStoryCompilation, commitChapterBridge } from '../../api/lib/agent/story-compiler.js'
import { persistCurrentContinuityReport } from '../support/current-continuity-report.js'
import { buildHumanityQualityContext, qualityReviewContextHash } from '../../api/lib/agent/humanity-quality.js'
import { observeChapterReviewProgress } from '../../api/lib/agent/semantic-progress.js'
import { compilerContinuityCoverage } from '../../api/lib/agent/compiler-continuity-contract.js'
import { askUserTool } from '../../api/lib/agent/tools/interact-tools.js'
import * as questionPermissions from '../../api/lib/agent/permissions.js'
import { resolveLoopRunQuestion } from '../../api/lib/agent/run-service.js'
import { resolveDurableQuestion } from '../../api/lib/agent/runtime-question.js'
import * as aiService from '../../api/lib/ai-service.js'
import { readOriginalTaskRequest } from '../../api/lib/agent/original-request.js'
import { shortSceneRequest, firstChapterAnswer, placementQuestion } from '../support/writing-clarification-fixture.js'

const available = await verifyTestDatabase(isTestDatabaseRequired())
afterAll(() => prisma.$disconnect())
async function fixture(prompt: string, work: (ctx: ToolContext) => Promise<void>) {
  const userId = randomUUID(), novelId = randomUUID(), volumeId = randomUUID(), sessionId = randomUUID(), runId = randomUUID()
  try {
  await prisma.user.create({ data: { id: userId, nickname: 'scope-isolated', passwordHash: 'test-only' } })
  await prisma.novel.create({ data: { id: novelId, authorId: userId, title: '独立范围测试', slug: `scope-${novelId}`, summary: 'test-only' } })
  await prisma.volume.create({ data: { id: volumeId, novelId, title: '第一卷', orderIndex: 1 } })
  await prisma.agentSession.create({ data: { id: sessionId, userId, novelId, title: 'scope-isolated' } })
  await prisma.agentRun.create({ data: { id: runId, sessionId, userId, novelId, engine: 'loop', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'running', startRequest: { prompt } } })
  const ctx: ToolContext = { userId, novelId, sessionId, runId, chapterId: null, callId: 'scope-create', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium', emit: () => {}, signal: new AbortController().signal }
  await work(ctx)
  } finally {
    await prisma.$transaction(async tx => {
      // Serialize teardown with derived memory writes for this synthetic novel.
      await lockNovelActiveScope(tx, novelId)
      await tx.memoryExtractionJob.deleteMany({ where: { novelId, novel: { authorId: userId } } })
      await tx.projectMemoryEntry.deleteMany({ where: { novelId, novel: { authorId: userId } } })
      await tx.agentArtifact.deleteMany({ where: { run: { userId, novelId } } })
      await tx.agentRun.deleteMany({ where: { userId } })
      await tx.agentSession.deleteMany({ where: { userId } })
      await tx.chapter.deleteMany({ where: { authorId: userId } })
      await tx.novel.deleteMany({ where: { id: novelId, authorId: userId } })
      await tx.user.deleteMany({ where: { id: userId } })
    })
  }
}
describe.skipIf(!available)('sequential chapter writing', () => {
  const prompt = '连续写第16章到第18章正文'
  const cases = (['legacy', 'durable'] as const).flatMap(engine =>
    [true, false].map(bounded => ({ engine, bounded })))

  it.each(cases)('writes 16–18 by saved target across reference reads, explicit switch and replay ($engine, bounded=$bounded)', ({ engine, bounded }) => fixture(prompt, async ctx => {
    const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    await prisma.chapter.createMany({ data: Array.from({ length: 15 }, (_, index) => ({
      novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, title: `合成前章 ${index + 1}`,
      orderIndex: index + 1, orderInVolume: index + 1, content: '前情正文，不得被串写。',
    })) })
    const spec = buildTaskSpec({ ...ctx, prompt })
    const scoped = bounded ? await prisma.$transaction(tx => freezeWritingScope(tx, ctx, spec, prompt)) : enableAgentWritingScope(spec)
    if (bounded) expect(scoped.scope.writing?.targets.map(target => target.orderIndex)).toEqual([16, 17, 18])
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: {
      taskSpec: runtimeJson(JSON.parse(JSON.stringify(scoped))).value, status: engine === 'durable' ? 'queued' : 'running',
    } })
    const source = await prisma.agentMessage.create({ data: {
      runId: ctx.runId, sessionId: ctx.sessionId, role: 'user', parts: [{ type: 'text', text: prompt }],
    } })
    const tools = [chapterCreateTool, chapterReadTool, chapterWriteTool, chapterAppendTool, chapterEditRangeTool]
    const root = engine === 'durable' ? await initializeDurableTask({ userId: ctx.userId, runId: ctx.runId, sourceMessageId: source.id }) : null
    const lease = root ? await acquireRunLease({ userId: ctx.userId, runId: ctx.runId, ownerId: 'writer-target-test', claimId: randomUUID() }) : null
    if (lease) await initializeExecutionState(lease, {
      configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: toOpenAITools(tools, scoped.scope),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })),
        protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: prompt }], successfulToolSignatures: [] },
    })

    let callNumber = 0
    async function call(name: string, args: Record<string, unknown>, options: { interrupt?: boolean; failure?: boolean } = {}) {
      const id = `serial-${++callNumber}`
      const tool = tools.find(item => item.name === name)!
      if (!lease) {
        const result = await tool.execute({ ...ctx, callId: id }, tool.parameters.parse(args) as never)
        expect(result.outcome, result.output).toBe(options.failure ? 'failed' : undefined)
        await prisma.agentRunEvent.createMany({ data: [
          ...(name === 'chapter_create' ? [{ runId: ctx.runId, seq: callNumber * 2 - 1, type: 'tool.call', payload: runtimeJson({ callId: id, toolName: name, args }).value }] : []),
          { runId: ctx.runId, seq: callNumber * 2, type: 'tool.result', payload: runtimeJson({
          ok: result.outcome !== 'failed', toolName: name, callId: id, ...(result.display ? { display: result.display } : {}),
          ...(name === 'chapter_create' && !result.chapterCreateReuse ? { chapterCreated: true } : {}),
        }).value },
        ] })
        return result
      }
      const { frame } = await loadExecutionState(ctx.userId, ctx.runId)
      await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
        snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: null,
          toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }] } })
      if (options.interrupt) {
        const interruption = new Error('synthetic interruption after target admission')
        const effect = vi.spyOn(runtimeOperations, 'commitOperationEffect').mockRejectedValueOnce(interruption)
        try { await expect(executeDurableToolStep(lease, ctx.signal)).rejects.toThrow(interruption.message) } finally { effect.mockRestore() }
        expect((await loadExecutionState(ctx.userId, ctx.runId)).frame.state.phase).toBe('awaiting_operation')
        clearRunBaselines(ctx.runId)
      }
      const effect = await executeDurableToolStep(lease, ctx.signal)
      if (effect.kind !== 'tool') throw Error(`Expected settled ${name}, got ${effect.kind}`)
      expect(effect.result.outcome, effect.result.output).toBe(options.failure ? 'failed' : undefined)
      return effect.result
    }

    async function chapter(orderIndex: number) {
      return prisma.chapter.findFirstOrThrow({ where: { novelId: ctx.novelId, orderIndex }, select: { id: true, revision: true, content: true } })
    }
    const reference = await chapter(15)
    await call('chapter_create', { title: '合成十六' })
    const sixteen = await chapter(16)
    await call('chapter_read', { chapterId: reference.id })
    await call('chapter_write', { chapterId: reference.id, content: '十六的正文。' })
    expect(await chapter(15)).toEqual(reference)
    const beforeLaterChapters = await chapter(16)
    expect(beforeLaterChapters).toMatchObject({ content: '十六的正文。', revision: sixteen.revision + 1 })
    const originalSeventeenTitle = '第十七章 合成十七'
    await call('chapter_create', { title: originalSeventeenTitle })
    const seventeen = await chapter(17)
    await call('chapter_read', { chapterId: sixteen.id })
    if (!lease) {
      // The previous read must not set write focus when the server restores
      // its existing receipts, and a receipt must not import an unseen edit.
      await prisma.chapter.update({ where: { id: seventeen.id }, data: { revision: { increment: 1 } } })
      clearRunBaselines(ctx.runId)
      await restoreLegacyChapterWrites(prisma, ctx, await getTaskRunIds(ctx.sessionId, ctx.runId))
      expect(getChapterBaseline(ctx.runId, seventeen.id)).toBe(seventeen.revision)
      expect(getCreatedChapter(ctx.runId, originalSeventeenTitle)).toBe(seventeen.id)
      await call('chapter_write', { chapterId: sixteen.id, content: '不应覆盖上一版或第十六章。' }, { failure: true })
      expect(await chapter(16)).toEqual(beforeLaterChapters)
      await call('chapter_read', { chapterId: seventeen.id })
      await call('chapter_read', { chapterId: sixteen.id })
    }
    const seventeenBaseline = await chapter(17)
    await call('chapter_write', { chapterId: sixteen.id, content: '十七的正文。' }, { interrupt: true })
    await call('chapter_append', { chapterId: seventeen.id, content: '十七的续段。' })
    expect(await chapter(16)).toEqual(beforeLaterChapters)
    expect(await chapter(17)).toMatchObject({ content: '十七的正文。\n\n十七的续段。', revision: seventeenBaseline.revision + 2 })
    await call('chapter_create', { title: '合成十八' })
    const eighteen = await chapter(18)
    await call('chapter_read', { chapterId: seventeen.id })
    await call('chapter_write', { content: '十八的正文。' })
    const completedEighteen = await chapter(18)
    expect(completedEighteen).toMatchObject({ content: '十八的正文。', revision: eighteen.revision + 1 })
    await call('chapter_write', { chapterId: 'unknown-synthetic-chapter', content: '不应写入任何章节。' }, { failure: true })
    expect(await chapter(18)).toEqual(completedEighteen)
    await call('chapter_write', { chapterId: eighteen.id, targetOrderIndex: 16, content: '十六的回改。' })
    await call('chapter_read', { chapterId: eighteen.id })
    await call('chapter_append', { content: '十六的回改续段。' })
    const afterBackwardEdit = await chapter(16)
    await call('chapter_append', { chapterId: eighteen.id, content: '十八的续段。' })
    expect(await chapter(16)).toEqual(afterBackwardEdit)
    expect(await chapter(18)).toMatchObject({ content: '十八的正文。\n\n十八的续段。', revision: eighteen.revision + 2 })
    await call('chapter_edit_range', { chapterId: seventeen.id, oldText: '十七的续段。', newText: '十七的定点回改。' })
    expect(await chapter(15)).toEqual(reference)
    expect(await chapter(16)).toMatchObject({ content: '十六的回改。\n\n十六的回改续段。', revision: sixteen.revision + 3 })
    expect(await chapter(17)).toMatchObject({ content: '十七的正文。\n\n十七的定点回改。', revision: seventeenBaseline.revision + 3 })
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(18)
    expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(ctx.userId, { userId: ctx.userId }) })).toBe(0)
    if (lease && root) {
      expect(await executeDurableToolStep(lease, ctx.signal)).toEqual({ kind: 'idle' })
      expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: root.id } } })).toBe(callNumber)
      expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: root.id, action: { not: 'fixture_model_turn' } } } })).toBe(0)
      expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: root.id, kind: 'tool', status: 'succeeded' } } })).toBe(callNumber - 1)
    }
  }), 60_000)

  it('keeps a legacy inline child write on the exact chapter shown for approval', () => fixture('为合成第十七章写入正文', async base => {
    const ctx = { ...base, sequentialWritingEnabled: true }
    const input = '为合成第十七章写入正文'
    const spec = enableAgentWritingScope(buildTaskSpec({ ...ctx, prompt: input }))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const previous = await prisma.chapter.create({ data: {
      novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex: 16, orderInVolume: 16, title: '合成前章', content: '原有前章。',
    } })
    const chosen = await prisma.chapter.create({ data: {
      novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex: 17, orderInVolume: 17, title: '合成目标', content: '',
    } })
    const selected = { ...ctx, chapterId: chosen.id }
    await chapterReadTool.execute(selected, { chapterId: previous.id })
    await expect(chapterWriteTool.execute(selected, { content: '作者编辑器目标的初稿。' })).resolves.toMatchObject({ display: { chapterId: chosen.id } })
    const events: AgentStreamEventBody[] = []
    const confirmingWriter = { ...chapterWriteTool, alwaysConfirm: true }
    const unbound = await handleToolCall({
      id: 'missing-confirmation-target', name: chapterWriteTool.name,
      arguments: JSON.stringify({ targetOrderIndex: 99, content: '没有绑定的章节。' }),
    }, [confirmingWriter], ctx, { emit: event => events.push(event) }, randomUUID(), ctx.runId)
    expect(unbound.part).toMatchObject({ status: 'failed', preExecutionFailure: true })
    expect(events.some(event => event.type === 'permission.ask')).toBe(false)
    const controller = new AbortController()
    const result = handleToolCall({
      id: ctx.callId, name: chapterWriteTool.name,
      arguments: JSON.stringify({ chapterId: previous.id, targetOrderIndex: 17, content: '经确认写入合成目标。' }),
    }, [confirmingWriter], { ...ctx, signal: controller.signal },
    { emit: event => events.push(event) }, randomUUID(), ctx.runId, { callId: 'parent-inline-call' })
    try {
      await vi.waitFor(() => expect(questionPermissions.getPendingApprovalCallIds(ctx.runId)).toContain(ctx.callId))
      expect(events).toContainEqual(expect.objectContaining({ type: 'permission.ask',
        args: expect.objectContaining({ chapterId: chosen.id, targetOrderIndex: 17 }) }))
      await prisma.$transaction([
        prisma.chapter.update({ where: { id: chosen.id }, data: { orderIndex: 18, orderInVolume: 18 } }),
        prisma.chapter.update({ where: { id: previous.id }, data: { orderIndex: 17, orderInVolume: 17 } }),
      ])
      expect(questionPermissions.resolveApproval(ctx.runId, ctx.callId, true, false)).toBe(true)
      expect((await result).part).toMatchObject({ status: 'success', display: { chapterId: chosen.id } })
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chosen.id } })).toMatchObject({ content: '经确认写入合成目标。' })
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: previous.id } })).toMatchObject({ content: '原有前章。', revision: previous.revision })
    } finally {
      controller.abort()
      await result.catch(() => {})
    }
  }))

  it('keeps the later target active across a reference read when both chapters already exist', () => fixture('改写第16章到第17章正文', async base => {
    const ctx = { ...base, sequentialWritingEnabled: true }
    const input = '改写第16章到第17章正文'
    const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const [previous, current] = await Promise.all([16, 17].map(orderIndex => prisma.chapter.create({ data: {
      novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex, orderInVolume: orderIndex,
      title: `已有第 ${orderIndex} 章`, content: `第 ${orderIndex} 章原文。`,
    } })))
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ ...ctx, prompt: input }), input))
    expect(spec.scope.writing?.targets.map(target => target.chapterId)).toEqual([previous.id, current.id])
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    await expect(chapterWriteTool.execute(ctx, { chapterId: current.id, content: '已有第十七章的新稿。' })).resolves.toMatchObject({ display: { chapterId: current.id } })
    await chapterReadTool.execute(ctx, { chapterId: previous.id })
    await expect(chapterAppendTool.execute(ctx, { chapterId: previous.id, content: '仍追加到第十七章。' })).resolves.toMatchObject({ display: { chapterId: current.id } })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: previous.id } })).toMatchObject({ content: previous.content, revision: previous.revision })
    await expect(chapterAppendTool.execute(ctx, { targetOrderIndex: 16, content: '明确回到第十六章补写。' })).resolves.toMatchObject({ display: { chapterId: previous.id } })
  }))
})

describe.skipIf(!available)('authenticated empty-book clarification', () => {
  it.each((['none', 'before-reduction', 'after-reduction'] as const).flatMap(crash => [false, true].map(wrapped => ({ crash, wrapped }))))(
    'returns the actual answer to the Agent without a parser-driven pause, crash=$crash wrapped=$wrapped', ({ crash, wrapped }) => fixture(shortSceneRequest, async ctx => {
      const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx,
        buildTaskSpec({ ...ctx, prompt: shortSceneRequest, authorWritingProtocol: 2, reviewProtocol: 1, localEditProtocol: 1 }), shortSceneRequest, 2))
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value, status: 'queued' } })
      const sourceMessageId = randomUUID()
      await prisma.agentMessage.create({ data: { id: sourceMessageId, sessionId: ctx.sessionId, runId: ctx.runId, role: 'user', parts: [{ type: 'text', text: shortSceneRequest }] } })
      const root = await initializeDurableTask({ userId: ctx.userId, runId: ctx.runId, sourceMessageId })
      const budget = await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: root.id } })
      const lease = await acquireRunLease({ userId: ctx.userId, runId: ctx.runId, ownerId: 'scope-boundary-fixture', claimId: randomUUID() })
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: askUserTool.name, description: askUserTool.description, parameters: z.toJSONSchema(askUserTool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: askUserTool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: shortSceneRequest }, { role: 'assistant', content: null,
            toolCalls: [{ id: ctx.callId, name: 'ask_user', arguments: wrapped
              ? '```json\n' + JSON.stringify({ input: { question: ` ${placementQuestion.question} `, options: placementQuestion.options.map(option => option.label) } }) + '\n```'
              : JSON.stringify(placementQuestion) }] }], successfulToolSignatures: [] } })
      const waiting = await executeDurableToolStep(lease, ctx.signal)
      if (waiting.kind !== 'waiting_question' || !waiting.requestId) throw Error('Expected persisted question')
      await resolveDurableQuestion({ userId: ctx.userId, runId: ctx.runId, callId: ctx.callId, requestId: waiting.requestId, answer: '按照要求来就可以了' })
      const model = vi.spyOn(aiService, 'chatWithTools').mockRejectedValue(Error('Scope boundary must stop before provider dispatch'))
      try {
        if (crash !== 'none') {
          const reduce = executionReducer.reduceExecutionReceipt
          const fault = vi.spyOn(executionReducer, 'reduceExecutionReceipt').mockImplementationOnce(async (...args) => {
            if (crash === 'after-reduction') await reduce(...args)
            throw Error('synthetic question reduction crash')
          })
          try { await expect(executeDurableToolStep(lease, ctx.signal)).rejects.toThrow('synthetic question reduction crash') } finally { fault.mockRestore() }
        }
        await executeDurableToolStep(lease, ctx.signal)
        expect(await executeDurableToolStep(lease, ctx.signal)).toMatchObject({ kind: 'idle' })
        expect((await loadExecutionState(ctx.userId, ctx.runId)).frame.state).toMatchObject({ phase: 'idle' })
        expect(model).not.toHaveBeenCalled()
        expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).status).not.toBe('paused')
        const after = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: root.id } })
        expect(after.inputHash).toBe(root.inputHash)
        expect(after.specSnapshot).toEqual(root.specSnapshot)
        expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: root.id } })).toEqual(budget)
        expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: root.id } } })).toBe(0)
        expect(await prisma.agentOperation.count({ where: { taskRootId: root.id, action: 'ask_user', status: 'succeeded' } })).toBe(1)
        expect(await prisma.agentArtifact.count({ where: { runId: ctx.runId, metadata: { path: ['writingScopeClarification'], equals: true } } })).toBe(0)
        expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(0)
      } finally { model.mockRestore() }
    }))
  async function admit(ctx: ToolContext) {
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx,
      buildTaskSpec({ ...ctx, prompt: shortSceneRequest, reviewProtocol: 1, localEditProtocol: 1 }), shortSceneRequest))
    expect(spec).toMatchObject({ intent: 'write', writingPacing: 'explicit_writing',
      scope: { writingClarificationProtocol: 1, writing: { kind: 'needs_input', targets: [] } } })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: JSON.parse(JSON.stringify(spec)) } })
    return spec
  }
  async function legacyAnswer(ctx: ToolContext, answer: string, cancel?: () => Promise<void>, question = placementQuestion) {
    const wait = questionPermissions.waitForQuestionAnswer
    const spy = vi.spyOn(questionPermissions, 'waitForQuestionAnswer').mockImplementation((runId, callId, timeout, signal) => {
      const pending = wait(runId, callId, timeout, signal)
      const deliver = async () => {
        if (cancel) await cancel()
        await resolveLoopRunQuestion(ctx.userId, runId, callId, answer)
      }
      return Promise.all([pending, deliver()]).then(([result]) => result)
    })
    try { return await askUserTool.execute(ctx, question) } finally { spy.mockRestore() }
  }
  it.each([false, true, 'narrow'] as const)('uses the authenticated same-task answer through actual chapter mutation, local=%s', local => {
    const prompt = local === true ? '只修改第5章第9段。' : '修改那一章。'
    return fixture(prompt, async ctx => {
      const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
      const body = '窗边还留着一盏灯。门开了。走廊无人。'
      const chapter = await prisma.chapter.create({ data: { authorId: ctx.userId, novelId: ctx.novelId, volumeId: volume.id,
        title: '合成第五章', content: body, orderIndex: 5, orderInVolume: 5 } })
      const fresh = buildTaskSpec({ ...ctx, prompt, authorWritingProtocol: 2, reviewProtocol: 1, localEditProtocol: 1 })
      const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, fresh, prompt, 2))
      expect(spec.scope.writingClarificationProtocol).toBe(2)
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: JSON.parse(JSON.stringify(spec)) } })
      const before = await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })
      const answer = await legacyAnswer(ctx, local === 'narrow' ? '只修改第5章这句“门开了。”' : local ? '原文是“门开了。”' : '第5章', undefined,
        { question: local ? '请提供需要修改的原文。' : '需要修改哪一章？', options: [{ label: '稍后确定' }, { label: '输入原文或章节' }] })
      expect(answer.semanticTransition).toBeDefined()
      expect(answer.output).not.toContain('已确认写入第一章')
      await chapterReadTool.execute({ ...ctx, callId: 'read-clarified' }, { chapterId: chapter.id })
      await chapterEditRangeTool.execute({ ...ctx, callId: 'edit-clarified' }, { chapterId: chapter.id, oldText: '门开了。', newText: '门缓缓开了。' })
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toMatchObject({ content: body.replace('门开了。', '门缓缓开了。'), revision: chapter.revision + 1 })
      if (local) await expectToolDenied(chapterWriteTool.execute({ ...ctx, callId: 'deny-whole' }, { chapterId: chapter.id, content: '整章重写。' }), { code: 'AUTHOR_LOCAL_SCOPE' })
      const after = await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })
      expect(after.taskSpec).toEqual(before.taskSpec)
      expect(after.startRequest).toEqual(before.startRequest)
      expect(after.usage).toEqual(before.usage)
      expect(await prisma.aiUsageLog.count({ where: { novelId: ctx.novelId } })).toBe(0)
    })
  })
  it.each(['legacy', 'durable'] as const)('%s answers initialize exactly one chapter without changing origin hashes or review obligations', mode => fixture(shortSceneRequest, async ctx => {
    await admit(ctx)
    const frozenRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })
    const originHash = runtimeJson({ spec: frozenRun.taskSpec, request: frozenRun.startRequest }).hash
    expect((await readWritingScope(prisma, ctx)).writing).toMatchObject({ kind: 'needs_input', targets: [] })
    if (mode === 'legacy') {
      const answered = await legacyAnswer(ctx, firstChapterAnswer)
      expect(answered.semanticTransition).toBeDefined()
    } else {
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { status: 'queued' } })
      const sourceMessageId = randomUUID()
      await prisma.agentMessage.create({ data: { id: sourceMessageId, sessionId: ctx.sessionId, runId: ctx.runId, role: 'user', parts: [{ type: 'text', text: shortSceneRequest }] } })
      const root = await initializeDurableTask({ userId: ctx.userId, runId: ctx.runId, sourceMessageId })
      const lease = await acquireRunLease({ userId: ctx.userId, runId: ctx.runId, ownerId: 'clarification-fixture', claimId: randomUUID() })
      const tools = [askUserTool]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: [{ name: askUserTool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: shortSceneRequest }, { role: 'assistant', content: null,
            toolCalls: [{ id: ctx.callId, name: 'ask_user', arguments: JSON.stringify(placementQuestion) }] }], successfulToolSignatures: [] } })
      const waiting = await executeDurableToolStep(lease, ctx.signal)
      if (waiting.kind !== 'waiting_question' || !waiting.requestId) throw new Error('Expected real persisted question')
      const answer = { userId: ctx.userId, runId: ctx.runId, callId: ctx.callId, requestId: waiting.requestId, answer: firstChapterAnswer }
      await resolveDurableQuestion(answer)
      const answered = await executeDurableToolStep(lease, ctx.signal)
      if (answered.kind !== 'tool') throw new Error('Expected answered tool receipt')
      expect(answered.result.semanticTransition).toBeDefined()
      const current = await loadExecutionState(ctx.userId, ctx.runId)
      const evidence = await prisma.$transaction(tx => collectDurableToolEvidence(tx, root.id, current.frame.revision))
      expect(BigInt(evidence.progressSequence)).toBeGreaterThan(0n)
      await resolveDurableQuestion(answer)
      expect(await prisma.$transaction(tx => collectDurableToolEvidence(tx, root.id, current.frame.revision))).toEqual(evidence)
      const after = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: root.id } })
      expect(after.inputHash).toBe(root.inputHash)
      expect(after.specSnapshot).toEqual(root.specSnapshot)
    }
    const scope = await readWritingScope(prisma, ctx)
    expect(scope.writing?.targets).toEqual([{ orderIndex: 1, chapterId: null }])
    expect((await readOriginalTaskRequest(prisma, ctx)).prompt).toBe(shortSceneRequest)
    expect(scope.spec).toMatchObject({ scope: { writing: { kind: 'needs_input', targets: [] } } })
    expect(await prisma.agentArtifact.count({ where: { runId: ctx.runId, metadata: { path: ['writingScopeClarification'], equals: true } } })).toBe(1)
    await expect(prisma.$transaction(tx => assertWritingTarget(tx, ctx, { orderIndex: 2 }))).rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    const prepared = await prepareStoryCompilation({ ...ctx, targetOrderIndex: 1, mode: 'balanced', intentSummary: shortSceneRequest })
    await compiler.saveSceneTasks({ ...ctx, compilationId: prepared.compilation.id, tasks: [{ purpose: '取得入场资格', entryState: { location: '关卡门外', knowledge: [], body: [], objects: [], relationships: [], emotion: [], openLoops: [] },
      goal: '通过门禁', obstacle: '守门人要抵押', choice: '交出铜牌', cost: '暂失铜牌', turn: '守门人开启门闩', exitState: { knowledge: [], body: [], objects: [], relationships: [], emotion: [], openLoops: [] },
      styleBudget: { description: 'low', dialogue: 'medium', rhetoric: 'low' } }] })
    const body = '门闩横在林策胸前。他要赶上最后一场过关赛，守门人却伸出手，索要抵押。他把铜牌拍在桌上，示意对方查看背面的凹痕。守门人刮掉铜牌上的泥，终于让开。'.repeat(6)
    const created = await chapterCreateTool.execute(ctx, { title: '过关赛', content: body })
    const chapterId = created.observedState!.id
    expect(await readNewDraftWritingAuthority(prisma, ctx, { id: chapterId, orderIndex: 1 })).toBeTruthy()
    await commitWithAdvisoryReviewFacts({ ...ctx, compilationId: prepared.compilation.id, chapterSummary: '过关', exitState: { knowledge: [], body: [], objects: [], relationships: [], emotion: [], openLoops: [] },
      lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '门闩', endingStructure: '放行' })
    const current = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: prepared.compilation.id }, include: { chapter: true, bridge: true, sceneTasks: true } })
    await persistCurrentContinuityReport({ ...ctx, compilationId: current.id, expectedChapterRevision: current.chapter!.revision })
    await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, compilationId: current.id, chapterId,
      chapterRevision: current.chapter!.revision, status: 'passed', deterministicMetrics: { independentCheck: 'complete', contentHash: createHash('sha256').update(body).digest('hex') } } })
    expect((await chapterBridgeCommitTool.execute(ctx, { compilationId: current.id })).outcome).not.toBe('failed')
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(1)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toMatchObject({ title: '过关赛', content: body })
    const afterRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })
    expect(runtimeJson({ spec: afterRun.taskSpec, request: afterRun.startRequest }).hash).toBe(originHash)
    expect(await prisma.aiUsageLog.count({ where: { agentRunId: ctx.runId } })).toBe(0)
  }))
  it.each(['第一章不要写，先讨论设定', '第一章暂不确定', '第一章写入；但别保存', '第一章写入，再继续下一章', '第一章写入是否合适？'] as const)(
    'negative author answer remains read-only with no amendment or progress: %s', answer => fixture(shortSceneRequest, async ctx => {
      await admit(ctx)
      expect((await legacyAnswer(ctx, answer)).semanticTransition).toBeUndefined()
      expect(await prisma.agentArtifact.count({ where: { runId: ctx.runId, metadata: { path: ['writingScopeClarification'], equals: true } } })).toBe(0)
      expect((await readWritingScope(prisma, ctx)).writing).toMatchObject({ kind: 'needs_input', targets: [] })
      expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(0)
    }))
  it('an answered legacy card cannot reactivate a paused run', () => fixture(shortSceneRequest, async ctx => {
    await admit(ctx)
    await expect(legacyAnswer(ctx, firstChapterAnswer, async () => {
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { status: 'paused' } })
    })).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).status).toBe('paused')
    expect(await prisma.agentArtifact.count({ where: { runId: ctx.runId, metadata: { path: ['writingScopeClarification'], equals: true } } })).toBe(0)
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(0)
  }))
})

describe.skipIf(!available)('atomic original chapter scope', () => {
  it.each(['legacy', 'durable-current', 'durable-previous-presentation'] as const)('recovers a mistaken source48 ID before preparing and writing frozen chapter49 via %s', mode => fixture('写下一章', async ctx => {
    const firstVolume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId, orderIndex: 1 } })
    const second = await prisma.volume.create({ data: { novelId: ctx.novelId, title: '雪压边墙', summary: '守堡主困局未收束，继续当前故事阶段', orderIndex: 2 } })
    const chapters = Array.from({ length: 48 }, (_, index) => ({ id: randomUUID(), authorId: ctx.userId, novelId: ctx.novelId,
      volumeId: index < 16 ? firstVolume.id : second.id, orderIndex: index + 1, orderInVolume: index < 16 ? index + 1 : index - 15,
      title: `原章${index + 1}`, content: index === 47 ? '两面的火头都在等他先动。天亮了。' : `已保存的原文${index + 1}。`, revision: index === 47 ? 6 : 1 }))
    await prisma.chapter.createMany({ data: chapters })
    ctx.chapterId = chapters[0].id // The editor is context; neither it nor source48 is the target.
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { chapterId: ctx.chapterId } })
    const prompt = '写下一章'
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, chapterId: ctx.chapterId, prompt }), prompt))
    expect(spec.scope.writing?.targets).toEqual([{ chapterId: null, orderIndex: 49 }])
    expect(spec.scope.writing?.tailVolume).toMatchObject({ previousChapterId: chapters[47].id, previousRevision: 6, targetOrderIndex: 49 })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const original = await prisma.chapter.findMany({ where: { novelId: ctx.novelId }, orderBy: { orderIndex: 'asc' },
      select: { id: true, authorId: true, content: true, title: true, revision: true, volumeId: true, orderIndex: true, orderInVolume: true } })
    const decision = { kind: 'continue' as const, reason: '现有第二卷守堡主困局尚未收束，继续当前故事阶段，不能因章数切卷' }
    const badPrepare = { chapterId: chapters[47].id, targetOrderIndex: 49, intentSummary: '承接前章写新章', volumeDecision: decision }
    const goodPrepare = { targetOrderIndex: 49, intentSummary: '承接前章写新章', volumeDecision: decision }
    const tasks = [{ purpose: '推进守堡困局', entryState: {}, goal: '查明火头', obstacle: '消息未核实', choice: '先查守门人', cost: '等待', turn: '找到线索', exitState: {},
      styleBudget: { description: 'low' as const, dialogue: 'medium' as const, rhetoric: 'low' as const } }]
    const createArgs = { title: '第49章《风眼》', volumeOrder: '2', positionInVolume: '33' }
    let createdRevision = 0
    if (mode === 'legacy') {
      const rejected = await storyCompilerPrepareTool.execute(ctx, badPrepare)
      expect(rejected).toMatchObject({ outcome: 'failed', failureCode: 'INVALID_ARGUMENTS' })
      expect(rejected.output).toContain('本任务允许准备冻结的全书第 49 章')
      expect(rejected.output).toContain('已有第 48 章')
      expect(await prisma.storyCompilation.count({ where: { runId: ctx.runId } })).toBe(0)
      await storyCompilerPrepareTool.execute(ctx, goodPrepare)
      await sceneTaskBuildTool.execute(ctx, { tasks })
      const normalized = chapterCreateTool.parameters.parse(normalizeToolInput(chapterCreateTool, createArgs))
      const created = await chapterCreateTool.execute(ctx, normalized)
      expect(created.observedState?.kind).toBe('chapter')
      createdRevision = created.observedState!.revision
      const chapterId = created.observedState!.id
      await chapterReadTool.execute(ctx, { chapterId })
      await chapterWriteTool.execute(ctx, { chapterId, content: '他沿墙根找到守门人，先核对了北面火头的消息。' })
    } else {
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { status: 'queued' } })
      const sourceMessageId = randomUUID()
      await prisma.agentMessage.create({ data: { id: sourceMessageId, sessionId: ctx.sessionId, runId: ctx.runId, role: 'user', parts: [{ type: 'text', text: prompt }] } })
      const root = await initializeDurableTask({ userId: ctx.userId, runId: ctx.runId, sourceMessageId })
      const lease = await acquireRunLease({ userId: ctx.userId, runId: ctx.runId, ownerId: 'next-chapter-fixture', claimId: randomUUID() })
      const tools = [storyCompilerPrepareTool, sceneTaskBuildTool, chapterCreateTool, chapterReadTool, chapterWriteTool]
      const definitions = toOpenAITools(tools, spec.scope)
      if (mode === 'durable-previous-presentation') {
        const previous = originalToolParameterSchemas(storyCompilerPrepareTool, spec.scope).find(schema =>
          Object.prototype.hasOwnProperty.call(schema.properties, 'chapterId') && (schema.required as string[]).includes('volumeDecision'))!
        expect(previous).toBeDefined()
        definitions[0].function.parameters = previous
      }
      const initial = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: definitions, toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [], messages: [
          { role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
            { id: 'mistaken-source', name: storyCompilerPrepareTool.name, arguments: JSON.stringify(badPrepare) },
            { id: 'prepare-new', name: storyCompilerPrepareTool.name, arguments: JSON.stringify(goodPrepare) },
            { id: 'scenes-new', name: sceneTaskBuildTool.name, arguments: JSON.stringify({ tasks }) },
            { id: 'create-new', name: chapterCreateTool.name, arguments: JSON.stringify(createArgs) },
          ] },
        ] } })
      const frozenBefore = (await loadExecutionState(ctx.userId, ctx.runId)).configuration
      const step = () => executeDurableToolStep(lease, new AbortController().signal)
      expect(await step()).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'INVALID_ARGUMENTS' } })
      expect(await prisma.storyCompilation.count({ where: { runId: ctx.runId } })).toBe(0)
      let createdId = ''
      for (let index = 0; index < 3; index++) {
        const result = await step()
        expect(result.kind).toBe('tool')
        if (result.kind === 'tool') {
          expect(result.result.outcome).toBeUndefined()
          if (index === 2) {
            createdRevision = result.result.observedState!.revision
            createdId = result.result.observedState!.id
          }
        }
      }
      expect(createdId).not.toBe('')
      const current = await loadExecutionState(ctx.userId, ctx.runId)
      // Simulate the next model reply using the genuine returned ID; never guess it in the creation batch.
      await saveExecutionState(lease, { expectedRevision: current.frame.revision, expectedHash: current.frame.snapshotHash,
        snapshot: { ...current.frame.state, messages: [...current.frame.state.messages, { role: 'assistant', content: null, toolCalls: [
          { id: 'read-new', name: chapterReadTool.name, arguments: JSON.stringify({ chapterId: createdId }) },
          { id: 'write-new', name: chapterWriteTool.name, arguments: JSON.stringify({ chapterId: createdId, content: '他沿墙根找到守门人，先核对了北面火头的消息。' }) },
        ] }] } })
      for (let index = 0; index < 2; index++) {
        const result = await step()
        expect(result.kind).toBe('tool')
        if (result.kind === 'tool') expect(result.result.outcome, result.result.output).toBeUndefined()
      }
      const first = await prisma.agentOperation.findFirstOrThrow({ where: { action: { not: 'fixture_model_turn' }, taskRootId: root.id, operationKey: `exec:${initial.frame.state.nextOperationSequence}` }, include: { effectReceipt: true } })
      expect(first.effectReceipt!.result).toMatchObject({ code: 'INVALID_ARGUMENTS', effectApplied: false })
      expect(runtimeJson(first.inputSnapshot).hash).toBe(first.inputHash)
      expect((await loadExecutionState(ctx.userId, ctx.runId)).configuration).toEqual(frozenBefore)
      expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: root.id } } })).toBe(0)
    }
    const created = await prisma.chapter.findFirstOrThrow({ where: { novelId: ctx.novelId, orderIndex: 49 } })
    expect(createdRevision).toBeGreaterThan(0)
    expect(created).toMatchObject({ authorId: ctx.userId, title: '风眼', content: '他沿墙根找到守门人，先核对了北面火头的消息。', volumeId: second.id, orderInVolume: 33, revision: createdRevision + 1 })
    expect(await prisma.volume.count({ where: { novelId: ctx.novelId } })).toBe(2)
    expect(await prisma.chapter.findMany({ where: { novelId: ctx.novelId, orderIndex: { lt: 49 } }, orderBy: { orderIndex: 'asc' },
      select: { id: true, authorId: true, content: true, title: true, revision: true, volumeId: true, orderIndex: true, orderInVolume: true } })).toEqual(original)
    expect((await readWritingScope(prisma, ctx)).writing?.targets).toEqual([{ chapterId: null, orderIndex: 49 }])
    expect((await readWritingScope(prisma, ctx)).bindings?.targets).toEqual([{ chapterId: created.id, orderIndex: 49 }])
    expect(await prisma.aiUsageLog.count({ where: { agentRunId: ctx.runId } })).toBe(0)
  }))
  async function newDraftReview(ctx: ToolContext, prompt = '写第一章', content = '同一扇门已经锁上。随后他却说这扇门从未锁过。', durable = false, reviewProtocol?: 1) {
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt, reviewProtocol }), prompt))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const lease = durable ? await (async () => {
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { status: 'queued' } })
      const sourceMessageId = randomUUID()
      await prisma.agentMessage.create({ data: { id: sourceMessageId, sessionId: ctx.sessionId, runId: ctx.runId, role: 'user', parts: [{ type: 'text', text: prompt }] } })
      await initializeDurableTask({ userId: ctx.userId, runId: ctx.runId, sourceMessageId })
      return acquireRunLease({ userId: ctx.userId, runId: ctx.runId, ownerId: 'synthetic-repeat-writer', claimId: randomUUID() })
    })() : null
    const result = await chapterCreateTool.execute(ctx, { title: '合成事实检查章', content })
    const chapterId = result.observedState!.id
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })
    const prepared = await prepareStoryCompilation({ ...ctx, chapterId, mode: 'balanced', intentSummary: prompt })
    await prisma.chapterBridge.update({ where: { compilationId: prepared.compilation.id }, data: { targetRevision: chapter.revision } })
    await prisma.sceneTask.create({ data: { userId: ctx.userId, novelId: ctx.novelId, compilationId: prepared.compilation.id, chapterId,
      ordinal: 1, purpose: '确认门锁', entryState: {}, goal: '打开门', obstacle: '门锁', choice: '找钥匙', cost: '等待', turn: '找到钥匙', exitState: {}, styleBudget: {} } })
    const compilation = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: prepared.compilation.id }, include: { bridge: true, sceneTasks: { orderBy: { ordinal: 'asc' } } } })
    await prisma.storyCompilation.update({ where: { id: compilation.id }, data: { validation: { checkRounds: 1, autoRepairRounds: 0 } } })
    const reviewed = await persistCurrentContinuityReport({ ...ctx, compilationId: compilation.id, expectedChapterRevision: chapter.revision,
      opinions: snapshot => content.includes('从未锁过') ? [{ signal: 'object', severity: 'error',
        explanation: '同一门已经锁上与从未锁过互斥', suggestion: '保留锁门事实', evidence: [{ sourceId: snapshot.sources[0].table.entries[0].id.slice(0, 13) }] }] : [] })
    const validation = reviewed.validation as Prisma.JsonObject
    const quality = await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId,
      compilationId: compilation.id, chapterId, chapterRevision: chapter.revision, status: 'passed',
      deterministicMetrics: { independentCheck: 'complete', contentHash: createHash('sha256').update(chapter.content).digest('hex') } } })
    return { chapter, chapterId, compilation, spec, validation, quality, lease }
  }
  async function finalizationFixture(ctx: ToolContext, count = 2, prompt = '写第一章', reviewProtocol?: 1, durable = false) {
    const f = await newDraftReview(ctx, prompt, '甲句。乙句。丙句。丁句。戊句。己句。庚句。辛句。壬句。癸句。', durable, reviewProtocol)
    await prisma.storyCompilation.update({ where: { id: f.compilation.id }, data: { validation: runtimeJson({ ...f.validation, findings: [], errorCount: 0 }).value } })
    const findings = await Promise.all(Array.from({ length: count }, (_, i) => prisma.qualityFinding.create({ data: {
      reportId: f.quality.id, userId: ctx.userId, novelId: ctx.novelId, source: 'critic', signal: 'emotion_grounding', severity: 'advisory',
      startOffset: i * 3, endOffset: i * 3 + 2, evidenceExcerpt: f.chapter.content.slice(i * 3, i * 3 + 2),
      evidenceHash: createHash('sha256').update(f.chapter.content.slice(i * 3, i * 3 + 2)).digest('hex'), explanation: '审美建议', suggestion: '增加动作', confidence: 0.9,
    } })))
    const retainedFindings = findings.map(item => ({ source: 'quality' as const, reportId: f.quality.id, findingId: item.id, reason: '此处保留简短停顿，增加动作会改变人物声口。' }))
    const call = (retained: unknown) => chapterBridgeCommitTool.execute(ctx, chapterBridgeCommitTool.parameters.parse(normalizeToolInput(chapterBridgeCommitTool,
      { compilationId: f.compilation.id, retainedFindings: retained })))
    return { ...f, findings, retainedFindings, call }
  }
  it('finishes a natural local revision only after both current reports; prepares/checks/commits without wholebody authority', () => fixture('写第一章', async ctx => {
    const f = await newDraftReview(ctx, '写第一章', '首段保持。\n同一扇门已经锁上。随后他却说这扇门从未锁过。\n末段保持。')
    const prompt = '只修改第一章第二段，必须通过连续性和质量检查'
    ctx.chapterId = f.chapterId
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { chapterId: f.chapterId, startRequest: { prompt }, writingBindings: null } })
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ ...ctx, prompt, localEditProtocol: 1, reviewProtocol: 1 }), prompt))
    spec.id = f.spec.id // Keep this synthetic compilation bound to the same root.
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    expect(spec.scope.localEditBoundary?.kind).toBe('bounded')
    const prepared = await prepareStoryCompilation({ ...ctx, chapterId: f.chapterId, mode: 'balanced', intentSummary: prompt })
    const compilationId = prepared.compilation.id
    await prisma.chapterBridge.update({ where: { compilationId }, data: { targetRevision: f.chapter.revision } })
    await prisma.sceneTask.create({ data: { userId: ctx.userId, novelId: ctx.novelId, compilationId, chapterId: f.chapterId,
      ordinal: 1, purpose: '确认门锁', entryState: {}, goal: '打开门', obstacle: '门锁', choice: '找钥匙', cost: '等待', turn: '找到钥匙', exitState: {}, styleBudget: {} } })
    const initial = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId }, include: { bridge: true, sceneTasks: true } })
    await prisma.storyCompilation.update({ where: { id: compilationId }, data: { stage: 'check', validation: runtimeJson({ ...f.validation,
      coverage: compilerContinuityCoverage({ chapter: f.chapter, bridge: initial.bridge!, sceneTasks: initial.sceneTasks, source: null }) }).value } })
    await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, compilationId,
      chapterId: f.chapterId, chapterRevision: f.chapter.revision, status: 'passed', deterministicMetrics: f.quality.deterministicMetrics as Prisma.InputJsonValue } })
    await chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, oldText: '这扇门从未锁过', newText: '门刚才锁上了' })
    const input = { ...ctx, compilationId, chapterSummary: '合成修改完成', exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] },
      lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '停步' }
    expect(await readChapterReviewReadiness(prisma, ctx, compilationId)).toMatchObject({ ready: false, continuity: 'stale', quality: 'stale', selectionOnly: true })
    await commitWithAdvisoryReviewFacts(input)
    const current = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId }, include: { chapter: true, bridge: true, sceneTasks: true } })
    await persistCurrentContinuityReport({ ...ctx, compilationId, expectedChapterRevision: current.chapter!.revision })
    await commitWithAdvisoryReviewFacts(input)
    await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, compilationId,
      chapterId: f.chapterId, chapterRevision: current.chapter!.revision, status: 'passed', deterministicMetrics: {
        independentCheck: 'complete', contentHash: createHash('sha256').update(current.chapter!.content).digest('hex') } } })
    expect(await readChapterReviewReadiness(prisma, ctx, compilationId)).toMatchObject({ ready: true, decisionPending: false })
    await expect(commitChapterBridge(input)).resolves.toBeTruthy()
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilationId } })).toMatchObject({ status: 'completed', stage: 'commit' })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ revision: f.chapter.revision + 1,
      content: f.chapter.content.replace('这扇门从未锁过', '门刚才锁上了') })
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, runId: ctx.runId } })).toBe(0)
  }))
  it('binds both report readers to the same current semantic decision feedback without audit-ID churn or stale evidence', () => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx)
    const bundle = await buildHumanityQualityContext(ctx.userId, ctx.novelId, f.chapterId, ctx.runId)
    const metrics = { ...f.quality.deterministicMetrics as Prisma.JsonObject, qualityContextHash: qualityReviewContextHash(bundle) }
    await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { deterministicMetrics: metrics } })
    expect((await readChapterReviewReadiness(prisma, ctx, f.compilation.id))?.decisionFeedback).toBeDefined()
    const qualityRead = await qualityReportGetTool.execute(ctx, { reportId: f.quality.id })
    const bridgeRead = await chapterBridgeGetTool.execute(ctx, { compilationId: f.compilation.id })
    expect(qualityRead.reviewDecisionFeedback).toMatchObject({ key: expect.stringMatching(/^[a-f0-9]{64}$/), taskId: f.spec.id,
      userId: ctx.userId, novelId: ctx.novelId, chapterId: f.chapterId, compilationId: f.compilation.id, revision: f.chapter.revision })
    expect(bridgeRead.reviewDecisionFeedback).toEqual(qualityRead.reviewDecisionFeedback)
    expect(() => runtimeJson(qualityRead)).not.toThrow()
    expect(() => runtimeJson(bridgeRead)).not.toThrow()
    expect(qualityRead.output).toContain('审美建议')
    expect(qualityRead.output).toContain('增加动作')
    expect(qualityRead.output).toContain(f.findings[0].evidenceExcerpt)
    const newer = await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId,
      compilationId: f.compilation.id, chapterId: f.chapterId, chapterRevision: f.chapter.revision, status: 'passed', deterministicMetrics: metrics,
      createdAt: new Date(Date.now() + 1000) } })
    for (const finding of f.findings) {
      const { id: _id, reportId: _report, createdAt: _created, updatedAt: _updated, ...data } = finding
      await prisma.qualityFinding.create({ data: { ...data, reportId: newer.id } })
    }
    expect((await qualityReportGetTool.execute(ctx, { reportId: newer.id })).reviewDecisionFeedback?.key).toBe(qualityRead.reviewDecisionFeedback!.key)
    expect((await qualityReportGetTool.execute(ctx, { reportId: f.quality.id })).reviewDecisionFeedback).toBeUndefined()
    const changed = await prisma.qualityFinding.findFirstOrThrow({ where: { reportId: newer.id } })
    await prisma.qualityFinding.update({ where: { id: changed.id }, data: { suggestion: '另一条真实建议' } })
    expect((await qualityReportGetTool.execute(ctx, { reportId: newer.id })).reviewDecisionFeedback?.key).not.toBe(qualityRead.reviewDecisionFeedback!.key)
    const actualReadiness = reviewGuard.readChapterReviewReadiness
    const race = vi.spyOn(reviewGuard, 'readChapterReviewReadiness').mockImplementationOnce(async (...args) => {
      await prisma.qualityFinding.update({ where: { id: changed.id }, data: { suggestion: '读取期间刚发生的意见变化' } })
      return actualReadiness(...args)
    })
    try { expect((await qualityReportGetTool.execute(ctx, { reportId: newer.id })).reviewDecisionFeedback).toBeUndefined() }
    finally { race.mockRestore() }
    await prisma.novel.update({ where: { id: ctx.novelId }, data: { categoryName: '变更上下文' } })
    expect((await qualityReportGetTool.execute(ctx, { reportId: newer.id })).reviewDecisionFeedback).toBeUndefined()
    expect((await chapterBridgeGetTool.execute(ctx, { compilationId: f.compilation.id })).reviewDecisionFeedback).toBeUndefined()
    const staleQuality = await qualityReportGetTool.execute(ctx, { reportId: newer.id })
    const staleBridge = await chapterBridgeGetTool.execute(ctx, { compilationId: f.compilation.id })
    expect(staleQuality).not.toHaveProperty('reviewDecisionFeedback')
    expect(staleBridge).not.toHaveProperty('reviewDecisionFeedback')
    expect(() => runtimeJson(staleQuality)).not.toThrow()
    expect(() => runtimeJson(staleBridge)).not.toThrow()
    await prisma.chapterQualityReport.update({ where: { id: newer.id }, data: { status: 'failed' } })
    const incompleteReadiness = await readChapterReviewReadiness(prisma, ctx, f.compilation.id)
    expect(incompleteReadiness).not.toHaveProperty('decisionFeedback')
    expect(incompleteReadiness).not.toHaveProperty('decisionFeedbackSnapshotHash')
    expect(() => runtimeJson(incompleteReadiness)).not.toThrow()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    expect(await prisma.aiUsageLog.count({ where: { novelId: ctx.novelId } })).toBe(0)
  }))
  it('accepts exact JSON-string decisions through the real tool schema and commits without manuscript or report mutation', () => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx, 10)
    const readiness = await readChapterReviewReadiness(prisma, ctx, f.compilation.id)
    expect(readiness?.requiredDecisions).toHaveLength(8)
    const get = await chapterBridgeGetTool.execute(ctx, { compilationId: f.compilation.id })
    expect(get.output).toContain(f.quality.id)
    expect(get.output).toContain(f.findings[0].id)
    const report = await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id }, include: { findings: { orderBy: { id: 'asc' } } } })
    const input = f.retainedFindings.filter(item => readiness!.requiredDecisions!.some(required => required.findingId === item.findingId))
    expect((await f.call(JSON.stringify(input))).outcome).not.toBe('failed')
    expect((await f.call(input)).outcome).not.toBe('failed')
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    expect(await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id }, include: { findings: { orderBy: { id: 'asc' } } } })).toEqual(report)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toMatchObject({ status: 'completed', validation: { checkRounds: 1, autoRepairRounds: 0 } })
    expect(await prisma.aiUsageLog.count({ where: { novelId: ctx.novelId } })).toBe(0)
  }))
  it.each(['legacy', 'durable'] as const)('%s atomically saves decisions and real delivery across the old transaction deadline', mode => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx, 1, '写第一章', 1, mode === 'durable')
    const args = { compilationId: f.compilation.id, retainedFindings: f.retainedFindings }
    const before = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const memoryBefore = await prisma.projectMemoryEntry.count({ where: { novelId: ctx.novelId } })
    if (f.lease) {
      await initializeExecutionState(f.lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: toOpenAITools([chapterBridgeGetTool, chapterBridgeCommitTool], f.spec.scope),
        toolAuthority: [chapterBridgeGetTool, chapterBridgeCommitTool].map(tool => ({ name: tool.name, permission: 'allow' as const, alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [], messages: [
          { role: 'user', content: '写第一章' }, { role: 'assistant', content: '', toolCalls: [
            { id: 'read', name: chapterBridgeGetTool.name, arguments: JSON.stringify({ compilationId: f.compilation.id }) },
            { id: 'decide', name: chapterBridgeCommitTool.name, arguments: JSON.stringify(args) },
            { id: 'commit', name: chapterBridgeCommitTool.name, arguments: JSON.stringify({ compilationId: f.compilation.id }) },
            { id: 'repeat', name: chapterBridgeCommitTool.name, arguments: JSON.stringify({ compilationId: f.compilation.id }) },
          ] }] } })
    }
    const read = f.lease
      ? await executeDurableToolStep(f.lease, ctx.signal).then(step => {
        if (step.kind !== 'tool') throw new Error('Expected the real chapter bridge read')
        return step.result
      })
      : await chapterBridgeGetTool.execute(ctx, { compilationId: f.compilation.id })
    expect(read.output).toContain('场景任务（计划）：')
    expect(read.output).toContain(`"choice":${JSON.stringify(f.compilation.sceneTasks[0].choice)}`)
    expect(read.output).toContain('实际发生的事以已保存正文为准')
    const call = async (input: typeof args | { compilationId: string }) => {
      if (!f.lease) return chapterBridgeCommitTool.execute(ctx, input)
      const step = await executeDurableToolStep(f.lease, ctx.signal)
      if (step.kind !== 'tool') throw new Error('Expected the real tool effect')
      return step.result
    }
    let restore: () => void
    if (f.lease) {
      const original = runtimeOperations.commitOperationEffect
      const slow = vi.spyOn(runtimeOperations, 'commitOperationEffect').mockImplementationOnce((token, id, hash, work) => original(token, id, hash, async tx => {
        await tx.$queryRaw`SELECT 1 AS done FROM pg_sleep(10.1)`
        return work(tx)
      }))
      restore = () => slow.mockRestore()
    } else {
      const previous = prisma.$transaction, original = previous.bind(prisma)
      let delayedOnce = false
      const delayed = async (work: unknown, options?: { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel }) => {
        if (typeof work !== 'function') throw new Error('Expected the real commit callback')
        const wait = !delayedOnce
        delayedOnce = true
        return original(async tx => { if (wait) await tx.$queryRaw`SELECT 1 AS done FROM pg_sleep(5.1)`; return work(tx) }, options)
      }
      // The Prisma goal proxy exposes a computed method; spy restoration cannot
      // restore its descriptor. Restore the captured public method explicitly.
      prisma.$transaction = delayed as typeof prisma.$transaction
      restore = () => { prisma.$transaction = previous; expect(prisma.$transaction).toBe(previous) }
    }
    let decided: ToolResult
    try { decided = await call(args) } finally { restore() }
    expect(decided.outcome).not.toBe('failed')
    expect(decided.requiredResult).toBeUndefined()
    expect(decided.semanticTransition).toBeDefined()
    expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })).committedAt).toBeInstanceOf(Date)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toMatchObject({ status: 'completed', validation: { retainedReviewDecision: { findings: f.retainedFindings } } })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(before)
    expect(await prisma.projectMemoryEntry.count({ where: { novelId: ctx.novelId } })).toBeGreaterThan(memoryBefore)
    expect((await call({ compilationId: f.compilation.id })).outcome).not.toBe('failed')
    const bridge = await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })
    expect(bridge).toMatchObject({ targetRevision: before.revision, committedAt: expect.any(Date) })
    const memories = await prisma.projectMemoryEntry.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })
    expect((await call({ compilationId: f.compilation.id })).outcome).not.toBe('failed')
    expect(await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })).toEqual(bridge)
    expect(await prisma.projectMemoryEntry.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })).toEqual(memories)
    expect(await prisma.aiUsageLog.count({ where: { novelId: ctx.novelId } })).toBe(0)
  }), 30_000)
  it.each(['legacy', 'durable'] as const)('commits all 42 current references in one call via %s and replays the actual receipt', mode => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx, 42, '写第一章', 1, mode === 'durable')
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const bridge = await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })
    const scenes = await prisma.sceneTask.findMany({ where: { compilationId: f.compilation.id }, orderBy: { id: 'asc' } })
    const report = await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id }, include: { findings: { orderBy: { id: 'asc' } } } })
    expect((await readChapterReviewReadiness(prisma, ctx, f.compilation.id))?.requiredDecisions).toHaveLength(42)
    const memoryBefore = await prisma.projectMemoryEntry.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })
    let frame: Awaited<ReturnType<typeof loadExecutionState>>['frame'] | null = null
    if (f.lease) frame = (await initializeExecutionState(f.lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator',
      creativeFreedom: 'balanced', qualityMode: 'premium', model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: toOpenAITools([chapterBridgeGetTool, chapterBridgeCommitTool], f.spec.scope), toolAuthority: [chapterBridgeGetTool, chapterBridgeCommitTool].map(tool => ({ name: tool.name, permission: 'allow' as const, alwaysConfirm: false, dangerous: false })),
      protectedChapterIds: [], pinnedSkillVersions: [] }, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '写第一章' }], successfulToolSignatures: [] } })).frame
    let faultInjected = false
    const call = async (args: Record<string, unknown>, read = false) => {
      if (!f.lease || !frame) return chapterBridgeCommitTool.execute(ctx, chapterBridgeCommitTool.parameters.parse(args))
      const tool = read ? chapterBridgeGetTool : chapterBridgeCommitTool, callId = randomUUID()
      frame = await saveExecutionState(f.lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
        snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: '', toolCalls: [{ id: callId, name: tool.name, arguments: JSON.stringify(args) }] }] } })
      if (Array.isArray(args.retainedFindings) && args.retainedFindings.length === 40 && !faultInjected) {
        faultInjected = true
        const fault = vi.spyOn(executionReducer, 'reduceExecutionReceipt').mockRejectedValueOnce(new Error('decision receipt saved before cursor reduction'))
        try { await expect(executeDurableToolStep(f.lease, ctx.signal)).rejects.toThrow('decision receipt saved before cursor reduction') }
        finally { fault.mockRestore() }
        const pending = (await loadExecutionState(ctx.userId, ctx.runId)).frame
        expect(pending.state.phase).toBe('awaiting_operation')
        const operation = await prisma.agentOperation.findUniqueOrThrow({ where: { id: pending.state.pendingOperationId! }, include: { effectReceipt: true } })
        const saved = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
        expect(operation.status).toBe('succeeded')
        const receipt = operation.effectReceipt!
        const output = (receipt.result as unknown as { toolResult: import('../../api/lib/agent/tools/types.js').ToolResult }).toolResult
        expect(output.requiredResult).toBeUndefined()
        expect(await executeDurableToolStep(f.lease, ctx.signal)).toMatchObject({ kind: 'recovered' })
        frame = (await loadExecutionState(ctx.userId, ctx.runId)).frame
        expect(frame.state.phase).toBe('idle')
        expect(frame.state.messages.filter(message => message.role === 'tool' && message.toolCallId === callId)).toHaveLength(1)
        expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(saved)
        expect((await prisma.agentEffectReceipt.findUniqueOrThrow({ where: { operationId: operation.id } })).resultHash).toBe(receipt.resultHash)
        expect(await prisma.agentExecutionOutbox.count({ where: { operationId: operation.id, type: 'effect.committed' } })).toBe(1)
        return output
      }
      const step = await executeDurableToolStep(f.lease, ctx.signal)
      expect(step.kind).toBe('tool')
      frame = (await loadExecutionState(ctx.userId, ctx.runId)).frame
      if (step.kind !== 'tool') throw new Error('Expected saved tool receipt')
      return step.result
    }
    if (f.lease) await call({ compilationId: f.compilation.id }, true)
    const first = f.retainedFindings.slice(0, 40)
    const result = await call({ compilationId: f.compilation.id, retainedFindings: first })
    expect(result.outcome, result.output).not.toBe('failed')
    expect(result).not.toHaveProperty('requiredResult')
    expect(result.semanticTransition).toBeDefined()
    const firstProgress = f.lease && frame ? (await collectDurableToolEvidence(prisma, f.lease.taskRootId, frame.revision)).progressSequence : null
    const partial = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    expect(partial.status).toBe('completed')
    const committedScenes = await prisma.sceneTask.findMany({ where: { compilationId: f.compilation.id }, orderBy: { id: 'asc' } })
    expect(committedScenes).toEqual(scenes.map(scene => ({ ...scene, status: 'completed', updatedAt: expect.any(Date) })))
    expect(partial.validation).toHaveProperty('retainedReviewDecision')
    expect((await readChapterReviewReadiness(prisma, ctx, f.compilation.id))?.decisionPending).toBe(true)
    const repeat = await call({ compilationId: f.compilation.id, retainedFindings: first })
    expect(repeat.semanticTransition).toMatchObject({ beforeHash: repeat.semanticTransition?.afterHash })
    expect(repeat.requiredResult).toBeUndefined()
    if (f.lease && frame) expect((await collectDurableToolEvidence(prisma, f.lease.taskRootId, frame.revision)).progressSequence).toBe(firstProgress)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(partial)
    const missing = await call({ compilationId: f.compilation.id })
    expect(missing.outcome, missing.output).not.toBe('failed')
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(partial)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(chapter)
    expect(await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })).toMatchObject({ id: bridge.id, targetRevision: chapter.revision, committedAt: expect.any(Date) })
    expect(await prisma.sceneTask.findMany({ where: { compilationId: f.compilation.id }, orderBy: { id: 'asc' } })).toEqual(committedScenes)
    expect(await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id }, include: { findings: { orderBy: { id: 'asc' } } } })).toEqual(report)
    expect(await prisma.projectMemoryEntry.count({ where: { novelId: ctx.novelId } })).toBeGreaterThan(memoryBefore.length)
    const final = await call({ compilationId: f.compilation.id, retainedFindings: f.retainedFindings })
    expect(final.outcome).not.toBe('failed')
    expect(final.display).toMatchObject({ kind: 'storyCompiler', compilationId: f.compilation.id, phase: 'commit' })
    expect(await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })).toMatchObject({ committedAt: expect.any(Date) })
    expect((await readChapterReviewReadiness(prisma, ctx, f.compilation.id))?.retainedDecisions).toHaveLength(42)
    expect(await prisma.sceneTask.findMany({ where: { compilationId: f.compilation.id }, orderBy: { id: 'asc' } })).toEqual(committedScenes)
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).status).toBe('completed')
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, originRunId: ctx.runId } } })).toBe(0)
    expect(await prisma.aiUsageLog.count({ where: { novelId: ctx.novelId } })).toBe(0)
  }), 30_000)
  it('strict no-change retention saves decisions without a body revision or a fabricated commit', () => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx, 10, '写第一章', 1)
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    await chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, oldText: '甲句。', newText: '甲句。', retainedFindings: f.retainedFindings })
    const after = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    expect(after).toMatchObject({ status: before.status, completedAt: before.completedAt,
      validation: { retainedReviewDecision: { findings: f.retainedFindings } } })
    expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })).committedAt).toBeNull()
    expect(await readChapterReviewReadiness(prisma, ctx, f.compilation.id)).toMatchObject({ decisionPending: false, terminalCommitted: false })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
  }))
  it.each(['legacy', 'durable'] as const)('old tasks cannot use the new decision-only capability via %s and preserve ordinary frozen commit', mode => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx, 10, '写第一章', undefined, mode === 'durable')
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    if (f.lease) {
      const tools = [chapterBridgeGetTool, chapterBridgeCommitTool]
      const definitions = toOpenAITools(tools, f.spec.scope)
      expect(definitions[1].function.parameters.properties).not.toHaveProperty('decisionOnly')
      await initializeExecutionState(f.lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: definitions, toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [], messages: [
          { role: 'user', content: '写第一章' }, { role: 'assistant', content: '', toolCalls: [
            { id: 'old-read', name: chapterBridgeGetTool.name, arguments: JSON.stringify({ compilationId: f.compilation.id }) },
            { id: 'old-closed', name: chapterBridgeCommitTool.name, arguments: JSON.stringify({ compilationId: f.compilation.id, decisionOnly: true, retainedFindings: f.retainedFindings.slice(0, 1) }) },
            { id: 'old-normal', name: chapterBridgeCommitTool.name, arguments: JSON.stringify({ compilationId: f.compilation.id, retainedFindings: f.retainedFindings.slice(0, 8) }) },
          ] },
        ] } })
      expect(await executeDurableToolStep(f.lease, ctx.signal)).toMatchObject({ kind: 'tool' })
      expect(await executeDurableToolStep(f.lease, ctx.signal)).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'TOOL_CONTRACT_RETIRED' } })
      expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(before)
      const final = await executeDurableToolStep(f.lease, ctx.signal)
      expect(final).toMatchObject({ kind: 'tool', result: { display: { phase: 'commit', compilationId: f.compilation.id } } })
      expect((await loadExecutionState(ctx.userId, ctx.runId)).configuration.tools).toEqual(definitions)
      return
    }
    expect((await chapterBridgeCommitTool.execute(ctx, { compilationId: f.compilation.id, retainedFindings: f.retainedFindings.slice(0, 1) })).outcome).not.toBe('failed')
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toMatchObject({ id: before.id, status: 'completed' })
  }))
  it('does not erase a rejected factual error or continuity warning from fresh strict terminal retention accounting', () => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx, 1, '写第一章', 1)
    await prisma.qualityFinding.update({ where: { id: f.findings[0].id }, data: { severity: 'error', authorFeedback: 'rejected', feedbackReason: '维持作者原意' } })
    const compilation = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    await persistCurrentContinuityReport({ ...ctx, compilationId: compilation.id, focus: 'synthetic-continuity-warning', opinions: snapshot => [
      { signal: 'object', severity: 'warning', explanation: '门口脚印未解释', suggestion: '可补线索',
        evidence: [{ sourceId: snapshot.sources[0].table.entries[0].id.slice(0, 13) }] },
    ] })
    const current = await readChapterReviewReadiness(prisma, ctx, f.compilation.id)
    expect(current?.qualityErrorCount).toBe(1)
    const continuityRef = current!.requiredDecisions!.find(item => item.source === 'continuity')!
    expect(continuityRef).toBeDefined()
    const terminal = await f.call([...f.retainedFindings, { ...continuityRef, reason: '保留脚印悬念，下章揭示。' }])
    expect(terminal.outcome).not.toBe('failed')
    expect(terminal.output).toContain('2 条报告意见')
    expect(terminal.output).toContain('保留不代表已修复')
    expect(await prisma.qualityFinding.findUniqueOrThrow({ where: { id: f.findings[0].id } })).toMatchObject({ severity: 'error', disposition: 'pending', authorFeedback: 'rejected' })
  }))
  it.each(['wrong-ref', 'incomplete', 'stale-body', 'rollback'] as const)('decision-only %s fails without saving a partial decision or terminal effects', scenario => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx, 10, '写第一章', 1)
    if (scenario === 'incomplete') await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { status: 'failed' } })
    if (scenario === 'stale-body') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: f.chapter.content + '新正文。', revision: { increment: 1 } } })
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const bridge = await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })
    const incoming = scenario === 'wrong-ref' ? [{ ...f.retainedFindings[0], findingId: randomUUID() }]
      : scenario === 'rollback' ? f.retainedFindings : f.retainedFindings.slice(0, 1)
    const args = { compilationId: f.compilation.id, decisionOnly: true as const, retainedFindings: incoming }
    if (scenario === 'rollback') await expect(prisma.$transaction(async tx => {
      const result = await chapterBridgeCommitTool.execute({ ...ctx, transaction: tx }, args)
      expect(result.outcome).not.toBe('failed')
      throw new Error('synthetic lost transaction')
    })).rejects.toThrow('synthetic lost transaction')
    else expect((await chapterBridgeCommitTool.execute(ctx, args)).outcome).toBe('failed')
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(before)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(chapter)
    expect(await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })).toEqual(bridge)
    expect(await prisma.aiUsageLog.count({ where: { novelId: ctx.novelId } })).toBe(0)
  }))
  it.each(['body', 'report', 'must-pass'] as const)('ordinary commit saves current prose and preserves honest report state after %s changes', scenario => fixture('写第一章', async ctx => {
    const prompt = scenario === 'must-pass' ? '写第一章，质量检查必须通过。' : '写第一章'
    const f = await finalizationFixture(ctx, 10, prompt, 1)
    if (scenario === 'must-pass') await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { status: 'needs_repair' } })
    const partial = await chapterBridgeCommitTool.execute(ctx, { compilationId: f.compilation.id, decisionOnly: true, retainedFindings: f.retainedFindings })
    expect(partial.outcome, partial.output).not.toBe('failed')
    expect(partial.requiredResult).toBeUndefined()
    if (scenario === 'body') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: f.chapter.content + '保存的新正文。', revision: { increment: 1 } } })
    if (scenario === 'report') await prisma.qualityFinding.update({ where: { id: f.findings[0].id }, data: { suggestion: '当前新意见，旧决定不能沿用' } })
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    const bridge = await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })
    const memory = await prisma.projectMemoryEntry.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })
    const denied = await chapterBridgeCommitTool.execute(ctx, { compilationId: f.compilation.id })
    expect(denied.outcome, denied.output).not.toBe('failed')
    expect(denied.requiredResult).toBeUndefined()
    if (scenario === 'must-pass') expect((await readChapterReviewReadiness(prisma, ctx, f.compilation.id))?.mustPassPending).toBe(true)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toMatchObject({ id: before.id, status: 'completed' })
    expect(await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: f.compilation.id } })).toMatchObject({ id: bridge.id, committedAt: expect.any(Date), targetRevision: (await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).revision })
    if (scenario !== 'body') expect(await prisma.projectMemoryEntry.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })).toEqual(memory)
    expect(await prisma.aiUsageLog.count({ where: { novelId: ctx.novelId } })).toBe(0)
  }))
  it('holds finding feedback until the retained decision and terminal transaction have committed', () => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx)
    let release!: () => void, locked!: () => void
    const held = new Promise<void>(resolve => { release = resolve }), reached = new Promise<void>(resolve => { locked = resolve })
    const realSave = storyMemory.saveStoryMemory
    const hook = vi.spyOn(storyMemory, 'saveStoryMemory').mockImplementation(async (...args) => { locked(); await held; return realSave(...args) })
    let feedback: Promise<unknown> | undefined
    const commit = f.call(f.retainedFindings)
    try {
      await reached
      let pidReady!: (pid: number) => void
      const pid = new Promise<number>(resolve => { pidReady = resolve })
      feedback = prisma.$transaction(async tx => {
        const [connection] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
        pidReady(connection.pid)
        await tx.qualityFinding.update({ where: { id: f.findings[0].id }, data: { authorFeedback: 'accepted', feedbackReason: '作者新的明确反馈' } })
      })
      const backendPid = await pid
      let waiting = false
      for (let i = 0; i < 50 && !waiting; i++) {
        const state = await prisma.$queryRaw<Array<{ waiting: boolean }>>`SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = ${backendPid}`
        waiting = state[0]?.waiting === true
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 5))
      }
      expect(waiting).toBe(true)
      release()
      expect((await commit).outcome).not.toBe('failed')
      await feedback
      expect(await readChapterReviewReadiness(prisma, ctx, f.compilation.id)).toMatchObject({ decisionPending: true })
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    } finally { release(); await Promise.allSettled([commit, ...(feedback ? [feedback] : [])]); hook.mockRestore() }
  }))
  it('rereads feedback committed ahead of the finding lock and refuses an older retained binding', () => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx)
    await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: f.chapter.content, retainedFindings: f.retainedFindings })
    let release!: () => void, updated!: () => void
    const held = new Promise<void>(resolve => { release = resolve }), reached = new Promise<void>(resolve => { updated = resolve })
    const feedback = prisma.$transaction(async tx => {
      await tx.qualityFinding.update({ where: { id: f.findings[0].id }, data: { authorFeedback: 'accepted' } })
      updated(); await held
    })
    await reached
    const commit = f.call(undefined)
    release()
    await feedback
    expect(await commit).not.toHaveProperty('outcome', 'failed')
    expect(await readChapterReviewReadiness(prisma, ctx, f.compilation.id)).toMatchObject({ decisionPending: true, terminalCommitted: true })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
  }))
  it('rejects real decisions from another owner and chapter without altering either compilation', () => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx)
    await fixture('写第一章', async other => {
      const foreign = await finalizationFixture(other)
      const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
      expect(await f.call(foreign.retainedFindings)).toMatchObject({ outcome: 'failed', failureCode: 'REVIEW_DECISION_REQUIRED' })
      expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(before)
      expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: foreign.compilation.id } })).toMatchObject({ status: 'active' })
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: foreign.chapterId } })).toEqual(foreign.chapter)
    })
  }))
  it('rolls back exact retention and terminal writes together when story memory persistence fails', () => fixture('写第一章', async ctx => {
    const f = await finalizationFixture(ctx)
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true, sceneTasks: true } })
    const failure = vi.spyOn(storyMemory, 'saveStoryMemory').mockRejectedValueOnce(new Error('synthetic-memory-failure'))
    try {
      await expect(f.call(f.retainedFindings)).rejects.toThrow('synthetic-memory-failure')
      expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true, sceneTasks: true } })).toEqual(before)
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    } finally { failure.mockRestore() }
  }))
  it.each(['partial', 'duplicate', 'swapped', 'stale', 'foreign-ref', 'body', 'hard-pass'] as const)('rejects %s decisions atomically without saving retention or terminal state', kind => fixture('写第一章', async ctx => {
    const prompt = kind === 'hard-pass' ? '写第一章，质量检查必须通过才能交付' : '写第一章'
    const f = await finalizationFixture(ctx, 2, prompt)
    let retained = f.retainedFindings
    if (kind === 'partial') retained = retained.slice(0, 1)
    if (kind === 'duplicate') retained = [retained[0], retained[0]]
    if (kind === 'swapped') retained = retained.map(item => ({ ...item, reportId: item.findingId, findingId: '0' }))
    if (kind === 'foreign-ref') retained = retained.map(item => ({ ...item, reportId: randomUUID() }))
    if (kind === 'hard-pass') await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { status: 'needs_repair' } })
    if (kind === 'stale') await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId,
      compilationId: f.compilation.id, chapterId: f.chapterId, chapterRevision: f.chapter.revision, status: 'passed', deterministicMetrics: f.quality.deterministicMetrics as Prisma.InputJsonValue,
      createdAt: new Date(Date.now() + 1000) } })
    if (kind === 'body') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: f.chapter.content + '新正文', revision: { increment: 1 } } })
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true, sceneTasks: true } })
    const result = await f.call(JSON.stringify(retained))
    if (kind === 'partial' || kind === 'hard-pass') {
      expect(result.outcome, result.output).not.toBe('failed')
      expect(await readChapterReviewReadiness(prisma, ctx, f.compilation.id)).toMatchObject({ terminalCommitted: true, ...(kind === 'hard-pass' ? { mustPassPending: true } : { decisionPending: true }) })
      return
    }
    expect(result.outcome).toBe('failed')
    expect(result.failureCode).toBe('REVIEW_DECISION_REQUIRED')
    if (kind === 'stale') {
      expect(result.output).toContain('留置必须引用当前版本真实报告')
      expect(result.output).toContain('旧报告')
      expect(result.output).toContain(`compilationId=${f.compilation.id}`)
    } else if (kind === 'hard-pass') {
      expect(result.output).toContain('不能替代硬通过要求')
      for (const item of f.retainedFindings) expect(result.output).toContain(item.findingId)
    } else if (kind !== 'body') {
      expect(result.output).toContain('当前真实意见')
      for (const item of f.retainedFindings) expect(result.output).toContain(item.findingId)
    }
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true, sceneTasks: true } })).toEqual(before)
  }))
  it('recovers an opaque-ID typo and paragraph-format anchor while refusing stale critic evidence and preserving review counts', () => fixture('写第一章', async ctx => {
    const body = '天未亮。纸条右上一角有缺角。\n\n堡内老卫站着。老段仍被押。'
    const f = await newDraftReview(ctx, '写第一章', body)
    const original = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const missing = await chapterWriteTool.execute(ctx, { chapterId: f.chapterId + '-typo', content: body })
    expect(missing).toMatchObject({ outcome: 'failed', failureCode: 'CHAPTER_NOT_FOUND' })
    expect(missing.output).toContain(f.chapterId)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(original)
    const invalid = await chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, patches: [
      { oldText: '天未亮', newText: '天大亮后' }, { oldText: '完全不存在的旧话', newText: '猜测' }] })
    expect(invalid).toMatchObject({ outcome: 'failed', failureCode: 'CHAPTER_ANCHOR_CONFLICT' })
    expect(invalid.output).toContain('第 2 处')
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(original)
    await chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, patches: [
      { oldText: '天未亮', newText: '天大亮后' },
      { oldText: '纸条右上一角有缺角。堡内老卫站着。', newText: '纸条右上一角有缺角。\n\n堡内老卫坐下。' }] })
    const revised = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    expect(revised).toMatchObject({ revision: original.revision + 1, content: '天大亮后。纸条右上一角有缺角。\n\n堡内老卫坐下。老段仍被押。' })
    const comp = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true, sceneTasks: true } })
    const badOpinions = [{ signal: 'object' as const, severity: 'error' as const, explanation: '当前"纸条右下角有缺角"',
      suggestion: '改右上', evidence: [{ sourceId: 'not-a-current-source' }] }]
    const bad = await persistCurrentContinuityReport({ ...ctx, compilationId: comp.id, focus: 'synthetic-bad-source',
      expectedChapterRevision: revised.revision, opinions: badOpinions })
    const badReport = bad.validation as Prisma.JsonObject
    expect(badReport).toMatchObject({ independentCheck: 'unavailable', checkRounds: 1,
      continuityReport: { complete: false, opinions: badOpinions, unlocatedIndexes: [0] } })
    // A previously accepted cache cannot mask a stale prose quotation with one
    // valid structured quotation, or announce complete after local revalidation.
    await prisma.storyCompilation.update({ where: { id: comp.id }, data: { validation: {
      ...badReport, checkedChapterId: revised.id, checkedRevision: revised.revision, independentCheck: 'complete',
      findings: [{ signal: 'object', severity: 'error', evidence: '当前"纸条右下角有缺角"', suggestion: '改右上',
        sourceEvidence: [{ source: 'current', quote: '纸条右上一角有缺角' }] }],
    } } })
    const { result: cached } = await persistCurrentContinuityReport({ ...ctx, compilationId: comp.id, focus: 'synthetic-bad-source',
      expectedChapterRevision: revised.revision, opinions: badOpinions })
    expect(cached).toMatchObject({ outcome: 'failed', failureCode: 'CONTINUITY_REPORT_INCOMPLETE' })
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: comp.id } })).toMatchObject({ validation: {
      independentCheck: 'unavailable', continuityReport: { unlocatedIndexes: [0], opinions: badOpinions }, checkRounds: 1,
    } })
    expect(await prisma.$transaction(tx => readChapterReviewReadiness(tx, ctx, comp.id))).toMatchObject({ ready: false, continuity: 'incomplete' })
    const input = { ...ctx, compilationId: comp.id, chapterSummary: '合成修订已保存', exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] },
      lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '天大亮后', endingStructure: '老段仍被押' }
    await commitWithAdvisoryReviewFacts(input)
    // Supply a completed synthetic independent check and matching quality report;
    // this fixture proves orchestration, not actual model review reliability.
    await persistCurrentContinuityReport({ ...ctx, compilationId: comp.id, focus: 'synthetic-final-source', expectedChapterRevision: revised.revision })
    await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, compilationId: comp.id,
      chapterId: f.chapterId, chapterRevision: revised.revision, status: 'passed', deterministicMetrics: { independentCheck: 'complete', contentHash: createHash('sha256').update(revised.content).digest('hex') } } })
    await prisma.$transaction(tx => commitChapterBridge(input, tx))
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: comp.id } })).toMatchObject({ status: 'completed', validation: { checkRounds: 1 } })
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, runId: ctx.runId } })).toBe(0)
  }))
  it('edits the reviewed draft using a standalone finding without creating or passing a compiler', () => {
    const prompt = '修改第一章的两处动作，其余正文保留。'
    return fixture(prompt, async ctx => {
      const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
      const chapter = await prisma.chapter.create({ data: { authorId: ctx.userId, novelId: ctx.novelId, volumeId: volume.id,
        title: '潮汐', content: '雨未停。他打开门。又匆匆走进屋。', orderIndex: 1, orderInVolume: 1, revision: 5 } })
      const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ ...ctx, prompt }), prompt))
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
      const contentHash = createHash('sha256').update(chapter.content).digest('hex')
      const report = await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId,
        runId: ctx.runId, chapterId: chapter.id, chapterRevision: chapter.revision, checkedAt: new Date(), status: 'needs_repair',
        deterministicMetrics: { independentCheck: 'complete', contentHash } } })
      const addFinding = (signal: string, authorFeedback?: 'rejected') => prisma.qualityFinding.create({ data: {
        reportId: report.id, userId: ctx.userId, novelId: ctx.novelId, source: 'critic', signal, severity: 'advisory',
        startOffset: 0, endOffset: 3, evidenceExcerpt: '雨未停', evidenceHash: createHash('sha256').update('雨未停').digest('hex'),
        explanation: '停顿较短', suggestion: '也可以增加一处声音', authorFeedback,
      } })
      const finding = await addFinding('emotion_grounding')
      const rejected = await addFinding('rhythm', 'rejected')
      const retained = { source: 'quality' as const, reportId: report.id, findingId: finding.id, reason: '保留短句的停顿。' }
      const args = { chapterId: chapter.id, patches: [{ oldText: '他打开门', newText: '他推开门' }, { oldText: '又匆匆走进屋', newText: '又快步走进屋' }] }
      for (const findingId of ['0', rejected.id]) {
        await expectToolDenied(chapterEditRangeTool.execute(ctx, { ...args, retainedFindings: [{ ...retained, findingId }] }),
          { code: 'REVIEW_DECISION_REQUIRED' })
      }
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toEqual(chapter)
      expect(await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: report.id } })).toEqual(report)
      const result = await chapterEditRangeTool.execute(ctx, { ...args, retainedFindings: [retained] })
      expect(result.output).toContain('2 处')
      const revised = await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })
      expect(revised).toMatchObject({ revision: 6, content: '雨未停。他推开门。又快步走进屋。' })
      expect(await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: report.id } })).toMatchObject({
        chapterRevision: 5, status: 'needs_repair', compilationId: null,
        deterministicMetrics: { independentCheck: 'complete', contentHash,
          manuscriptRetention: { version: 1, revision: 5, contentHash, findings: [retained] } },
      })
      await expectToolDenied(chapterEditRangeTool.execute(ctx, { chapterId: chapter.id, oldText: '他推开门', newText: '他关上门',
        retainedFindings: [retained] }), { code: 'REVIEW_DECISION_REQUIRED' })
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toEqual(revised)
      expect(await prisma.qualityFinding.findUniqueOrThrow({ where: { id: rejected.id } })).toEqual(rejected)
      expect(await prisma.qualityFinding.findUniqueOrThrow({ where: { id: finding.id } })).toEqual(finding)
      expect(await prisma.storyCompilation.count({ where: { chapterId: chapter.id } })).toBe(0)
      expect(await prisma.aiUsageLog.count({ where: { agentRunId: ctx.runId } })).toBe(0)
    })
  })
  it.each(['legacy', 'durable'] as const)('%s permits range → range → write without paid checks per fragment and requires truthful final review', mode => fixture('写第一章', async ctx => {
    const f = await newDraftReview(ctx, '写第一章', '同一扇门已经锁上。随后他却说这扇门从未锁过。钥匙已经交出。随后他却说钥匙一直在手中。', mode === 'durable')
    const budget = f.lease ? await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: f.lease.taskRootId } }) : null
    const context = async (index: number): Promise<ToolContext> => ({ ...ctx, callId: `synthetic-edit-${index}`,
      toolAuthority: new Map(['chapter_write', 'chapter_edit_range'].map(name => [name, { permission: 'allow', alwaysConfirm: false, dangerous: false }])),
      ...(f.lease ? { durableContent: { lease: f.lease, operationKey: `manuscript-edit:${index}`, chapterId: f.chapterId,
        expectedRevision: (await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).revision } } : {}),
    })
    const finding = await prisma.qualityFinding.create({ data: { reportId: f.quality.id, userId: ctx.userId, novelId: ctx.novelId,
      source: 'critic', signal: 'emotion_grounding', severity: 'advisory', startOffset: 0, endOffset: 3, evidenceExcerpt: '同一扇',
      evidenceHash: createHash('sha256').update('同一扇').digest('hex'), explanation: '合成可留置建议', suggestion: '保留当前动作', confidence: 0.9 } })
    await expectToolDenied(chapterWriteTool.execute(await context(10), { chapterId: f.chapterId, content: f.chapter.content + '不能写入。',
      retainedFindings: [{ source: 'quality', reportId: f.quality.id, findingId: '0', reason: '编号必须真实。' }] }), { code: 'REVIEW_DECISION_REQUIRED' })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    await chapterWriteTool.execute(await context(11), { chapterId: f.chapterId, content: f.chapter.content,
      retainedFindings: [{ source: 'quality', reportId: f.quality.id, findingId: finding.id, reason: '当前动作已清楚，保留作者声口。' }] })
    expect(readNewDraftRevision((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).validation)).toBeNull()
    await chapterEditRangeTool.execute(await context(1), { chapterId: f.chapterId, oldText: '这扇门从未锁过', newText: '这扇门已经锁上' })
    await expectToolDenied(chapterWriteTool.execute(await context(12), { chapterId: f.chapterId, content: f.chapter.content,
      retainedFindings: [{ source: 'quality', reportId: f.quality.id, findingId: finding.id, reason: '旧报告不能绑定新版。' }] }), { code: 'REVIEW_DECISION_REQUIRED' })
    const saved = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    const receipt = readNewDraftRevision(saved.validation)
    expect(receipt).toBeNull()
    await chapterEditRangeTool.execute(await context(2), { chapterId: f.chapterId, oldText: '钥匙一直在手中', newText: '钥匙已经交出' })
    const content = '同一扇门已经锁上。他用备用钥匙打开门，把交出的钥匙留给同伴。'
    await chapterWriteTool.execute(await context(3), { chapterId: f.chapterId, content })
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    expect(chapter).toMatchObject({ content, revision: f.chapter.revision + 3 })
    expect(readNewDraftRevision((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).validation)).toEqual(receipt)
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).validation).toMatchObject({ checkRounds: 1, autoRepairRounds: 0 })
    expect(await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id } })).toEqual(f.quality)
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' } }, runId: ctx.runId } })).toBe(0)
    if (f.lease) expect(await prisma.agentTaskBudget.findUniqueOrThrow({ where: { taskRootId: f.lease.taskRootId } })).toEqual(budget)
    const readiness = await prisma.$transaction(tx => readChapterReviewReadiness(tx, ctx, f.compilation.id))
    expect(readiness).toMatchObject({ ready: false, continuity: 'stale', quality: 'stale' })
    await commitWithAdvisoryReviewFacts({ ...ctx, compilationId: f.compilation.id, chapterSummary: '合成摘要',
      exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] }, lastUnfinishedAction: '',
      hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '停步' })
    const beforeNoop = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    await chapterWriteTool.execute(await context(4), { chapterId: f.chapterId, content })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(chapter)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(beforeNoop)
  }))
  it('rejects an invalid batch without effects, then applies both exact patches in one CAS and permits a later write', () => fixture('写第一章', async ctx => {
    const f = await newDraftReview(ctx, '写第一章', '同一扇门已经锁上。随后他却说这扇门从未锁过。钥匙已经交出。随后他却说钥匙一直在手中。')
    await persistCurrentContinuityReport({ ...ctx, compilationId: f.compilation.id, focus: 'synthetic-door-and-key', opinions: snapshot => [
      { signal: 'object', severity: 'error', explanation: '同一门已经锁上与从未锁过互斥', suggestion: '保留锁门事实',
        evidence: [{ sourceId: snapshot.sources[0].table.entries[0].id.slice(0, 13) }] },
      { signal: 'object', severity: 'error', explanation: '钥匙交出与一直在手中互斥', suggestion: '核对物件',
        evidence: [{ sourceId: snapshot.sources[0].table.entries.at(-1)!.id.slice(0, 13) }] },
    ] })
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    const novel = await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })
    const jobs = await prisma.memoryExtractionJob.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })
    const receipts = () => prisma.agentEffectReceipt.findMany({ where: { operation: { taskRoot: { novelId: ctx.novelId } } } })
    expect(await chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, patches: [
      { oldText: '这扇门从未锁过', newText: '这扇门已经锁上' }, { oldText: '不存在的当前原文', newText: '第二条' },
    ] })).toMatchObject({ outcome: 'failed', failureCode: 'CHAPTER_ANCHOR_CONFLICT' })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(before)
    expect(await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })).toEqual(novel)
    expect(await prisma.memoryExtractionJob.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })).toEqual(jobs)
    expect(await receipts()).toEqual([])
    const noop = await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: f.chapter.content })
    expect(noop.display).toMatchObject({ revision: f.chapter.revision })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(before)
    const content = f.chapter.content.replace('这扇门从未锁过', '这扇门已经锁上').replace('钥匙一直在手中', '钥匙已经交出')
    expect(await chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, patches: [
      { oldText: '这扇门从未锁过', newText: '这扇门已经锁上' }, { oldText: '钥匙一直在手中', newText: '钥匙已经交出' },
    ] })).not.toMatchObject({ outcome: 'failed' })
    const after = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    expect(after).toMatchObject({ content, revision: f.chapter.revision + 1 })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).validation).toMatchObject({ checkRounds: 1, autoRepairRounds: 0 })
    expect(readNewDraftRevision((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).validation)).toBeNull()
    await expect(chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: content + '第二次修改。' })).resolves.toBeTruthy()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: content + '第二次修改。', revision: after.revision + 1 })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).validation).toMatchObject({ checkRounds: 1, autoRepairRounds: 0 })
    expect(await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id } })).toEqual(f.quality)
  }))
  it.each(['写第一章', '写第一章并润色'])('requires an explicit decision for strict writing advice regardless of automatic repair authority: %s', prompt => fixture(prompt, async ctx => {
    const f = await newDraftReview(ctx, prompt, '甲句。乙句。')
    // A frozen write contract may also carry an explicit human repair clause.
    // Preserve that historical intersection instead of changing intent parsing.
    if (prompt.includes('润色')) await prisma.agentRun.update({ where: { id: ctx.runId }, data: {
      taskSpec: runtimeJson(JSON.parse(JSON.stringify({ ...f.spec, intent: 'write' }))).value } })
    expect(await prisma.$transaction(tx => readNewDraftWritingAuthority(tx, ctx, f.chapter))).toBeTruthy()
    const jobs = await prisma.memoryExtractionJob.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })
    await prisma.storyCompilation.update({ where: { id: f.compilation.id }, data: { validation: runtimeJson({ ...f.validation, findings: [], errorCount: 0 }).value } })
    const finding = await prisma.qualityFinding.create({ data: { reportId: f.quality.id, userId: ctx.userId, novelId: ctx.novelId,
      source: 'critic', signal: 'emotion_grounding', severity: 'advisory', startOffset: 0, endOffset: 2, evidenceExcerpt: '甲句',
      evidenceHash: createHash('sha256').update('甲句').digest('hex'), explanation: '合成审美建议', suggestion: '补一个动作', confidence: 0.9 } })
    const input = { ...ctx, compilationId: f.compilation.id, chapterSummary: '合成摘要', exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] },
      lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '停步' }
    await commitWithAdvisoryReviewFacts(input)
    await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: f.chapter.content, retainedFindings: [
      { source: 'quality', reportId: f.quality.id, findingId: finding.id, reason: '此处刻意简短，无法安全增添动作而改变作者声口。' },
    ] })
    const saved = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    expect(saved.validation).toHaveProperty('retainedReviewDecision')
    expect(readNewDraftRevision(saved.validation)).toBeNull()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    expect(await prisma.memoryExtractionJob.findMany({ where: { novelId: ctx.novelId }, orderBy: { id: 'asc' } })).toEqual(jobs)
    expect(await prisma.$transaction(tx => commitChapterBridge(input, tx))).toMatchObject({ chapterRevision: f.chapter.revision, retainedIssueCount: 1 })
    await expect(chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: '甲新句。乙句。' })).resolves.toBeTruthy()
    await expect(chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, patches: [{ oldText: '甲新句', newText: '甲再次修改' }] })).resolves.toBeTruthy()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '甲再次修改。乙句。', revision: f.chapter.revision + 2 })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).validation).toMatchObject(saved.validation)
    await commitWithAdvisoryReviewFacts(input)
    expect((await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id }, include: { findings: { orderBy: { id: 'asc' } } } })).findings[0])
      .toMatchObject({ disposition: 'pending', severity: 'advisory' })
  }))
  it('observes only current persisted assessments and a real bound no-op decision as progress', () => fixture('写第一章，只要章名和正文', async ctx => {
    const f = await newDraftReview(ctx, '写第一章，只要章名和正文', '甲句。乙句。')
    await prisma.storyCompilation.update({ where: { id: f.compilation.id }, data: { validation: runtimeJson({ ...f.validation, findings: [], errorCount: 0 }).value } })
    const finding = await prisma.qualityFinding.create({ data: { reportId: f.quality.id, userId: ctx.userId, novelId: ctx.novelId,
      source: 'critic', signal: 'emotion_grounding', severity: 'advisory', startOffset: 0, endOffset: 2, evidenceExcerpt: '甲句',
      evidenceHash: createHash('sha256').update('甲句').digest('hex'), explanation: '合成建议', suggestion: '补动作', confidence: 0.9 } })
    const bundle = await buildHumanityQualityContext(ctx.userId, ctx.novelId, f.chapterId, ctx.runId)
    await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { deterministicMetrics: {
      ...f.quality.deterministicMetrics as Prisma.JsonObject, qualityContextHash: qualityReviewContextHash(bundle) } } })
    const read = () => prisma.$transaction(tx => readChapterReviewReadiness(tx, ctx, f.compilation.id))
    const seen = new Set<string>(), subject = { ...ctx, taskSpec: f.spec, expectedOriginalTaskId: f.spec.id }
    const first = await read()
    expect(first).toMatchObject({ decisionPending: true, progressEvidence: { phases: ['continuity', 'quality'] } })
    expect(observeChapterReviewProgress(seen, first!.progressEvidence, subject)).toBe(true)
    expect(observeChapterReviewProgress(seen, (await read())!.progressEvidence, subject)).toBe(false)
    await prisma.chapter.update({ where: { id: f.chapterId }, data: { title: '变更标题' } })
    expect((await read())!.progressEvidence!.phases).not.toContain('quality')
    await prisma.chapter.update({ where: { id: f.chapterId }, data: { title: f.chapter.title } })
    const beforeRetention = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: f.chapter.content, retainedFindings: [
      { source: 'quality', reportId: f.quality.id, findingId: finding.id, reason: '刻意保留短句节奏，补动作会改变此处作者声口。' } ] })
    const decided = await read()
    expect(decided).toMatchObject({ decisionPending: false, progressEvidence: { phases: ['continuity', 'quality', 'decision'] } })
    expect(observeChapterReviewProgress(seen, decided!.progressEvidence, subject)).toBe(true)
    expect(observeChapterReviewProgress(new Set(seen), (await read())!.progressEvidence, subject)).toBe(false)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(beforeRetention)
    await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { status: 'repaired' } })
    expect((await read())!.progressEvidence!.phases).toEqual(['continuity'])
    await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { status: 'failed' } })
    expect((await read())!.progressEvidence!.phases).toEqual(['continuity'])
  }))
  it.each(['revise', 'retain'] as const)('recovers an already completed chapter with six unprocessed findings after a consumed automatic attempt: %s', action => fixture('写第一章，只要章名和正文', async ctx => {
    const f = await newDraftReview(ctx, '写第一章，只要章名和正文', '甲句。乙句。丙句。丁句。戊句。己句。')
    await prisma.storyCompilation.update({ where: { id: f.compilation.id }, data: { validation: runtimeJson({ ...f.validation, findings: [], errorCount: 0 }).value } })
    const input = { ...ctx, compilationId: f.compilation.id, chapterSummary: '合成摘要', exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] },
      lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '停步' }
    await commitChapterBridge(input)
    await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { deterministicMetrics: {
      ...f.quality.deterministicMetrics as Prisma.JsonObject, autoRepairAttempted: true } } })
    const findings = await Promise.all(Array.from({ length: 6 }, (_, index) => prisma.qualityFinding.create({ data: {
      reportId: f.quality.id, userId: ctx.userId, novelId: ctx.novelId, source: 'critic', signal: 'emotion_grounding', severity: 'advisory',
      startOffset: index * 3, endOffset: index * 3 + 2, evidenceExcerpt: f.chapter.content.slice(index * 3, index * 3 + 2),
      evidenceHash: createHash('sha256').update(f.chapter.content.slice(index * 3, index * 3 + 2)).digest('hex'),
      explanation: '合成建议', suggestion: '核对动作', confidence: 0.9,
    } })))
    expect(await prisma.$transaction(tx => readChapterReviewReadiness(tx, ctx, f.compilation.id))).toMatchObject({ ready: true, decisionPending: true, qualityCandidateCount: 6 })
    expect(await prisma.$transaction(tx => readCompletedWritingDelivery(tx, ctx))).toMatchObject({ chapters: [{ id: f.chapterId, revision: f.chapter.revision }] })
    await commitWithAdvisoryReviewFacts(input)
    const oldReport = await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id } })
    if (action === 'retain') {
      await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: f.chapter.content, retainedFindings: findings.map((finding, index) =>
        ({ source: 'quality' as const, reportId: f.quality.id, findingId: finding.id, reason: `第${index + 1}处是人物有意停顿，增添动作会改变此处节奏。` })) })
      expect(await prisma.$transaction(tx => readChapterReviewReadiness(tx, ctx, f.compilation.id))).toMatchObject({ decisionPending: false })
      await prisma.qualityFinding.update({ where: { id: findings[0].id }, data: { suggestion: '报告意见已改变' } })
      await commitWithAdvisoryReviewFacts(input)
      await prisma.qualityFinding.update({ where: { id: findings[0].id }, data: { suggestion: findings[0].suggestion } })
      await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: f.chapter.content, retainedFindings: findings.map(finding =>
        ({ source: 'quality' as const, reportId: f.quality.id, findingId: finding.id, reason: '重新核对当前报告，保留人物原本的短句停顿。' })) })
    } else {
      await chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, patches: [{ oldText: '甲句', newText: '甲句后他停步' }] })
      const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      const reopened = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true, sceneTasks: true } })
      expect(reopened).toMatchObject({ status: 'active', stage: 'repair', completedAt: null, bridge: { committedAt: null, targetRevision: chapter.revision },
        validation: { checkRounds: 1, autoRepairRounds: 0 } })
      await commitWithAdvisoryReviewFacts(input)
      await persistCurrentContinuityReport({ ...ctx, compilationId: f.compilation.id, expectedChapterRevision: chapter.revision })
      await commitWithAdvisoryReviewFacts(input)
      await prisma.chapterQualityReport.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: ctx.runId, compilationId: f.compilation.id,
        chapterId: f.chapterId, chapterRevision: chapter.revision, status: 'passed', deterministicMetrics: {
          independentCheck: 'complete', contentHash: createHash('sha256').update(chapter.content).digest('hex') } } })
    }
    await commitChapterBridge(input)
    expect(await prisma.$transaction(tx => readCompletedWritingDelivery(tx, ctx))).not.toBeNull()
    expect(await prisma.chapterQualityReport.findUniqueOrThrow({ where: { id: f.quality.id } })).toEqual(oldReport)
    expect(await prisma.aiUsageLog.count({ where: { agentRunId: ctx.runId } })).toBe(0)
    expect(await prisma.storyCompilation.count({ where: { novelId: ctx.novelId } })).toBe(1)
  }))
  it('rolls back manuscript CAS when the compiler transition fails and rejects stale post-write hooks', () => fixture('写第一章', async ctx => {
    const f = await newDraftReview(ctx)
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true } })
    const hook = vi.spyOn(compiler, 'recordStoryCompilerWrite').mockRejectedValueOnce(new Error('synthetic compiler transition failed'))
    try {
      await expect(chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: '修改后的正文。' })).rejects.toThrow('synthetic compiler transition failed')
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
      expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true } })).toEqual(before)
    } finally { hook.mockRestore() }
    await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: '真实修改后的正文。' })
    const latest = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true } })
    await expect(compiler.recordStoryCompilerWrite({ ...ctx, chapterId: f.chapterId, chapterOrderIndex: 1, chapterRevision: f.chapter.revision }))
      .rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id }, include: { bridge: true } })).toEqual(latest)
  }))
  it('does not let a retention decision waive an original mandatory continuity pass', () => fixture('写第一章，必须通过连续性检查才能交付', async ctx => {
    const f = await newDraftReview(ctx, '写第一章，必须通过连续性检查才能交付')
    await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: f.chapter.content, retainedFindings: [
      { source: 'continuity', reportId: continuityDecisionBinding(f.compilation.id, f.chapter.revision, f.validation), findingId: '0', reason: '保留问题供作者核对。' },
    ] })
    expect(await prisma.$transaction(tx => readChapterReviewReadiness(tx, ctx, f.compilation.id))).toMatchObject({ ready: true, decisionPending: true, continuityErrorCount: 1 })
    await commitWithAdvisoryReviewFacts({ ...ctx, compilationId: f.compilation.id, chapterSummary: '摘要', exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] },
      lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '停步' })
  }))
  it.each(['质量', '连续性'] as const)('preserves explicit %s pass without expanding it to other reviews', kind => fixture(`写第一章，${kind}检查必须通过才能交付`, async ctx => {
    const f = await newDraftReview(ctx, `写第一章，${kind}检查必须通过才能交付`, '甲句。乙句。')
    await prisma.storyCompilation.update({ where: { id: f.compilation.id }, data: { validation: { ...f.validation, findings: [], errorCount: 0, warningCount: 0 } } })
    await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { status: 'needs_repair' } })
    const finding = await prisma.qualityFinding.create({ data: { reportId: f.quality.id, userId: ctx.userId, novelId: ctx.novelId,
      source: 'critic', signal: 'emotion_grounding', severity: 'warning', startOffset: 0, endOffset: 3, evidenceExcerpt: '同一扇',
      evidenceHash: createHash('sha256').update('同一扇').digest('hex'), explanation: '人物声口建议', suggestion: '核对重复用语', confidence: 0.9 } })
    await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: f.chapter.content, retainedFindings: [
      { source: 'quality', reportId: f.quality.id, findingId: finding.id, reason: '核对原文后保留人物刻意重复的声口。' },
    ] })
    expect(await prisma.$transaction(tx => readChapterReviewReadiness(tx, ctx, f.compilation.id))).toMatchObject({ ready: true, decisionPending: kind === '质量', continuityErrorCount: 0, qualityErrorCount: 0 })
    const input = { ...ctx, compilationId: f.compilation.id, chapterSummary: '摘要', exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] },
      lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '停步' }
    if (kind === '质量') await commitWithAdvisoryReviewFacts(input)
    else await expect(commitChapterBridge(input)).resolves.toBeTruthy()
  }))
  it('allows original manuscript edits with failed reports without certifying final review', () => fixture('写第一章', async ctx => {
    const f = await newDraftReview(ctx)
    await prisma.chapterQualityReport.update({ where: { id: f.quality.id }, data: { status: 'failed' } })
    await expect(chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: '同一扇门已经锁上。他随后用钥匙打开门。' })).resolves.toBeTruthy()
    const readiness = await prisma.$transaction(tx => readChapterReviewReadiness(tx, ctx, f.compilation.id))
    expect(readiness).toMatchObject({ ready: false, continuity: 'stale', quality: 'stale' })
    expect(readiness?.requiredTools).toEqual(expect.arrayContaining([{ name: 'continuity_validate', args: { compilationId: f.compilation.id } }, { name: 'quality_analyze', args: { compilationId: f.compilation.id } }]))
    await commitWithAdvisoryReviewFacts({ ...ctx, compilationId: f.compilation.id, chapterSummary: '摘要', exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] },
      lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '停步' })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).validation).toMatchObject({ checkRounds: 1, autoRepairRounds: 0 })
  }))
  it('preserves original write authority through a known failed report and reprepare without a paid repair slot', () => fixture('写第一章', async ctx => {
    const f = await newDraftReview(ctx)
    expect((await chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: '同一扇门已经锁上。他用钥匙打开门。' })).outcome).not.toBe('failed')
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const saved = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    expect(readNewDraftRevision(saved.validation)).toBeNull()
    expect(saved.validation).toMatchObject({ checkRounds: 1, autoRepairRounds: 0 })
    const originalArtifacts = await prisma.agentArtifact.findMany({ where: { runId: ctx.runId, artifactType: 'continuityReview' }, orderBy: { id: 'asc' } })
    // A source-address failure is real failed execution, but cannot revoke the
    // original author's manuscript tools or supply a new write permission.
    await prisma.chapterBridge.update({ where: { compilationId: f.compilation.id }, data: { targetRevision: chapter.revision } })
    const failed = await persistCurrentContinuityReport({ ...ctx, compilationId: f.compilation.id, expectedChapterRevision: chapter.revision,
      opinions: [{ signal: 'object', severity: 'error', explanation: '合成剩余事实冲突', suggestion: '交作者决定', evidence: [{ sourceId: 'missing-source' }] }] })
    expect(failed.result).toMatchObject({ outcome: 'failed', failureCode: 'CONTINUITY_REPORT_INCOMPLETE' })
    const { chapterAppendTool, chapterEditRangeTool } = await import('../../api/lib/agent/tools/chapter-tools.js')
    for (const execute of [
      () => chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: '同一扇门锁着。他用钥匙打开门。' }),
      () => chapterAppendTool.execute(ctx, { chapterId: f.chapterId, content: '他看向门外。' }),
      () => chapterEditRangeTool.execute(ctx, { chapterId: f.chapterId, oldText: '他用钥匙打开门', newText: '他随后走出门' }),
    ]) await expect(execute()).resolves.toMatchObject({ display: { kind: 'chapterDiff' } })
    const edited = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    expect(edited).toMatchObject({ revision: chapter.revision + 3, content: '同一扇门锁着。他随后走出门。\n\n他看向门外。' })
    const reprepared = await prepareStoryCompilation({ ...ctx, chapterId: f.chapterId, mode: 'balanced', intentSummary: '写第一章' })
    expect(readNewDraftRevision(reprepared.compilation.validation)).toBeNull()
    expect(await readChapterReviewReadiness(prisma, ctx, reprepared.compilation.id)).toMatchObject({ ready: false })
    await expect(chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: '重新准备后仍按原授权继续修改。' })).resolves.toBeTruthy()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ revision: edited.revision + 1, content: '重新准备后仍按原授权继续修改。' })
    expect(await prisma.agentArtifact.findMany({ where: { id: { in: originalArtifacts.map(row => row.id) } }, orderBy: { id: 'asc' } })).toEqual(originalArtifacts)
    expect(await prisma.aiUsageLog.count({ where: { agentRunId: ctx.runId } })).toBe(0)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).taskSpec).toEqual(runtimeJson(JSON.parse(JSON.stringify(f.spec))).value)
  }))
  it.each(['parent', 'child'] as const)('a %s correction shares the original automatic decision receipt but does not remove opposite lineage writing authority', writer => fixture('写第一章', async ctx => {
    const f = await newDraftReview(ctx)
    const session = await prisma.agentSession.create({ data: { userId: ctx.userId, novelId: ctx.novelId, title: 'synthetic-draft-child', spawnedFromRunId: ctx.runId, spawnedFromSessionId: ctx.sessionId } })
    const child = await prisma.agentRun.create({ data: { userId: ctx.userId, novelId: ctx.novelId, sessionId: session.id, status: 'running', engine: 'loop', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', startRequest: { prompt: 'generated brief is not authority' } } })
    const childCtx = { ...ctx, runId: child.id, sessionId: session.id, chapterId: f.chapterId }
    // Review evidence and the first writer are deliberately opposite.
    if (writer === 'parent') await prisma.storyCompilation.update({ where: { id: f.compilation.id }, data: { runId: child.id } })
    const originalReview = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    const subject = writer === 'parent' ? ctx : childCtx
    expect((await chapterWriteTool.execute(subject, { chapterId: f.chapterId, content: '同一扇门已经锁上。他随后用钥匙开门。' })).outcome).not.toBe('failed')
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const opposite = writer === 'parent' ? childCtx : ctx
    await chapterReadTool.execute(opposite, { chapterId: f.chapterId })
    await expect(chapterWriteTool.execute(opposite, { chapterId: f.chapterId, content: '另一执行在原权限内继续修改。' })).resolves.toBeTruthy()
    const prepared = await prepareStoryCompilation({ ...ctx, chapterId: f.chapterId, mode: 'balanced', intentSummary: '写第一章' })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: originalReview.id } })).validation).toEqual(originalReview.validation)
    expect(prepared.compilation.validation ?? {}).not.toHaveProperty('checkRounds')
    expect(readNewDraftRevision(prepared.compilation.validation)).toBeNull()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '另一执行在原权限内继续修改。', revision: chapter.revision + 1 })
  }))
  it('transaction rollback and a legacy CAS count of zero preserve the unconsumed original new-draft allowance', () => fixture('写第一章', async ctx => {
    const f = await newDraftReview(ctx)
    const before = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    await expect(prisma.$transaction(async tx => {
      await chapterWriteTool.execute({ ...ctx, transaction: tx }, { chapterId: f.chapterId, content: '同一扇门锁着。他用钥匙开门。' })
      throw new Error('synthetic-rollback-after-successful-CAS')
    })).rejects.toThrow('synthetic-rollback-after-successful-CAS')
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(f.chapter)
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(before)
    await prisma.$transaction(async tx => {
      const cas = vi.spyOn(tx.chapter, 'updateMany').mockResolvedValueOnce({ count: 0 })
      try {
        const result = await chapterWriteTool.execute({ ...ctx, transaction: tx }, { chapterId: f.chapterId, content: '不应写入的冲突稿。' })
        expect(result.output).toContain('冲突')
      } finally { cas.mockRestore() }
    })
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })).toEqual(before)
    await expect(chapterWriteTool.execute(ctx, { chapterId: f.chapterId, content: '同一扇门锁着。他用钥匙开门。' })).resolves.toBeTruthy()
    const current = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: f.compilation.id } })
    expect(readNewDraftRevision(current.validation)).toBeNull()
    expect(await readChapterReviewReadiness(prisma, ctx, f.compilation.id)).toMatchObject({ ready: false, continuity: 'stale', quality: 'stale' })
  }))
  it('repreparing preserves check budgets while explicitly authorized manuscript edits can continue', () => fixture('写第一章并检查修复正文', async ctx => {
    const prompt = '写第一章并检查修复正文'
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const created = await chapterCreateTool.execute(ctx, { title: '合成整体修订章', content: '合成待修正原稿。' })
    const chapterId = created.observedState!.id
    const before = await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })
    const { prepareStoryCompilation } = await import('../../api/lib/agent/story-compiler.js')
    const initial = await prepareStoryCompilation({ ...ctx, chapterId, mode: 'balanced', intentSummary: prompt })
    const old = await prisma.storyCompilation.update({ where: { id: initial.compilation.id }, data: { stage: 'check', validation: { checkRounds: 1, checkedRevision: before.revision, independentCheck: 'complete', errorCount: 1 } } })
    expect(await chapterWriteTool.execute(ctx, { chapterId, content: '合成已保存的完整修订。' })).not.toMatchObject({ outcome: 'failed' })
    const prepared = await prepareStoryCompilation({ ...ctx, chapterId, mode: 'balanced', intentSummary: prompt })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('abandoned')
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: old.id } })).validation).toEqual(old.validation)
    expect(prepared.compilation.validation ?? {}).not.toHaveProperty('checkRounds')
    const current = await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })
    await expect(chapterWriteTool.execute(ctx, { chapterId, content: '原授权修订可以继续。' })).resolves.toBeTruthy()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toMatchObject({ content: '原授权修订可以继续。', revision: current.revision + 1 })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: prepared.compilation.id } })).validation).toEqual(prepared.compilation.validation)
  }))
  it.each([
    { writer: 'parent', rounds: 1 }, { writer: 'child', rounds: 1 },
    { writer: 'parent', rounds: 3 }, { writer: 'child', rounds: 3 },
  ] as const)('inherits original continuity state from the opposite lineage when $writer writes after $rounds checks', ({ writer, rounds }) => fixture('写第一章', async ctx => {
    const prompt = '写第一章'
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const created = await chapterCreateTool.execute(ctx, { title: '合成父子范围章', content: '合成完整正文，不应碎改。' })
    const chapterId = created.observedState!.id
    const session = await prisma.agentSession.create({ data: { userId: ctx.userId, novelId: ctx.novelId, title: 'review-child', spawnedFromRunId: ctx.runId, spawnedFromSessionId: ctx.sessionId } })
    const child = await prisma.agentRun.create({ data: { userId: ctx.userId, novelId: ctx.novelId, sessionId: session.id, engine: 'loop', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'running', startRequest: { prompt: '模型生成的修订要求不能授予权限' } } })
    const subject = writer === 'parent' ? ctx : { ...ctx, runId: child.id, sessionId: session.id, chapterId }
    await expect(prisma.$transaction(tx => assertWritingTarget(tx, subject, { chapterId }))).resolves.toBeTruthy()
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })
    const compilation = await prisma.storyCompilation.create({ data: { userId: ctx.userId, novelId: ctx.novelId, runId: writer === 'parent' ? child.id : ctx.runId, chapterId,
      targetOrderIndex: 1, sourcePromptHash: 'b'.repeat(64), preparedContext: {}, stage: 'check', validation: { checkRounds: rounds, checkedRevision: chapter.revision, errorCount: 0, warningCount: 1, independentCheck: 'complete' } } })
    await expect(chapterWriteTool.execute(subject, { chapterId, content: '原任务范围内的另一次写入。' })).resolves.toBeTruthy()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toMatchObject({ content: '原任务范围内的另一次写入。', revision: chapter.revision + 1 })
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilation.id } })).toEqual(compilation)
    expect(await prisma.chapterQualityReport.count({ where: { novelId: ctx.novelId } })).toBe(0)
  }))
  it.each(['warning', 'stale-error', 'failed-check', 'exhausted'] as const)('allows original ordinary writes with %s reviews while preserving truthful review state and counters', scenario => fixture('写第一章', async ctx => {
    const prompt = '写第一章'
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const result = await chapterCreateTool.execute(ctx, { title: '合成连贯章', content: '合成原文保持连贯。' })
    const id = result.observedState!.id
    const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id } })
    const prepared = await prepareStoryCompilation({ ...ctx, chapterId: id, mode: 'balanced', intentSummary: prompt })
    const compilation = await prisma.storyCompilation.update({ where: { id: prepared.compilation.id }, data: { stage: 'check', validation: {
        checkRounds: scenario === 'exhausted' ? 3 : 1,
        ...(scenario === 'failed-check' ? { independentCheck: 'unavailable' } : { independentCheck: 'complete', checkedRevision: scenario === 'stale-error' ? chapter.revision - 1 : chapter.revision,
          errorCount: scenario === 'warning' ? 0 : 1, warningCount: scenario === 'warning' ? 6 : 0 }),
      } } })
    const { chapterWriteTool, chapterAppendTool, chapterEditRangeTool } = await import('../../api/lib/agent/tools/chapter-tools.js')
    for (const execute of [
      () => chapterWriteTool.execute(ctx, { chapterId: id, content: '不应整体重写。' }),
      () => chapterAppendTool.execute(ctx, { chapterId: id, content: '不应追加修订。' }),
      () => chapterEditRangeTool.execute(ctx, { chapterId: id, oldText: '不应整体重写', newText: '不应碎片替换' }),
    ]) await expect(execute()).resolves.toBeTruthy()
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id } })).toMatchObject({ content: '不应碎片替换。\n\n不应追加修订。', revision: chapter.revision + 3 })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilation.id } })).validation).toMatchObject(compilation.validation as Record<string, unknown>)
  }))
  it.each(['narrowed-title', 'narrowed-position', 'legacy-generic', 'cross-target-schema', 'tampered-schema', 'contradictory-args', 'wrong-global', 'wrong-volume'] as const)(
    'validates %s against the exact original durable target without widening scope', scenario => fixture('写第一章', async ctx => {
      const prompt = '写第一章'
      const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
      expect(spec.scope.writing?.targets).toEqual([{ orderIndex: 1, chapterId: null }])
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { status: 'queued', taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
      const sourceMessageId = randomUUID()
      await prisma.agentMessage.create({ data: { id: sourceMessageId, sessionId: ctx.sessionId, runId: ctx.runId, role: 'user', parts: [{ type: 'text', text: prompt }] } })
      const root = await initializeDurableTask({ userId: ctx.userId, runId: ctx.runId, sourceMessageId })
      const lease = await acquireRunLease({ userId: ctx.userId, runId: ctx.runId, ownerId: 'synthetic-schema-worker', claimId: randomUUID() })
      const scope = scenario === 'cross-target-schema' ? { ...spec.scope, writing: { ...spec.scope.writing!, targets: [{ orderIndex: 2, chapterId: null }] } } : spec.scope
      const definitions = toOpenAITools([chapterCreateTool], scenario === 'legacy-generic' ? undefined : scope)
      if (scenario === 'tampered-schema' || scenario === 'cross-target-schema') {
        const properties = definitions[0].function.parameters.properties as Record<string, unknown>
        properties.position = { type: 'integer', minimum: 1, enum: scenario === 'cross-target-schema' ? [2] : [1, 2] }
      }
      const args = { title: '合成待创建章',
        ...(['narrowed-position', 'tampered-schema'].includes(scenario) ? { position: 1 } : {}),
        ...(scenario === 'cross-target-schema' ? { position: 2 } : {}),
        ...(scenario === 'contradictory-args' ? { position: 1, volumeOrder: 1, positionInVolume: 1 } : {}),
        ...(scenario === 'wrong-global' ? { position: 2 } : {}),
        ...(scenario === 'wrong-volume' ? { volumeOrder: 1, positionInVolume: 2 } : {}) }
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: definitions, toolAuthority: [{ name: chapterCreateTool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
            { id: 'synthetic-create', name: chapterCreateTool.name, arguments: JSON.stringify(args) },
          ] }], successfulToolSignatures: [] } })
      const before = await loadExecutionState(ctx.userId, ctx.runId)
      const novel = await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })
      const invoke = () => executeDurableToolStep(lease, new AbortController().signal)
      if (scenario === 'tampered-schema') {
        const source = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: root.id, action: 'fixture_model_turn' } })
        await prisma.agentOperation.update({ where: { id: source.id }, data: { inputHash: 'f'.repeat(64) } })
      }
      const rejectedSchema = scenario === 'tampered-schema'
      const rejectedArgs = ['cross-target-schema', 'contradictory-args', 'wrong-global', 'wrong-volume'].includes(scenario)
      if (rejectedSchema) {
        await expectToolDenied(invoke(), { code: 'RUNTIME_RECEIPT_INVALID' })
        expect(await loadExecutionState(ctx.userId, ctx.runId)).toEqual(before)
        expect(await prisma.agentOperation.count({ where: { action: { not: 'fixture_model_turn' }, taskRootId: root.id } })).toBe(0)
      } else {
        const result = await invoke()
        expect(result.kind).toBe('tool')
        if (result.kind !== 'tool') throw new Error('Expected chapter observation')
        expect(result.result.outcome).toBe(rejectedArgs ? 'failed' : undefined)
        if (scenario === 'wrong-global' || scenario === 'wrong-volume') {
          expect(result.result.summary).toBe('章节目标或位置与原请求不符')
          expect(result.result.output).toContain('不表示任务已结束')
          expect(result.result.output).toContain('现有授权范围内')
        }
        if (scenario === 'contradictory-args') {
          const operation = await prisma.agentOperation.findFirstOrThrow({ where: { action: { not: 'fixture_model_turn' }, taskRootId: root.id }, include: { effectReceipt: true } })
          expect(operation.inputSnapshot).toMatchObject({ input: { rejection: { code: 'TOOL_SCHEMA_INVALID',
            validation: { schemaHash: runtimeJson(definitions[0].function.parameters).hash } } } })
          expect(operation.effectReceipt?.result).toMatchObject({ code: 'TOOL_SCHEMA_INVALID', effectApplied: false })
          expect((await loadExecutionState(ctx.userId, ctx.runId)).frame.state).toMatchObject({ phase: 'idle', pendingOperationId: null })
        }
      }
      expect((await loadExecutionState(ctx.userId, ctx.runId)).configuration).toEqual(before.configuration)
      const unchangedRoot = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: root.id } })
      expect(unchangedRoot.inputHash).toBe(root.inputHash)
      expect(unchangedRoot.specSnapshot).toEqual(root.specSnapshot)
      if (rejectedSchema || rejectedArgs) {
        expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(0)
        expect(await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })).toEqual(novel)
        expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).writingBindings).toBeNull()
        expect(getCreatedChapter(ctx.runId, args.title)).toBeNull()
      } else {
        expect(await prisma.chapter.findMany({ where: { novelId: ctx.novelId } })).toEqual([expect.objectContaining({ title: args.title, orderIndex: 1 })])
      }
    }))
  it.each(['写下一章', '参考当前章节，写下一章', '不要在当前章之后写下一章。请写下一章', '在当前这章之后写下一章', '在正在编辑的章节后写下一章'])(
    'freezes only positive original authority for an early editor anchor: %s', prompt => fixture(prompt, async ctx => {
      const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
      const chapters = await Promise.all([1, 2, 3].map(order => prisma.chapter.create({ data: { novelId: ctx.novelId, authorId: ctx.userId,
        volumeId: volume.id, orderIndex: order, orderInVolume: order, title: `合成第${order}章`, content: `合成正文${order}` } })))
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { chapterId: chapters[0].id } })
      const initial = buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, chapterId: chapters[0].id, prompt })
      const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, initial, '模型摘要：在当前章之后写下一章'))
      const editorAfter = prompt.startsWith('在')
      expect(spec.scope.writing?.targets).toEqual([{ orderIndex: editorAfter ? 2 : 4, chapterId: editorAfter ? chapters[1].id : null }])
      // Already-frozen contracts keep their identities when editor/directory changes.
      await prisma.agentRun.update({ where: { id: ctx.runId }, data: { chapterId: chapters[2].id } })
      expect(await prisma.$transaction(tx => freezeWritingScope(tx, ctx, spec, '写下一章'))).toEqual(spec)
      if (!editorAfter) {
        await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
        await prepareStoryCompilation({ ...ctx, targetOrderIndex: 4, mode: 'balanced', intentSummary: prompt, volumeDecision: { kind: 'continue', reason: '当前主困局仍待推进，本章继续原卷' } })
        await chapterCreateTool.execute(ctx, { title: '合成第四章' })
        const after = await prisma.chapter.findMany({ where: { id: { in: chapters.map(chapter => chapter.id) } }, orderBy: { orderIndex: 'asc' } })
        expect(after.map(({ id, title, content, revision, orderIndex, orderInVolume }) => ({ id, title, content, revision, orderIndex, orderInVolume })))
          .toEqual(chapters.map(({ id, title, content, revision, orderIndex, orderInVolume }) => ({ id, title, content, revision, orderIndex, orderInVolume })))
        expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(4)
      }
    }))
  it('requires input when the original request explicitly anchors after an unavailable editor chapter', () => fixture('在当前章之后写下一章', async ctx => {
    const prompt = '在当前章之后写下一章'
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
    expect(spec.scope.writing).toMatchObject({ kind: 'needs_input', targets: [] })
  }))

  it.each(['写下一章', '写第一卷第三十九章'])('rejects a volume clamp from global39 to global17 before any persisted or cache effect: %s', prompt => fixture(prompt, async ctx => {
    const first = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const second = await prisma.volume.create({ data: { novelId: ctx.novelId, title: '合成第二卷', orderIndex: 2 } })
    await prisma.chapter.createMany({ data: Array.from({ length: 38 }, (_, index) => ({ novelId: ctx.novelId, authorId: ctx.userId,
      volumeId: index < 16 ? first.id : second.id, orderIndex: index + 1, orderInVolume: index < 16 ? index + 1 : index - 15,
      title: `合成第${index + 1}章`, content: `合成正文${index + 1}` })) })
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
    expect(spec.scope.writing?.targets[0].orderIndex).toBe(39)
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    await prepareStoryCompilation({ ...ctx, targetOrderIndex: 39, mode: 'balanced', intentSummary: prompt, volumeDecision: { kind: 'continue', reason: '当前困局仍未收束，继续第二卷' } })
    const chapters = await prisma.chapter.findMany({ where: { novelId: ctx.novelId }, orderBy: { orderIndex: 'asc' } })
    const novel = await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })
    await expectToolDenied(chapterCreateTool.execute(ctx, { title: '不得错绑', content: '不得保存',
      ...(prompt === '写下一章' ? { volumeOrder: 1, positionInVolume: 39 } : {}) }), { code: 'AUTHOR_CHAPTER_SCOPE' })
    if (prompt === '写下一章') {
      const place = volumeData.placeCreatedChapter
      const wrongHydration = vi.spyOn(volumeData, 'placeCreatedChapter').mockImplementationOnce((tx, novelId, created) => place(tx, novelId, created, first.id, 16))
      try {
        await expectToolDenied(chapterCreateTool.execute(ctx, { title: '错位事务应回滚', volumeOrder: 2, positionInVolume: 23 }), { code: 'AUTHOR_CHAPTER_SCOPE' })
      } finally { wrongHydration.mockRestore() }
      expect(getCreatedChapter(ctx.runId, '错位事务应回滚')).toBeNull()
    }
    expect(await prisma.chapter.findMany({ where: { novelId: ctx.novelId }, orderBy: { orderIndex: 'asc' } })).toEqual(chapters)
    expect(await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })).toEqual(novel)
    expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).toEqual(run)
    expect(getCreatedChapter(ctx.runId, '不得错绑')).toBeNull()
    if (prompt === '写下一章') {
      const valid = await chapterCreateTool.execute(ctx, { title: '合法第三十九章', volumeOrder: 2, positionInVolume: 23 })
      const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: valid.observedState!.id } })
      expect(chapter).toMatchObject({ orderIndex: 39, volumeId: second.id, orderInVolume: 23 })
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).writingBindings).toMatchObject({ targets: [{ orderIndex: 39, chapterId: chapter.id }] })
    }
  }))

  it('rejects explicit wrong volumes/positions without chapter, binding, stats or created-cache changes, then truthfully reuses the bound historical chapter', () => fixture('写第二卷第一章', async ctx => {
    const firstVolume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const secondVolume = await prisma.volume.create({ data: { novelId: ctx.novelId, title: '合成第二卷', orderIndex: 2 } })
    const chapters = await Promise.all([firstVolume, secondVolume].map((volume, index) => prisma.chapter.create({ data: { novelId: ctx.novelId,
      authorId: ctx.userId, volumeId: volume.id, orderIndex: index + 1, orderInVolume: 1, title: `合成${index + 1}`, content: `原合成正文${index + 1}` } })))
    const prompt = '写第二卷第一章'
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const beforeNovel = await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })
    const beforeRun = await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })
    for (const args of [{ position: 1 }, { volumeOrder: 1, positionInVolume: 1 }, { volumeId: firstVolume.id, positionInVolume: 1 },
      { volumeOrder: 2, positionInVolume: 2 }, { volumeOrder: 3, positionInVolume: 1 }]) {
      await expectToolDenied(chapterCreateTool.execute(ctx, { title: '未授权合成标题', content: '不得写入', ...args }), { code: args.volumeOrder === 3 ? 'VOLUME_NOT_FOUND' : 'AUTHOR_CHAPTER_SCOPE' })
    }
    const reused = await chapterCreateTool.execute(ctx, { title: '不应改名', content: '不应覆盖', volumeOrder: 2, positionInVolume: 1 })
    expect(reused.summary).toContain('复用')
    expect(reused.output).toContain('本次未创建、改名或写入章节')
    expect(reused.display).toMatchObject({ kind: 'chapterRef', chapterId: chapters[1].id })
    expect(reused.snapshot).toBeUndefined()
    expect(reused.semanticTransition).toBeUndefined()
    expect(getCreatedChapter(ctx.runId, chapters[1].title)).toBeNull()
    expect(await prisma.chapter.findMany({ where: { novelId: ctx.novelId }, orderBy: { orderIndex: 'asc' } })).toEqual(chapters)
    expect(await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })).toEqual(beforeNovel)
    expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).toEqual(beforeRun)
  }))

  it('does not reauthorize explicit placement after the same bound chapter was moved by its author', () => fixture('写第二卷第一章', async ctx => {
    const first = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const second = await prisma.volume.create({ data: { novelId: ctx.novelId, title: '合成第二卷', orderIndex: 2 } })
    const chapter = await prisma.chapter.create({ data: { novelId: ctx.novelId, authorId: ctx.userId, volumeId: second.id,
      orderIndex: 1, orderInVolume: 1, title: '原绑定章', content: '合成原正文' } })
    const prompt = '写第二卷第一章'
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const moved = await prisma.chapter.update({ where: { id: chapter.id }, data: { volumeId: first.id, revision: { increment: 1 } } })
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })
    const novel = await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })
    await expectToolDenied(chapterCreateTool.execute(ctx, { title: '不得重授权', content: '不得覆盖', volumeOrder: 1, positionInVolume: 1 }), { code: 'AUTHOR_CHAPTER_SCOPE' })
    const omitted = await chapterCreateTool.execute(ctx, { title: '只复用身份' })
    expect(omitted.display).toMatchObject({ kind: 'chapterRef', chapterId: chapter.id })
    expect(omitted.summary).toContain('复用')
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toEqual(moved)
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(1)
    expect(await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).toEqual(run)
    expect(await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })).toEqual(novel)
    expect(getCreatedChapter(ctx.runId, '不得重授权')).toBeNull()
    expect(getCreatedChapter(ctx.runId, '只复用身份')).toBeNull()
  }))
  it('freezes one chapter before admission and concurrent creates share the same binding across a continuation', () => fixture('写第一章，只要标题和正文', async ctx => {
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt: '写第一章，只要标题和正文' }), '写第一章，只要标题和正文'))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const secondRun = await prisma.agentRun.create({ data: { sessionId: ctx.sessionId, userId: ctx.userId, novelId: ctx.novelId, engine: 'loop', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'running',
      startRequest: { prompt: '继续' }, taskSpec: runtimeJson(JSON.parse(JSON.stringify({ ...spec, runId: 'continuation' }))).value } })
    const results = await Promise.all([chapterCreateTool.execute(ctx, { title: '第一章 门前', position: 1 }),
      chapterCreateTool.execute({ ...ctx, runId: secondRun.id, callId: 'scope-other' }, { title: '第一章 不同模型标题', position: 1 })])
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(1)
    const chapter = await prisma.chapter.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    expect(results.every(result => result.observedState?.id === chapter.id)).toBe(true)
    const binding = (await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).writingBindings
    expect(binding).toMatchObject({ taskId: spec.id, targets: [{ orderIndex: 1, chapterId: chapter.id }] })
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: secondRun.id } })).writingBindings).toBeNull()
    await expectToolDenied(chapterCreateTool.execute({ ...ctx, callId: 'scope-second' }, { title: '第二章 越权', position: 2 }), { code: 'AUTHOR_CHAPTER_SCOPE' })
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(1)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).taskSpec).toEqual(runtimeJson(JSON.parse(JSON.stringify(spec))).value)
  }))
  it('legacy and durable creates serialize the same admitted first slot without a second chapter', () => fixture('写第一章，只要标题和正文', async ctx => {
    const prompt = '写第一章，只要标题和正文'
    await prisma.volume.create({ data: { novelId: ctx.novelId, title: '合成第二卷', orderIndex: 2 } })
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt }), prompt))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const sourceMessageId = randomUUID()
    await prisma.agentMessage.create({ data: { id: sourceMessageId, sessionId: ctx.sessionId, runId: ctx.runId, role: 'user', parts: [{ type: 'text', text: prompt }] } })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { status: 'queued' } })
    await initializeDurableTask({ userId: ctx.userId, runId: ctx.runId, sourceMessageId })
    const lease = await acquireRunLease({ userId: ctx.userId, runId: ctx.runId, ownerId: 'scope-durable', claimId: randomUUID() })
    const args = { title: '第一章 门前', volumeOrder: 1, positionInVolume: 1 }
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [{ type: 'function', function: { name: chapterCreateTool.name, description: chapterCreateTool.description, parameters: z.toJSONSchema(chapterCreateTool.parameters, { io: 'input' }) } }],
      toolAuthority: [{ name: chapterCreateTool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
          { id: 'scope-durable-create', name: chapterCreateTool.name, arguments: JSON.stringify(args) },
          ...[{ position: 2 }, { volumeOrder: 2, positionInVolume: 1 }, { volumeOrder: 1, positionInVolume: 2 },
            { volumeOrder: 1, positionInVolume: 1 }, {}].map((placement, index) => ({ id: `scope-retry-${index}`, name: chapterCreateTool.name,
              arguments: JSON.stringify({ title: args.title, ...placement }) })),
        ] }], successfulToolSignatures: [] } })
    const continuation = await prisma.agentRun.create({ data: { userId: ctx.userId, novelId: ctx.novelId, sessionId: ctx.sessionId, engine: 'loop', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'running',
      taskSpec: runtimeJson(JSON.parse(JSON.stringify({ ...spec, runId: 'scope-continuation' }))).value, startRequest: { prompt: '继续原任务' } } })
    const started = performance.now()
    const elapsed: number[] = []
    const results = await Promise.allSettled([executeDurableToolStep(lease, new AbortController().signal), chapterCreateTool.execute({ ...ctx, runId: continuation.id }, args)]
      .map((work, index) => work.finally(() => { elapsed[index] = performance.now() - started })))
    for (const [index, result] of results.entries()) if (result.status === 'rejected') {
      const current = await prisma.agentRunLease.findUniqueOrThrow({ where: { runId: lease.runId } })
      console.error('[scope concurrent create rejected]', { branch: index === 0 ? 'durable' : 'legacy', reason: result.reason,
        elapsedMs: elapsed[index], lease: { ...lease, current } })
    }
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'fulfilled'])
    const chapter = await prisma.chapter.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(1)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).writingBindings).toMatchObject({ targets: [{ chapterId: chapter.id, orderIndex: 1 }] })
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: continuation.id } })).writingBindings).toBeNull()
    expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: lease.taskRootId, action: chapterCreateTool.name } } })).toBe(1)
    const originalReceipt = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: lease.taskRootId, action: chapterCreateTool.name } } })
    const root = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId } })
    const unchangedChapter = await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })
    const unchangedNovel = await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })
    for (let index = 0; index < 5; index++) {
      const retry = await executeDurableToolStep(lease, new AbortController().signal)
      expect(retry.kind).toBe('tool')
      if (retry.kind !== 'tool') throw new Error('Expected replay tool result')
      if (index < 3) {
        expect(retry.result.outcome).toBe('failed')
        expect(retry.result.output).toMatch(/位置|目标/)
      } else {
        expect(retry.result.outcome).toBeUndefined()
        expect(retry.result.summary).toContain('复用')
        expect(retry.result.output).toContain('本次未创建、改名或写入章节')
        expect(retry.result.display).toMatchObject({ kind: 'chapterRef', chapterId: chapter.id })
        expect(retry.result.snapshot).toBeUndefined()
        expect(retry.result.semanticTransition).toBeUndefined()
      }
    }
    expect(await prisma.agentEffectReceipt.findUniqueOrThrow({ where: { operationId: originalReceipt.operationId } })).toEqual(originalReceipt)
    expect(await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: root.id } })).toEqual(root)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toEqual(unchangedChapter)
    expect(await prisma.novel.findUniqueOrThrow({ where: { id: ctx.novelId } })).toEqual(unchangedNovel)
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(1)
  }))
  it('a child waiting behind parent cancellation cannot modify the claimed chapter', () => fixture('写第一章，只要标题和正文', async ctx => {
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt: '写第一章，只要标题和正文' }), '写第一章，只要标题和正文'))
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const created = await chapterCreateTool.execute(ctx, { title: '第一章 门前', position: 1 })
    const chapterId = created.observedState!.id
    const before = await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })
    const session = await prisma.agentSession.create({ data: { userId: ctx.userId, novelId: ctx.novelId, title: 'scope-child', spawnedFromRunId: ctx.runId, spawnedFromSessionId: ctx.sessionId } })
    const child = await prisma.agentRun.create({ data: { userId: ctx.userId, novelId: ctx.novelId, sessionId: session.id, engine: 'loop', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'running', startRequest: { prompt: '模型生成的续章要求' } } })
    let release!: () => void, locked!: () => void
    const gate = new Promise<void>(resolve => { release = resolve }), acquired = new Promise<void>(resolve => { locked = resolve })
    const cancellation = prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM novels WHERE id = ${ctx.novelId} FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM agent_runs WHERE id = ${ctx.runId} FOR UPDATE`
      await tx.agentRun.update({ where: { id: ctx.runId }, data: { status: 'paused' } })
      locked()
      await gate
    })
    await acquired
    const write = chapterWriteTool.execute({ ...ctx, runId: child.id, sessionId: session.id, chapterId, callId: 'scope-child-write' }, { chapterId, content: '不应写入' })
    release()
    await cancellation
    await expect(write).rejects.toMatchObject({ code: 'RUNTIME_PARENT_LEASE_LOST' })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toMatchObject({ content: before.content, revision: before.revision })
    expect(await prisma.agentArtifact.count({ where: { runId: child.id } })).toBe(0)
  }))
  it('does not infer an old next-chapter admission slot from the current directory', () => fixture('写下一章', async ctx => {
    const spec = buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt: '写下一章' })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    const before = await prisma.chapter.count({ where: { novelId: ctx.novelId } })
    expect((await prisma.$transaction(tx => readWritingScope(tx, ctx))).writing?.kind).toBe('needs_input')
    await assertOriginalAuthorContext(ctx, '写下一章')
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(before)
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: ctx.runId } })).writingBindings).toBeNull()
  }))
  it('an old first request with two historical creates only recovers the proven first target', () => fixture('写第一章', async ctx => {
    const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const first = await prisma.chapter.create({ data: { novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex: 1, orderInVolume: 1, title: '第一章', content: '原授权正文' } })
    const extra = await prisma.chapter.create({ data: { novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex: 2, orderInVolume: 2, title: '第二章', content: '旧轨迹越权正文' } })
    const spec = buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt: '写第一章' })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    await prisma.storyCompilation.create({ data: { runId: ctx.runId, userId: ctx.userId, novelId: ctx.novelId, chapterId: first.id, targetOrderIndex: 1, mode: 'balanced', sourcePromptHash: 'original-first', preparedContext: {} } })
    await prisma.agentMessage.create({ data: { runId: ctx.runId, sessionId: ctx.sessionId, role: 'assistant', parts: [first, extra].map(chapter => ({ type: 'tool-call', toolName: 'chapter_create', status: 'success', display: { kind: 'chapterRef', chapterId: chapter.id } })) } })
    await expect(prisma.$transaction(tx => assertWritingTarget(tx, ctx, { chapterId: first.id }))).resolves.toBeTruthy()
    await expect(prisma.$transaction(tx => assertWritingTarget(tx, ctx, { chapterId: extra.id }))).rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: extra.id } })).content).toBe('旧轨迹越权正文')
  }))
  it('reuses a proven old next target and rejects cross-owner or cancelled effects', () => fixture('写下一章', async ctx => {
    const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const anchor = await prisma.chapter.create({ data: { novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex: 1, orderInVolume: 1, title: '第一章', content: '原始锚定正文' } })
    const next = await prisma.chapter.create({ data: { novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex: 2, orderInVolume: 2, title: '第二章', content: '已合法创建正文' } })
    const spec = buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, chapterId: anchor.id, prompt: '写下一章' })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { chapterId: anchor.id, taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    await prisma.storyCompilation.create({ data: { runId: ctx.runId, userId: ctx.userId, novelId: ctx.novelId, chapterId: next.id, targetOrderIndex: 2, mode: 'balanced', sourcePromptHash: 'original-next', preparedContext: {},
      bridge: { create: { userId: ctx.userId, novelId: ctx.novelId, fromChapterId: anchor.id, sourceRevision: anchor.revision, toChapterId: next.id, targetOrderIndex: 2, knowledgeState: [], bodyState: [], objectState: [], relationshipState: [], emotionAftermath: [], recentOpenings: [], recentEndings: [], openLoops: [] } } } })
    await prisma.agentMessage.create({ data: { runId: ctx.runId, sessionId: ctx.sessionId, role: 'assistant', parts: [{ type: 'tool-call', toolName: 'chapter_create', status: 'success', display: { kind: 'chapterRef', chapterId: next.id } }] } })
    const recovered = await prisma.$transaction(tx => readWritingScope(tx, ctx))
    expect(recovered.writing?.targets).toEqual([{ orderIndex: 2, chapterId: next.id }])
    const reused = await chapterCreateTool.execute(ctx, { title: '第二章 新标题' })
    expect(reused.observedState?.id).toBe(next.id)
    expect(reused.display).toMatchObject({ kind: 'chapterRef', chapterId: next.id })
    expect(reused.summary).toContain('（未创建）')
    expect(await prisma.chapter.count({ where: { novelId: ctx.novelId } })).toBe(2)
    await expect(prisma.$transaction(tx => assertWritingTarget(tx, { ...ctx, userId: randomUUID() }, { chapterId: next.id }))).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { status: 'paused' } })
    await expect(prisma.$transaction(tx => assertWritingTarget(tx, ctx, { chapterId: next.id }))).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: next.id } })).content).toBe(next.content)
  }))
  it('parses spaced chapter ranges exactly like compact ones instead of freezing the editor chapter', () => fixture('前 20 章优化', async ctx => {
    const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const first = await prisma.chapter.create({ data: { novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex: 1, orderInVolume: 1, title: '流放', content: '第一章合成正文' } })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { chapterId: first.id } })
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt: '前 20 章优化' }), '前 20 章优化'))
    expect(spec.scope.writing?.kind).toBe('bounded')
    expect(spec.scope.writing?.targets).toHaveLength(20)
    expect(spec.scope.writing?.targets[0]).toEqual({ orderIndex: 1, chapterId: first.id })
  }))
  it('turns an unparsed numbered chapter request into needs_input instead of freezing the editor chapter', () => fixture('优化第 3 卷', async ctx => {
    const volume = await prisma.volume.findFirstOrThrow({ where: { novelId: ctx.novelId } })
    const chapter = await prisma.chapter.create({ data: { novelId: ctx.novelId, authorId: ctx.userId, volumeId: volume.id, orderIndex: 1, orderInVolume: 1, title: '当前编辑章', content: '当前正文' } })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { chapterId: chapter.id } })
    const spec = await prisma.$transaction(tx => freezeWritingScope(tx, ctx, buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, prompt: '优化第 3 卷' }), '优化第 3 卷'))
    expect(spec.scope.writing).toMatchObject({ kind: 'needs_input', targets: [] })
    await prisma.agentRun.update({ where: { id: ctx.runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
    await prisma.$transaction(tx => assertWritingTarget(tx, ctx, { chapterId: chapter.id }))
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toEqual(chapter)
  }))
})
