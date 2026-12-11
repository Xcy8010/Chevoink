import { prepareApprovedFixtureTool } from '../support/approved-tool-fixture.js'
import { initializeExecutionState, saveExecutionState, toolFixtureLedgerWhere } from '../support/native-tool-test-state.js'
import { randomUUID } from 'node:crypto'
import { describe,expect,it,vi } from 'vitest'
import { z } from 'zod'
import { runtimeJson,formatDurableToolObservation } from '../../api/lib/agent/runtime-common.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { freezeWritingScope } from '../../api/lib/agent/writing-scope.js'
import { advanceDurableCompletionObligations } from '../../api/lib/agent/runtime-continuation.js'
import { collectDurableDeliverables } from '../../api/lib/agent/runtime-deliverables.js'
import { publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { collectDurableToolEvidence } from '../../api/lib/agent/runtime-evidence.js'
import { runReviewedDurableExecution } from '../../api/lib/agent/runtime-executor.js'
import { initializeDurableTask } from '../../api/lib/agent/runtime-identity.js'
import { withRunLease } from '../../api/lib/agent/runtime-lease.js'
import { finalizeDurableTask,pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import { advanceDurableMemory } from '../../api/lib/agent/runtime-memory.js'
import { advanceDurableContext } from '../../api/lib/agent/runtime-checkpoint-step.js'
import { CHAPTER_MEMORY_GUIDANCE } from '../../api/lib/agent/tool-execution-guidance.js'
import * as runtimeOperations from '../../api/lib/agent/runtime-operations.js'
import { prepareOperation } from '../../api/lib/agent/runtime-operations.js'
import { evaluateTaskPostconditions } from '../../api/lib/agent/runtime-postconditions.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { prepareStoryCompilation } from '../../api/lib/agent/story-compiler.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import { chapterCreateTool,chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { chapterReadTool,memorySearchTool } from '../../api/lib/agent/tools/read-tools.js'
import { chapterBridgeCommitTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { memorySaveTool,planSaveTool } from '../../api/lib/agent/tools/write-tools.js'
import { legacyMemorySaveParameters, legacyMemorySearchParameters, previousMemorySaveParameters } from '../../api/lib/agent/memory-tool-parameters.js'
import * as credits from '../../api/lib/credits.js'
import { getStructureReportObservation } from '../../api/lib/data-access.js'
import { prisma } from '../../api/lib/prisma.js'
import { available,claim,fixture,novelFixture } from '../support/agent-durable-runtime-fixture.js'
import { admitChildExecution } from '../../api/lib/agent/runtime-child.js'
import { reduceExecutionReceipt } from '../../api/lib/agent/runtime-reducer.js'
import { taskSpawnTool } from '../../api/lib/agent/tools/task-orchestration-tools.js'
import { collectDurableCompletionEvidence } from '../../api/lib/agent/runtime-completion-evidence.js'
import { readCompletedWritingDelivery } from '../../api/lib/agent/writing-scope.js'
import * as writingLimitations from '../../api/lib/agent/writing-delivery-limitations.js'
import { taskSpecSchema } from '../../shared/contracts/task-spec-contracts.js'
import { readOriginalTaskRequest } from '../../api/lib/agent/original-request.js'

describe.runIf(available)('parent completion with an already verified limited child', () => {
  it.each(['v1-limited', 'v2-limited', 'full-normal'] as const)('%s cannot substitute a limited child for missing parent delivery', async scenario => fixture(async f => {
    const lease = await claim(f)
    const tool = taskSpawnTool
    const args = { tasks: [{ title: '本章写作', brief: '根据原始作者授权修改当前章节正文，保存实际内容并保留真实检查限制。' }], mode: 'build', inherit: 'brief' }
    const configuration = { version: 1 as const, mode: 'build' as const, agentType: 'orchestrator', creativeFreedom: 'balanced' as const, qualityMode: 'premium' as const,
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [tool].map(item => ({ type: 'function' as const, function: { name: item.name, description: item.description, parameters: z.toJSONSchema(item.parameters, { io: 'input' }) } })),
      toolAuthority: [{ name: tool.name, permission: 'allow' as const, alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] }
    const initial = await initializeExecutionState(lease, { configuration, snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
      messages: [{ role: 'user', content: '修改本章' }, { role: 'assistant', content: null, toolCalls: [{ id: 'delegate', name: tool.name, arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
    const prepared = await prepareApprovedFixtureTool(lease, { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash }, {
      key: `exec:${initial.frame.state.nextOperationSequence}`, action: tool.name, callId: 'delegate', targetId: f.rootId, effectDomain: 'read', effectiveArgs: args,
      normalize: value => tool.parameters.parse(value), operationInput: { callId: 'delegate', args } })
    const grant = await admitChildExecution(lease, { parentOperationId: prepared.operation.id, childIndex: 0, kind: 'spawned', role: 'orchestrator',
      name: '本章写作', prompt: '修改本章', spec: { ...f.spec, id: randomUUID(), runId: undefined }, configuration,
      price: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 10000 }, tokenCeiling: 1000, turnCeiling: 3, roleTools: [],
      messages: [{ role: 'user', content: '修改本章' }, { role: 'assistant', content: '正文已交付，检查限制保留。' }] })
    try {
      await prisma.agentChildExecutionGrant.update({ where: { id: grant.id }, data: { status: 'completed' } })
      const child = await prisma.agentRun.update({ where: { id: grant.childRunId }, data: { status: 'completed' } })
      await prisma.agentTaskRoot.update({ where: { id: child.taskRootId! }, data: { status: 'completed' } })
      const nativeResult = { output: `已派生 1 个持久任务窗口：\n- 本章写作｜任务 ID ${child.sessionId}\n请使用 task_wait 收取真实交付并逐个审查。`,
        summary: '派生 1 个并行窗口', display: { kind: 'taskOrchestration', mode: 'spawn', detail: '任务已准入',
          windows: [{ sessionId: child.sessionId, title: '本章写作', status: 'running' }] } }
      await runtimeOperations.commitOperationEffect(lease, prepared.operation.id, prepared.operation.inputHash,
        async () => runtimeJson({ toolResult: nativeResult }).value)
      const reduced = await reduceExecutionReceipt(lease, { expectedRevision: prepared.pending.revision, expectedHash: prepared.pending.snapshotHash, operationId: prepared.operation.id })
      expect(prepared.pending.revision).toBe(initial.frame.revision + 1)
      expect(reduced.revision).toBe(initial.frame.revision + 2)
      expect(reduced.state.messages.at(-1)).toEqual({ role: 'tool', toolCallId: 'delegate', content: formatDurableToolObservation(tool.name, nativeResult.output) })
      await withRunLease(lease, async tx => {
        expect((await collectDurableToolEvidence(tx, f.rootId, reduced.revision)).effects).toMatchObject([
          { operationId: prepared.operation.id, action: 'task_spawn', outcome: 'succeeded', sourceRevision: initial.frame.revision, summary: nativeResult.summary },
        ])
      })
      const frame = await saveExecutionState(lease, { expectedRevision: reduced.revision, expectedHash: reduced.snapshotHash,
        snapshot: { ...reduced.state, messages: [...reduced.state.messages, { role: 'assistant', content: '本章正文交付完成。' }] } })
      // This consumer test supplies the validator's trusted, schema-checked
      // boundary output only. It never fabricates a terminal effect receipt;
      // native paid-chain validation is covered separately by quality tests.
      const proof = scenario === 'full-normal' ? null : writingLimitations.limitedWritingDeliverySchema.parse({ version: scenario === 'v1-limited' ? 1 : 2,
        taskId: f.rootId, targetRunId: child.id, sourceRunId: f.runId, chapters: [{ id: f.chapterId, title: '原章', revision: 1, contentHash: 'a'.repeat(64),
          compilationId: randomUUID(), compilerStateHash: 'b'.repeat(64), sourceChapterId: null, sourceRevision: null, sourceContentHash: null,
          continuityCheckRounds: scenario === 'v1-limited' ? 3 : 0, continuityStatus: scenario === 'v1-limited' ? 'stale' : 'complete',
          qualityReportId: randomUUID(), qualityReportHash: 'c'.repeat(64), retainedQualityIssueCount: 0,
          ...(scenario === 'v2-limited' ? { qualityStatus: 'unavailable', qualityFailure: { version: 1, code: 'QUALITY_REPORT_INCOMPLETE', source: 'durable',
            witnessIds: [randomUUID(), randomUUID(), randomUUID()], evidenceHash: 'd'.repeat(64) } } : {}) }],
        text: '正文已保存，检查仍待复核。', outcome: { kind: 'delivered_with_limitations', summary: '正文已交付，待复核。' } })
      const verified = vi.spyOn(writingLimitations, 'verifyRunLimitedWritingOutcome').mockResolvedValue(proof)
      const subject = { userId: f.userId, novelId: f.novelId, runId: f.runId }
      await prisma.$transaction(async tx => {
        const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })
        const original = await readOriginalTaskRequest(tx, subject)
        expect(original).toMatchObject({ taskId: f.rootId, prompt: '修改本章' })
        expect(await writingLimitations.permitsLimitedWritingContract(tx, { spec: taskSpecSchema.parse(root.specSnapshot), prompt: original.prompt, root })).toBe(true)
        expect(await readCompletedWritingDelivery(tx, subject)).toBeNull()
        expect(await writingLimitations.readLimitedWritingDelivery(tx, subject)).toBeNull()
      })
      // Observe, without replacing, the real parent admission implementation.
      // No parent compilation/delivery exists, so only the child consumer
      // reaches this permission check for the frozen message-parts request.
      const permission = vi.spyOn(writingLimitations, 'permitsLimitedWritingContract')
      const cursor = { expectedRevision: frame.revision, expectedHash: frame.snapshotHash }
      const evidence = await collectDurableCompletionEvidence(lease, cursor)
      expect(verified).toHaveBeenCalled()
      expect(permission).toHaveBeenCalledOnce()
      expect(await permission.mock.results.at(-1)!.value).toBe(true)
      expect(evidence.snapshot).toMatchObject({ blockers: scenario === 'full-normal' ? [] : [{ code: 'limited_child_delivery', reference: child.id }] })
      const beforeFinishStatus = (await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status
      if (scenario === 'full-normal') expect(await finalizeDurableTask(lease, cursor)).toMatchObject({ kind: 'completed' })
      else {
        await expect(finalizeDurableTask(lease, cursor)).rejects.toMatchObject({ code: 'RUNTIME_COMPLETION_BLOCKED' })
        expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status).toBe(beforeFinishStatus)
        expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'execution.completion.decided' } })).toBe(0)
      }
      expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
    } finally {
      await prisma.agentChildExecutionGrant.deleteMany({ where: { parentRootId: f.rootId } })
    }
  }))
})

describe.runIf(available)('durable explicit memory save', () => {
  it.each([undefined, '十七号上午，在他的住处'])('keeps the card identity through a prepared legacy section update with title %s', title => fixture(async f => {
    const lease = await claim(f)
    const original = await storyMemory.saveStoryMemory({
      userId: f.userId, novelId: f.novelId, runId: f.runId, title: '老周', aliases: ['周师傅'],
      memoryType: 'characterCard', layer: 'L1', content: '修钟人。\n\n## 人物设定\n\n做事谨慎。',
      importance: 70, confidence: 1, status: 'confirmed', evidence: { sourceType: 'author_input', sourceId: f.sourceMessageId, confidence: 1 },
    })
    const graphBefore = await storyMemory.getMemoryGraph(f.userId, f.novelId)
    const person = graphBefore.nodes.find(entry => entry.label === original.title)!
    const args = { memoryType: 'characterCard', memoryId: original.id, title, importance: 70, section: '当前处境',
      content: '十七号上午，在他的住处。他等来一封电报。', sourceChapterId: f.chapterId }
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [{ type: 'function', function: { name: 'memory_save', description: memorySaveTool.description,
        parameters: z.toJSONSchema(previousMemorySaveParameters, { io: 'input' }) } }],
      toolAuthority: [{ name: 'memory_save', permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '只更新老周当前处境' }, { role: 'assistant', content: null,
          toolCalls: [{ id: 'update-section', name: 'memory_save', arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
    const invoke = () => executeDurableToolStep(lease, new AbortController().signal)
    vi.spyOn(runtimeOperations, 'commitOperationEffect').mockRejectedValueOnce(new Error('fixture interrupted after preparation'))
    await expect(invoke()).rejects.toThrow('fixture interrupted')
    const where = { taskRootId: f.rootId, action: 'memory_save' }
    const prepared = await prisma.agentOperation.findFirstOrThrow({ where })
    expect(prepared.inputSnapshot).toMatchObject({ input: { args: { title: '十七号上午，在他的住处', memoryId: original.id } } })

    expect(await invoke()).toMatchObject({ kind: 'tool', result: { savedMemoryId: original.id, summary: '更新记忆「老周」',
      output: expect.stringContaining(`老周（memoryId=${original.id}）`) } })
    expect(await prisma.agentOperation.findMany({ where })).toMatchObject([{ id: prepared.id, inputHash: prepared.inputHash, status: 'succeeded' }])
    const card = await prisma.projectMemoryEntry.findUniqueOrThrow({ where: { id: original.id } })
    expect(card).toMatchObject({ title: '老周', aliases: ['周师傅'],
      content: `修钟人。\n\n## 人物设定\n\n做事谨慎。\n\n## 当前处境\n\n${args.content}` })
    expect((await storyMemory.getMemoryGraph(f.userId, f.novelId)).nodes).toEqual([
      expect.objectContaining({ id: person.id, label: '老周', description: card.content }),
    ])
  }))

  it.each([false, true])('repairs a unique missing card ID only with a current source quote: %s', verified => fixture(async f => {
    const lease = await claim(f)
    const title = '潮汐信匣'
    const original = await storyMemory.saveStoryMemory({ userId: f.userId, novelId: f.novelId, title, memoryType: 'itemCard',
      layer: 'L1', content: '## 持有人\n\n渡船人。', importance: 70, confidence: 1, status: 'confirmed',
      evidence: { sourceType: 'author_input', sourceId: f.sourceMessageId, confidence: 1 } })
    const absentId = randomUUID()
    const args = { memoryType: 'itemCard', title, memoryId: absentId, section: '持有人', content: '邮差。', sourceChapterId: f.chapterId, importance: 70,
      ...(verified && { revision: 1, sourceQuote: '原文' }) }
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [{ type: 'function', function: { name: memorySaveTool.name, description: memorySaveTool.description,
        parameters: z.toJSONSchema(memorySaveTool.parameters, { io: 'input' }) } }],
      toolAuthority: [{ name: memorySaveTool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }],
      protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '更新信匣的持有人' }, { role: 'assistant', content: null,
          toolCalls: [{ id: 'bad-card-id', name: memorySaveTool.name, arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
    const invoke = () => executeDurableToolStep(lease, new AbortController().signal)
    vi.spyOn(runtimeOperations, 'commitOperationEffect').mockRejectedValueOnce(new Error('fixture interrupted after preparation'))
    await expect(invoke()).rejects.toThrow('fixture interrupted')
    const prepared = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: memorySaveTool.name } })
    expect(prepared.inputSnapshot).toMatchObject({ input: { args: { memoryId: absentId } } })
    if (verified) {
      expect(await invoke()).toMatchObject({ kind: 'tool', result: { savedMemoryId: original.id } })
      expect(await prisma.agentOperation.findUniqueOrThrow({ where: { id: prepared.id } })).toMatchObject({
        status: 'succeeded', inputSnapshot: prepared.inputSnapshot, inputHash: prepared.inputHash,
      })
      expect(await prisma.projectMemoryEntry.findMany({ where: { novelId: f.novelId, title } })).toMatchObject([{
        id: original.id, version: 2, content: '## 持有人\n\n邮差。',
      }])
      return
    }
    expect(await invoke()).toMatchObject({ kind: 'tool', result: { outcome: 'failed',
      output: expect.stringContaining(`memory_search 检索标题 "${title}" 和类型 itemCard`) } })
    expect(await prisma.agentOperation.findUniqueOrThrow({ where: { id: prepared.id }, include: { effectReceipt: true } })).toMatchObject({
      status: 'failed', inputSnapshot: prepared.inputSnapshot, inputHash: prepared.inputHash,
      effectReceipt: { result: { outcome: 'failed', effectApplied: false } },
    })
    expect(await prisma.projectMemoryEntry.findMany({ where: { novelId: f.novelId, title } })).toMatchObject([{
      id: original.id, version: 1, content: '## 持有人\n\n渡船人。',
    }])
  }))

  it('retains the character biography and settings as the story advances through the actual Markdown tool', () => fixture(async f => {
    const lease = await claim(f)
    const introduction = '林汐是潮汐邮局的夜班邮差。父亲离开后，她接下了他的班。'
    const character = '她递信时把封口转向收件人。查邮戳，却从不拆信。'
    const initial = introduction + '\n\n## 人物设定\n\n' + character + '\n\n## 当前处境\n\n她在旧灯塔等回信。'
    const base = { memoryType: 'characterCard', title: '林汐', importance: 85 }
    const tool = memorySaveTool
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
      toolAuthority: [{ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '整理人物小传，随后按本章修改处境' }, { role: 'assistant', content: null, toolCalls: [
          { id: 'bio', name: tool.name, arguments: JSON.stringify({ ...base, content: initial }) },
          { id: 'development', name: tool.name, arguments: JSON.stringify({ ...base, section: '当前处境', effectiveFromChapterId: f.chapterId, content: '她登上了夜船。' }) },
        ] }], successfulToolSignatures: [] } })
    const invoke = () => executeDurableToolStep(lease, new AbortController().signal)
    const first = await invoke()
    expect(first).toMatchObject({ kind: 'tool', result: { savedMemoryId: expect.any(String) } })
    const next = await invoke()
    expect(next).toMatchObject({ kind: 'tool', result: { savedMemoryId: first.kind === 'tool' ? first.result.savedMemoryId : '' } })
    const cards = await storyMemory.searchStoryMemory({ userId: f.userId, novelId: f.novelId, query: base.title, atChapterId: f.chapterId, publicOnly: true })
    expect(cards[0].content).toBe(initial.replace('她在旧灯塔等回信。', '她登上了夜船。'))
  }))

  it.each(['memory_save', 'memory_search'] as const)('replays a prepared %s using its original fields and receipt', action => fixture(async f => {
    const lease = await claim(f)
    const save = action === 'memory_save'
    const schema = save ? legacyMemorySaveParameters : legacyMemorySearchParameters
    const args = save
      ? { memoryType: 'characterCard', title: '摆渡人', content: '摆渡人长年守在河边。', importance: 70, section: '不属于旧协议的小节' }
      : { query: '渡口', atChapterId: '不属于旧协议的章节' }
    const tool = save ? memorySaveTool : memorySearchTool
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [{ type: 'function', function: { name: action, description: tool.description, parameters: z.toJSONSchema(schema, { io: 'input' }) } }],
      toolAuthority: [{ name: action, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '整理渡口的记忆' }, { role: 'assistant', content: null,
          toolCalls: [{ id: 'old-call', name: action, arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
    const invoke = () => executeDurableToolStep(lease, new AbortController().signal)
    vi.spyOn(runtimeOperations, 'commitOperationEffect').mockRejectedValueOnce(new Error('fixture interrupted after preparation'))
    await expect(invoke()).rejects.toThrow('fixture interrupted')
    const where = { taskRootId: f.rootId, action }
    const prepared = await prisma.agentOperation.findFirstOrThrow({ where })
    expect(prepared.status).toBe('prepared')
    const snapshot = z.object({ input: z.object({ args: z.unknown(), normalization: z.object({ rawArguments: z.string() }) }) }).parse(prepared.inputSnapshot)
    expect(snapshot.input.args).toEqual(schema.parse(args))
    expect(JSON.parse(snapshot.input.normalization.rawArguments)).toEqual(args)
    expect(await invoke()).toMatchObject({ kind: 'tool' })
    expect(await prisma.agentOperation.findMany({ where })).toMatchObject([{ id: prepared.id, inputHash: prepared.inputHash, status: 'succeeded' }])
    expect((await loadExecutionState(f.userId, f.runId)).frame.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'old-call' })
    if (save) expect(await prisma.projectMemoryEntry.findFirstOrThrow({ where: { novelId: f.novelId, title: '摆渡人' } })).toMatchObject({ content: args.content })
    if (save) {
      const next = await advanceDurableContext(lease)
      expect(next?.state.messages).toContainEqual({ role: 'system', content: CHAPTER_MEMORY_GUIDANCE })
      expect(next?.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'old-call' })
      expect(await prisma.agentOperation.findMany({ where })).toMatchObject([{ id: prepared.id, inputHash: prepared.inputHash, status: 'succeeded' }])
    }
  }))

  it.each(['create', 'update', 'stored-type', 'blank-type', 'unread', 'stale', 'missing', 'rollback', 'stopped'] as const)('%s fences explicit card writes', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const title = '原角色卡'
      const seeded = scenario !== 'create' ? await storyMemory.saveStoryMemory({ userId: f.userId, novelId: f.novelId, runId: f.runId,
        sourceChapterId: null, memoryType: 'characterCard', layer: 'L1', title, content: '原角色事实', importance: 70, confidence: 1, status: 'confirmed',
        evidence: { sourceType: 'author_input', sourceId: f.runId, confidence: 1 } }) : null
      const read = !['create', 'unread', 'stored-type', 'blank-type'].includes(scenario)
      const tools = [memorySearchTool, memorySaveTool]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '更新角色事实' }, { role: 'assistant', content: null, toolCalls: [
            ...(read ? [{ id: 'memory-read', name: 'memory_search', arguments: JSON.stringify({ query: title }) }] : []),
            { id: 'memory-write', name: 'memory_save', arguments: JSON.stringify({ memoryType: scenario === 'stored-type' ? undefined : scenario === 'blank-type' ? '  ' : 'characterCard', title, content: '新的角色事实', importance: 80, ...(seeded ? { memoryId: seeded.id } : {}) }) },
          ] }], successfulToolSignatures: [] } })
      if (read) {
        const result = await executeDurableToolStep(lease, new AbortController().signal)
        expect(result).toMatchObject({ kind: 'tool', result: { output: expect.stringContaining(seeded!.id),
          display: { kind: 'readSources', items: [{ title, memoryType: 'characterCard' }] } } })
      }
      if (scenario === 'stale') await prisma.projectMemoryEntry.update({ where: { id: seeded!.id }, data: { content: '作者刚更新' } })
      if (scenario === 'missing') await prisma.projectMemoryEntry.delete({ where: { id: seeded!.id } })
      if (scenario === 'stopped') await pauseDurableTask(f.userId, f.runId)
      if (scenario === 'rollback') vi.spyOn(runtimeOperations, 'commitOperationEffect').mockImplementationOnce(async (token, operationId, hash, work) =>
        runtimeOperations.commitOperationEffect(token, operationId, hash, async tx => { await work(tx); throw new Error('fixture memory rollback') }))
      const invoke = () => executeDurableToolStep(lease, new AbortController().signal, scenario === 'blank-type' ? 'memory-write' : undefined)
      if (scenario === 'stopped' || scenario === 'rollback') await expect(invoke()).rejects.toThrow()
      else {
        const result = await invoke()
        expect(result).toMatchObject({ kind: 'tool', result: ['stale', 'missing'].includes(scenario) ? { outcome: 'failed' } : { savedMemoryId: seeded?.id ?? expect.any(String) } })
      }
      const cards = await prisma.projectMemoryEntry.findMany({ where: { novelId: f.novelId, title } })
      expect(cards).toHaveLength(scenario === 'missing' ? 0 : 1)
      if (scenario === 'create' || scenario === 'update' || scenario === 'stored-type' || scenario === 'blank-type' || scenario === 'unread') {
        expect(cards[0]).toMatchObject({ content: '新的角色事实', status: 'inferred', reviewStatus: 'none' })
        if (seeded) expect(cards[0].id).toBe(seeded.id)
      } else if (cards.length) expect(cards[0].content).toBe(scenario === 'stale' ? '作者刚更新' : '原角色事实')
    })
  })
})

