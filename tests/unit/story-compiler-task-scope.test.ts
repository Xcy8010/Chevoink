import { currentReviewReadinessFixture } from '../helpers/current-review-readiness-fixture.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'
const db = vi.hoisted(() => ({
  volume: { findFirst: vi.fn() },
  novel: { findFirst: vi.fn() }, agentArtifact: { findMany: vi.fn() }, agentRun: { update: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), findFirstOrThrow: vi.fn(), findUniqueOrThrow: vi.fn() }, chapter: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  agentSession: { findFirst: vi.fn() }, agentChildExecutionGrant: { findUnique: vi.fn() }, agentMessage: { findFirst: vi.fn() }, chapterQualityReport: { findFirst: vi.fn(), findUnique: vi.fn() },
  storyCompilation: { findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn(), create: vi.fn() },
  chapterBridge: { findFirst: vi.fn(), update: vi.fn() }, sceneTask: { updateMany: vi.fn() }, agentGoalExecution: { findUnique: vi.fn() },
  aiUsageLog: { count: vi.fn() }, storyCharter: { findFirst: vi.fn() }, readerPromise: { findMany: vi.fn() }, projectMemoryEntry: { findMany: vi.fn() }, $transaction: vi.fn(), $queryRaw: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', async original => ({ ...await original<typeof import('../../api/lib/prisma.js')>(), prisma: db }))
vi.mock('../../api/lib/agent/writing-volume.js', async original => ({ ...await original<typeof import('../../api/lib/agent/writing-volume.js')>(), readWritingVolumeContext: vi.fn(async () => null) }))
vi.mock('../../api/lib/agent/writing-continuity-reference.js', async original => ({
  ...await original<typeof import('../../api/lib/agent/writing-continuity-reference.js')>(), readWritingContinuityReference: vi.fn(async () => null),
}))
import * as volumeData from '../../api/lib/data/volume.js'
import { createWritingTailVolume, assertExplicitWritingVolumePlacement, readWritingVolumeContext } from '../../api/lib/agent/writing-volume.js'
import { readWritingContinuityReference } from '../../api/lib/agent/writing-continuity-reference.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { buildStoryCompilerDigest, commitChapterBridge, compilationRunScope, prepareStoryCompilation, readPersistedWritingWorkflowMilestones } from '../../api/lib/agent/story-compiler.js'
import * as memory from '../../api/lib/agent/story-memory.js'
import { compilerContinuityCoverage } from '../../api/lib/agent/compiler-continuity-contract.js'
import { hasCommittedTaskChapter } from '../../api/lib/agent/humanity-quality.js'
import { chapterBridgeCommitTool, chapterBridgeGetTool, continuityValidateTool, storyCompilerPrepareTool } from '../../api/lib/agent/tools/story-compiler-tools.js'
import { activeChapterScope } from '../../api/lib/data/internal.js'
import { qualityAnalyzeTool } from '../../api/lib/agent/tools/humanity-quality-tools.js'

const ctx = { userId: 'u', novelId: 'n', runId: 'new-run', sessionId: 'session', chapterId: 'old31', callId: 'call', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'balanced', signal: new AbortController().signal, emit: vi.fn() } as ToolContext
const spec = (prompt: string) => {
  const result = buildTaskSpec({ runId: ctx.runId, novelId: ctx.novelId, chapterId: ctx.chapterId, prompt, mode: 'build' })
  return { ...result, scope: { ...result.scope, writing: { version: 1 as const, kind: 'bounded' as const,
    targets: [{ orderIndex: prompt.includes('下一章') ? 32 : 31, chapterId: prompt.includes('下一章') ? null : 'old31' }], titleAndBodyOnly: false, repairAuthorized: prompt.includes('修改') } } }
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(readWritingContinuityReference).mockResolvedValue(null)
  db.$transaction.mockImplementation(fn => fn(db)); db.$queryRaw.mockResolvedValue([{ id: 'n' }]); db.aiUsageLog.count.mockResolvedValue(0)
  db.novel.findFirst.mockResolvedValue({ id: 'n', chapterCount: 31 })
  db.agentGoalExecution.findUnique.mockResolvedValue(null)
  db.agentSession.findFirst.mockResolvedValue(null); db.agentChildExecutionGrant.findUnique.mockResolvedValue(null); db.agentMessage.findFirst.mockResolvedValue(null); db.chapterQualityReport.findFirst.mockResolvedValue(null)
  db.chapterQualityReport.findUnique.mockImplementation(query => db.chapterQualityReport.findFirst(query))
  db.agentRun.findFirst.mockResolvedValue({ id: 'new-run', userId: 'u', novelId: 'n', status: 'running', startRequest: { prompt: '写下一章' }, createdAt: new Date('2026-09-20T03:22:41Z'), runtimeProtocolVersion: 0, taskRootId: null, sessionId: 'session', taskSpec: spec('写下一章') })
  db.agentRun.update.mockImplementation(async ({ data }) => { const current = await db.agentRun.findFirst({ where: { id: 'new-run' } }); Object.assign(current, data); return current })
  db.agentRun.findFirstOrThrow.mockImplementation(query => db.agentRun.findFirst(query))
  db.agentRun.findMany.mockResolvedValue([])
  db.agentRun.findUniqueOrThrow.mockImplementation(query => db.agentRun.findFirst(query))
  db.chapter.findFirst.mockImplementation(async ({ where }) => where.id ? { id: where.id, title: '原章节', orderIndex: where.id === 'old31' ? 31 : 32, revision: 3, content: '已保存正文' } : where.orderIndex?.lt || where.orderIndex === 32 ? null : { id: 'old31', orderIndex: 31 })
  const findChapter = db.chapter.findFirst.getMockImplementation()!
  db.chapter.findFirst.mockImplementation(async query => {
    const chapter = await findChapter(query)
    return chapter ? { revision: 1, content: '', volumeId: 'v', volume: { title: '第一卷', summary: '边堡困局' }, ...chapter } : chapter
  })
  db.chapter.count.mockResolvedValue(31); db.agentArtifact.findMany.mockResolvedValue([])
  db.chapter.findMany.mockResolvedValue([]); db.storyCompilation.findFirst.mockResolvedValue(null); db.storyCompilation.findMany.mockResolvedValue([])
  db.storyCompilation.findUniqueOrThrow.mockImplementation(query => db.storyCompilation.findFirst(query))
  db.storyCompilation.updateMany.mockResolvedValue({ count: 0 })
  db.storyCompilation.create.mockImplementation(async ({ data }) => ({ id: 'created', ...data, bridge: data.bridge.create }))
  db.storyCharter.findFirst.mockResolvedValue(null); db.readerPromise.findMany.mockResolvedValue([]); db.projectMemoryEntry.findMany.mockResolvedValue([]); db.chapterBridge.findFirst.mockResolvedValue(null)
})

describe('story compiler task identity', () => {
  it('exposes the freshly read predecessor evidence in PREPARE without filling target bridge state or certifying delivery', async () => {
    const reference = { version: 1 as const, targetOrderIndex: 32,
      predecessor: { chapterId: 'old31', revision: 3, orderIndex: 31, contentHash: 'a'.repeat(64) },
      facts: [{ field: 'body', claim: '林岑左腿伤残未愈', proofHash: 'b'.repeat(64), preserved: false,
        sources: [{ chapterId: 'old29', revision: 1, contentHash: 'c'.repeat(64), start: 3, end: 12 }] }] }
    vi.mocked(readWritingContinuityReference).mockResolvedValueOnce(reference)
    const findChapter = db.chapter.findFirst.getMockImplementation()!
    db.chapter.findFirst.mockImplementation(query => query.where.orderIndex?.lt
      ? { id: 'old31', orderIndex: 31, title: '霜前', revision: 3, content: '合成章末' } : findChapter(query))
    vi.mocked(readWritingVolumeContext).mockResolvedValueOnce({ volumeId: 'volume', volumeTitle: '第一卷', summary: '', chapterCount: 31,
      previousChapter: { id: 'old31', revision: 3, orderIndex: 31, title: '霜前', ending: '合成章末' },
      planStatus: '已保存卷计划', plans: [{ id: 'plan', title: '第一卷提纲', content: '不放进工具详情的计划正文。' }] })
    const result = await storyCompilerPrepareTool.execute(ctx, { intentSummary: '写下一章' })
    expect(result.output).toContain('[body] 林岑左腿伤残未愈')
    expect(result.output).toContain('old29@r1:3-12')
    expect(result.output).toContain('不是新授权或本章检查通过证明')
    expect(result.output).toContain('不放进工具详情的计划正文。')
    expect(result.display).toMatchObject({ items: expect.arrayContaining(['卷安排：接续《第一卷》', '承接前文：第 31 章《霜前》', '参考计划：《第一卷提纲》']) })
    expect(JSON.stringify(result.display)).not.toMatch(/卷上下文|不放进工具详情的计划正文|合成章末/)
    const data = db.storyCompilation.create.mock.calls[0][0].data
    expect(data.preparedContext.writingContinuityReference).toEqual(reference)
    expect(data.bridge.create.bodyState).toEqual([])
    expect(data.bridge.create.knowledgeState).toEqual([])
    expect(data.bridge.create.committedAt).toBeUndefined()
    expect(readWritingContinuityReference).toHaveBeenCalledTimes(1)
  })
  it.each(['malformed', 'review', 'unbounded', 'selection', 'proposal', 'wrong-run'] as const)('saved workflow recovery rejects %s input before querying progress', async scenario => {
    const original = spec('写下一章')
    const taskSpec = scenario === 'malformed' ? {} : scenario === 'review' ? { ...original, intent: 'review' }
      : scenario === 'unbounded' ? { ...original, scope: { ...original.scope, writing: { ...original.scope.writing, kind: 'unbounded', targets: [] } } }
        : scenario === 'selection' ? { ...original, scope: { ...original.scope, selection: { chapterId: 'old31', text: '原文', start: 0, end: 2 } } }
          : scenario === 'proposal' ? { ...original, writingPacing: 'proposal_only' } : { ...original, runId: 'different-run' }
    expect(await readPersistedWritingWorkflowMilestones({ ...ctx, taskSpec }, db as unknown as Prisma.TransactionClient)).toEqual([])
    expect(db.agentRun.findFirst).not.toHaveBeenCalled()
    expect(db.storyCompilation.findMany).not.toHaveBeenCalled()
  })
  function historicalResume(originOverride: Record<string, unknown> = {}) {
    const originalSpec = { ...spec('写下一章'), runId: 'original-run' }
    const resumed = { id: 'new-run', userId: 'u', novelId: 'n', startRequest: { prompt: '写下一章' }, runtimeProtocolVersion: 0, taskRootId: null, sessionId: 'session', taskSpec: originalSpec }
    const original = { ...resumed, id: 'original-run', status: 'paused', createdAt: new Date('2026-09-20T03:22:41Z'), ...originOverride }
    db.agentRun.findFirst.mockImplementation(async ({ where }) => where.id === 'original-run' || where.taskSpec ? original
      : where.id === 'new-run' ? resumed : { createdAt: original.createdAt })
    db.agentRun.findMany.mockImplementation(async ({ where }) => where.session ? [] : [{ id: original.id }, { id: resumed.id }])
    return originalSpec
  }
  it('recovers the exact interrupted legacy origin without recreating its compiler, scenes, or checks', async () => {
    const originalSpec = historicalResume()
    const actualChapter = { id: 'own32', title: '本任务章节', orderIndex: 32, revision: 4, content: '已保存正文' }
    const readChapter = db.chapter.findFirst.getMockImplementation()!
    db.chapter.findFirst.mockImplementation(async query => query.where.id === actualChapter.id ? actualChapter : readChapter(query))
    const compiler = { id: 'original-compiler', chapterId: 'own32', targetOrderIndex: 32, stage: 'write', status: 'active',
      sceneTasks: [{ ordinal: 1, purpose: '原场景', turn: '原转折' }], bridge: { targetRevision: 4 }, chapter: actualChapter,
      validation: { checkedRevision: 3, independentCheck: 'complete', findings: [] }, qualityReports: [{ id: 'original-quality', chapterRevision: 4, status: 'passed' }] }
    db.storyCompilation.findFirst.mockResolvedValue(compiler)
    db.storyCompilation.findMany.mockResolvedValue([compiler])
    const digest = await buildStoryCompilerDigest('u', 'n', 'old31', 'new-run')
    expect(digest).toContain('original-compiler')
    expect(digest).toContain('当前正文 r4')
    expect(digest).toContain('original-quality')
    expect(digest).toContain('历史或独立报告不能代替当前编译与最终正文绑定的必要检查')
    expect(digest).toContain('revision=3')
    expect(digest).toContain('缺失或旧版本报告不代表通过')
    expect(db.chapter.findFirst).toHaveBeenCalledWith({ where: { id: actualChapter.id, authorId: 'u', ...activeChapterScope('n') }, select: { id: true, revision: true, content: true } })
    expect(db.storyCompilation.findFirst.mock.calls.at(-1)![0].where.run).toEqual({ id: { in: ['original-run', 'new-run'] }, userId: 'u', novelId: 'n' })
    expect(db.agentRun.findFirstOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u', novelId: 'n', sessionId: 'session',
      taskSpec: { path: ['id'], equals: originalSpec.id }, incomingChildGrant: null } }))
    expect(db.agentRun.findFirst.mock.calls.some(([query]) => query.where.id === 'original-run'
      && query.where.sessionId === 'session' && query.where.userId === 'u' && query.where.novelId === 'n'
      && query.where.status.in.join(',') === 'paused,failed')).toBe(true)
    expect(db.storyCompilation.create).not.toHaveBeenCalled()
    expect(db.storyCompilation.updateMany).not.toHaveBeenCalled()
  })

  it.each([
    { stage: 'prepare', sceneCount: 0, content: null, revision: 3, next: '目标尚无非空正文', avoid: '不重复 PREPARE/BEAT' },
    { stage: 'beat', sceneCount: 1, content: '  \n', revision: 3, next: '目标尚无非空正文', avoid: '下一步调用 scene_task_build' },
    { stage: 'write', sceneCount: 1, content: '已保存正文', revision: 4, next: '已有非空正文', avoid: '终态已提交且匹配当前正文' },
    { stage: 'write', sceneCount: 1, content: '已保存正文', revision: 3, next: '保存不等于报告通过', avoid: '终态已提交且匹配当前正文' },
    { stage: 'commit', sceneCount: 1, content: '已保存正文', revision: 3, next: '与当前正文 revision/hash 匹配的提交', avoid: '下一步调用 scene_task_build' },
    { stage: 'commit', sceneCount: 1, content: '已保存正文', revision: 4, next: '保存不等于报告通过', avoid: '终态已提交且匹配当前正文' },
    { stage: 'commit', sceneCount: 1, content: '同版本变更正文', revision: 3, next: '保存不等于报告通过', avoid: '终态已提交且匹配当前正文' },
    { stage: 'commit', sceneCount: 1, content: '  ', revision: 3, next: '目标尚无非空正文', avoid: '终态已提交且匹配当前正文' },
    { stage: 'write', sceneCount: 1, content: null, revision: 3, next: '目标尚无非空正文', avoid: '终态已提交且匹配当前正文' },
  ])('derives recovery from actual $stage/$sceneCount scenes/body/revision without a persisted mutation', async scenario => {
    const chapterId = scenario.stage === 'prepare' ? null : 'own32'
    db.chapter.findFirst.mockResolvedValue(scenario.content === null ? null : { id: 'own32', revision: scenario.revision, content: scenario.content })
    db.storyCompilation.findFirst.mockResolvedValue({ id: 'own-compiler', chapterId, targetOrderIndex: 32, stage: scenario.stage,
      status: scenario.stage === 'commit' ? 'completed' : 'active', sceneTasks: Array.from({ length: scenario.sceneCount }, (_, ordinal) => ({ ordinal: ordinal + 1 })),
      bridge: { toChapterId: 'own32', targetRevision: 3, committedAt: scenario.stage === 'commit' ? new Date() : null },
      preparedContext: { terminalContentHash: runtimeJson({ content: '已保存正文' }).hash }, validation: { checkedRevision: 2, independentCheck: 'complete' },
      qualityReports: [{ id: 'old-quality', chapterRevision: 2, status: 'passed' }] })
    const digest = await buildStoryCompilerDigest('u', 'n', 'old31', 'new-run')
    expect(digest).toContain(scenario.next)
    expect(digest).not.toContain(scenario.avoid)
    expect(digest).not.toContain('工具会补齐必要检查')
    if (scenario.content !== null) expect(digest).toContain('缺失或旧版本报告不代表通过')
    expect(db.storyCompilation.create).not.toHaveBeenCalled()
    expect(db.storyCompilation.update).not.toHaveBeenCalled()
    expect(db.storyCompilation.updateMany).not.toHaveBeenCalled()
    expect(db.chapterBridge.update).not.toHaveBeenCalled()
    expect(db.sceneTask.updateMany).not.toHaveBeenCalled()
  })
  it('rejects a copied task id when the original full contract changed', async () => {
    const original = historicalResume()
    historicalResume({ taskSpec: { ...original, goals: ['其他任务'] } })
    await expect(compilationRunScope(db as unknown as Prisma.TransactionClient, ctx)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
    expect(db.storyCompilation.findFirst).not.toHaveBeenCalled()
  })
  it('rejects unowned, completed, or missing stale origins instead of widening to the session', async () => {
    historicalResume()
    const implementation = db.agentRun.findFirst.getMockImplementation()!
    db.agentRun.findFirst.mockImplementation(async query => query.where.id === 'original-run' ? null : implementation(query))
    await expect(compilationRunScope(db as unknown as Prisma.TransactionClient, ctx)).rejects.toMatchObject({ code: 'RUNTIME_SCOPE_MISMATCH' })
    expect(db.storyCompilation.findFirst).not.toHaveBeenCalled()
  })
  it('acknowledges a newer committed compiler instead of choosing the older active compiler', async () => {
    const task = spec('写下一章')
    const ownedRun = { id: 'new-run', userId: 'u', novelId: 'n', status: 'running', manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 0 },
      runtimeProtocolVersion: 0, taskRootId: null, sessionId: 'session', startRequest: { prompt: '写下一章' }, taskSpec: task,
      writingBindings: { version: 1, taskId: task.id, targets: [{ orderIndex: 32, chapterId: 'own32' }] } }
    db.agentRun.findFirst.mockResolvedValue(ownedRun)
    const terminal = { id: 'new-completed', chapterId: 'own32', status: 'completed', stage: 'commit', sceneTasks: [], preparedContext: { terminalContentHash: runtimeJson({ content: '已保存正文' }).hash },
      chapter: { id: 'own32', title: '原章节', content: '已保存正文', revision: 3, orderIndex: 32 },
      bridge: { targetRevision: 3, committedAt: new Date(), fromChapterId: null, recentOpenings: [], recentEndings: [] } }
    Object.assign(terminal, { validation: { checkedChapterId: terminal.chapterId, checkedRevision: 3, independentCheck: 'complete', findings: [], errorCount: 0, warningCount: 0,
      coverage: compilerContinuityCoverage({ chapter: terminal.chapter, bridge: terminal.bridge, sceneTasks: terminal.sceneTasks, source: null }) } })
    db.chapterQualityReport.findFirst.mockResolvedValue({ id: 'q', chapterRevision: 3, status: 'passed', findings: [],
      deterministicMetrics: { independentCheck: 'complete', contentHash: createHash('sha256').update(terminal.chapter.content).digest('hex') } })
    db.storyCompilation.findMany.mockImplementation(async query => query.where.id ? [terminal].filter(row => row.id === query.where.id) : [terminal, { ...terminal, id: 'old-active', status: 'active' }])
    db.storyCompilation.findFirst.mockResolvedValue(terminal)
    await currentReviewReadinessFixture(db as unknown as Prisma.TransactionClient, ctx, terminal as typeof terminal & { validation: unknown })
    const result = await chapterBridgeCommitTool.execute(ctx, {})
    expect(result.summary).toBe('章节已提交')
    expect(result.display).toMatchObject({ compilationId: 'new-completed' })
    expect(db.storyCompilation.findFirst).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }))
    expect(db.storyCompilation.updateMany).not.toHaveBeenCalled()
  })
  it('preserves an explicit wrong id and fails without preparing a replacement', async () => {
    await expect(chapterBridgeCommitTool.execute(ctx, { compilationId: 'wrong-or-foreign' })).rejects.toMatchObject({ code: 'COMPILATION_NOT_FOUND' })
    expect(db.storyCompilation.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'wrong-or-foreign' })
    expect(db.storyCompilation.create).not.toHaveBeenCalled()
  })
  it('never substitutes a durable baseline for an explicitly different compilation id', async () => {
    await expect(chapterBridgeCommitTool.execute({ ...ctx, durableCompiler: { baseline: { id: 'own', hash: 'a'.repeat(64) } } } as ToolContext,
      { compilationId: 'foreign' })).rejects.toMatchObject({ code: 'COMPILATION_NOT_FOUND' })
    expect(db.storyCompilation.findMany).not.toHaveBeenCalled()
  })
  it('rejects explicit superseded active identity and leaves the newer chapter commit untouched', async () => {
    db.storyCompilation.findMany.mockResolvedValue([{ id: 'old-active', status: 'active', chapterId: 'own32', createdAt: new Date(1), chapter: { id: 'own32', revision: 4 }, bridge: {} }])
    db.storyCompilation.findFirst.mockResolvedValueOnce({ id: 'old-active', status: 'active', chapterId: 'own32', createdAt: new Date(1), chapter: { id: 'own32', revision: 4 }, bridge: {} }).mockResolvedValue({ id: 'new-completed' })
    expect(await chapterBridgeCommitTool.execute(ctx, { compilationId: 'old-active' })).toMatchObject({ outcome: 'failed', summary: '章节编译已被后续准备替代' })
    expect(db.storyCompilation.findFirst.mock.calls[1][0].where).toMatchObject({ chapterId: 'own32', createdAt: { gt: new Date(1) } })
    expect(db.storyCompilation.updateMany).not.toHaveBeenCalled()
  })
  it('ignores superseded same-chapter state for delivery but still rejects another unfinished chapter', async () => {
    const committed = { status: 'completed', stage: 'commit', chapterId: 'own32', createdAt: new Date(2),
      chapter: { id: 'own32', novelId: 'n', revision: 4, wordCount: 2000, archivedAt: null, volume: { novelId: 'n', archivedAt: null } },
      bridge: { toChapterId: 'own32', targetRevision: 4, committedAt: new Date() } }
    db.storyCompilation.findMany.mockResolvedValue([committed, { ...committed, status: 'active', stage: 'write', createdAt: new Date(1) }])
    expect(await hasCommittedTaskChapter(db as unknown as Prisma.TransactionClient, 'u', 'n', 'new-run')).toBe(true)
    db.storyCompilation.findMany.mockResolvedValue([committed, { ...committed, status: 'active', stage: 'write', chapterId: 'own33' }])
    expect(await hasCommittedTaskChapter(db as unknown as Prisma.TransactionClient, 'u', 'n', 'new-run')).toBe(false)
  })
  it('keeps malformed or unbound legacy specs local to their own run', async () => {
    for (const taskSpec of [{}, { ...spec('修改当前章节'), runId: undefined }]) {
      db.agentRun.findFirst.mockResolvedValue({ runtimeProtocolVersion: 0, taskRootId: null, sessionId: 'session', taskSpec })
      expect(await compilationRunScope(db as unknown as Prisma.TransactionClient, ctx)).toEqual({ run: { id: ctx.runId, userId: 'u', novelId: 'n' } })
    }
  })
  it('binds resumed commit memory to the current execution without changing the original compiler owner', async () => {
    const currentTask = spec('修改当前章节')
    db.agentRun.findFirst.mockImplementation(async ({ where, select }) => select?.manuscriptRevision
      ? { manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 0 } }
      : where.status ? { id: 'new-run' }
        : { id: 'new-run', userId: 'u', novelId: 'n', startRequest: { prompt: '修改当前章节' }, runtimeProtocolVersion: 0, taskRootId: null, sessionId: 'session', taskSpec: currentTask })
    const chapter = { id: 'old31', revision: 3, content: '已保存正文', title: '原章节', orderIndex: 31 }
    const bridge = { id: 'bridge', fromChapterId: null, recentOpenings: [], recentEndings: [] }
    const compilation = { id: 'original-compiler', runId: 'original-run', chapterId: 'old31', status: 'active', chapter, sceneTasks: [], bridge,
      validation: { independentCheck: 'complete', checkedChapterId: chapter.id, checkedRevision: 3, findings: [], errorCount: 0, warningCount: 0,
        coverage: compilerContinuityCoverage({ chapter, bridge, sceneTasks: [], source: null }) } }
    db.storyCompilation.findFirst.mockImplementation(async query => query.where.createdAt ? null : compilation)
    db.storyCompilation.findMany.mockResolvedValue([compilation])
    await currentReviewReadinessFixture(db as unknown as Prisma.TransactionClient, ctx, compilation)
    db.chapterQualityReport.findFirst.mockResolvedValue({ id: 'q', chapterRevision: 3, status: 'passed', findings: [],
      deterministicMetrics: { independentCheck: 'complete', contentHash: createHash('sha256').update(chapter.content).digest('hex') } })
    const save = vi.spyOn(memory, 'saveStoryMemory').mockResolvedValue({ id: 'memory', title: 'fixture', action: 'created', status: 'inferred' })
    try {
      await commitChapterBridge({ userId: 'u', novelId: 'n', runId: 'new-run', compilationId: 'original-compiler', chapterSummary: '原章节摘要',
        exitState: { knowledge: [], emotion: [], body: [], objects: [], relationships: [], openLoops: [] },
        lastUnfinishedAction: '', hookDecision: '', delayedHookReason: '', openingStructure: '动作', endingStructure: '转折' })
      expect(save).toHaveBeenCalledTimes(2)
      for (const [input] of save.mock.calls) expect(input).toMatchObject({ runId: 'new-run', sourceChapterId: 'old31' })
      expect(db.storyCompilation.findFirst.mock.calls.at(-1)![0].where.run).toEqual({ id: { in: ['new-run'] }, userId: 'u', novelId: 'n' })
      expect(db.storyCompilation.update.mock.calls[0][0].data).not.toHaveProperty('runId')
    } finally { save.mockRestore() }
  })
  it('prepares chapter32 for a fresh next-chapter request even when the editor selects chapter31', async () => {
    const result = await storyCompilerPrepareTool.execute(ctx, { intentSummary: '写下一章' })
    expect(result.output).toContain('目标全书第 32 章')
    expect(db.storyCompilation.create.mock.calls[0][0].data).toMatchObject({ runId: 'new-run', targetOrderIndex: 32 })
    expect(db.storyCompilation.create.mock.calls[0][0].data.chapterId).toBeUndefined()
  })
  it('a chapter id passed as compilationId fails and names the original next-chapter preparation path', async () => {
    await expect(chapterBridgeCommitTool.execute(ctx, { compilationId: 'old31' })).rejects.toMatchObject({ code: 'COMPILATION_NOT_FOUND' })
    expect(db.storyCompilation.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'old31', run: { userId: 'u', novelId: 'n', sessionId: 'session', taskSpec: { path: ['id'] } } })
    expect(db.storyCompilation.create).not.toHaveBeenCalled(); expect(db.storyCompilation.updateMany).not.toHaveBeenCalled()

  })
  it.each([0, 1])('an existing unwritten next chapter with %s scenes directs the saved state forward without a new compiler', async scenes => {
    const prepared = { id: 'real-compiler', chapterId: null, targetOrderIndex: 32, stage: 'prepare', bridge: {}, chapter: null,
      sceneTasks: Array.from({ length: scenes }, (_, ordinal) => ({ ordinal })) }
    db.storyCompilation.findMany.mockResolvedValue([prepared])
    db.storyCompilation.findFirst.mockResolvedValue(prepared)
    await expect(chapterBridgeCommitTool.execute(ctx, { compilationId: prepared.id })).rejects.toMatchObject({ code: 'COMPILATION_NOT_FOUND' })
    expect(db.storyCompilation.findFirst.mock.calls[0][0].where).toMatchObject({ id: prepared.id })
    expect(db.storyCompilation.create).not.toHaveBeenCalled(); expect(db.storyCompilation.updateMany).not.toHaveBeenCalled()
  })
  it('an invalid explicit compiler is not silently replaced by the real current one', async () => {
    const saved = { id: 'real-compiler', chapterId: null, targetOrderIndex: 32, stage: 'prepare', chapter: null, sceneTasks: [] }
    db.storyCompilation.findFirst.mockImplementation(async query => query.where.id === 'old31' ? null : saved)
    await expect(chapterBridgeCommitTool.execute(ctx, { compilationId: 'old31' })).rejects.toMatchObject({ code: 'COMPILATION_NOT_FOUND' })
    expect(db.storyCompilation.findFirst.mock.calls.every(([query]) => query.where.id === 'old31')).toBe(true)
    expect(db.storyCompilation.updateMany).not.toHaveBeenCalled()

  })
  it.each(['current', 'stale', 'missing'] as const)('PREPARE uses only the previous chapter current committed revision (%s)', async scenario => {
    const find = db.chapter.findFirst.getMockImplementation()!
    db.chapter.findFirst.mockImplementation(async query => query.where.orderIndex?.lt
      ? { id: 'old31', title: '前章', orderIndex: 31, revision: 5, content: '修订后她留在渡口。' }
      : find(query))
    db.chapterBridge.findFirst.mockResolvedValue(scenario === 'missing' ? null : {
      id: 'previous-bridge', toChapterId: 'old31', targetRevision: scenario === 'current' ? 5 : 4,
      lastUnfinishedAction: '她进入仓库', location: '仓库', objectState: ['她持有钥匙'], knowledgeState: [], bodyState: [],
      relationshipState: [], emotionAftermath: [], openLoops: ['仓库追逐'], hookDecision: '', delayedHookReason: '', storyTime: '', committedAt: new Date(1),
    })
    const result = await prepareStoryCompilation({ ...ctx, chapterId: undefined, mode: 'balanced', intentSummary: '写下一章' })
    expect(db.chapterBridge.findFirst).not.toHaveBeenCalled()
    expect(result.compilation.bridge).toMatchObject({ fromChapterId: 'old31', sourceRevision: 5 })
    expect(result.bridge).toMatchObject({ location: '', objectState: [], lastUnfinishedAction: '', openLoops: [] })
    expect(db.chapterBridge.update).not.toHaveBeenCalled()

  })
  it('inherits the CAS-consumed new-draft marker and counters when repreparing across the original parent/child lineage', async () => {
    const marker = { version: 1, taskId: 'task', chapterId: 'own32', compilationId: 'old-compiler', checkedRevision: 3 }
    const historical = { validation: { checkRounds: 2, autoRepairRounds: 0, newDraftRevision: marker } }
    db.storyCompilation.findMany.mockResolvedValue([historical])
    db.agentRun.findMany.mockResolvedValue([{ id: 'new-run' }])
    const result = await prepareStoryCompilation({ ...ctx, chapterId: undefined, mode: 'balanced', intentSummary: '写下一章' })
    expect(historical.validation).toEqual({ checkRounds: 2, autoRepairRounds: 0, newDraftRevision: marker })
    expect(result.compilation.validation ?? {}).not.toHaveProperty('newDraftRevision')
    expect(result.preparedFirstForTarget).toBe(false)
    expect(db.storyCompilation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ runId: { in: ['new-run'] }, targetOrderIndex: 32 }) }))
  })
  it('rejects an explicit old chapter target from the next-chapter task without writes', async () => {
    await expect(prepareStoryCompilation({ userId: 'u', novelId: 'n', runId: 'new-run', chapterId: 'old31', mode: 'balanced', intentSummary: '恢复旧章' })).rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    expect(db.storyCompilation.create).not.toHaveBeenCalled()
    expect(db.storyCompilation.updateMany).not.toHaveBeenCalled()
  })
  it('keeps explicit author revision requests and same-contract continuation legal', async () => {
    db.agentRun.findFirst.mockResolvedValue({ id: 'new-run', userId: 'u', novelId: 'n', status: 'running', startRequest: { prompt: '修改当前章节' }, createdAt: new Date('2026-09-20T03:22:41Z'), runtimeProtocolVersion: 0, taskRootId: null, sessionId: 'session', taskSpec: spec('修改当前章节') })
    await storyCompilerPrepareTool.execute(ctx, { intentSummary: '修改当前章节' })
    expect(db.storyCompilation.create.mock.calls[0][0].data).toMatchObject({ chapterId: 'old31', targetOrderIndex: 31 })
    const nextSpec = spec('写下一章')
    db.agentRun.findFirst.mockResolvedValue({ id: 'new-run', userId: 'u', novelId: 'n', status: 'running', startRequest: { prompt: '写下一章' }, createdAt: new Date('2026-09-20T03:22:41Z'), runtimeProtocolVersion: 0, taskRootId: null, sessionId: 'session', taskSpec: nextSpec,
      writingBindings: { version: 1, taskId: nextSpec.id, targets: [{ orderIndex: 32, chapterId: 'own32' }] } })
    db.storyCompilation.findFirst.mockResolvedValue({ id: 'own', chapterId: 'own32', targetOrderIndex: 32 })
    await storyCompilerPrepareTool.execute(ctx, { intentSummary: '完成本任务' })
    expect(db.storyCompilation.create.mock.calls[1][0].data).toMatchObject({ chapterId: 'own32', targetOrderIndex: 32 })
  })
  it('uses the validated contract rather than the session for both digest and bridge lookup', async () => {
    const scope = await compilationRunScope(db as unknown as Prisma.TransactionClient, ctx)
    expect(scope).toMatchObject({ AND: [{ OR: [{ chapterId: null }, { chapter: { createdAt: { gte: new Date('2026-09-20T03:22:41Z') } } }] }], run: { sessionId: 'session', taskSpec: { path: ['id'], equals: expect.any(String) } } })
    await buildStoryCompilerDigest('u', 'n', 'old31', 'new-run')
    expect(db.storyCompilation.findFirst.mock.calls.at(-1)![0].where).toMatchObject(scope)
    const result = await chapterBridgeGetTool.execute(ctx, { compilationId: 'foreign-compilation' })
    expect(result.outcome).toBe('failed')
    expect(db.storyCompilation.findFirst.mock.calls.some(([query]) => query.where.id === 'foreign-compilation'
      && JSON.stringify(query.where.run) === JSON.stringify(scope.run))).toBe(true)
  })
  it('returns an empty implicit bridge lookup without creating or adopting a compilation', async () => {
    expect(await chapterBridgeGetTool.execute(ctx, {})).toMatchObject({ summary: '本任务尚未建立章节桥' })
    expect((await chapterBridgeGetTool.execute(ctx, {})).outcome).not.toBe('failed')
    expect(db.storyCompilation.create).not.toHaveBeenCalled()
    db.storyCompilation.findFirst.mockResolvedValue({ id: 'broken', bridge: null })
    expect(await chapterBridgeGetTool.execute(ctx, {})).toMatchObject({ outcome: 'failed', failureCode: 'COMPILATION_NOT_FOUND' })
  })
  it('reads saved scene choices as plans even when the chapter has saved prose', async () => {
    const scene = { ordinal: 1, purpose: '和解', goal: '保住友谊', obstacle: '误会', choice: '当面道歉', cost: '说出实情', turn: '好友松口' }
    db.storyCompilation.findFirst.mockImplementation(async query => query.include?.sceneTasks ? {
      id: 'own-compiler', chapterId: 'own32', chapter: { revision: 2, content: '他把信留在门边。' },
      targetOrderIndex: 32, stage: 'write', sceneTasks: [scene], bridge: { fromChapterId: 'old31', sourceRevision: 3 },
    } : null)

    const result = await chapterBridgeGetTool.execute(ctx, { compilationId: 'own-compiler' })

    expect(result.output).toContain(`场景任务（计划）：${JSON.stringify([scene])}`)
    expect(result.output).toContain('实际发生的事以已保存正文为准')
    expect(result.display).toMatchObject({ detail: '正文与检查进度',
      items: expect.arrayContaining(['章节衔接：尚未检查', '行文自然度：尚未检查', '提纲一致性：未绑定提纲']) })
    expect(db.storyCompilation.update).not.toHaveBeenCalled()
  })
  it('re-reads predecessor evidence for bridge_get and never returns a stale saved injury reference', async () => {
    const stored = { version: 1, targetOrderIndex: 32, predecessor: { chapterId: 'old31', revision: 3 },
      facts: [{ field: 'body', claim: '旧版伤势已失效，不能复用此句' }] }
    db.storyCompilation.findFirst.mockResolvedValue({ id: 'own-compiler', chapterId: null, chapter: null,
      targetOrderIndex: 32, stage: 'prepare', sceneTasks: [],
      bridge: { fromChapterId: 'old31', sourceRevision: 3 }, preparedContext: { writingContinuityReference: stored } })
    vi.mocked(readWritingContinuityReference).mockResolvedValueOnce({ version: 1, targetOrderIndex: 32,
      predecessor: { chapterId: 'old31', revision: 4, orderIndex: 31, contentHash: 'd'.repeat(64) }, facts: [] })
    const result = await chapterBridgeGetTool.execute(ctx, { compilationId: 'own-compiler' })
    expect(readWritingContinuityReference).toHaveBeenCalledExactlyOnceWith(db, ctx, 32)
    expect(result.output).toContain('chapterId=old31@r4')
    expect(result.output).toContain('人物身体、知识、持有物与关系状态仍未知')
    expect(result.output).not.toContain('旧版伤势已失效')
    expect(db.storyCompilation.update).not.toHaveBeenCalled()
    expect(db.chapterBridge.update).not.toHaveBeenCalled()
  })
  it('marks a missing cross-task continuity compilation as failed instead of showing tool success', async () => {
    await expect(continuityValidateTool.execute(ctx, { compilationId: 'foreign' })).rejects.toMatchObject({ code: 'QUALITY_TASK_TARGET_REQUIRED' })
    expect(db.storyCompilation.create).not.toHaveBeenCalled()
  })
  it('keeps no-run digest compatibility read-only without guessing an active task', async () => {
    db.storyCharter.findFirst.mockResolvedValue({ revision: 1, oneLinePromise: '故事承诺' })
    const digest = await buildStoryCompilerDigest('u', 'n', null)
    expect(digest).toContain('故事承诺')
    expect(digest).toContain('本任务没有编译记录')
    expect(db.storyCompilation.findFirst).not.toHaveBeenCalled()
    expect(db.agentRun.findFirst).not.toHaveBeenCalled()
  })
  it('states that the current task has no compiler even without charter or historical bridge', async () => {
    expect(await buildStoryCompilerDigest('u', 'n', 'old31', 'new-run')).toContain('本任务没有编译记录')
    expect(db.storyCompilation.create).not.toHaveBeenCalled()
    expect(await buildStoryCompilerDigest('u', 'n', null)).toBeNull()
  })
})


