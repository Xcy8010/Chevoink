import { prepareApprovedFixtureTool } from '../support/approved-tool-fixture.js'
import { readChapterReviewReadiness } from '../../api/lib/agent/chapter-review-guard.js'
import { initializeExecutionState, saveExecutionState, toolFixtureLedgerWhere } from '../support/native-tool-test-state.js'
import { persistCurrentContinuityReport } from '../support/current-continuity-report.js'
import { createHash, randomUUID } from 'node:crypto'
import { describe,expect,it,vi } from 'vitest'
import { z } from 'zod'
import { persistHumanityQualityReport } from '../../api/lib/agent/humanity-quality.js'
import { resolveDurableApproval } from '../../api/lib/agent/runtime-approval.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { collectDurableCompletionEvidence } from '../../api/lib/agent/runtime-completion-evidence.js'
import { collectDurableToolEvidence } from '../../api/lib/agent/runtime-evidence.js'
import { admitChildExecution } from '../../api/lib/agent/runtime-child.js'
import { taskSpawnTool } from '../../api/lib/agent/tools/task-orchestration-tools.js'
import { publishDurableEvents } from '../../api/lib/agent/runtime-event-projection.js'
import { initializeDurableTask } from '../../api/lib/agent/runtime-identity.js'
import { withRunLease } from '../../api/lib/agent/runtime-lease.js'
import { pauseDurableTask } from '../../api/lib/agent/runtime-lifecycle.js'
import * as runtimeOperations from '../../api/lib/agent/runtime-operations.js'
import * as runtimeReducer from '../../api/lib/agent/runtime-reducer.js'
import { resumeDurableTask } from '../../api/lib/agent/runtime-resume.js'
import { loadExecutionState } from '../../api/lib/agent/runtime-state.js'
import { advanceDurableWritingDelivery } from '../../api/lib/agent/runtime-writing-delivery.js'
import { readWritingTodoSyncDelivery } from '../../api/lib/agent/runtime-writing-todo.js'
import { qualityAnalyzeTool } from '../../api/lib/agent/tools/humanity-quality-tools.js'
import { executeDurableToolStep } from '../../api/lib/agent/runtime-tool-step.js'
import { loadCurrentTodoSnapshot } from '../../api/lib/agent/session-messages.js'
import { prepareStoryCompilation,recordStoryCompilerWrite,saveSceneTasks } from '../../api/lib/agent/story-compiler.js'
import * as storyMemory from '../../api/lib/agent/story-memory.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { freezeWritingScope,readCompletedWritingDelivery } from '../../api/lib/agent/writing-scope.js'
import { chapterCreateTool,chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { executeDurableCompiler } from '../../api/lib/agent/tools/durable-compiler.js'
import { executeDurableRead } from '../../api/lib/agent/tools/durable-read.js'
import { executeDurableTodo, readDurableTodoItems } from '../../api/lib/agent/tools/durable-todo.js'
import { chapterReadTool } from '../../api/lib/agent/tools/read-tools.js'
import { sessionHistorySearchTool,sessionMessageReadTool } from '../../api/lib/agent/tools/session-history-tools.js'
import { chapterBridgeCommitTool,chapterBridgeGetTool,sceneTaskBuildTool,storyCompilerPrepareTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { taskContextListTool,taskContextReadTool } from '../../api/lib/agent/tools/task-context-tools.js'
import { todoWriteTool,withTodoIds } from '../../api/lib/agent/tools/todo-tools.js'
import type { AgentTool,ToolContext } from '../../api/lib/agent/tools/types.js'
import { prisma } from '../../api/lib/prisma.js'
import { available,claim,fixture } from '../support/agent-durable-runtime-fixture.js'
import { createDurableTestLifecycle, DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS } from '../support/durable-test-lifecycle.js'

// Production freezes directory targets before durable admission. The generic
// protocol fixture deliberately omits that API stage and cannot prove bounded
// writing progress; build a new, fully admitted run without rewriting a root.
const writingFixture: typeof fixture = (work, tokenBudget, prompt = '修改本章', options) => fixture(async base => {
  const session = await prisma.agentSession.create({ data: { userId: base.userId, novelId: base.novelId, title: '原始冻结写作任务',
    toolPolicy: { network: 'allow', contentWrite: 'allow', bulkWrite: 'allow', publish: 'allow', destructive: 'allow' } } })
  const runId = randomUUID()
  const spec = buildTaskSpec({ ...base, runId, prompt })
  await prisma.agentRun.create({ data: { id: runId, userId: base.userId, novelId: base.novelId, sessionId: session.id,
    chapterId: base.chapterId, status: 'queued', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop',
    taskSpec: runtimeJson(JSON.parse(JSON.stringify(spec))).value, startRequest: { prompt } } })
  const source = await prisma.agentMessage.create({ data: { runId, sessionId: session.id, role: 'user', parts: [{ type: 'text', text: prompt }] } })
  const frozen = await prisma.$transaction(tx => freezeWritingScope(tx, { ...base, runId }, spec, prompt))
  await prisma.agentRun.update({ where: { id: runId }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(frozen))).value } })
  const root = await initializeDurableTask({ userId: base.userId, runId, sourceMessageId: source.id, tokenBudget })
  try { await work({ ...base, sessionId: session.id, runId, rootId: root.id, sourceMessageId: source.id, spec: frozen }) }
  finally { await prisma.agentChildExecutionGrant.deleteMany({ where: { parentRootId: root.id } }) }
}, undefined, undefined, options)