describe.runIf(available)('ordinary compiler records and actual continuation boundaries', () => {
  it.each(['own', 'old-task', 'denied', 'unknown-operation', 'stale-cursor', 'existing-event', 'repeated-candidate'] as const)('%s keeps completion independent of optional compiler steps', scenario => fixture(async f => {
    const lease = await claim(f), tool = chapterBridgeCommitTool
    const initialized = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
      toolAuthority: [{ name: tool.name, permission: scenario === 'denied' ? 'deny' : 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
        messages: [{ role: 'user', content: '修改本章' }, { role: 'assistant', content: '正文已保存' }], successfulToolSignatures: [] } })
    const other = scenario === 'old-task' ? await prisma.agentRun.create({ data: { userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, mode: 'act', action: 'workspaceAgent',
      agentType: 'writingOrchestrator', status: 'queued', engine: 'loop', startRequest: { prompt: '授权自主创作全书，并修改已有章节。' } } }) : null
    const prepared = await prepareStoryCompilation({ ...f, runId: other?.id ?? f.runId, chapterId: f.chapterId, mode: 'balanced', intentSummary: '可选章节记录' })
    const compilation = await prisma.storyCompilation.findUniqueOrThrow({ where: { id: prepared.compilation.id } })
    if (other) await prisma.agentRun.update({ where: { id: other.id }, data: { status: 'failed' } })
    if (scenario === 'unknown-operation') await prisma.agentOperation.create({ data: { id: randomUUID(), taskRootId: f.rootId, originRunId: f.runId,
      operationKey: 'unknown-test', kind: 'provider', action: 'fixture', inputHash: runtimeJson({}).hash, inputSnapshot: {}, status: 'unknown' } })
    if (scenario === 'existing-event') await prisma.agentExecutionOutbox.create({ data: { id: randomUUID(), taskRootId: f.rootId, runId: f.runId,
      eventKey: 'existing-fixture:' + f.rootId, type: 'fixture.conflict', payload: {} } })
    const invoke = (frame = initialized.frame) => advanceDurableCompletionObligations(lease, { expectedRevision: frame.revision,
      expectedHash: scenario === 'stale-cursor' ? 'f'.repeat(64) : frame.snapshotHash })
    if (scenario === 'stale-cursor') await expect(invoke()).rejects.toMatchObject({ code: 'RUNTIME_STATE_CONFLICT' })
    else if (scenario === 'unknown-operation') {
      expect(await invoke()).toMatchObject({ kind: 'reconciliation_required', blockers: [expect.objectContaining({ code: 'unresolved_operation' })] })
      expect(await runReviewedDurableExecution(lease, new AbortController().signal)).toMatchObject({ kind: 'needs_attention' })
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status).toBe('paused')
    } else {
      expect(await invoke()).toBeNull()
      if (scenario === 'repeated-candidate') for (let index = 0; index < 5; index++) {
        const { frame } = await loadExecutionState(f.userId, f.runId)
        const next = await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
          snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: '正文已保存' }] } })
        expect(await invoke(next)).toBeNull()
      }
    }
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilation.id } })).toEqual(compilation)
    expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'execution.continuation' } })).toBe(0)
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { taskRootId: f.rootId, action: { not: 'fixture_model_turn' } } } })).toBe(0)
  }))
})