describe('tool target recovery stays within the original grant', () => {
  it('prepares the Agent-selected real target without a parser permission barrier', async () => {
    const current = await db.agentRun.findFirst({ where: { id: ctx.runId } })
    const unresolved = spec('单独写这章内容')
    unresolved.scope.writing = { ...unresolved.scope.writing, kind: 'needs_input', targets: [] } as never
    db.agentRun.findFirst.mockResolvedValue({ ...current, chapterId: null, startRequest: { prompt: '单独写这章内容' }, taskSpec: unresolved })
    db.chapter.findFirst.mockImplementation(async ({ where }) => where.id === 'target1' || where.orderIndex === 1
      ? { id: 'target1', title: '目标章', orderIndex: 1, revision: 1, content: '', volumeId: 'v' } : null)
    const result = await storyCompilerPrepareTool.execute(ctx, { targetOrderIndex: 1, intentSummary: '写本章' })
    expect(result.output).toContain('目标全书第 1 章')
    expect(db.storyCompilation.create).toHaveBeenCalledOnce()
    expect(db.agentRun.update).not.toHaveBeenCalled()
  })
  it.each([true, false])('returns the verified compiler binding only when it belongs to this task: owned=%s', async owned => {
    const current = await db.agentRun.findFirst({ where: { id: ctx.runId } })
    db.agentRun.findFirst.mockResolvedValue({ ...current, startRequest: { prompt: '修改本章' }, taskSpec: spec('修改本章') })
    db.storyCompilation.findFirst.mockResolvedValue(owned ? { chapterId: 'actual-target' } : null)
    const result = await qualityAnalyzeTool.execute(ctx, { chapterId: 'wrong-target', compilationId: 'own-compiler' })
    expect(result).toMatchObject({ outcome: 'failed', failureCode: 'QUALITY_TARGET_AMBIGUOUS' })
    expect(result.output.includes('chapterId=actual-target')).toBe(owned)
    expect(db.storyCompilation.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'u', novelId: 'n', id: 'own-compiler' }) }))
    expect(db.storyCompilation.create).not.toHaveBeenCalled()
    expect(db.aiUsageLog.count).not.toHaveBeenCalled()
  })
})