describe.runIf(available)('first writing workflow milestones are bounded persisted observations', () => {
  const tasks = [{ purpose: '推进原授权场景', entryState: {}, goal: '查找线索', obstacle: '门锁', choice: '绕路', cost: '时间', turn: '发现脚印', exitState: {},
    styleBudget: { description: 'low' as const, dialogue: 'medium' as const, rhetoric: 'low' as const } }]
  const context = (f: { userId: string; novelId: string; sessionId: string; chapterId: string; runId: string }): ToolContext => ({ ...f,
    callId: randomUUID(), mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium', signal: new AbortController().signal, emit: () => {} })
  const configuration = (tools: AgentTool[]) => ({ version: 1 as const, mode: 'build' as const, agentType: 'orchestrator' as const,
    creativeFreedom: 'balanced' as const, qualityMode: 'premium' as const,
    model: { tier: 'speed' as const, provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high' as const, routeRevision: 'a'.repeat(64) },
    tools: tools.map(tool => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
    toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow' as const, alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] })

  it.each(['userId', 'novelId', 'runId'] as const)('a real hashed/reduced effect with foreign milestone %s fails closed', async field => writingFixture(async f => {
    const lease = await claim(f), args = { chapterId: f.chapterId, intentSummary: '修改本章' }
    await initializeExecutionState(lease, { configuration: configuration([storyCompilerPrepareTool]), snapshot: { version: 1, turn: 0, nextOperationSequence: 0,
      checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '修改本章' },
        { role: 'assistant', content: null, toolCalls: [{ id: 'prepare', name: 'story_compiler_prepare', arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
    const actual = storyCompilerPrepareTool.execute
    vi.spyOn(storyCompilerPrepareTool, 'execute').mockImplementationOnce(async (ctx, input) => {
      const result = await actual(ctx, input)
      if (!result.workflowMilestone) throw new Error('Expected authentic first milestone')
      return { ...result, workflowMilestone: { ...result.workflowMilestone, [field]: `foreign-${field}` } }
    })
    expect((await executeDurableToolStep(lease, new AbortController().signal)).kind).toBe('tool')
    const saved = await loadExecutionState(f.userId, f.runId)
    await expect(withRunLease(lease, tx => collectDurableToolEvidence(tx, f.rootId, saved.frame.revision)))
      .rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
  }), 15000)

  it('a native spawned child cannot expand compiler identity, and its failed receipt buys no child or parent workflow progress', async () => writingFixture(async f => {
    const parent = await claim(f), args = { tasks: [{ title: '原授权本章准备', brief: '只负责原任务本章的准备工作，保留原正文与所有检查预算，不新增章节授权。' }], mode: 'build', inherit: 'brief' }
    const cfg = configuration([taskSpawnTool, storyCompilerPrepareTool])
    const initial = await initializeExecutionState(parent, { configuration: cfg, snapshot: { version: 1, turn: 0, nextOperationSequence: 0,
      checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '修改本章' },
        { role: 'assistant', content: null, toolCalls: [{ id: 'spawn', name: 'task_spawn', arguments: JSON.stringify(args) }] }], successfulToolSignatures: [] } })
    const op = await prepareApprovedFixtureTool(parent, { expectedRevision: initial.frame.revision, expectedHash: initial.frame.snapshotHash },
      { key: `exec:${initial.frame.state.nextOperationSequence}`, action: 'task_spawn', callId: 'spawn', targetId: f.rootId, effectDomain: 'read', effectiveArgs: args,
        operationInput: { callId: 'spawn', args }, normalize: raw => taskSpawnTool.parameters.parse(raw) })
    const grant = await admitChildExecution(parent, { parentOperationId: op.operation.id, childIndex: 0, kind: 'spawned', role: 'orchestrator',
      name: args.tasks[0].title, prompt: args.tasks[0].brief,
      // Match runtime-child-tools' native spawned contract construction. The
      // admitted blob remains frozen; unsupported compiler identity fails
      // closed instead of rewriting its run binding or adding child authority.
      spec: { ...buildTaskSpec({ runId: randomUUID(), novelId: f.novelId, chapterId: f.chapterId, prompt: args.tasks[0].brief }),
        scope: f.spec.scope, hardConstraints: f.spec.hardConstraints }, configuration: cfg,
      price: { version: 'credits-v1-exact', modelTier: 'speed', multiplierBps: 0 }, tokenCeiling: 500, turnCeiling: 1,
      roleTools: ['story_compiler_prepare'], messages: [{ role: 'user', content: args.tasks[0].brief }] })
    const child = await claim({ userId: f.userId, runId: grant.childRunId })
    const source = await loadExecutionState(f.userId, child.runId)
    await saveExecutionState(child, { expectedRevision: source.frame.revision, expectedHash: source.frame.snapshotHash, snapshot: { ...source.frame.state,
      messages: [...source.frame.state.messages, { role: 'assistant', content: null, toolCalls: [{ id: 'child-prepare', name: 'story_compiler_prepare',
        arguments: JSON.stringify({ chapterId: f.chapterId, intentSummary: '原授权本章准备' }) }] }] } })
    const result = await executeDurableToolStep(child, new AbortController().signal)
    expect(result).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'RUNTIME_SCOPE_MISMATCH' } })
    expect(result.kind === 'tool' ? result.result.workflowMilestone : undefined).toBeUndefined()
    const saved = await loadExecutionState(f.userId, child.runId)
    const childEvidence = await withRunLease(child, tx => collectDurableToolEvidence(tx, child.taskRootId, saved.frame.revision))
    // Failed native operations have an observation receipt, not an
    // effect.committed event; collectDurableToolEvidence rightly excludes them.
    const failed = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: child.taskRootId, action: 'story_compiler_prepare', status: 'failed' }, include: { effectReceipt: true } })
    expect(failed.effectReceipt?.result).toMatchObject({ outcome: 'failed', effectApplied: false, code: 'RUNTIME_SCOPE_MISMATCH' })
    expect(runtimeJson(failed.effectReceipt!.result).hash).toBe(failed.effectReceipt!.resultHash)
    expect(childEvidence.effects).toEqual([]); expect(childEvidence.progressSequence).toBe('0')
    const parentState = await loadExecutionState(f.userId, f.runId)
    expect((await withRunLease(parent, tx => collectDurableToolEvidence(tx, f.rootId, parentState.frame.revision))).progressSequence).toBe('0')
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: { in: [f.rootId, child.taskRootId] } } } })).toBe(0)
  }), 15000)
  it('an already saved PREPARE can advance through first scenes and actual next-chapter body, without certifying delivery', async () => writingFixture(async f => {
    await claim(f)
    const old = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    const prepared = await prepareStoryCompilation({ ...f, chapterId: undefined, mode: 'premium', intentSummary: '写下一章', volumeDecision: { kind: 'continue', reason: '当前卷困局未收束，继续推进原故事阶段' } })
    expect(prepared.preparedFirstForTarget).toBe(true)
    const ctx = context(f)
    const scene = await sceneTaskBuildTool.execute(ctx, { compilationId: prepared.compilation.id, tasks })
    expect(scene.workflowMilestone).toEqual({ version: 1, userId: f.userId, novelId: f.novelId, runId: f.runId, targetOrderIndex: 2, phase: 'scenes' })
    expect(scene.requiredResult).toBeUndefined()
    const created = await chapterCreateTool.execute(ctx, { title: '第二章 足迹', position: 2 })
    expect(created.display?.kind).toBe('chapterRef')
    const chapter = await prisma.chapter.findFirstOrThrow({ where: { novelId: f.novelId, orderIndex: 2 } })
    await chapterWriteTool.execute({ ...ctx, callId: randomUUID() }, { chapterId: chapter.id, content: '林舟沿着墙边绕到门后，泥地上的脚印通向旧井。他停下脚步，先检查井边的绳结。' })
    expect((await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).content).toContain('泥地上的脚印')
    const after = await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })
    // Existing chapter_create normalizes directory positions and touches their
    // updatedAt; every manuscript, revision and ownership field stays identical.
    expect(after).toEqual({ ...old, updatedAt: after.updatedAt })
    expect(await prisma.$transaction(tx => readCompletedWritingDelivery(tx, f))).toBeNull()
    expect((await sceneTaskBuildTool.execute(ctx, { compilationId: prepared.compilation.id, tasks })).workflowMilestone).toBeUndefined()
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
  }, undefined, '写下一章'), 15000)

  it.each(['prepare', 'scenes'] as const)('%s rollback preserves the genuinely first opportunity', async phase => writingFixture(async f => {
    await claim(f)
    const ctx = context(f)
    if (phase === 'prepare') {
      await expect(prisma.$transaction(async tx => { await storyCompilerPrepareTool.execute({ ...ctx, transaction: tx }, { chapterId: f.chapterId, intentSummary: '修改本章' }); throw new Error('first-prepare-rollback') })).rejects.toThrow('first-prepare-rollback')
      expect(await prisma.storyCompilation.count({ where: { runId: f.runId } })).toBe(0)
      expect((await storyCompilerPrepareTool.execute(ctx, { chapterId: f.chapterId, intentSummary: '修改本章' })).workflowMilestone?.phase).toBe('prepare')
    } else {
      const prepared = await prepareStoryCompilation({ ...f, mode: 'premium', intentSummary: '修改本章' })
      await expect(prisma.$transaction(async tx => { await sceneTaskBuildTool.execute({ ...ctx, transaction: tx }, { compilationId: prepared.compilation.id, tasks }); throw new Error('first-scenes-rollback') })).rejects.toThrow('first-scenes-rollback')
      expect(await prisma.sceneTask.count({ where: { compilationId: prepared.compilation.id } })).toBe(0)
      expect((await sceneTaskBuildTool.execute(ctx, { compilationId: prepared.compilation.id, tasks })).workflowMilestone?.phase).toBe('scenes')
    }
  }), 15000)

  it('reprepare, changed intent, replaced scenes and abandoned attempts preserve historical audit without another milestone or old counter admission', async () => writingFixture(async f => {
    await claim(f)
    const ctx = context(f)
    const first = await storyCompilerPrepareTool.execute(ctx, { chapterId: f.chapterId, intentSummary: '修改本章' })
    expect(first.workflowMilestone?.phase).toBe('prepare')
    const compilation = await prisma.storyCompilation.findFirstOrThrow({ where: { runId: f.runId } })
    await prisma.storyCompilation.update({ where: { id: compilation.id }, data: { validation: { checkRounds: 3, autoRepairRounds: 1 } } })
    expect((await sceneTaskBuildTool.execute(ctx, { compilationId: compilation.id, tasks })).workflowMilestone?.phase).toBe('scenes')
    expect((await sceneTaskBuildTool.execute(ctx, { compilationId: compilation.id, tasks: [{ ...tasks[0], purpose: '同目标不同摘要' }] })).workflowMilestone).toBeUndefined()
    const archivedValidation = (await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilation.id } })).validation
    expect((await storyCompilerPrepareTool.execute(ctx, { chapterId: f.chapterId, intentSummary: '换摘要仍同一任务' })).workflowMilestone).toBeUndefined()
    const replacement = await prisma.storyCompilation.findFirstOrThrow({ where: { runId: f.runId, status: 'active' } })
    expect(replacement.id).not.toBe(compilation.id)
    expect(replacement.validation ?? {}).not.toHaveProperty('checkRounds')
    expect(replacement.validation ?? {}).not.toHaveProperty('autoRepairRounds')
    expect((await sceneTaskBuildTool.execute(ctx, { compilationId: replacement.id, tasks })).workflowMilestone).toBeUndefined()
    expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: compilation.id } })).toMatchObject({ status: 'abandoned', validation: archivedValidation })
    const reviewed = await persistCurrentContinuityReport({ ...f, compilationId: replacement.id, expectedChapterRevision: 1, opinions: [] })
    expect(reviewed.result).toMatchObject({ reviewCompleted: true })
    expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: replacement.id } })).validation).toMatchObject({ independentCheck: 'complete', checkedRevision: 1 })
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
    expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
  }), 15000)

  it('concurrent prepare and scene saves serialize one first observation per phase', async () => writingFixture(async f => {
    await claim(f)
    const ctx = context(f)
    const preparations = await Promise.all([1, 2].map(() => storyCompilerPrepareTool.execute(ctx, { chapterId: f.chapterId, intentSummary: '修改本章' })))
    expect(preparations.filter(item => item.workflowMilestone).length).toBe(1)
    const compilation = await prisma.storyCompilation.findFirstOrThrow({ where: { runId: f.runId, status: 'active' } })
    const scenes = await Promise.all([1, 2].map(() => sceneTaskBuildTool.execute(ctx, { compilationId: compilation.id, tasks })))
    expect(scenes.filter(item => item.workflowMilestone).length).toBe(1)
    expect(await prisma.sceneTask.count({ where: { compilationId: compilation.id } })).toBe(1)
  }), 15000)

  it('resumed root consumes only the missing first scene milestone with the current run identity', async () => writingFixture(async f => {
    const lease = await claim(f)
    const prepared = await prepareStoryCompilation({ ...f, mode: 'premium', intentSummary: '修改本章' })
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) }, tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, messages: [{ role: 'user', content: '修改本章' }], successfulToolSignatures: [] } })
    await pauseDurableTask(f.userId, f.runId)
    const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
    const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
    await claim({ userId: f.userId, runId: resumed.run.id })
    const ctx = context({ ...f, runId: resumed.run.id })
    expect((await sceneTaskBuildTool.execute(ctx, { compilationId: prepared.compilation.id, tasks })).workflowMilestone)
      .toMatchObject({ runId: resumed.run.id, phase: 'scenes' })
    expect((await storyCompilerPrepareTool.execute(ctx, { chapterId: f.chapterId, intentSummary: '继续同一任务' })).workflowMilestone).toBeUndefined()
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
  }), 15000)
})