describe.runIf(available)('durable completion without an extra model call', () => {
  it.each(['complete', 'stopped', 'stale-cursor', 'changed-body', 'pending', 'rollback', 'empty', 'promise'] as const)(
    '%s keeps existing checks and commits the terminal receipt atomically', async scenario => {
      await fixture(async f => {
        const lease = await claim(f)
        const candidate = scenario === 'empty' ? '' : scenario === 'promise' ? '现在读取章节。' : '你好'
        const initialized = await initializeExecutionState(lease, {
          configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
            model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
            tools: [], toolAuthority: [], protectedChapterIds: [f.chapterId], pinnedSkillVersions: [] },
          snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
            messages: [{ role: 'user', content: '不要修改已有章节，回答你好' }, { role: 'assistant', content: candidate }], successfulToolSignatures: [] },
        })
        const cursor = { expectedRevision: initialized.frame.revision, expectedHash: initialized.frame.snapshotHash }
        const fetch = vi.fn(async () => { throw new Error('completion must not make a paid request') })
        vi.stubGlobal('fetch', fetch)
        const route = vi.spyOn(credits, 'getModelTierRuntime')
        if (scenario === 'stopped') await pauseDurableTask(f.userId, f.runId)
        if (scenario === 'changed-body') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者已修改正文' } })
        if (scenario === 'stale-cursor') await saveExecutionState(lease, { ...cursor,
          snapshot: { ...initialized.frame.state, messages: [...initialized.frame.state.messages, { role: 'assistant', content: '新的答复' }] } })
        if (scenario === 'pending') await prepareOperation(lease, { key: 'still-pending', kind: 'internal', action: 'fixture_pending', input: {} })
        if (scenario === 'rollback') {
          const commit = runtimeOperations.commitOperationEffectInTransaction
          vi.spyOn(runtimeOperations, 'commitOperationEffectInTransaction').mockImplementationOnce(async (...args) => {
            await commit(...args)
            throw new Error('fixture terminal transaction rollback')
          })
        }
        if (scenario === 'complete') {
          expect(await runReviewedDurableExecution(lease, new AbortController().signal)).toMatchObject({ kind: 'completed' })
          expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).status).toBe('completed')
          expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).status).toBe('completed')
          expect(await prisma.agentRunLease.count({ where: { runId: f.runId, enabled: true } })).toBe(0)
          const events = await publishDurableEvents(f.userId, f.runId)
          expect(events.find(event => event.type === 'run.finished')).toMatchObject({
            status: 'succeeded', outputSummary: '你好', usage: { totalTokens: 0 },
          })
          expect((await publishDurableEvents(f.userId, f.runId)).filter(event => event.type === 'run.finished')).toHaveLength(0)
          await expect(finalizeDurableTask(lease, cursor)).rejects.toThrow()
          expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'execution.completion.decided' } })).toBe(1)
        } else {
          await expect(finalizeDurableTask(lease, cursor)).rejects.toThrow()
          expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).status).toBe(scenario === 'stopped' ? 'paused' : 'active')
          expect(await prisma.agentExecutionOutbox.count({ where: { taskRootId: f.rootId, type: 'execution.completion.decided' } })).toBe(0)
          expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: f.rootId, action: 'completion_finalize' } } })).toBe(0)
          if (scenario === 'rollback') {
            expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'completion_finalize' } })).toBe(0)
            expect((await loadExecutionState(f.userId, f.runId)).frame.revision).toBe(cursor.expectedRevision)
          }
        }
        expect(fetch).not.toHaveBeenCalled()
        expect(route).not.toHaveBeenCalled()
        expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
        expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
      }, undefined, '不要修改已有章节，回答你好')
    })
})