it('locates an owned next-chapter compiler in a rejected quality pairing without checking a substitute chapter', async () => {
  db.storyCompilation.findMany.mockResolvedValue([])
  db.storyCompilation.findFirst.mockResolvedValue({ chapterId: 'own32' })
  const result = await qualityAnalyzeTool.execute(ctx, { chapterId: 'old31', compilationId: 'own-compiler' })
  expect(result).toMatchObject({ outcome: 'failed', failureCode: 'QUALITY_TASK_TARGET_REQUIRED' })
  expect(result.output).toContain('compilationId=own-compiler实际绑定chapterId=own32')
  expect(result.output).toContain('不自动改检查另一章')
  expect(db.storyCompilation.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'u', novelId: 'n', id: 'own-compiler' }) }))
  expect(db.aiUsageLog.count).not.toHaveBeenCalled()
})

it.each([false, true])('digest preserves recovery tools after a plan change, with body=%s', async hasBody => {
  const frozen = { id: 'outline', title: '大纲', content: '旧提纲', planHash: 'a'.repeat(64) }
  const planContext = { version: 1, outline: frozen, detail: { ...frozen, id: 'detail' }, parentPlanHash: frozen.planHash, target: { kind: 'chapter', chapterId: 'own32' } }
  const chapter = hasBody ? { id: 'own32', revision: 3, content: '已保存正文', orderIndex: 32 } : null
  db.chapter.findFirst.mockResolvedValue(chapter)
  db.storyCompilation.findFirst.mockResolvedValue({ id: 'compiler', chapterId: chapter?.id ?? null, targetOrderIndex: 32,
    stage: hasBody ? 'commit' : 'prepare', status: hasBody ? 'completed' : 'active', chapter, sceneTasks: [], qualityReports: [],
    bridge: { toChapterId: chapter?.id ?? null, targetRevision: 3, committedAt: new Date(1) },
    preparedContext: { planContext, terminalContentHash: runtimeJson({ content: '已保存正文' }).hash } })
  db.agentArtifact.findMany.mockResolvedValue([])
  const digest = await buildStoryCompilerDigest('u', 'n', null, 'new-run')
  expect(digest).toContain('旧编译不能认证新版')
  expect(digest).toContain('普通正文工具仍可按原请求使用')
  expect(digest).not.toContain('终态已提交且匹配当前正文 revision/hash')
  expect(db.storyCompilation.update).not.toHaveBeenCalled()
  expect(db.storyCompilation.create).not.toHaveBeenCalled()
})