describe.runIf(available)('durable compiler dispatch', () => {
  for (const scenario of ['chain', 'resume', 'prepare-gap', 'scene-gap', 'bridge-gap', 'replay', 'stale', 'foreign', 'missing', 'approval-denied', 'commit', 'commit-gap', 'commit-no-quality', 'commit-stale', 'commit-retain'] as const) it(`${scenario} preserves compilation identity and atomic effects`, { timeout: DURABLE_FULL_CHAIN_TEST_TIMEOUT_MS }, async ({ signal }) => {
    const lifecycle = createDurableTestLifecycle(signal, entry => console.info('[durable-compiler-stage]', JSON.stringify(entry)))
    try { await (scenario === 'chain' ? writingFixture : fixture)(async f => {
      vi.spyOn(storyMemory, 'processMemoryExtractionJob').mockResolvedValue(undefined)
      let lease = await claim(f)
      const prepareArgs = { chapterId: f.chapterId, intentSummary: '先准备本章，然后构建场景并写入' }
      let foreignId: string | undefined
      if (scenario === 'foreign') {
        const otherSession = await prisma.agentSession.create({ data: { userId: f.userId, novelId: f.novelId, title: '其他任务' } })
        const prompt = '修改第一章'
        const other = await prisma.agentRun.create({ data: { sessionId: otherSession.id, userId: f.userId, novelId: f.novelId, chapterId: f.chapterId, mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'queued', engine: 'loop', startRequest: { prompt } } })
        const otherSpec = await prisma.$transaction(tx => freezeWritingScope(tx, { ...f, runId: other.id }, buildTaskSpec({ ...f, runId: other.id, prompt }), prompt))
        await prisma.agentRun.update({ where: { id: other.id }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(otherSpec))).value } })
        foreignId = (await prepareStoryCompilation({ ...f, runId: other.id, mode: 'balanced', intentSummary: '其他任务' })).compilation.id
      }
      const state = { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] }
      const sceneArgs = { ...(foreignId ? { compilationId: foreignId } : {}), tasks: [{ purpose: '推进场景', entryState: state, goal: '寻找线索', obstacle: '门已上锁', choice: '绕路', cost: '耗费时间', turn: '发现脚印', exitState: state,
        styleBudget: { description: 'low', dialogue: 'medium', rhetoric: 'low' } }] }
      const tools = [storyCompilerPrepareTool, sceneTaskBuildTool, chapterBridgeGetTool, chapterReadTool, chapterWriteTool, chapterBridgeCommitTool]
      const retained = [{ source: 'quality', reportId: randomUUID(), findingId: randomUUID(), reason: '保留当前停顿，不增加无依据动作。' }]
      const calls = [...(scenario === 'missing' ? [] : [{ id: 'prepare', name: 'story_compiler_prepare', arguments: JSON.stringify(prepareArgs) }]),
        { id: 'scene', name: 'scene_task_build', arguments: JSON.stringify(sceneArgs) },
        { id: 'bridge', name: 'chapter_bridge_get', arguments: '{}' },
        ...(scenario === 'stale' ? [{ id: 'scene-after-read', name: 'scene_task_build', arguments: JSON.stringify(sceneArgs) }] : []),
        { id: 'read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: f.chapterId }) },
        { id: 'write', name: 'chapter_write', arguments: JSON.stringify({ chapterId: f.chapterId, content: '他绕过锁门，在墙根发现了脚印。' }) },
        ...(scenario.startsWith('commit') ? [{ id: 'refresh', name: 'chapter_bridge_get', arguments: '{}' }, { id: 'commit', name: 'chapter_bridge_commit', arguments: scenario === 'commit-retain' ? JSON.stringify({ retainedFindings: JSON.stringify(retained) }) : '{}' }, { id: 'commit-again', name: 'chapter_bridge_commit', arguments: scenario === 'commit-retain' ? JSON.stringify({ retainedFindings: retained }) : '{}' }] : [])]
      const initialized = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
        toolAuthority: tools.map(tool => ({ name: tool.name, permission: scenario === 'approval-denied' ? 'ask' : 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '准备本章并写入' }, { role: 'assistant', content: null, toolCalls: calls }], successfulToolSignatures: [] } })
      const step = () => lifecycle.phase('step', () => executeDurableToolStep(lease, signal))
      if (scenario === 'approval-denied') {
        const waiting = await step()
        if (waiting.kind !== 'waiting_approval') throw new Error('Expected approval')
        await resolveDurableApproval({ userId: f.userId, runId: f.runId, requestId: waiting.approvalId, callId: 'prepare', approved: false, alwaysAllow: false })
        expect(await step()).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
        expect(await prisma.storyCompilation.count({ where: { runId: f.runId } })).toBe(0)
        return
      }
      const injectRollback = () => {
        const original = runtimeOperations.commitOperationEffect
        vi.spyOn(runtimeOperations, 'commitOperationEffect').mockImplementationOnce((token, id, hash, work) => original(token, id, hash, async tx => { await work(tx); throw new Error('fixture-compiler-rollback') }))
      }
      if (scenario === 'prepare-gap') {
        injectRollback()
        await expect(step()).rejects.toThrow('fixture-compiler-rollback')
        expect(await prisma.storyCompilation.count({ where: { runId: f.runId } })).toBe(0)
      }
      const prepared = await step()
      if (scenario === 'missing') {
        expect(prepared).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
        expect(await prisma.sceneTask.count({ where: { novelId: f.novelId } })).toBe(0)
        return
      }
      if (prepared.kind !== 'tool' || prepared.result.display?.kind !== 'storyCompiler') throw new Error('Expected compilation')
      const id = prepared.result.display.compilationId!
      let prepareProgress = '0'
      if (scenario === 'chain') {
        expect(prepared.result.workflowMilestone).toMatchObject({ runId: f.runId, phase: 'prepare', targetOrderIndex: 1 })
        expect(prepared.result.requiredResult).toBeUndefined()
        const saved = await loadExecutionState(f.userId, lease.runId)
        const evidence = await withRunLease(lease, tx => collectDurableToolEvidence(tx, f.rootId, saved.frame.revision))
        expect(evidence.effects).toHaveLength(1)
        prepareProgress = evidence.progressSequence
        expect(BigInt(prepareProgress)).toBeGreaterThan(0n)
        expect(await prisma.$transaction(tx => readCompletedWritingDelivery(tx, f))).toBeNull()
      }
      if (scenario === 'replay') {
        const tool: AgentTool = { ...storyCompilerPrepareTool, execute: (ctx, args) => storyCompilerPrepareTool.execute(ctx, storyCompilerPrepareTool.parameters.parse(args)) }
        const ctx: ToolContext = { ...f, mode: 'build', callId: 'prepare', creativeFreedom: 'balanced', qualityMode: 'premium', signal: new AbortController().signal, emit: () => {},
          durableCompiler: { lease, cursor: { expectedRevision: initialized.frame.revision, expectedHash: initialized.frame.snapshotHash }, operationKey: `exec:${initialized.frame.state.nextOperationSequence}`, baseline: null } }
        expect(await executeDurableCompiler(ctx, tool, prepareArgs)).toEqual(prepared.result)
        expect(await prisma.storyCompilation.count({ where: { runId: f.runId } })).toBe(1)
      }
      if (scenario === 'resume') {
        await pauseDurableTask(f.userId, lease.runId)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: lease.runId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'scene-resume-worker')
      }
      if (scenario === 'stale') await prisma.storyCompilation.update({ where: { id }, data: { preparedContext: { changed: true } } })
      if (scenario === 'scene-gap') {
        injectRollback()
        await expect(step()).rejects.toThrow('fixture-compiler-rollback')
        expect(await prisma.sceneTask.count({ where: { compilationId: id } })).toBe(0)
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id } })).stage).toBe('prepare')
      }
      const scenes = await step()
      if (scenario === 'chain') {
        expect(scenes).toMatchObject({ kind: 'tool', result: { workflowMilestone: { runId: f.runId, phase: 'scenes', targetOrderIndex: 1 } } })
        const saved = await loadExecutionState(f.userId, lease.runId)
        const evidence = await withRunLease(lease, tx => collectDurableToolEvidence(tx, f.rootId, saved.frame.revision))
        expect(evidence.effects.map(item => item.action)).toEqual(['story_compiler_prepare', 'scene_task_build'])
        expect(BigInt(evidence.progressSequence)).toBeGreaterThan(BigInt(prepareProgress))
        expect(await prisma.$transaction(tx => readCompletedWritingDelivery(tx, f))).toBeNull()
      }
      if (scenario === 'stale' || scenario === 'foreign') {
        expect(scenes).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
        expect(await prisma.sceneTask.count({ where: { novelId: f.novelId } })).toBe(0)
        if (scenario === 'foreign') return
        await step() // Refresh the exact original compilation, not another task.
        expect(await step()).toMatchObject({ kind: 'tool', result: { display: { kind: 'storyCompiler', compilationId: id } } })
      } else {
        expect(scenes).toMatchObject({ kind: 'tool', result: { display: { kind: 'storyCompiler', compilationId: id } } })
        if (scenario === 'bridge-gap') {
          const reduction = vi.spyOn(runtimeReducer, 'reduceExecutionReceipt').mockRejectedValueOnce(new Error('fixture-bridge-disconnect'))
          await expect(step()).rejects.toThrow('fixture-bridge-disconnect')
          reduction.mockRestore()
          const where = { taskRootId: f.rootId, action: 'chapter_bridge_get' }
          const recorded = await prisma.agentOperation.findFirstOrThrow({ where, include: { effectReceipt: true } })
          expect(recorded.effectReceipt?.resultHash).toBeTruthy()
          const resumed = await step()
          expect(resumed).toMatchObject({ kind: 'recovered' })
          expect(resumed.kind === 'recovered' && resumed.frame.state.messages.at(-1))
            .toMatchObject({ role: 'tool', toolCallId: 'bridge', content: expect.stringContaining(id) })
          expect(await prisma.agentOperation.count({ where })).toBe(1)
        } else {
          expect(await step()).toMatchObject({ kind: 'tool', result: { display: { kind: 'storyCompiler', compilationId: id } } })
        }
      }
      await step(); await step()
      expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id } })).stage).toBe('write')
      expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: id } })).targetRevision).toBe(2)
      expect(await prisma.sceneTask.count({ where: { compilationId: id, status: 'writing' } })).toBe(1)
      if (scenario.startsWith('commit')) {
        await persistCurrentContinuityReport({ ...f, compilationId: id, opinions: [], expectedChapterRevision: 2, independentCheck: 'complete' })
        if (scenario !== 'commit-no-quality') await persistHumanityQualityReport({ ...f, compilationId: id, chapterRevision: 2,
          mode: 'balanced', criticComplete: true, criticFindings: [], deterministicFindings: [], deterministicMetrics: {} })
        if (scenario === 'commit-retain') {
          const report = await prisma.chapterQualityReport.findFirstOrThrow({ where: { compilationId: id }, orderBy: { createdAt: 'desc' } })
          await prisma.chapterQualityReport.update({ where: { id: report.id }, data: { id: retained[0].reportId } })
          await prisma.qualityFinding.create({ data: { id: retained[0].findingId, reportId: retained[0].reportId, userId: f.userId, novelId: f.novelId,
            source: 'critic', signal: 'emotion_grounding', severity: 'advisory', startOffset: 0, endOffset: 2,
            evidenceExcerpt: '他绕', evidenceHash: createHash('sha256').update('他绕').digest('hex'), explanation: '审美建议', suggestion: '增加动作', confidence: 0.9 } })
        }
        await step() // Save the validated compilation observation before COMMIT.
        if (scenario === 'commit-stale') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者在检查后保存的新正文。', revision: { increment: 1 } } })
        if (scenario === 'commit-gap') {
          injectRollback()
          await expect(step()).rejects.toThrow('fixture-compiler-rollback')
          expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id } })).status).toBe('active')
          expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novelId } })).toBe(0)
        }
        const committed = await step()
        if (scenario === 'commit-stale') {
          expect(committed).toMatchObject({ kind: 'tool', result: { summary: '章节已提交' } })
          expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id } })).status).toBe('completed')
          expect(await prisma.chapter.findUniqueOrThrow({ where: { id: f.chapterId } })).toMatchObject({ content: '作者在检查后保存的新正文。' })
        } else {
          expect(committed).toMatchObject({ kind: 'tool', result: { summary: '章节已提交' } })
          if (scenario === 'commit-no-quality') {
            expect(await prisma.chapterQualityReport.count({ where: { compilationId: id } })).toBe(0)
            expect(await prisma.$transaction(tx => readChapterReviewReadiness(tx, f, id))).toMatchObject({ quality: 'missing' })
          }
          if (scenario === 'commit-retain') {
            const operation = await prisma.agentOperation.findFirstOrThrow({ where: { taskRootId: f.rootId, action: 'chapter_bridge_commit' }, orderBy: { createdAt: 'desc' } })
            expect(operation.inputSnapshot).toMatchObject({ input: { args: { retainedFindings: retained } } })
            expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id } })).validation).toMatchObject({ retainedReviewDecision: { findings: retained } })
          }
          const memories = await prisma.projectMemoryEntry.findMany({ where: { novelId: f.novelId }, include: { evidence: true } })
          expect(memories.map(item => item.memoryType).sort()).toEqual(['chapterSummary', 'sceneState'])
          for (const memory of memories) expect(memory).toMatchObject({ status: 'inferred', reviewStatus: 'none', sourceChapterId: f.chapterId,
            evidence: expect.arrayContaining([expect.objectContaining({ sourceType: 'chapter', sourceId: f.chapterId, revision: 2 })]) })
          const count = memories.length
          expect(count).toBe(2)
          expect(await step()).toMatchObject({ kind: 'tool', result: { summary: '章节已提交' } })
          expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novelId } })).toBe(count)
        }
      }
      const events = await publishDurableEvents(f.userId, lease.runId)
      expect(events.filter(event => event.type === 'tool.result' && event.toolName === 'scene_task_build')).toMatchObject(scenario === 'stale' ? [{ ok: false }, { ok: true }] : [{ ok: true }])
    }, undefined, undefined, { lifecycle })
    } finally { lifecycle.dispose() }
  })
})