describe.runIf(available)('fenced derivative memory', () => {
  it.each(['complete', 'concurrent', 'rollback', 'stopped-resume', 'stale', 'body-tamper', 'job-tamper', 'owner-tamper', 'missing-job', 'missing-event', 'processing', 'legacy-worker', 'legacy-completed', 'unowned-job'] as const)('%s binds memory writes and receipt to the original effect', async scenario => {
    await fixture(async f => {
      let lease = await claim(f)
      const tools = [chapterReadTool, chapterWriteTool]
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '修改本章' }, { role: 'assistant', content: null, toolCalls: [
            { id: 'read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) },
            { id: 'write', name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content: '已保存的正文' }) },
          ] }], successfulToolSignatures: [] } })
      await executeDurableToolStep(lease, new AbortController().signal)
      await executeDurableToolStep(lease, new AbortController().signal)
      const job = await prisma.memoryExtractionJob.findFirstOrThrow({ where: { novelId: f.novelId } })
      expect(job.status).toBe('pending')
      expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novelId } })).toBe(0)
      if (scenario === 'stale') await prisma.chapter.update({ where: { id: f.chapterId }, data: { revision: { increment: 1 }, content: '更新的正文' } })
      if (scenario === 'body-tamper') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '同版本正文已变' } })
      if (scenario === 'job-tamper') await prisma.memoryExtractionJob.update({ where: { id: job.id }, data: { diff: { after: '不是原始来源' } } })
      if (scenario === 'owner-tamper') await prisma.memoryExtractionJob.update({ where: { id: job.id }, data: { diff: { ...(job.diff as object), durableTaskRootId: 'wrong-root' } } })
      if (scenario === 'missing-job') await prisma.memoryExtractionJob.delete({ where: { id: job.id } })
      if (scenario === 'processing') await prisma.memoryExtractionJob.update({ where: { id: job.id }, data: { status: 'processing' } })
      if (scenario === 'legacy-completed') await prisma.memoryExtractionJob.update({ where: { id: job.id }, data: { status: 'completed' } })
      if (scenario === 'unowned-job') await prisma.$transaction(tx => storyMemory.enqueueChapterMemoryExtraction({ novelId: f.novelId, chapterId: f.chapterId, chapterRevision: 99, before: '', after: '不属于本任务的排队工作' }, tx))
      if (scenario === 'legacy-worker') {
        await storyMemory.processMemoryExtractionJob(job.id)
        expect((await prisma.memoryExtractionJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('pending')
        expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novelId } })).toBe(0)
      }
      if (['body-tamper', 'job-tamper', 'owner-tamper', 'missing-job', 'processing'].includes(scenario)) {
        await expect(advanceDurableMemory(lease)).rejects.toMatchObject({ code: scenario === 'body-tamper' ? 'MEMORY_JOB_SOURCE_MISMATCH' : scenario === 'processing' ? 'RUNTIME_RECONCILIATION_REQUIRED' : 'RUNTIME_RECEIPT_INVALID' })
        expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novelId } })).toBe(0)
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'memory_extract' } })).toBe(0)
        return
      }
      if (scenario === 'rollback') {
        const original = storyMemory.applyMemoryExtractionJob
        const mock = vi.spyOn(storyMemory, 'applyMemoryExtractionJob').mockImplementationOnce(async (...args) => { await original(...args); throw new Error('fixture memory transaction rollback') })
        await expect(advanceDurableMemory(lease)).rejects.toThrow('fixture memory transaction rollback')
        expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novelId } })).toBe(0)
        expect((await prisma.memoryExtractionJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('pending')
        expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'memory_extract' } })).toBe(0)
        mock.mockRestore()
      }
      if (scenario === 'stopped-resume') {
        await pauseDurableTask(f.userId, f.runId)
        await expect(advanceDurableMemory(lease)).rejects.toThrow()
        expect((await prisma.memoryExtractionJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('pending')
        const event = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: event.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'memory-resumed')
      }
      const results = scenario === 'concurrent' ? await Promise.all([advanceDurableMemory(lease), advanceDurableMemory(lease)]) : [await advanceDurableMemory(lease)]
      expect(results.filter(Boolean)).toHaveLength(1)
      expect(results.find(Boolean)?.result).toMatchObject({ jobId: job.id, status: scenario === 'stale' ? 'stale' : 'applied' })
      const operation = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'memory_extract' } })
      expect((await prisma.memoryExtractionJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('completed')
      expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novelId } })).toBe(scenario === 'stale' ? 0 : 2)
      if (scenario === 'missing-event') {
        await prisma.agentExecutionOutbox.delete({ where: { eventKey: `effect:${operation.id}` } })
        await expect(advanceDurableMemory(lease)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
      } else expect(await advanceDurableMemory(lease)).toBeNull()
      expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'memory_extract' } })).toBe(1)
      if (scenario === 'unowned-job') expect(await prisma.memoryExtractionJob.count({ where: { novelId: f.novelId, status: 'pending' } })).toBe(1)
    })
  })
})