describe('same-task explicit tail-volume reprepare', () => {
  async function preparedVolume() {
    const proposal = { title: '远行', summary: '进入下一困局', boundary: { previousChapterId: 'old31', previousRevision: 3,
      quote: '守门人终于放下武器，交出了旧城的钥匙。', completedObjective: '取得钥匙', nextConflict: '穿过旧城寻人' } }
    const task = spec('写下一章')
    Object.assign(task.scope.writing, { tailVolume: { version: 1, creationProtocol: 2, targetOrderIndex: 32, previousChapterId: 'old31', previousRevision: 3 } })
    const readRun = db.agentRun.findFirst.getMockImplementation()!
    let writingBindings: unknown = null
    db.agentRun.update.mockImplementation(async ({ data }) => { writingBindings = data.writingBindings; return { writingBindings } })
    db.agentRun.findFirst.mockImplementation(async query => ({ ...await readRun(query), taskSpec: task, writingBindings }))
    const previous = { id: 'old31', title: '旧城', orderIndex: 31, revision: 3, content: proposal.boundary.quote, volumeId: 'old-volume', volume: { id: 'old-volume', title: '旧卷', summary: '旧困局' } }
    db.chapter.findFirst.mockImplementation(async ({ where }) => where.orderIndex === 32 ? null : previous)
    const compilations: Array<Record<string, unknown>> = []
    db.storyCompilation.findMany.mockImplementation(async () => [...compilations].reverse())
    db.storyCompilation.findFirst.mockImplementation(async () => [...compilations].reverse().find(item => item.status === 'active') ?? null)
    db.storyCompilation.create.mockImplementation(async ({ data }) => { const value = { status: 'active', ...data, id: `comp-${compilations.length}`, bridge: data.bridge.create }; compilations.push(value); return value })
    db.storyCompilation.update.mockImplementation(async ({ where, data }) => { const value = compilations.find(item => item.id === where.id)!; Object.assign(value, data); return value })
    db.storyCompilation.updateMany.mockImplementation(async () => { for (const item of compilations) item.status = 'abandoned'; return { count: compilations.length } })
    db.volume.findFirst.mockResolvedValue({ id: 'created-volume' })
    const create = vi.spyOn(volumeData, 'createVolumeData').mockResolvedValue({ id: 'created-volume' } as never)
    const input = { ...ctx, chapterId: undefined, targetOrderIndex: 32, mode: 'balanced' as const, intentSummary: '进入新阶段',
      volumeDecision: { kind: 'new_volume' as const, reason: '旧困局已收束', newVolume: proposal } }
    const first = await prepareStoryCompilation(input)
    await createWritingTailVolume(db as unknown as Prisma.TransactionClient, ctx, 32, proposal)
    return { input, proposal, first, compilations, create, previous }
  }
  it('actually prepares, creates, reprepares and reuses the original real volume for chapter placement', async () => {
    const f = await preparedVolume()
    const second = await prepareStoryCompilation(f.input)
    expect(second.compilation.id).not.toBe(f.first.compilation.id)
    expect(second.compilation.preparedContext).toMatchObject({ createdTailVolume: { id: 'created-volume', targetOrderIndex: 32 } })
    await expect(assertExplicitWritingVolumePlacement(db as unknown as Prisma.TransactionClient, ctx, 32, 'created-volume')).resolves.toBeUndefined()
    await expect(createWritingTailVolume(db as unknown as Prisma.TransactionClient, ctx, 32, f.proposal)).resolves.toMatchObject({ id: 'created-volume' })
    expect(f.create).toHaveBeenCalledOnce()
    expect(db.storyCompilation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'u', novelId: 'n', runId: { in: ['new-run'] }, targetOrderIndex: 32 }) }))
  })
  it('reuses the bound volume after its predecessor changes without rewriting the original creation proof', async () => {
    const f = await preparedVolume()
    const originalBindings = structuredClone((await db.agentRun.findFirst({})).writingBindings)
    f.previous.revision++
    const second = await prepareStoryCompilation(f.input)
    expect(second.compilation.preparedContext).toMatchObject({ createdTailVolume: { id: 'created-volume', targetOrderIndex: 32 } })
    expect((await db.agentRun.findFirst({})).writingBindings).toEqual(originalBindings)
    await expect(assertExplicitWritingVolumePlacement(db as unknown as Prisma.TransactionClient, ctx, 32, 'created-volume')).resolves.toBeUndefined()
    expect(f.create).toHaveBeenCalledOnce()
  })
  it.each(['proposal', 'continue', 'archived-volume'] as const)('blocks changed %s before abandoning the binding or creating a replacement', async scenario => {
    const f = await preparedVolume()
    if (scenario === 'archived-volume') db.volume.findFirst.mockResolvedValue(null)
    const input = scenario === 'proposal' ? { ...f.input, volumeDecision: { ...f.input.volumeDecision, newVolume: { ...f.proposal, title: '不同提议' } } }
      : scenario === 'continue' ? { ...f.input, volumeDecision: { kind: 'continue' as const, reason: '改为延续' } } : f.input
    const effects = db.storyCompilation.updateMany.mock.calls.length
    await expect(prepareStoryCompilation(input)).rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    expect(db.storyCompilation.updateMany).toHaveBeenCalledTimes(effects)
    expect(db.storyCompilation.create).toHaveBeenCalledOnce()
    expect(f.create).toHaveBeenCalledOnce()
  })
})
vi.mock('../../api/lib/agent/saved-chapter-work.js', () => ({ readCurrentSavedTaskChapters: vi.fn(async () => []) }))