describe.runIf(available)('compiler transaction and root continuity', () => {
  it.each(['prepare-rollback', 'scenes-rollback', 'resume'] as const)('%s keeps compilation, bridge and scenes consistent', async scenario => {
    await fixture(async f => {
      const initialLease = await claim(f)
      await initializeExecutionState(initialLease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [], toolAuthority: [], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '同一个章节任务' }], successfulToolSignatures: [] } })
      const input = { userId: f.userId, novelId: f.novelId, runId: f.runId, chapterId: f.chapterId, mode: 'balanced' as const, intentSummary: '同一个章节任务' }
      const original = await prepareStoryCompilation(input)
      if (scenario === 'prepare-rollback') {
        await expect(prisma.$transaction(async tx => { await prepareStoryCompilation(input, tx); throw new Error('fixture-prepare-rollback') })).rejects.toThrow('fixture-prepare-rollback')
        expect(await prisma.storyCompilation.count({ where: { runId: f.runId } })).toBe(1)
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: original.compilation.id } })).status).toBe('active')
        expect(await prisma.chapterBridge.count({ where: { compilation: { runId: f.runId } } })).toBe(1)
        return
      }
      const state = { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] }
      const tasks = [{ purpose: '推进场景', entryState: state, goal: '寻找线索', obstacle: '门已上锁', choice: '绕路', cost: '耗费时间', turn: '发现脚印', exitState: state,
        styleBudget: { description: 'low' as const, dialogue: 'medium' as const, rhetoric: 'low' as const } }]
      if (scenario === 'scenes-rollback') {
        await expect(prisma.$transaction(async tx => { await saveSceneTasks({ ...input, compilationId: original.compilation.id, tasks }, tx); throw new Error('fixture-scenes-rollback') })).rejects.toThrow('fixture-scenes-rollback')
        expect(await prisma.sceneTask.count({ where: { compilationId: original.compilation.id } })).toBe(0)
        expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: original.compilation.id } })).stage).toBe('prepare')
        await saveSceneTasks({ ...input, compilationId: original.compilation.id, tasks })
        expect(await prisma.sceneTask.count({ where: { compilationId: original.compilation.id } })).toBe(1)
        return
      }
      await saveSceneTasks({ ...input, compilationId: original.compilation.id, tasks })
      const otherSession = await prisma.agentSession.create({ data: { userId: f.userId, novelId: f.novelId, title: '同作品另一任务窗口' } })
      const prompt = '修改第一章'
      const other = await prisma.agentRun.create({ data: { userId: f.userId, novelId: f.novelId, sessionId: otherSession.id, chapterId: f.chapterId,
        mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'queued', engine: 'loop', startRequest: { prompt } } })
      const otherSpec = await prisma.$transaction(tx => freezeWritingScope(tx, { ...f, runId: other.id }, buildTaskSpec({ ...f, runId: other.id, prompt }), prompt))
      await prisma.agentRun.update({ where: { id: other.id }, data: { taskSpec: runtimeJson(JSON.parse(JSON.stringify(otherSpec))).value } })
      const otherCompilation = await prepareStoryCompilation({ ...input, runId: other.id })
      await pauseDurableTask(f.userId, f.runId)
      const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: f.runId, type: 'run.paused' } })
      const resumed = await resumeDurableTask({ userId: f.userId, runId: f.runId, pauseEventId: pause.id })
      const lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'compiler-resume-worker')
      const result = await withRunLease(lease, tx => recordStoryCompilerWrite({ ...input, runId: resumed.run.id, chapterOrderIndex: 1, chapterRevision: 1 }, tx))
      expect(result).toEqual({ compilationId: original.compilation.id, stage: 'write' })
      expect((await prisma.sceneTask.findFirstOrThrow({ where: { compilationId: original.compilation.id } })).status).toBe('writing')
      expect((await prisma.chapterBridge.findUniqueOrThrow({ where: { compilationId: original.compilation.id } })).targetRevision).toBe(1)
      await withRunLease(lease, tx => prepareStoryCompilation({ ...input, runId: resumed.run.id }, tx))
      expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: original.compilation.id } })).status).toBe('abandoned')
      expect((await prisma.storyCompilation.findUniqueOrThrow({ where: { id: otherCompilation.compilation.id } })).status).toBe('active')
    })
  })
})