describe.runIf(available)('durable deliverable facts', () => {
  it.each(['chapter', 'changed', 'title-changed', 'deleted', 'revision-only', 'no-op', 'second-write', 'read-only', 'plan', 'plan-changed', 'plan-deleted', 'empty-create', 'create-write-retry'] as const)('%s checks latest authored output against actual scoped storage', async scenario => {
    vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
    await novelFixture(async f => {
      const lease = await claim(f)
      const tools = [chapterReadTool, chapterWriteTool, chapterCreateTool, planSaveTool]
      const calls: { id: string; name: string; arguments: string }[] = []
      const add = (name: string, args: object) => calls.push({ id: `call-${calls.length}`, name, arguments: JSON.stringify(args) })
      if (scenario.startsWith('plan')) add('plan_save', { title: '交付计划', content: '计划正文', planKind: 'outline' })
      else if (scenario === 'empty-create') add('chapter_create', { title: '新空章' })
      else if (scenario === 'create-write-retry') {
        add('chapter_create', { title: '新章', content: '新正文' })
      } else {
        add('chapter_read', { chapterId: f.chapterId })
        if (scenario !== 'read-only') add('chapter_write', { chapterId: f.chapterId, content: scenario === 'no-op' ? '原文' : '交付正文' })
        if (scenario === 'second-write') add('chapter_write', { chapterId: f.chapterId, content: '最后交付正文' })
      }
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '交付正文和计划' }, { role: 'assistant', content: null, toolCalls: calls }], successfulToolSignatures: [] } })
      for (const _ of calls) await executeDurableToolStep(lease, new AbortController().signal)
      if (scenario === 'create-write-retry') {
        const originalCreate = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId, action: 'chapter_create' } } })
        const chapter = await prisma.chapter.findFirstOrThrow({ where: { novelId: f.novelId, title: '新章' } })
        const frame = (await loadExecutionState(f.userId, f.runId)).frame
        await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
          snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: null, toolCalls: [
            { id: 'later-write', name: 'chapter_write', arguments: JSON.stringify({ chapterId: chapter.id, content: '实际最终正文' }) },
            { id: 'retry-create', name: 'chapter_create', arguments: JSON.stringify({ title: '新章', content: '新正文' }) },
          ] }] } })
        await executeDurableToolStep(lease, new AbortController().signal)
        const finalWrite = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'chapter_write' } })
        await executeDurableToolStep(lease, new AbortController().signal)
        const retry = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId, action: 'chapter_create' } }, orderBy: { createdAt: 'desc' } })
        const writtenChapter = await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })
        expect(retry.result).toMatchObject({ toolResult: { chapterCreateReuse: { version: 1, userId: f.userId, novelId: f.novelId,
          chapterId: chapter.id, revision: writtenChapter.revision }, display: { kind: 'chapterRef', chapterId: chapter.id } } })
        expect(retry.result).not.toHaveProperty('progress')
        expect(await prisma.agentEffectReceipt.findUniqueOrThrow({ where: { operationId: originalCreate.operationId } })).toEqual(originalCreate)
        const frameAfterRetry = (await loadExecutionState(f.userId, f.runId)).frame
        const latest = await withRunLease(lease, async tx => {
          const evidence = await collectDurableToolEvidence(tx, f.rootId, frameAfterRetry.revision)
          return collectDurableDeliverables(tx, { id: f.rootId, userId: f.userId, novelId: f.novelId }, evidence.effects)
        })
        expect(latest).toEqual([expect.objectContaining({ sourceOperationId: finalWrite.id,
          expectedHash: runtimeJson({ title: chapter.title, content: '实际最终正文' }).hash, characters: '实际最终正文'.length })])
      }
      if (scenario === 'changed') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '外部改动' } })
      if (scenario === 'title-changed') await prisma.chapter.update({ where: { id: f.chapterId }, data: { title: '外部改名' } })
      if (scenario === 'deleted') await prisma.chapter.delete({ where: { id: f.chapterId } })
      if (scenario === 'revision-only') await prisma.chapter.update({ where: { id: f.chapterId }, data: { revision: { increment: 1 } } })
      if (scenario === 'plan-changed') await prisma.agentArtifact.updateMany({ where: { runId: f.runId, artifactType: 'chapterPlan' }, data: { content: '外部计划' } })
      if (scenario === 'plan-deleted') await prisma.agentArtifact.deleteMany({ where: { runId: f.runId, artifactType: 'chapterPlan' } })
      const frame = (await loadExecutionState(f.userId, f.runId)).frame
      const result = await withRunLease(lease, async tx => {
        const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })
        const evidence = await collectDurableToolEvidence(tx, root.id, frame.revision)
        return collectDurableDeliverables(tx, root, evidence.effects)
      })
      expect(result).toHaveLength(scenario === 'read-only' ? 0 : 1)
      if (scenario === 'read-only') return
      expect(result[0].status).toBe(['changed', 'title-changed', 'plan-changed'].includes(scenario) ? 'changed' : ['deleted', 'plan-deleted'].includes(scenario) ? 'missing' : 'current')
      if (scenario === 'empty-create') expect(result[0].characters).toBe(0)
      if (scenario === 'second-write') expect(result[0].characters).toBe('最后交付正文'.length)
      if (scenario === 'create-write-retry') expect(result[0].characters).toBe('实际最终正文'.length)
      if (scenario === 'revision-only') expect(result[0].currentRevision).not.toBe(result[0].expectedRevision)
      expect(storyMemory.processMemoryExtractionJob).not.toHaveBeenCalled()
      if (scenario === 'chapter') expect(await prisma.memoryExtractionJob.count({ where: { novelId: f.novelId, status: 'pending' } })).toBe(1)
    })
  })

  it.each(['', '合成历史正文'])('fresh bounded creation reuse of %j never invents authored delivery or derivative memory work', async content => {
    await fixture(async f => {
      await prisma.chapter.update({ where: { id: f.chapterId }, data: { content, wordCount: content.length } })
      const prompt = '写第一章', runId = randomUUID(), sourceMessageId = randomUUID()
      let spec = buildTaskSpec({ runId, novelId: f.novelId, chapterId: f.chapterId, prompt })
      await prisma.agentRun.create({ data: { id: runId, userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, chapterId: f.chapterId,
        status: 'queued', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', startRequest: { prompt }, taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
      await prisma.agentMessage.create({ data: { id: sourceMessageId, runId, sessionId: f.sessionId, role: 'user', parts: [{ type: 'text', text: prompt }] } })
      spec = await prisma.$transaction(tx => freezeWritingScope(tx, { userId: f.userId, novelId: f.novelId, runId }, spec, prompt))
      await prisma.agentRun.update({ where: { id: runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value } })
      const root = await initializeDurableTask({ userId: f.userId, runId, sourceMessageId })
      const lease = await claim({ userId: f.userId, runId })
      await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: chapterCreateTool.name, description: chapterCreateTool.description, parameters: z.toJSONSchema(chapterCreateTool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: chapterCreateTool.name, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: null, toolCalls: [
            { id: 'historical-reuse', name: chapterCreateTool.name, arguments: JSON.stringify({ title: '不应改名', content: '不应覆盖', position: 1 }) },
          ] }], successfulToolSignatures: [] } })
      const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      const novel = await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })
      expect(await executeDurableToolStep(lease, new AbortController().signal)).toMatchObject({ kind: 'tool', result: {
        chapterCreateReuse: { version: 1, userId: f.userId, novelId: f.novelId, chapterId: chapter.id, revision: chapter.revision }, display: { kind: 'chapterRef' },
      } })
      const frame = (await loadExecutionState(f.userId, runId)).frame
      await withRunLease(lease, async tx => {
        const evidence = await collectDurableToolEvidence(tx, root.id, frame.revision)
        expect(evidence.progressSequence).toBe('0')
        expect(await collectDurableDeliverables(tx, root, evidence.effects)).toEqual([])
      })
      const receipt = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: root.id, action: chapterCreateTool.name } } })
      expect(receipt.result).not.toHaveProperty('progress')
      expect(receipt.result).toMatchObject({ memoryJobId: null })
      expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toEqual(chapter)
      expect(await prisma.novel.findUniqueOrThrow({ where: { id: f.novelId } })).toEqual(novel)
      const unchangedRoot = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: root.id } })
      expect(unchangedRoot.inputHash).toBe(root.inputHash)
      expect(unchangedRoot.specSnapshot).toEqual(root.specSnapshot)
      expect(await prisma.memoryExtractionJob.count({ where: { novelId: f.novelId } })).toBe(0)
    })
  })
})