describe.runIf(available)('传统任务待办快照', () => {
  it('较新副本覆盖旧消息，续跑继承但新任务不串用，作者结束保持取消语义', async () => {
    await fixture(async f => {
      const original = await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })
      const createLegacy = (id: string, taskSpec: typeof f.spec, offset: number) => prisma.agentRun.create({ data: {
        id, userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, engine: 'loop', runtimeProtocolVersion: 0,
        mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'completed',
        taskSpec, createdAt: new Date(original.createdAt.getTime() + offset),
      } })
      const firstId = randomUUID()
      const spec = buildTaskSpec({ runId: firstId, novelId: f.novelId, chapterId: f.chapterId, prompt: '检查本章并报告' })
      await createLegacy(firstId, spec, 100)
      const pending = withTodoIds([{ content: '检查正文', status: 'in_progress' }, { content: '保存报告', status: 'pending' }])
      const done = pending.map(item => ({ ...item, status: 'completed' as const }))
      await prisma.agentMessage.create({ data: { sessionId: f.sessionId, runId: firstId, role: 'assistant', createdAt: new Date(100),
        parts: runtimeJson([{ type: 'tool-call', toolName: 'todo_write', status: 'success', display: { kind: 'todoList', items: pending } }]).value } })
      await prisma.agentArtifact.create({ data: { runId: firstId, artifactType: 'chapterPlan', title: '待办', content: JSON.stringify(done), metadata: { todoList: true }, updatedAt: new Date(200) } })
      expect(await loadCurrentTodoSnapshot(f.userId, f.sessionId)).toEqual({ runId: firstId, taskId: spec.id, items: done })
      const continuationId = randomUUID()
      await createLegacy(continuationId, spec, 200)
      expect(await loadCurrentTodoSnapshot(f.userId, f.sessionId)).toEqual({ runId: continuationId, taskId: spec.id, items: done })
      const freshId = randomUUID()
      const fresh = buildTaskSpec({ runId: freshId, novelId: f.novelId, chapterId: f.chapterId, prompt: '询问其他问题' })
      await createLegacy(freshId, fresh, 300)
      expect(await loadCurrentTodoSnapshot(f.userId, f.sessionId)).toEqual({ runId: freshId, taskId: fresh.id, items: [] })
      const cancelled = pending.map(item => ({ ...item, status: 'cancelled' as const, reason: '作者结束' }))
      await prisma.agentRun.update({ where: { id: freshId }, data: { usage: { authorEnded: { fulfilled: false, todoItems: cancelled } } } })
      expect((await loadCurrentTodoSnapshot(f.userId, f.sessionId))?.items).toEqual(cancelled)
      expect(await loadCurrentTodoSnapshot('another-user', f.sessionId)).toBeNull()
    })
  })
})

describe.runIf(available)('completed next-chapter existing plan reconciliation', () => {
  it.each(['ordinary', 'exact'] as const)('%s advances commit / extra check / original todo ids without another paid review', async presentation => fixture(async f => {
    let lease = await claim(f)
    const ctx: ToolContext = { ...f, chapterId: undefined, callId: randomUUID(), mode: 'build', creativeFreedom: 'balanced', qualityMode: 'balanced',
      signal: new AbortController().signal, emit: () => {} }
    const creation = [{ content: '写完下一章', status: 'in_progress' as const }, { content: '检查并提交本章', status: 'pending' as const }]
    const tools: AgentTool[] = [todoWriteTool, chapterBridgeGetTool, chapterBridgeCommitTool, qualityAnalyzeTool, chapterReadTool, chapterWriteTool]
    await initializeExecutionState(lease, { configuration: { version: 1, mode: 'build', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'balanced',
      model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
      tools: tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } })),
      toolAuthority: tools.map(tool => ({ name: tool.name, permission: 'allow', alwaysConfirm: false, dangerous: false })), protectedChapterIds: [], pinnedSkillVersions: [] },
      snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null, successfulToolSignatures: [],
        messages: [{ role: 'user', content: '写下一章。' }, { role: 'assistant', content: null, toolCalls: [
          { id: 'plan', name: 'todo_write', arguments: JSON.stringify({ items: creation }) },
        ] }] } })
    const step = () => executeDurableToolStep(lease, new AbortController().signal)
    const created = await step()
    expect(created).toMatchObject({ kind: 'tool', result: { display: { kind: 'todoList', items: creation.map(item => ({ ...item, id: expect.any(String) })) } } })
    if (created.kind !== 'tool' || created.result.display?.kind !== 'todoList') throw Error('Expected a real initial todo receipt')
    const initial = created.result.display.items.map((item, index) => ({ ...item, status: index === 0 ? 'completed' as const : 'in_progress' as const }))
    const prepared = await prepareStoryCompilation({ ...f, chapterId: undefined, mode: 'balanced', intentSummary: '写下一章',
      volumeDecision: { kind: 'continue', reason: '当前卷故事尚未收束' } })
    const compilationId = prepared.compilation.id
    await sceneTaskBuildTool.execute(ctx, { compilationId, tasks: [{ purpose: '寻找线索', entryState: {}, goal: '看清脚印', obstacle: '门锁',
      choice: '绕路', cost: '时间', turn: '发现脚印', exitState: {}, styleBudget: { description: 'low', dialogue: 'low', rhetoric: 'low' } }] })
    await chapterCreateTool.execute(ctx, { title: '第二章 足迹', position: 2 })
    const chapter = await prisma.chapter.findFirstOrThrow({ where: { novelId: f.novelId, orderIndex: 2 } })
    await chapterWriteTool.execute({ ...ctx, callId: randomUUID() }, { chapterId: chapter.id, content: '林舟绕到门后，墙根的脚印一直通向旧井。他蹲下检查绳结，决定先绕开井口。' })
    const savedChapter = await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })
    await persistCurrentContinuityReport({ ...f, compilationId, opinions: [], expectedChapterRevision: savedChapter.revision, independentCheck: 'complete' })
    await persistHumanityQualityReport({ ...f, chapterId: chapter.id, compilationId, chapterRevision: savedChapter.revision,
      mode: 'balanced', criticComplete: true, criticFindings: [], deterministicFindings: [], deterministicMetrics: {} })
    const baseline = await loadExecutionState(f.userId, lease.runId)
    await saveExecutionState(lease, { expectedRevision: baseline.frame.revision, expectedHash: baseline.frame.snapshotHash,
      snapshot: { ...baseline.frame.state, messages: [...baseline.frame.state.messages, { role: 'assistant', content: null, toolCalls: [
        { id: 'progress', name: 'todo_write', arguments: JSON.stringify({ items: initial }) },
        { id: 'observe', name: 'chapter_bridge_get', arguments: JSON.stringify({ compilationId }) },
        { id: 'commit', name: 'chapter_bridge_commit', arguments: JSON.stringify({ compilationId }) },
        { id: 'extra-check', name: 'quality_analyze', arguments: JSON.stringify({ compilationId }) },
        { id: 'read-facts', name: 'chapter_read', arguments: JSON.stringify({ chapterId: chapter.id }) },
        { id: 'sync', name: 'todo_write', arguments: JSON.stringify({ items: initial.map(item => ({ ...item, status: 'completed' })) }) },
        { id: 'after-sync-check', name: 'quality_analyze', arguments: JSON.stringify({ compilationId }) },
        { id: 'after-sync-write', name: 'chapter_write', arguments: JSON.stringify({ chapterId: chapter.id, content: 'This repeated rewrite must not be applied.' }) },
        { id: 'after-sync-read', name: 'chapter_read', arguments: JSON.stringify({ chapterId: chapter.id }) },
      ] }] } })
    const fetcher = vi.fn(() => { throw Error('A current report must be reused; reconciliation must not pay for another check') })
    vi.stubGlobal('fetch', fetcher)
    expect(await step()).toMatchObject({ kind: 'tool', result: { display: { kind: 'todoList', items: initial } } })
    expect(await step()).toMatchObject({ kind: 'tool' })
    expect(await step()).toMatchObject({ kind: 'tool', result: { summary: '章节已提交' } })
    const completed = await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })
    const proof = await prisma.$transaction(tx => readWritingTodoSyncDelivery(tx, { ...f, runId: lease.runId }, f.spec))
    expect(proof?.chapters.map(item => item.id)).toEqual([chapter.id])
    const reports = await prisma.chapterQualityReport.findMany({ where: { compilationId }, orderBy: { id: 'asc' } })
    const before = await loadExecutionState(f.userId, lease.runId)
    expect(await step()).toMatchObject({ kind: 'context' })
    const deferred = await loadExecutionState(f.userId, lease.runId)
    expect(deferred.frame.state.nextOperationSequence).toBe(before.frame.state.nextOperationSequence)
    expect(deferred.frame.state.messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'extra-check', content: expect.stringContaining('not dispatched') })
    expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'quality_analyze' } })).toBe(0)
    // A restart retains the next call and original plan; readonly facts remain usable.
    await pauseDurableTask(f.userId, lease.runId)
    const paused = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { taskRootId: f.rootId, type: 'run.paused' }, orderBy: { sequence: 'desc' } })
    const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: paused.id })
    lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'todo-reconcile-restart')
    expect(await step()).toMatchObject({ kind: 'tool', result: { observedState: { kind: 'chapter', id: chapter.id } } })
    const pending = await loadExecutionState(f.userId, lease.runId)
    expect(await withRunLease(lease, tx => readDurableTodoItems(tx, f.rootId, pending.frame.revision))).toEqual(initial)
    expect(await step()).toMatchObject({ kind: 'tool', result: { display: { kind: 'todoList', items: initial.map(item => ({ ...item, status: 'completed' })) } } })
    const synced = await loadExecutionState(f.userId, lease.runId)
    expect(await withRunLease(lease, tx => readDurableTodoItems(tx, f.rootId, synced.frame.revision))).toEqual(initial.map(item => ({ ...item, status: 'completed' })))
    expect(await step()).toMatchObject({ kind: 'context' })
    expect(await step()).toMatchObject({ kind: 'context' })
    const afterRepeats = await loadExecutionState(f.userId, lease.runId)
    expect(afterRepeats.frame.state.nextOperationSequence).toBe(synced.frame.state.nextOperationSequence)
    expect(await step()).toMatchObject({ kind: 'tool', result: { observedState: { kind: 'chapter', id: chapter.id } } })
    expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: { in: ['quality_analyze', 'chapter_write'] } } })).toBe(0)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapter.id } })).toEqual(completed)
    expect(await prisma.chapterQualityReport.findMany({ where: { compilationId }, orderBy: { id: 'asc' } })).toEqual(reports)
    expect(await prisma.agentOperation.count({ where: { taskRootId: f.rootId, action: 'chapter_bridge_commit' } })).toBe(1)
    expect(await prisma.agentProviderAttempt.count({ where: { operation: { action: { not: 'fixture_model_turn' }, taskRootId: f.rootId } } })).toBe(0)
    expect(await prisma.creditLedgerEntry.count({ where: await toolFixtureLedgerWhere(f.userId, { userId: f.userId }) })).toBe(0)
    const events = await publishDurableEvents(f.userId, lease.runId, 200)
    expect(events.filter(event => event.type === 'tool.deferred')).toMatchObject([
      { callId: 'extra-check', toolName: 'quality_analyze', execution: 'not_dispatched' },
      { callId: 'after-sync-check', toolName: 'quality_analyze', execution: 'not_dispatched' },
      { callId: 'after-sync-write', toolName: 'chapter_write', execution: 'not_dispatched' },
    ])
    expect(events.filter(event => event.type === 'tool.result' && event.toolName === 'quality_analyze')).toEqual([])
    expect(await advanceDurableWritingDelivery(lease)).toEqual(presentation === 'ordinary' ? null : expect.objectContaining({ state: expect.objectContaining({ phase: 'idle' }) }))
    expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: lease.runId } })).status).not.toBe('completed')
    expect(fetcher).not.toHaveBeenCalled()
  }, undefined, presentation === 'ordinary' ? '写下一章。' : '写下一章。只输出标题和正文。', { freezeWriting: true }), 30000)
})