describe.runIf(available)('durable domain postconditions', () => {
  it.each(['unchanged', 'changed', 'revision-only', 'deleted', 'missing-baseline', 'corrupt-baseline', 'resume', 'new-chapter'] as const)('%s checks original body facts without re-baselining', async scenario => {
    await fixture(async f => {
      const root = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })
      expect(root.specSnapshot).toMatchObject({ postconditions: expect.arrayContaining([expect.objectContaining({ code: 'EARLIER_CONTENT_UNCHANGED' })]) })
      const event = await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { eventKey: `baseline:${root.id}` } })
      if (scenario === 'changed' || scenario === 'resume') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '已被改动' } })
      if (scenario === 'revision-only') await prisma.chapter.update({ where: { id: f.chapterId }, data: { revision: { increment: 1 } } })
      if (scenario === 'deleted') await prisma.chapter.delete({ where: { id: f.chapterId } })
      if (scenario === 'missing-baseline') await prisma.agentExecutionOutbox.delete({ where: { id: event.id } })
      if (scenario === 'corrupt-baseline') await prisma.agentExecutionOutbox.update({ where: { id: event.id }, data: { payload: { ...(event.payload as object), snapshotHash: 'broken' } } })
      if (scenario === 'resume') {
        await initializeDurableTask(f)
        expect((await prisma.agentExecutionOutbox.findUniqueOrThrow({ where: { id: event.id } })).payload).toEqual(event.payload)
      }
      if (scenario === 'new-chapter') {
        const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
        await prisma.chapter.create({ data: { authorId: f.userId, novelId: f.novelId, volumeId: chapter.volumeId, title: '新增', content: '新增正文', orderIndex: 2, orderInVolume: 2 } })
      }
      const check = prisma.$transaction(tx => evaluateTaskPostconditions(tx, root))
      if (scenario === 'corrupt-baseline') { await expect(check).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' }); return }
      const result = (await check).find(item => item.code === 'EARLIER_CONTENT_UNCHANGED')
      expect(result?.status).toBe(scenario === 'missing-baseline' ? 'unverified' : ['changed', 'deleted', 'resume'].includes(scenario) ? 'failed' : 'passed')
    }, undefined, '不要修改已有章节，继续写新章')
  })
  it.each(['order', 'chapter-title', 'volume-title', 'foreign-volume'] as const)('%s rechecks current structure rather than trusting an earlier successful observation', async scenario => {
    await fixture(async f => {
      const root = await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })
      expect(await prisma.$transaction(tx => evaluateTaskPostconditions(tx, root))).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'STRUCTURE_VALIDATED', status: 'passed' })]))
      const before = await getStructureReportObservation(f.userId, f.novelId)
      const chapter = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
      if (scenario === 'order') await prisma.chapter.update({ where: { id: f.chapterId }, data: { orderIndex: 9 } })
      if (scenario === 'chapter-title') await prisma.chapter.update({ where: { id: f.chapterId }, data: { title: ' ' } })
      if (scenario === 'volume-title') await prisma.volume.update({ where: { id: chapter.volumeId }, data: { title: ' ' } })
      if (scenario === 'foreign-volume') {
        const other = await prisma.novel.create({ data: { authorId: f.userId, title: '另一本', slug: randomUUID(), summary: '' } })
        const volume = await prisma.volume.create({ data: { novelId: other.id, title: '其他卷', orderIndex: 1 } })
        await prisma.chapter.update({ where: { id: f.chapterId }, data: { volumeId: volume.id } })
      }
      const results = await prisma.$transaction(tx => evaluateTaskPostconditions(tx, root))
      expect(results).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'STRUCTURE_VALIDATED', status: 'failed' })]))
      expect((await getStructureReportObservation(f.userId, f.novelId)).stateHash).not.toBe(before.stateHash)
    }, undefined, '调整章节顺序')
  })
})