describe.runIf(available)('durable task todos', () => {
  it.each(['build', 'plan', 'review', 'late', 'empty', 'single', 'replay', 'corrupt', 'rollback', 'isolation', 'resume', 'cancelled', 'pending-snapshot'] as const)('%s keeps task progress in confirmed receipts', async scenario => {
    await fixture(async f => {
      let lease = await claim(f)
      const mode = scenario === 'plan' || scenario === 'review' ? scenario : 'build'
      const initial = withTodoIds([{ content: '步骤一', status: 'in_progress' }, { content: '步骤二', status: 'pending' }])
      // Creation has no server-issued IDs yet; subsequent calls use the receipt IDs.
      const creation = initial.map(({ content, status }) => ({ content, status }))
      const args = { items: scenario === 'late' ? creation.map(item => ({ ...item, status: 'completed' })) : scenario === 'empty' ? [] : scenario === 'single' ? creation.slice(0, 1) : creation }
      const ignored = ['late', 'empty', 'single'].includes(scenario)
      const initialized = await initializeExecutionState(lease, { configuration: { version: 1, mode, agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: 'todo_write', description: todoWriteTool.description, parameters: z.toJSONSchema(todoWriteTool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: 'todo_write', permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [f.chapterId], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '分两步处理本章' }, { role: 'assistant', content: null, toolCalls: [
            { id: 'todo-first', name: 'todo_write', arguments: JSON.stringify(args) },
            { id: 'todo-next', name: 'todo_write', arguments: JSON.stringify({ items: scenario === 'cancelled' ? initial.map(item => ({ ...item, status: 'cancelled', reason: '重复清单，剩余项不再执行' })) : [{ ...initial[0], status: 'completed' }] }) },
          ] }], successfulToolSignatures: [] } })
      let otherArtifact: { id: string; content: string } | undefined
      if (scenario === 'isolation') {
        const runId = randomUUID(), sourceMessageId = randomUUID()
        const spec = buildTaskSpec({ runId, novelId: f.novelId, chapterId: f.chapterId, prompt: '另一个任务' })
        await prisma.agentRun.create({ data: { id: runId, userId: f.userId, novelId: f.novelId, sessionId: f.sessionId, status: 'queued', mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', engine: 'loop', taskSpec: JSON.parse(JSON.stringify(spec)) } })
        await prisma.agentMessage.create({ data: { id: sourceMessageId, runId, sessionId: f.sessionId, role: 'user', parts: [{ type: 'text', text: '另一个任务' }] } })
        await initializeDurableTask({ userId: f.userId, runId, sourceMessageId })
        otherArtifact = await prisma.agentArtifact.create({ data: { runId, artifactType: 'chapterPlan', title: '旧清单', content: JSON.stringify([{ content: '旧任务已完成', status: 'completed' }]), metadata: { todoList: true } } })
      }
      if (scenario === 'rollback') {
        const original = runtimeOperations.commitOperationEffect
        vi.spyOn(runtimeOperations, 'commitOperationEffect').mockImplementationOnce((token, id, hash, work) => original(token, id, hash, async tx => { await work(tx); throw new Error('fixture-effect-rollback') }))
        await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toThrow('fixture-effect-rollback')
        expect(await prisma.agentArtifact.count({ where: { runId: f.runId } })).toBe(0)
        expect(await prisma.agentEffectReceipt.count({ where: { operation: { taskRootId: f.rootId } } })).toBe(0)
      }
      const first = await executeDurableToolStep(lease, new AbortController().signal)
      expect(first.kind).toBe('tool')
      const artifact = await prisma.agentArtifact.findFirst({ where: { runId: f.runId } })
      expect(Boolean(artifact)).toBe(!ignored)
      if (ignored) {
        if (first.kind === 'tool') expect(first.result.outcome === 'failed').toBe(scenario !== 'empty')
        expect((await loadCurrentTodoSnapshot(f.userId, f.sessionId))?.items).toEqual([])
        return
      }
      expect(JSON.parse(artifact!.content)).toEqual(initial)
      if (scenario === 'replay') {
        const ctx: ToolContext = { ...f, mode, callId: 'todo-first', creativeFreedom: 'balanced', qualityMode: 'premium', signal: new AbortController().signal, emit: () => {},
          durableTask: { lease, operationKey: `exec:${initialized.frame.state.nextOperationSequence}`, cursor: { expectedRevision: initialized.frame.revision, expectedHash: initialized.frame.snapshotHash } } }
        expect(await executeDurableTodo(ctx, args)).toEqual(first.kind === 'tool' ? first.result : undefined)
        expect((await prisma.agentArtifact.findUniqueOrThrow({ where: { id: artifact!.id } })).updatedAt).toEqual(artifact!.updatedAt)
      }
      if (scenario === 'corrupt') {
        const receipt = await prisma.agentEffectReceipt.findFirstOrThrow({ where: { operation: { taskRootId: f.rootId } } })
        await prisma.agentEffectReceipt.update({ where: { operationId: receipt.operationId }, data: { resultHash: '0'.repeat(64) } })
        await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
        return
      }
      // A stale/corrupt display copy must not become the authoritative prior list.
      await prisma.agentArtifact.update({ where: { id: artifact!.id }, data: { content: 'stale UI copy' } })
      expect((await loadCurrentTodoSnapshot(f.userId, f.sessionId))?.items).toEqual(scenario === 'isolation' ? [] : initial)
      if (scenario === 'pending-snapshot') {
        const reduce = vi.spyOn(runtimeReducer, 'reduceExecutionReceipt').mockRejectedValueOnce(new Error('fixture-before-reduce'))
        await expect(executeDurableToolStep(lease, new AbortController().signal)).rejects.toThrow('fixture-before-reduce')
        expect((await loadCurrentTodoSnapshot(f.userId, f.sessionId))?.items).toEqual(initial)
        reduce.mockRestore()
      }
      if (scenario === 'resume') {
        await pauseDurableTask(f.userId, lease.runId)
        const pause = await prisma.agentExecutionOutbox.findFirstOrThrow({ where: { runId: lease.runId, type: 'run.paused' } })
        const resumed = await resumeDurableTask({ userId: f.userId, runId: lease.runId, pauseEventId: pause.id })
        lease = await claim({ userId: f.userId, runId: resumed.run.id }, 'todo-resume-worker')
      }
      await executeDurableToolStep(lease, new AbortController().signal)
      const expected = scenario === 'cancelled'
        ? initial.map(item => ({ ...item, status: 'cancelled', reason: '重复清单，剩余项不再执行' }))
        : [{ ...initial[0], status: 'completed' }, initial[1]]
      expect(JSON.parse((await prisma.agentArtifact.findUniqueOrThrow({ where: { id: artifact!.id } })).content)).toEqual(expected)
      if (scenario !== 'isolation') expect(await loadCurrentTodoSnapshot(f.userId, f.sessionId)).toEqual({ runId: lease.runId, taskId: f.rootId, items: expected })
      if (scenario === 'cancelled') {
        const own = await prepareStoryCompilation({ ...f, chapterId: f.chapterId, mode: 'balanced', intentSummary: '正文终态仍未提交' })
        const frame = (await loadExecutionState(f.userId, lease.runId)).frame
        const saved = await saveExecutionState(lease, { expectedRevision: frame.revision, expectedHash: frame.snapshotHash,
          snapshot: { ...frame.state, messages: [...frame.state.messages, { role: 'assistant', content: '已取消剩余清单。' }] } })
        const evidence = await collectDurableCompletionEvidence(lease, { expectedRevision: saved.revision, expectedHash: saved.snapshotHash })
        expect(evidence.snapshot).toMatchObject({ todos: expected, blockers: [] })
        expect(await prisma.storyCompilation.findUniqueOrThrow({ where: { id: own.compilation.id } })).toMatchObject({ status: 'active' })
        expect((await prisma.agentTaskRoot.findUniqueOrThrow({ where: { id: f.rootId } })).status).toBe('active')
      }
      if (otherArtifact) expect((await prisma.agentArtifact.findUniqueOrThrow({ where: { id: otherArtifact.id } })).content).toBe(otherArtifact.content)
      const receipts = await prisma.agentEffectReceipt.findMany({ where: { operation: { taskRootId: f.rootId } } })
      for (const receipt of receipts) expect(receipt.result).not.toHaveProperty('progress')
      expect(await prisma.agentArtifact.count({ where: { runId: f.runId } })).toBe(1)
      if (scenario === 'build') {
        const events = await publishDurableEvents(f.userId, lease.runId)
        expect(events.filter(event => event.type === 'tool.call')).toHaveLength(2)
        const finished = events.filter(event => event.type === 'tool.result')
        expect(finished).toHaveLength(2)
        expect(finished.at(-1)).toMatchObject({ ok: true, display: { kind: 'todoList', items: expected } })
      }
    })
  })
})

describe.runIf(available)('durable history observations', () => {
  it.each(['session_history_search', 'session_message_read', 'task_context_list', 'task_context_read', 'missing-message', 'missing-task'] as const)('%s freezes historical observations without importing authority', async scenario => {
    await fixture(async f => {
      const lease = await claim(f)
      const action = scenario === 'missing-message' ? 'session_message_read' : scenario === 'missing-task' ? 'task_context_read' : scenario
      const checked = <T,>(tool: AgentTool<T>): AgentTool => ({ ...tool, execute: (ctx, args) => tool.execute(ctx, tool.parameters.parse(args)) })
      const tool = [checked(sessionHistorySearchTool), checked(sessionMessageReadTool), checked(taskContextListTool), checked(taskContextReadTool)].find(item => item.name === action)!
      const raw = action === 'session_history_search' ? { mode: 'first_user_prompt' } : action === 'session_message_read' ? { messageId: scenario === 'missing-message' ? 'missing' : f.sourceMessageId }
        : action === 'task_context_read' ? { sessionId: scenario === 'missing-task' ? 'missing' : f.sessionId } : {}
      const normalize = (value: unknown) => Object.fromEntries(Object.entries(tool.parameters.parse(value) as Record<string, unknown>).filter(([, item]) => item !== undefined))
      const args = normalize(raw)
      const initialized = await initializeExecutionState(lease, { configuration: { version: 1, mode: 'review', agentType: 'orchestrator', creativeFreedom: 'balanced', qualityMode: 'premium',
        model: { tier: 'speed', provider: 'fixture', modelName: 'fixture', customModelId: null, reasoningEffort: 'high', routeRevision: 'a'.repeat(64) },
        tools: [{ type: 'function', function: { name: action, description: tool.description, parameters: z.toJSONSchema(tool.parameters, { io: 'input' }) } }],
        toolAuthority: [{ name: action, permission: 'allow', alwaysConfirm: false, dangerous: false }], protectedChapterIds: [], pinnedSkillVersions: [] },
        snapshot: { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
          messages: [{ role: 'user', content: '查阅历史记录，仅作为参考' }, { role: 'assistant', content: null, toolCalls: [{ id: 'history', name: action, arguments: JSON.stringify(raw) }] }], successfulToolSignatures: [] } })
      const result = await executeDurableToolStep(lease, new AbortController().signal)
      if (result.kind !== 'tool') throw new Error('Expected persisted history result')
      expect(result.result.outcome === 'failed').toBe(scenario.startsWith('missing'))
      await prisma.agentMessage.update({ where: { id: f.sourceMessageId }, data: { parts: [{ type: 'text', text: '改变了的历史消息' }] } })
      await prisma.agentSession.update({ where: { id: f.sessionId }, data: { title: '改变了的任务标题' } })
      const ctx: ToolContext = { ...f, callId: 'history', mode: 'review', creativeFreedom: 'balanced', qualityMode: 'premium', signal: new AbortController().signal, emit: () => {},
        toolAuthority: new Map([[action, { permission: 'allow', alwaysConfirm: false, dangerous: false }]]),
        durableRead: { lease, operationKey: `exec:${initialized.frame.state.nextOperationSequence}`, cursor: { expectedRevision: initialized.frame.revision, expectedHash: initialized.frame.snapshotHash } } }
      const replay = await executeDurableRead(ctx, action, args, normalize, async () => { throw new Error('Replay must not read changed history') })
      expect(replay).toEqual(result.result)
      expect((await loadExecutionState(f.userId, f.runId)).configuration).toEqual(initialized.configuration)
    })
  })
})
