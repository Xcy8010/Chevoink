import type { AgentEffectReceipt, Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  db: { chapter: { findFirst: vi.fn(), updateMany: vi.fn() }, agentOperation: { findUnique: vi.fn() }, $transaction: vi.fn() },
  tx: {
    $queryRaw: vi.fn(),
    agentRun: { findFirst: vi.fn(), findFirstOrThrow: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    agentSession: { findFirst: vi.fn() }, agentChildExecutionGrant: { findUnique: vi.fn() },
    // Legacy runs have no AgentGoalExecution; keep the new goal fence on its
    // ordinary no-goal branch while preserving all manuscript assertions.
    agentGoalExecution: { findUnique: vi.fn() },
    chapter: { findFirst: vi.fn(), findFirstOrThrow: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), create: vi.fn(), count: vi.fn() },
    storyCompilation: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    agentArtifact: { findMany: vi.fn(), findFirstOrThrow: vi.fn(), update: vi.fn() },
    volume: { findFirst: vi.fn(), findMany: vi.fn() }, agentTaskRoot: { findUniqueOrThrow: vi.fn() },
  },
  reviewGuard: vi.fn(), stats: vi.fn(), memory: vi.fn(), compiler: vi.fn(), compilerScope: vi.fn(), flags: vi.fn(), craft: vi.fn(), placement: vi.fn(), place: vi.fn(),
  createVolume: vi.fn(),
  prepare: vi.fn(), prepareCursor: vi.fn(), rejectCursor: vi.fn(), commit: vi.fn(), failure: vi.fn(), reduce: vi.fn(),
}))
vi.mock('../../api/lib/prisma.js', () => ({
  prisma: m.db,
  DataAccessError: class extends Error { constructor(public status: number, public code: string, message: string) { super(message) } },
}))
vi.mock('../../api/lib/data/internal.js', async original => ({
  ...await original<typeof import('../../api/lib/data/internal.js')>(), recalculateNovelStats: m.stats,
}))
vi.mock('../../api/lib/data/volume.js', async original => ({
  ...await original<typeof import('../../api/lib/data/volume.js')>(),
  createVolumeData: m.createVolume, resolveChapterPlacement: m.placement, placeCreatedChapter: m.place,
}))
vi.mock('../../api/lib/agent/story-memory.js', () => ({ enqueueChapterMemoryExtraction: m.memory }))
vi.mock('../../api/lib/agent/story-compiler.js', () => ({ recordStoryCompilerWrite: m.compiler, compilationRunScope: m.compilerScope }))
vi.mock('../../api/lib/agent/chapter-review-guard.js', () => ({
  createChapterReviewReadScope: () => ({ inheritanceScope: { identities: new Set(), authenticating: new Set(), authenticated: new Map() }, terminalDraftScope: new WeakMap() }), assertChapterManuscriptRevision: m.reviewGuard }))
vi.mock('../../api/lib/agent/craft-library.js', () => ({ assertCraftOutputSafe: m.craft }))
vi.mock('../../api/lib/agent2-feature-flags.js', () => ({ isAgent2FeatureEnabled: m.flags }))
vi.mock('../../api/lib/agent/runtime-operations.js', () => ({ prepareOperation: m.prepare, commitOperationEffect: m.commit, recordToolFailure: m.failure }))
vi.mock('../../api/lib/agent/runtime-tool-cursor.js', () => ({ prepareToolCursorOperation: m.prepareCursor, rejectToolCursorCall: m.rejectCursor }))
vi.mock('../../api/lib/agent/runtime-reducer.js', async () => {
  const { z } = await import('zod')
  return { reduceExecutionReceipt: m.reduce, failedToolResultSchema: z.object({ outcome: z.literal('failed'), effectApplied: z.literal(false), code: z.string(), toolResult: z.object({ output: z.string(), summary: z.string() }) }).strict() }
})
vi.mock('../../api/lib/agent/tools/durable-create.js', () => ({ executeDurableCreate: vi.fn() }))

import { activeChapterScope } from '../../api/lib/data/internal.js'
import { clearRunBaselines, getChapterBaseline, getCreatedChapter, recordChapterBaseline, recordCreatedChapter } from '../../api/lib/agent/baseline.js'
import { chapterAppendTool, chapterCreateTool, chapterEditRangeTool, chapterRenameTool, chapterWriteTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { volumeCreateTool } from '../../api/lib/agent/tools/structure-tools.js'
import { executeDurableChapter, executeDurableChapterRename } from '../../api/lib/agent/tools/durable-chapter.js'
import type { AgentTool, ToolContext, ToolResult } from '../../api/lib/agent/tools/types.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { novelPlanHash } from '../../api/lib/agent/novel-plan-contract.js'
import { runtimeJson } from '../../api/lib/agent/runtime-common.js'
import { explicitTailVolumeTitle } from '../../api/lib/agent/writing-volume.js'

const tx = m.tx as unknown as Prisma.TransactionClient
const row = { id: 'c', novelId: 'n', authorId: 'u', volumeId: 'v', volume: { title: 'Volume', orderIndex: 1 }, title: 'Title', content: 'Before', revision: 4, wordCount: 6, orderIndex: 1, orderInVolume: 1, status: 'published', visibility: 'public', publishedContent: 'Snapshot', publishedRevision: 2, archivedAt: null }
let ownedRun: Record<string, unknown>
function authorScope(createAt?: number) {
  const prompt = createAt ? `写第${createAt}章，创建该目标章节。` : '修订当前章节的标题和正文。'
  const task = buildTaskSpec({ runId: 'r', novelId: 'n', chapterId: 'c', prompt })
  task.scope.writing = { version: 1, kind: 'bounded', titleAndBodyOnly: false, repairAuthorized: !createAt,
    targets: [{ orderIndex: createAt ?? 1, chapterId: createAt ? null : 'c' }] }
  ownedRun = { id: 'r', userId: 'u', novelId: 'n', sessionId: 's', chapterId: 'c', taskSpec: task,
    startRequest: { prompt }, status: 'running', manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 0 }, writingBindings: null }
  m.tx.agentRun.findFirst.mockImplementation(async ({ where }) => where.id === 'r' && where.userId === 'u' && where.novelId === 'n' ? ownedRun : null)
  m.tx.agentRun.findFirstOrThrow.mockImplementation(async ({ where }) => {
    if (where.id !== undefined && where.id !== 'r' || where.userId !== 'u' || where.novelId !== 'n'
      || where.taskSpec && where.taskSpec.equals !== task.id) throw new Error('Missing owned original run')
    return ownedRun
  })
  m.tx.agentRun.update.mockImplementation(async ({ data }) => Object.assign(ownedRun, data))
}
const ctx = (overrides: Partial<ToolContext> = {}): ToolContext => ({ userId: 'u', novelId: 'n', chapterId: 'c', runId: 'r', sessionId: 's', callId: 'call', mode: 'build', creativeFreedom: 'balanced', qualityMode: 'premium', signal: new AbortController().signal, emit: () => {}, ...overrides })
const durable = (action: string, cursor = true) => ctx({
  toolAuthority: new Map([[action, { permission: 'allow', alwaysConfirm: false, dangerous: false }]]),
  durableContent: { chapterId: 'c', expectedRevision: 4, operationKey: 'write', lease: { userId: 'u', runId: 'r', taskRootId: 'root', ownerId: 'worker', claimId: 'claim', epoch: 1n }, ...(cursor ? { cursor: { expectedRevision: 1, expectedHash: 'frame' } } : {}) },
})
const legacy: Array<[string, (context: ToolContext) => Promise<ToolResult>]> = [
  ['write', context => chapterWriteTool.execute(context, { content: 'After' })],
  ['append', context => chapterAppendTool.execute(context, { content: 'After' })],
  ['edit', context => chapterEditRangeTool.execute(context, { oldText: 'Before', newText: 'After' })],
  ['rename', context => chapterRenameTool.execute(context, { title: 'After' })],
]
const actions = ['chapter_write', 'chapter_append', 'chapter_edit_range'] as const
const contentArgs = (action: typeof actions[number], unchanged = false) => action === 'chapter_edit_range'
  ? { chapterId: 'c', oldText: 'Before', newText: unchanged ? 'Before' : 'After' }
  : { chapterId: 'c', content: unchanged ? 'Before' : 'After' }

beforeEach(() => {
  vi.resetAllMocks()
  Object.assign(m.db, { agentRun: m.tx.agentRun, agentSession: m.tx.agentSession, agentChildExecutionGrant: m.tx.agentChildExecutionGrant })
  m.tx.$queryRaw.mockImplementation(async (strings, ...values) => {
    const sql = strings.join('?')
    if (sql === 'SELECT id FROM novels WHERE id = ? FOR UPDATE' && values[0] === 'n') return [{ id: 'n' }]
    if (sql === 'SELECT id FROM agent_runs WHERE id = ? AND user_id = ? AND novel_id = ? FOR UPDATE'
      && values[0] === 'r' && values[1] === 'u' && values[2] === 'n') return [{ id: 'r' }]
    throw new Error(`Unexpected fixture lock: ${sql}`)
  })
  authorScope()
  m.tx.agentRun.findMany.mockResolvedValue([])
  m.compilerScope.mockResolvedValue({ runId: 'r' })
  m.tx.storyCompilation.findFirst.mockResolvedValue(null)
  m.tx.storyCompilation.findMany.mockResolvedValue([])
  m.tx.agentSession.findFirst.mockResolvedValue({ id: 's', userId: 'u', novelId: 'n', spawnedFromRunId: null, spawnedFromSessionId: null })
  m.tx.agentChildExecutionGrant.findUnique.mockResolvedValue(null)
  m.tx.chapter.findMany.mockResolvedValue([row])
  m.tx.volume.findMany.mockResolvedValue([{ id: 'v', title: 'Volume', novelId: 'n', orderIndex: 1, archivedAt: null }])
  m.tx.agentGoalExecution.findUnique.mockResolvedValue(null)
  clearRunBaselines('r')
  m.db.$transaction.mockImplementation(work => work(tx))
  m.db.chapter.findFirst.mockResolvedValue(row)
  m.tx.chapter.findFirst.mockResolvedValue(row)
  m.tx.chapter.updateMany.mockResolvedValue({ count: 1 })
  m.tx.chapter.count.mockResolvedValue(1)
  m.tx.agentTaskRoot.findUniqueOrThrow.mockResolvedValue({ novelId: 'n', sessionId: 's' })
  m.flags.mockImplementation(name => name === 'memory2' || name === 'storyCompiler')
  m.memory.mockResolvedValue('job')
  const operation = { id: 'op', inputHash: 'hash' }
  m.prepare.mockResolvedValue(operation)
  m.prepareCursor.mockResolvedValue({ operation, pending: { revision: 2, snapshotHash: 'pending' } })
  m.commit.mockImplementation(async (_lease, _id, _hash, work) => ({ result: await work(tx) }))
  m.failure.mockImplementation(async (_lease, input) => ({ result: { outcome: 'failed', effectApplied: false, code: input.code, toolResult: { output: input.output, summary: input.summary } } }))
})

it.each([[false, false], [true, false], [false, true], [true, true]] as const)('never replaces a nonempty chapter with an isolated section, durable=%s final=%s', async (native, final) => {
  const result = await chapterWriteTool.execute(native ? durable('chapter_write') : ctx(),
    { chapterId: 'c', content: '没有合稿', ...(final ? { writeBatchId: 'replace:batch:2', writeBatchFinal: true } : { writeBatchId: 'batch' }) })
  expect(result).toMatchObject({ outcome: 'failed', failureCode: 'CHAPTER_PARTIAL_REPLACEMENT' })
  expect(m.db.chapter.updateMany).not.toHaveBeenCalled()
  expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
  if (native) expect(m.failure).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ argumentRejected: true }))
})

it.each([undefined, 45, 9007199254740991, 'historical-cache', 'author-title', 'asked-title'] as const)('uses the authorized tail volume and saves chapter 46 with %s', async targetOrderIndex => {
  const previousEnding = '守门人终于放下武器，交出了旧城的钥匙。'
  const oldVolume = { id: 'v', orderIndex: 1, title: '旧卷', revision: 1 }
  const newVolume = { id: 'v2', orderIndex: 2, title: '远行', revision: 1 }
  const chapters = Array.from({ length: 45 }, (_, index) => ({
    ...row, id: 'c' + (index + 1), orderIndex: index + 1, orderInVolume: index + 1, volume: oldVolume,
    content: previousEnding, wordCount: previousEnding.length,
  }))
  const volumes = [oldVolume]
  authorScope(46)
  const spec = ownedRun.taskSpec as ReturnType<typeof buildTaskSpec>
  if (targetOrderIndex === 'author-title' || targetOrderIndex === 'asked-title') {
    const prompt = targetOrderIndex === 'author-title' ? '写第46章，创建该目标章节。由旧卷转入新卷《远行》。' : '写第46章。新建卷《远行》？'
    ownedRun.startRequest = { prompt }
    spec.goals = [prompt]
  }
  spec.scope.writing!.tailVolume = { version: 1, creationProtocol: 2, targetOrderIndex: 46, previousChapterId: 'c45', previousRevision: 4 }
  m.tx.chapter.findMany.mockImplementation(async () => chapters)
  m.tx.chapter.findFirst.mockImplementation(async ({ where }) => where.id
    ? chapters.find(chapter => chapter.id === where.id && (!where.revision || chapter.revision === where.revision))
    : where.orderIndex ? chapters.find(chapter => chapter.orderIndex === where.orderIndex) : chapters.at(-1))
  m.tx.chapter.findFirstOrThrow.mockImplementation(async ({ where }) => chapters.find(chapter => chapter.id === where.id))
  m.tx.chapter.count.mockImplementation(async () => chapters.length)
  m.tx.volume.findMany.mockImplementation(async () => volumes)
  m.tx.volume.findFirst.mockImplementation(async ({ where }) => volumes.find(volume => where.id ? volume.id === where.id : volume.orderIndex === where.orderIndex))
  m.createVolume.mockImplementation(async () => { volumes.push(newVolume); return newVolume })
  m.placement.mockImplementation(async (_tx, _novel, volumeId) =>
    ({ volume: volumes.find(volume => volume.id === volumeId), count: volumeId === newVolume.id ? 0 : 45, position: volumeId === newVolume.id ? 0 : 45 }))
  m.tx.chapter.create.mockImplementation(async ({ data }) => {
    const chapter = { ...row, ...data, id: 'c46', revision: 1, volume: volumes.find(volume => volume.id === data.volumeId) }
    chapters.push(chapter)
    return chapter
  })
  m.place.mockImplementation(async (_tx, _novel, created, _volumeId, position) => Object.assign(created, { orderIndex: 46, orderInVolume: position + 1 }))
  m.tx.chapter.updateMany.mockImplementation(async ({ where, data }) => {
    const index = chapters.findIndex(item => item.id === where.id && item.revision === where.revision)
    if (index < 0) return { count: 0 }
    chapters[index] = { ...chapters[index], ...data, revision: chapters[index].revision + 1 }
    return { count: 1 }
  })
  const context = ctx({ chapterId: 'c45', transaction: tx })
  if (targetOrderIndex === 'asked-title') {
    for (const callId of ['first', 'retry']) {
      await expect(volumeCreateTool.execute({ ...context, callId }, { title: '远行' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENTS' })
    }
    expect(m.createVolume).not.toHaveBeenCalled()
    expect(ownedRun.writingBindings).toBeNull()
    return
  }
  if (targetOrderIndex === 'historical-cache') {
    volumes.push(newVolume)
    m.tx.storyCompilation.findMany.mockResolvedValue([{
      preparedContext: { createdTailVolume: { id: newVolume.id, targetOrderIndex: 46, proposalHash: 'a'.repeat(64) } },
    }])
  } else if (targetOrderIndex === 'author-title') {
    await expect(volumeCreateTool.execute(context, { title: '《远行》' })).resolves.toMatchObject({ observedState: { id: newVolume.id } })
    await expect(volumeCreateTool.execute(context, { title: '模型重复给了卷名', position: 1,
      boundary: { quote: '多余字段', completedObjective: '原目标', nextConflict: '新目标' } })).resolves.toMatchObject({ observedState: { id: newVolume.id } })
    expect(m.createVolume).toHaveBeenCalledExactlyOnceWith('u', 'n', { title: '远行', summary: undefined }, tx)
  } else {
    const args = volumeCreateTool.parameters.parse({ title: newVolume.title, summary: '进入下一困局', targetOrderIndex,
      ...(targetOrderIndex === 9007199254740991 ? { position: 9007199254740991 } : {}), boundary: {
      previousChapterId: 'c45', previousRevision: 4, quote: previousEnding,
      completedObjective: '获得进入旧城的钥匙', nextConflict: '穿过旧城寻找失踪者',
    } })
    const volume = await volumeCreateTool.execute(context, args)
    expect(volume.observedState).toEqual({ kind: 'volume', id: newVolume.id, revision: 1 })
    const compact = volumeCreateTool.parameters.parse({ title: args.title, summary: args.summary, boundary: {
      quote: previousEnding, completedObjective: '获得进入旧城的钥匙', nextConflict: '穿过旧城寻找失踪者',
    } })
    expect(await volumeCreateTool.execute({ ...context, callId: 'retry' }, compact)).toMatchObject({ summary: '复用卷《远行》' })
    expect(m.createVolume).toHaveBeenCalledOnce()
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
  }
  if (targetOrderIndex === 9007199254740991) {
    await expect(chapterCreateTool.execute(context, { title: '入城', positionInVolume: 46, volumeId: oldVolume.id }))
      .rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
  }
  const create = targetOrderIndex === 45 ? { title: '入城', position: 46, volumeId: newVolume.id } : { title: '入城' }
  const chapter = await chapterCreateTool.execute(context, chapterCreateTool.parameters.parse(create))
  expect(chapter.observedState).toEqual({ kind: 'chapter', id: 'c46', revision: 1 })
  const body = '林舟将钥匙插进锁孔，听见门后传来脚步声。'
  const write = await chapterWriteTool.execute(context, { chapterId: 'c46', content: body,
    ...(targetOrderIndex === 45 ? { targetOrderIndex: 1 } : {}) })
  expect(write.display).toMatchObject({ kind: 'chapterDiff', chapterId: 'c46', after: body, revision: 2 })
  expect(chapters[45]).toMatchObject({ volumeId: newVolume.id, orderIndex: 46, orderInVolume: 1, content: body, revision: 2 })
  expect(chapters[44]).toMatchObject({ volumeId: oldVolume.id, orderIndex: 45, content: previousEnding, revision: 4 })
  if (targetOrderIndex === 'historical-cache') expect(m.createVolume).not.toHaveBeenCalled()
})

it.each(['新建卷《远行》？', '新建卷《远行》，如果合适。', '如果合适，另开新卷《远行》。', '不要新建卷《远行》。', '原文写着“新建卷《远行》”。', '新建卷《远行》。新建卷《回港》。'])('does not treat a question, contingent, negated, quoted or ambiguous title as an authored tail volume: %s', prompt => {
  expect(explicitTailVolumeTitle(prompt)).toBeUndefined()
})

function expectNoEffects() {
  expect(m.stats).not.toHaveBeenCalled()
  expect(m.memory).not.toHaveBeenCalled()
  expect(m.compiler).not.toHaveBeenCalled()
}
function expectCas() {
  expect(m.tx.chapter.updateMany.mock.calls[0][0].where).toEqual({ id: 'c', ...activeChapterScope('n'), authorId: 'u', revision: 4 })
  const data = m.tx.chapter.updateMany.mock.calls[0][0].data
  expect(data.revision).toEqual({ increment: 1 })
  for (const key of ['archivedAt', 'archivedByImportId', 'status', 'visibility', 'publishedContent', 'publishedRevision']) expect(data).not.toHaveProperty(key)
}

describe('chapter body source-authentication transaction boundary', () => {
  it.each(actions)('%s completes one guarded CAS after source work exceeds five seconds', async action => {
    let timeout = 5000, elapsed = 0
    const consume = vi.fn().mockResolvedValue(undefined)
    m.db.$transaction.mockImplementation(async (work, options) => {
      timeout = options?.timeout ?? 5000
      return work(tx)
    })
    m.reviewGuard.mockImplementation(async () => {
      // Model actual elapsed source reads without sleeping or weakening the guard.
      elapsed += 6100
      if (elapsed > timeout) throw Object.assign(new Error('Synthetic expired transaction'), { code: 'P2028' })
      return consume
    })
    const after = action === 'chapter_append' ? 'Before\n\nAfter' : 'After'
    m.tx.chapter.findFirst.mockImplementation(async ({ where }) => where.revision === 5 ? { ...row, content: after, revision: 5 } : row)
    const result = action === 'chapter_write' ? await chapterWriteTool.execute(ctx(), { chapterId: 'c', content: 'After' })
      : action === 'chapter_append' ? await chapterAppendTool.execute(ctx(), { chapterId: 'c', content: 'After' })
        : await chapterEditRangeTool.execute(ctx(), { chapterId: 'c', oldText: 'Before', newText: 'After' })
    expect(result.display).toMatchObject({ before: 'Before', after, revision: 5 })
    expect(elapsed).toBeGreaterThan(5000)
    expect(m.db.$transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { timeout: 20_000 })
    expect(m.reviewGuard).toHaveBeenCalledOnce()
    expect(m.reviewGuard.mock.calls[0][0]).toBe(tx)
    expect(m.tx.chapter.updateMany).toHaveBeenCalledOnce()
    expect(consume).toHaveBeenCalledOnce()
    expect(m.tx.chapter.updateMany.mock.invocationCallOrder[0]).toBeLessThan(consume.mock.invocationCallOrder[0])
    expectCas()
  })

  it.each(actions)('%s preserves the caller effect transaction without nesting or retrying', async action => {
    const consume = vi.fn().mockResolvedValue(undefined)
    m.reviewGuard.mockResolvedValue(consume)
    const context = ctx({ transaction: tx })
    const result = action === 'chapter_write' ? await chapterWriteTool.execute(context, { chapterId: 'c', content: 'After' })
      : action === 'chapter_append' ? await chapterAppendTool.execute(context, { chapterId: 'c', content: 'After' })
        : await chapterEditRangeTool.execute(context, { chapterId: 'c', oldText: 'Before', newText: 'After' })
    expect(result.outcome).toBeUndefined()
    expect(m.db.$transaction).not.toHaveBeenCalled()
    expect(m.reviewGuard).toHaveBeenCalledOnce()
    expect(m.reviewGuard.mock.calls[0][0]).toBe(tx)
    expect(m.tx.chapter.updateMany).toHaveBeenCalledOnce()
    expect(consume).toHaveBeenCalledOnce()
    expectCas()
  })

  it('keeps a metadata-only rename on the ordinary transaction budget', async () => {
    await chapterRenameTool.execute(ctx(), { chapterId: 'c', title: 'After' })
    expect(m.db.$transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function))
    expect(m.reviewGuard).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).toHaveBeenCalledOnce()
    expectCas()
  })
})

describe('legacy Agent chapter archive guards', () => {
  it.each(['legacy', 'durable'].flatMap(executor => actions.map(action => ({ executor, action }))))('projects the same applied body facts for $executor $action without changing canonical results', async ({ executor, action }) => {
    const after = action === 'chapter_append' ? 'Before\n\nAfter' : 'After'
    m.tx.chapter.findFirst.mockImplementation(async ({ where }) => where.revision === 5 ? { ...row, revision: 5, content: after } : row)
    let canonical: unknown
    m.commit.mockImplementation(async (_lease, _id, _hash, work) => {
      canonical = await work(tx)
      const metadata = { operationId: 'op', resultHash: runtimeJson(canonical).hash } satisfies Pick<AgentEffectReceipt, 'operationId' | 'resultHash'>
      return { ...metadata, result: canonical }
    })
    const result = executor === 'durable' ? await executeDurableChapter(durable(action), action, contentArgs(action))
      : action === 'chapter_write' ? await chapterWriteTool.execute(ctx(), contentArgs(action) as { chapterId: string; content: string })
        : action === 'chapter_append' ? await chapterAppendTool.execute(ctx(), contentArgs(action) as { chapterId: string; content: string })
          : await chapterEditRangeTool.execute(ctx(), { chapterId: 'c', oldText: 'Before', newText: 'After' })
    expect(result.resultSemantics).toMatchObject({ kind: 'applied', effectDomain: 'chapter_body', effectState: 'committed',
      reasonCode: 'CHAPTER_BODY_APPLIED', scope: { runId: 'r', callId: 'call', targetId: 'c', revision: 5 } })
    expect(result.display).toMatchObject({ before: 'Before', after, revision: 5 })
    expect(result.outcome).toBeUndefined()
    expect(m.tx.chapter.updateMany).toHaveBeenCalledTimes(1)
    expect(m.stats).toHaveBeenCalledTimes(1)
    expect(m.memory).toHaveBeenCalledTimes(1)
    expect(m.compiler).toHaveBeenCalledTimes(1)
    if (executor === 'durable') {
      expect(JSON.stringify(canonical)).not.toContain('resultSemantics')
      expect(result.resultSemantics?.provenance).toMatchObject({ taskRootId: 'root', operationId: 'op',
        receipt: { id: 'op', resultHash: runtimeJson(canonical).hash } })
    }
  })

  it.each(['legacy', 'durable'].flatMap(executor => ['chapter_write', 'chapter_edit_range'].map(action => ({ executor, action }))))('projects $executor $action no_change without CAS or revision consumption', async ({ executor, action }) => {
    const consume = vi.fn()
    m.reviewGuard.mockResolvedValue(consume)
    const result = executor === 'durable' ? await executeDurableChapter(durable(action), action as typeof actions[number], contentArgs(action as typeof actions[number], true))
      : action === 'chapter_write' ? await chapterWriteTool.execute(ctx(), { chapterId: 'c', content: 'Before' })
        : await chapterEditRangeTool.execute(ctx(), { chapterId: 'c', oldText: 'Before', newText: 'Before' })
    expect(result.resultSemantics).toMatchObject({ kind: 'no_change', effectDomain: 'chapter_body', effectState: 'known_not_applied',
      reasonCode: 'CHAPTER_BODY_UNCHANGED', scope: { targetId: 'c', revision: 4 } })
    expect(result.display).toMatchObject({ before: 'Before', after: 'Before', revision: 4, appliedDirectly: true })
    expect(result.outcome).toBeUndefined()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expect(consume).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it.each([false, true])('leaves legacy outer transaction results unannotated for changed=%s', async changed => {
    const result = await chapterWriteTool.execute(ctx({ transaction: tx }), { chapterId: 'c', content: changed ? 'After' : 'Before' })
    expect(result.resultSemantics).toBeUndefined()
    expect(m.db.$transaction).not.toHaveBeenCalled()
  })

  it.each(['legacy', 'durable'] as const)('validates and consumes a multi-patch batch once in %s', async kind => {
    const before = 'Before', after = 'AbcD'
    const patches = [{ oldText: 'Be', newText: 'Abc' }, { oldText: 'fore', newText: 'D' }]
    const consume = vi.fn().mockResolvedValue(undefined)
    m.reviewGuard.mockResolvedValue(consume)
    m.tx.chapter.findFirst.mockResolvedValue({ ...row, content: before })
    const result = kind === 'legacy' ? await chapterEditRangeTool.execute(ctx(), { chapterId: 'c', patches })
      : await executeDurableChapter(durable('chapter_edit_range'), 'chapter_edit_range', { chapterId: 'c', patches })
    expect(result.display).toMatchObject({ kind: 'chapterDiff', before, after })
    expect(m.reviewGuard).toHaveBeenCalledTimes(1)
    expect(m.reviewGuard.mock.calls[0][3]).toMatchObject({ mutation: 'range', mergedBatch: true, after })
    expect(m.tx.chapter.updateMany).toHaveBeenCalledTimes(1)
    expect(consume).toHaveBeenCalledTimes(1)
    expectCas()
  })
  it.each(['legacy', 'durable'] as const)('leaves all effects and consumption untouched for an invalid second patch in %s', async kind => {
    const patches = [{ oldText: 'Be', newText: 'Abc' }, { oldText: 'missing', newText: 'D' }]
    const result = kind === 'legacy' ? await chapterEditRangeTool.execute(ctx(), { chapterId: 'c', patches })
      : await executeDurableChapter(durable('chapter_edit_range'), 'chapter_edit_range', { chapterId: 'c', patches })
    expect(result).toMatchObject({ outcome: 'failed', failureCode: 'CHAPTER_ANCHOR_CONFLICT' })
    expect(result.resultSemantics).toMatchObject({ kind: 'failed', effectState: 'known_not_applied', reasonCode: 'CHAPTER_ANCHOR_CONFLICT' })
    expect(m.reviewGuard).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })
  it.each([0, 1])('consumes a new-draft revision only after successful legacy CAS (count=%s)', async count => {
    const consume = vi.fn().mockResolvedValue(undefined)
    m.reviewGuard.mockResolvedValue(consume)
    m.tx.chapter.updateMany.mockResolvedValue({ count })
    await chapterWriteTool.execute(ctx(), { chapterId: 'c', content: 'After' })
    expect(consume).toHaveBeenCalledTimes(count)
    if (count) expect(m.tx.chapter.updateMany.mock.invocationCallOrder[0]).toBeLessThan(consume.mock.invocationCallOrder[0])
  })
  it('an obsolete range anchor is a failed edit rather than a successful revision', async () => {
    const result = await chapterEditRangeTool.execute(ctx(), { chapterId: 'c', oldText: '不属于当前正文的旧证据', newText: '不应写入' })
    expect(result).toMatchObject({ outcome: 'failed', failureCode: 'CHAPTER_ANCHOR_CONFLICT' })
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })
  it.each(actions)('%s checks review admission in the same transaction before manuscript effects', async action => {
    const { DataAccessError } = await import('../../api/lib/prisma.js')
    m.reviewGuard.mockRejectedValue(new DataAccessError(409, 'REVIEW_AUTOMATION_STOPPED', '检查次数已用完'))
    const execute = action === 'chapter_write' ? chapterWriteTool.execute(ctx(), { chapterId: 'c', content: 'After' })
      : action === 'chapter_append' ? chapterAppendTool.execute(ctx(), { chapterId: 'c', content: 'After' })
      : chapterEditRangeTool.execute(ctx(), { chapterId: 'c', oldText: 'Before', newText: 'After' })
    await expect(execute).rejects.toMatchObject({ code: 'REVIEW_AUTOMATION_STOPPED' })
    expect(m.reviewGuard).toHaveBeenCalledWith(tx, expect.objectContaining({ runId: 'r' }), expect.objectContaining({ id: 'c', revision: 4 }),
      expect.objectContaining({ mutation: action === 'chapter_write' ? 'replace' : action === 'chapter_append' ? 'append' : 'range' }))
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })
  it.each(['write', 'range'] as const)('unchanged legacy %s authenticates the active revision without consuming or recording effects', async action => {
    const consume = vi.fn()
    m.reviewGuard.mockResolvedValue(consume)
    const result = action === 'write' ? await chapterWriteTool.execute(ctx(), { chapterId: 'c', content: 'Before' })
      : await chapterEditRangeTool.execute(ctx(), { chapterId: 'c', oldText: 'Before', newText: 'Before' })
    expect(result.display).toMatchObject({ before: 'Before', after: 'Before', revision: 4 })
    expect(m.tx.chapter.findFirst).toHaveBeenCalledWith({ where: { id: 'c', ...activeChapterScope('n'), authorId: 'u', revision: 4 } })
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expect(m.reviewGuard).toHaveBeenCalledWith(tx, expect.objectContaining({ runId: 'r' }), expect.objectContaining({ id: 'c', revision: 4 }),
      expect.objectContaining({ after: row.content }))
    expect(consume).not.toHaveBeenCalled()
    expectNoEffects()
  })
  it.each(legacy)('%s rejects the previous manuscript epoch even if chapter revision still matches', async (_name, execute) => {
    recordChapterBaseline('r', 'c', 4)
    m.tx.agentRun.findFirst.mockResolvedValue({ ...ownedRun, manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 1 } })
    await expect(execute(ctx())).rejects.toMatchObject({ code: 'IMPORT_SCOPE_CHANGED' })
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it('does not create a target-less chapter from a run authorized before import/restore', async () => {
    m.tx.agentRun.findFirst.mockResolvedValue({ manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 1 } })
    await expect(chapterCreateTool.execute(ctx(), { title: 'Next chapter' })).rejects.toMatchObject({ code: 'IMPORT_SCOPE_CHANGED' })
    expect(m.tx.volume.findFirst).not.toHaveBeenCalled()
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
    expectNoEffects()
  })
  it.each(legacy)('%s rejects an archived chapter or archived parent volume with a still-matching baseline', async (_name, execute) => {
    recordChapterBaseline('r', 'c', 4)
    m.db.chapter.findFirst.mockResolvedValue(null)
    expect(await execute(ctx())).toMatchObject({ outcome: 'failed' })
    expect(m.db.chapter.findFirst).toHaveBeenCalledWith({ where: { id: 'c', ...activeChapterScope('n'), authorId: 'u' } })
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it.each(legacy)('%s fences archival after its read without changing status or recording effects', async (_name, execute) => {
    recordChapterBaseline('r', 'c', 4)
    m.tx.chapter.updateMany.mockResolvedValue({ count: 0 })
    expect(await execute(ctx())).toMatchObject({ outcome: 'failed' })
    expectCas()
    expectNoEffects()
    expect(getChapterBaseline('r', 'c')).toBe(4)
  })

  it.each(legacy)('%s still rejects stale revision baselines before CAS', async (_name, execute) => {
    recordChapterBaseline('r', 'c', 3)
    expect(await execute(ctx())).toMatchObject({ outcome: 'failed' })
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it.each(legacy)('%s keeps caller transaction and publication state, without advancing an uncommitted baseline', async (_name, execute) => {
    m.tx.chapter.findFirst.mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, revision: 5 })
    expect((await execute(ctx({ transaction: tx }))).outcome).toBeUndefined()
    expectCas()
    expect(m.db.chapter.findFirst).not.toHaveBeenCalled()
    expect(m.db.chapter.updateMany).not.toHaveBeenCalled()
    expect(m.db.$transaction).not.toHaveBeenCalled()
    expect(m.stats).toHaveBeenCalledWith(tx, 'n')
    expect(getChapterBaseline('r', 'c')).toBeNull()
    for (const [, transaction] of m.memory.mock.calls) expect(transaction).toBe(tx)
    for (const [, transaction] of m.compiler.mock.calls) expect(transaction).toBe(tx)
  })

  it('binds the legacy returned revision to its CAS inside the short transaction', async () => {
    m.tx.chapter.findFirst.mockResolvedValue({ ...row, revision: 5 })
    const result = await chapterWriteTool.execute(ctx(), { content: 'After' })
    expect(result.display).toMatchObject({ revision: 5, appliedDirectly: true })
    expect(m.db.$transaction).toHaveBeenCalledTimes(1)
    expect(m.tx.chapter.findFirst).toHaveBeenCalledWith({ where: { id: 'c', ...activeChapterScope('n'), authorId: 'u', revision: 5 } })
  })
  it('keeps an omitted writer ID on the frozen target after reading background chapter content', async () => {
    recordChapterBaseline('r', 'old-background', 2)
    m.tx.chapter.findFirst.mockResolvedValue({ ...row, revision: 5 })
    const result = await chapterWriteTool.execute(ctx({ chapterId: 'old-background' }), { content: 'After' })
    expect(result.display).toMatchObject({ chapterId: 'c', after: 'After' })
    expect(m.db.chapter.findFirst).toHaveBeenCalledWith({ where: { id: 'c', ...activeChapterScope('n'), authorId: 'u' } })
    expect(m.tx.chapter.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'c', revision: 4 }) }))
  })

  it('does not recreate an archived ID cached by an old run', async () => {
    recordCreatedChapter('r', 'Title', 'old')
    m.db.chapter.findFirst.mockResolvedValue(null)
    expect(await chapterCreateTool.execute(ctx(), { title: 'Title' })).toMatchObject({ outcome: 'failed' })
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
    expect(m.db.$transaction).not.toHaveBeenCalled()
  })

  it('validates explicit placement even when the title cache already points to an owned chapter', async () => {
    recordCreatedChapter('r', 'Title', 'c')
    await expect(chapterCreateTool.execute(ctx(), { title: 'Title', position: 2 })).rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
    expect(m.tx.agentRun.update).not.toHaveBeenCalled()
    expect(getCreatedChapter('r', 'Title')).toBe('c')
    expectNoEffects()
  })

  it.each([{ volumeOrder: 2, positionInVolume: 1 }, { volumeOrder: 1, positionInVolume: 2 }])('rejects an unmatched volume target without falling back to the first slot: %j', async args => {
    m.tx.volume.findFirst.mockResolvedValue({ id: args.volumeOrder === 2 ? 'other-v' : 'v', novelId: 'n', orderIndex: args.volumeOrder, archivedAt: null })
    await expect(chapterCreateTool.execute(ctx(), { title: 'Different', content: 'Must not write', ...args })).rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expect(m.tx.agentRun.update).not.toHaveBeenCalled()
    expect(getCreatedChapter('r', 'Different')).toBeNull()
    expectNoEffects()
  })

  it('keeps an actual created chapter retry idempotent after cache placement validation', async () => {
    authorScope(1)
    const created = { ...row, volume: { title: 'Volume', orderIndex: 1 } }
    m.placement.mockResolvedValue({ volume: { id: 'v' }, count: 1, position: 0 })
    m.tx.chapter.create.mockResolvedValue(row)
    m.tx.chapter.findFirstOrThrow.mockResolvedValue(created)
    const first = await chapterCreateTool.execute(ctx(), { title: 'Title', position: 1 })
    expect(first.summary).toContain('新建')
    expect(getCreatedChapter('r', 'Title')).toBe('c')
    m.tx.chapter.findFirst.mockResolvedValue(created)
    m.stats.mockClear()
    m.memory.mockClear()
    m.compiler.mockClear()
    const retry = await chapterCreateTool.execute(ctx(), { title: 'Title', position: 1 })
    expect(retry.summary).toContain('复用')
    expect(retry.observedState?.id).toBe(first.observedState?.id)
    expect(m.tx.chapter.create).toHaveBeenCalledTimes(1)
    expectNoEffects()
  })

  it.each(['explicit-overflow', 'frozen-overflow', 'hydrated-mismatch'] as const)('rejects %s rather than binding a clamped volume insertion to another global slot', async scenario => {
    authorScope(39)
    const chapters = Array.from({ length: 38 }, (_, index) => ({ ...row, id: `c-${index + 1}`, orderIndex: index + 1,
      volumeId: index < 16 ? 'v' : 'v2', orderInVolume: index < 16 ? index + 1 : index - 15, volume: { title: 'Volume', orderIndex: index < 16 ? 1 : 2 } }))
    m.tx.chapter.findMany.mockResolvedValue(chapters)
    m.tx.chapter.findFirst.mockImplementation(async ({ where }) => where.orderIndex === 39 ? null : { ...chapters.at(-1), volumeId: 'v2' })
    m.tx.volume.findFirst.mockResolvedValue({ id: 'v', novelId: 'n', orderIndex: 1, archivedAt: null })
    m.placement.mockResolvedValue({ volume: { id: 'v', orderIndex: 1 }, count: 16, position: 16 })
    if (scenario === 'frozen-overflow') {
      const task = ownedRun.taskSpec as ReturnType<typeof buildTaskSpec>
      task.scope.writing!.targets[0] = { orderIndex: 39, chapterId: null, volumeId: 'v', positionInVolume: 39 }
    }
    if (scenario === 'hydrated-mismatch') {
      m.placement.mockResolvedValue({ volume: { id: 'v2', orderIndex: 2 }, count: 22, position: 22 })
      m.tx.chapter.create.mockResolvedValue({ ...row, id: 'created' })
      m.tx.chapter.findFirstOrThrow.mockResolvedValue({ ...row, id: 'created', orderIndex: 17, orderInVolume: 17 })
    }
    await expect(chapterCreateTool.execute(ctx(), { title: 'Wrong binding', ...(scenario === 'explicit-overflow' ? { volumeOrder: 1, positionInVolume: 39 } : {}) }))
      .rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    if (scenario !== 'hydrated-mismatch') expect(m.tx.chapter.create).not.toHaveBeenCalled()
    expect(m.tx.agentRun.update).not.toHaveBeenCalled()
    expect(getCreatedChapter('r', 'Wrong binding')).toBeNull()
    expectNoEffects()
  })

  it.each(['volume', 'local'] as const)('keeps frozen %s placement when a bound chapter moved, while omitted placement still reuses its identity', async scenario => {
    const task = ownedRun.taskSpec as ReturnType<typeof buildTaskSpec>
    task.scope.writing!.targets[0] = { orderIndex: 2, chapterId: 'c', volumeId: 'v2', positionInVolume: 1 }
    const moved = { ...row, volumeId: scenario === 'volume' ? 'v' : 'v2', orderInVolume: scenario === 'volume' ? 1 : 2 }
    m.tx.chapter.findMany.mockResolvedValue([moved])
    m.tx.chapter.findFirst.mockResolvedValue(moved)
    m.tx.volume.findFirst.mockResolvedValue({ id: moved.volumeId, novelId: 'n', orderIndex: scenario === 'volume' ? 1 : 2, archivedAt: null })
    await expect(chapterCreateTool.execute(ctx(), { title: 'Must not move', volumeOrder: scenario === 'volume' ? 1 : 2, positionInVolume: moved.orderInVolume }))
      .rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    await expect(chapterCreateTool.execute(ctx(), { title: 'Must not move', volumeOrder: scenario === 'volume' ? 1 : 2 }))
      .rejects.toMatchObject({ code: 'AUTHOR_CHAPTER_SCOPE' })
    const omitted = await chapterCreateTool.execute(ctx(), { title: 'Must not move' })
    expect(omitted.summary).toContain('复用')
    expect(omitted.display).toMatchObject({ kind: 'chapterRef', chapterId: 'c' })
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
    expect(m.tx.agentRun.update).not.toHaveBeenCalled()
    expect(getCreatedChapter('r', 'Must not move')).toBeNull()
    expectNoEffects()
  })

  it('truthfully reuses an admitted historical chapter without recording it as newly created or changing stats/body', async () => {
    m.tx.chapter.findFirst.mockResolvedValue({ ...row, volume: { title: 'Volume', orderIndex: 1 } })
    const reused = await chapterCreateTool.execute(ctx(), { title: 'Different', content: 'Must not write', position: 1 })
    expect(reused.summary).toContain('复用')
    expect(reused.output).toContain('本次未创建、改名或写入章节')
    expect(reused.display).toMatchObject({ kind: 'chapterRef', chapterId: 'c' })
    expect(reused.snapshot).toBeUndefined()
    expect(reused.semanticTransition).toBeUndefined()
    expect(getCreatedChapter('r', row.title)).toBeNull()
    expect(getCreatedChapter('r', 'Different')).toBeNull()
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it('throws inside the transaction if post-CAS active hydration fails, instead of committing a reported failure', async () => {
    m.tx.chapter.findFirst.mockResolvedValue(null)
    await expect(chapterWriteTool.execute(ctx(), { content: 'After' })).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    expectCas()
    expectNoEffects()
    expect(getChapterBaseline('r', 'c')).toBeNull()
  })

  it('rejects an archived volume ordinal before creating anything', async () => {
    authorScope(2)
    m.tx.volume.findFirst.mockResolvedValue(null)
    await expect(chapterCreateTool.execute(ctx(), { title: 'New', volumeOrder: 1 })).rejects.toMatchObject({ code: 'VOLUME_NOT_FOUND' })
    expect(m.tx.volume.findFirst).toHaveBeenCalledWith({ where: { novelId: 'n', archivedAt: null, orderIndex: 1 } })
    expect(m.tx.chapter.create).not.toHaveBeenCalled()
  })

  it('binds an explicitly frozen future detail even when the legacy compiler feature flag is disabled', async () => {
    authorScope(1)
    m.flags.mockReturnValue(false)
    m.placement.mockResolvedValue({ volume: { id: 'v' }, count: 1, position: 0 })
    m.tx.chapter.create.mockResolvedValue(row)
    m.tx.chapter.findFirstOrThrow.mockResolvedValue(row)
    const outline = { id: 'outline', title: '大纲', content: '本章取得钥匙', metadata: { savedAsPlan: true, planKind: 'outline' } }
    const detail = { id: 'detail', title: '细纲', content: '绕过锁门，取得钥匙', metadata: { savedAsPlan: true, planKind: 'detail', parentPlanId: outline.id, parentPlanHash: novelPlanHash(outline), target: { kind: 'future', targetOrderIndex: 1 } } }
    const planContext = { version: 1, outline: { ...outline, planHash: novelPlanHash(outline) }, detail: { ...detail, planHash: novelPlanHash(detail) }, parentPlanHash: novelPlanHash(outline), target: detail.metadata.target }
    m.tx.storyCompilation.findFirst.mockResolvedValue({ id: 'comp', targetOrderIndex: 1, preparedContext: { planContext } })
    m.tx.storyCompilation.findMany.mockResolvedValue([{ id: 'comp', preparedContext: { planContext } }])
    m.tx.agentArtifact.findMany.mockResolvedValue([outline, detail])
    m.tx.agentArtifact.findFirstOrThrow.mockResolvedValue(detail)
    await chapterCreateTool.execute(ctx(), { title: 'New', position: 1 })
    expect(m.tx.storyCompilation.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'u', novelId: 'n', runId: 'r' }) }))
    expect(m.tx.agentArtifact.update).toHaveBeenCalledWith({ where: { id: 'detail' }, data: { metadata: expect.objectContaining({ target: { kind: 'chapter', chapterId: 'c' } }) } })
    expect(m.tx.storyCompilation.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'comp' }, data: expect.objectContaining({ chapterId: 'c' }) }))
    expect(m.compiler).not.toHaveBeenCalled()
  })

  it('scopes global placement, last chapter, count and created-row hydration', async () => {
    authorScope(1)
    m.placement.mockResolvedValue({ volume: { id: 'v' }, count: 1, position: 0 })
    m.tx.chapter.create.mockResolvedValue(row)
    m.tx.chapter.findFirstOrThrow.mockResolvedValue({ ...row, volume: { title: 'Volume', orderIndex: 1 } })
    await chapterCreateTool.execute(ctx(), { title: 'New', position: 1 })
    expect(m.tx.chapter.findFirst).toHaveBeenCalledWith({ where: { ...activeChapterScope('n'), orderIndex: 1 } })
    expect(m.tx.chapter.findFirst).toHaveBeenCalledWith({ where: activeChapterScope('n'), orderBy: { orderIndex: 'desc' }, select: { volumeId: true } })
    expect(m.tx.chapter.count).toHaveBeenCalledWith({ where: activeChapterScope('n') })
    expect(m.tx.chapter.findFirstOrThrow.mock.calls[0][0].where).toEqual({ id: 'c', ...activeChapterScope('n'), authorId: 'u' })
    expect(m.tx.chapter.create.mock.calls[0][0].data.status).toBe('draft')
  })
})

describe('durable Agent chapter archive guards', () => {
  it.each(['DENIED', 'EXPIRED'] as const)('diagnoses saved approval %s without changing old outcome/failureCode or its receipt', async suffix => {
    const { DataAccessError } = await import('../../api/lib/prisma.js')
    const code = `TOOL_APPROVAL_${suffix}`
    const saved = { outcome: 'failed', effectApplied: false, code, toolResult: { output: '原审批决定', summary: '未执行' } }
    const receipt = { operationId: 'rejected-op', result: saved, resultHash: runtimeJson(saved).hash } satisfies Pick<AgentEffectReceipt, 'operationId' | 'resultHash'> & { result: typeof saved }
    const original = structuredClone(receipt)
    m.prepareCursor.mockRejectedValue(new DataAccessError(409, `RUNTIME_APPROVAL_${suffix}`, '原决定阻止执行'))
    m.rejectCursor.mockResolvedValue({ operation: { id: 'rejected-op' }, receipt, pending: { revision: 2, snapshotHash: 'pending' } })
    const result = await executeDurableChapter(durable('chapter_write'), 'chapter_write', contentArgs('chapter_write'))
    expect(result.outcome).toBe('failed')
    expect(result.failureCode).toBeUndefined()
    expect(result.resultSemantics).toMatchObject({ kind: 'failed', effectState: 'known_not_applied', reasonCode: code,
      provenance: { operationId: 'rejected-op', receipt: { id: receipt.operationId, resultHash: receipt.resultHash } } })
    expect(receipt).toEqual(original)
    expect(m.commit).not.toHaveBeenCalled()
    expect(m.tx.chapter.findFirst).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it.each([false, true].flatMap(changed => [false, true].map(hasProgress => ({ changed, hasProgress }))))('projects old/new saved body receipts equivalently changed=$changed progress=$hasProgress', async ({ changed, hasProgress }) => {
    const saved = { toolResult: { output: '原回执文字', summary: '原摘要', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: 'Title',
      before: 'Before', after: changed ? 'After' : 'Before', appliedDirectly: true, revision: changed ? 5 : 4 },
      snapshot: { target: 'chapter', targetId: 'c', field: 'content', previousValue: 'Before' } }, memoryJobId: null,
      ...(hasProgress ? { progress: { kind: 'content_revision', targetId: 'c', beforeHash: 'old', afterHash: 'new' } } : {}) }
    const receipt = { operationId: 'op', result: saved, resultHash: runtimeJson(saved).hash } satisfies Pick<AgentEffectReceipt, 'operationId' | 'resultHash'> & { result: typeof saved }
    const original = structuredClone(receipt)
    m.commit.mockResolvedValue(receipt)
    const result = await executeDurableChapter(durable('chapter_write'), 'chapter_write', contentArgs('chapter_write'))
    expect(result.resultSemantics).toMatchObject({ kind: changed ? 'applied' : 'no_change',
      effectState: changed ? 'committed' : 'known_not_applied', scope: { targetId: 'c', revision: changed ? 5 : 4 },
      provenance: { source: 'durable_receipt', operationId: 'op', receipt: { id: 'op', resultHash: original.resultHash } } })
    expect(result.output).toBe(saved.toolResult.output)
    expect(result.display).toEqual(saved.toolResult.display)
    expect(receipt).toEqual(original)
    expect(m.tx.chapter.findFirst).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
    expect(m.reduce).toHaveBeenCalledTimes(1)
  })

  it('projects the exact saved failure code without changing the canonical failed receipt', async () => {
    const saved = { outcome: 'failed', effectApplied: false, code: 'CHAPTER_ANCHOR_CONFLICT', toolResult: { output: '原拒绝', summary: '未执行' } }
    const receipt = { operationId: 'op', result: saved, resultHash: runtimeJson(saved).hash } satisfies Pick<AgentEffectReceipt, 'operationId' | 'resultHash'> & { result: typeof saved }
    const original = structuredClone(receipt)
    m.commit.mockResolvedValue(receipt)
    const result = await executeDurableChapter(durable('chapter_write'), 'chapter_write', contentArgs('chapter_write'))
    expect(result).toMatchObject({ outcome: 'failed', failureCode: saved.code,
      resultSemantics: { kind: 'failed', effectState: 'known_not_applied', reasonCode: saved.code,
        provenance: { receipt: { id: receipt.operationId, resultHash: receipt.resultHash } } } })
    expect(receipt).toEqual(original)
    expect(m.tx.chapter.findFirst).not.toHaveBeenCalled()
    expect(m.failure).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it.each(['RUNTIME_RECONCILIATION_REQUIRED', 'DATABASE_UNAVAILABLE'])('keeps unproven %s on its original throw path without a failure projection', async code => {
    const { DataAccessError } = await import('../../api/lib/prisma.js')
    m.commit.mockRejectedValue(new DataAccessError(409, code, '未知事务结果'))
    await expect(executeDurableChapter(durable('chapter_write'), 'chapter_write', contentArgs('chapter_write'))).rejects.toMatchObject({ code })
    expect(m.failure).not.toHaveBeenCalled()
    expect(m.reduce).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it('keeps malformed saved receipts rejected rather than manufacturing applied diagnostics', async () => {
    m.commit.mockResolvedValue({ result: { toolResult: { output: '看似成功', summary: '文字不能证明正文' }, memoryJobId: null } })
    await expect(executeDurableChapter(durable('chapter_write'), 'chapter_write', contentArgs('chapter_write'))).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    expectNoEffects()
  })

  it.each(['REVIEW_MERGED_REVISION_REQUIRED', 'REVIEW_REPAIR_RECHECK_REQUIRED'] as const)('journals %s with no manuscript or correction effects', async code => {
    const { DataAccessError } = await import('../../api/lib/prisma.js')
    m.reviewGuard.mockRejectedValue(new DataAccessError(409, code, '合成修订拒绝'))
    expect(await executeDurableChapter(durable('chapter_edit_range'), 'chapter_edit_range', contentArgs('chapter_edit_range')))
      .toMatchObject({ outcome: 'failed', failureCode: code })
    expect(m.reviewGuard).toHaveBeenCalledWith(tx, expect.anything(), expect.objectContaining({ id: 'c', revision: 4 }), expect.objectContaining({ mutation: 'range' }))
    expect(m.failure).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code }))
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })
  it.each(actions)('%s journals exhausted-review denial before CAS without content, memory or progress effects', async action => {
    const { DataAccessError } = await import('../../api/lib/prisma.js')
    m.reviewGuard.mockRejectedValue(new DataAccessError(409, 'REVIEW_AUTOMATION_STOPPED', '检查次数已用完'))
    const result = await executeDurableChapter(durable(action), action, contentArgs(action))
    expect(result).toMatchObject({ outcome: 'failed', failureCode: 'REVIEW_AUTOMATION_STOPPED' })
    expect(m.failure).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code: 'REVIEW_AUTOMATION_STOPPED', inputHash: 'hash' }))
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })
  it.each(actions)('%s fences an old manuscript before reading/writing chapter effects', async action => {
    m.tx.agentRun.findFirst.mockResolvedValue({ manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 2 } })
    await expect(executeDurableChapter(durable(action), action, contentArgs(action))).rejects.toMatchObject({ code: 'IMPORT_SCOPE_CHANGED' })
    expect(m.tx.chapter.findFirst).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expect(m.tx.agentRun.findFirstOrThrow).not.toHaveBeenCalled()
    if (action === 'chapter_edit_range') {
      expect(m.prepareCursor).not.toHaveBeenCalled()
      expect(m.commit).not.toHaveBeenCalled()
    }
    expectNoEffects()
  })
  it('rechecks the manuscript epoch after fresh range protocol admission and before its effect', async () => {
    m.commit.mockImplementation(async (_lease, _id, _hash, work) => {
      m.tx.agentRun.findFirst.mockResolvedValue({ manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 2 } })
      return { result: await work(tx) }
    })
    await expect(executeDurableChapter(durable('chapter_edit_range'), 'chapter_edit_range', contentArgs('chapter_edit_range')))
      .rejects.toMatchObject({ code: 'IMPORT_SCOPE_CHANGED' })
    expect(m.prepareCursor).toHaveBeenCalledTimes(1)
    expect(m.tx.chapter.findFirst).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expect(m.failure).not.toHaveBeenCalled()
    expectNoEffects()
  })
  it.each([undefined, 1, 2])('replays a committed range receipt with frozen protocol %s after an import without new scope observation', async anchorProtocol => {
    m.tx.agentRun.findFirst.mockResolvedValue({ manuscriptRevision: 0, novel: { authorId: 'u', manuscriptRevision: 2 } })
    m.db.agentOperation.findUnique.mockResolvedValue({ inputSnapshot: { input: { ...(anchorProtocol === undefined ? {} : { anchorProtocol }) } } })
    const saved = { toolResult: { output: '原回执文字', summary: '原摘要', display: { kind: 'chapterDiff', chapterId: 'c', chapterTitle: 'Title',
      before: 'Before', after: 'After', appliedDirectly: true, revision: 5 },
      snapshot: { target: 'chapter', targetId: 'c', field: 'content', previousValue: 'Before' } }, memoryJobId: null }
    const receipt = { operationId: 'op', result: saved, resultHash: runtimeJson(saved).hash }
    const original = structuredClone(receipt)
    m.commit.mockResolvedValue(receipt)
    const result = await executeDurableChapter(durable('chapter_edit_range'), 'chapter_edit_range', contentArgs('chapter_edit_range'))
    expect(result.display).toEqual(saved.toolResult.display)
    expect(receipt).toEqual(original)
    expect(m.db.$transaction).not.toHaveBeenCalled()
    expect(m.tx.agentRun.findFirst).not.toHaveBeenCalled()
    expect(m.tx.agentRun.findFirstOrThrow).not.toHaveBeenCalled()
    expect(m.tx.chapter.findFirst).not.toHaveBeenCalled()
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    const operationInput = m.prepareCursor.mock.calls[0][2].operationInput
    if (anchorProtocol === undefined) expect(operationInput).not.toHaveProperty('anchorProtocol')
    else expect(operationInput.anchorProtocol).toBe(anchorProtocol)
    expect(m.reduce).toHaveBeenCalledTimes(1)
    expectNoEffects()
  })
  it.each(actions)('%s records failure, not a successful write receipt, for an archived source at the same revision', async action => {
    m.tx.chapter.findFirst.mockResolvedValue(null)
    expect(await executeDurableChapter(durable(action), action, contentArgs(action))).toMatchObject({ outcome: 'failed' })
    expect(m.tx.chapter.findFirst.mock.calls[0][0].where).toEqual({ id: 'c', ...activeChapterScope('n'), authorId: 'u' })
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expect(m.failure).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code: 'CHAPTER_REVISION_CONFLICT' }))
    expectNoEffects()
  })

  it.each(actions)('%s authoritative CAS rejects archive-after-read and leaves memory/compiler untouched', async action => {
    const consume = vi.fn()
    m.reviewGuard.mockResolvedValue(consume)
    m.tx.chapter.updateMany.mockResolvedValue({ count: 0 })
    expect(await executeDurableChapter(durable(action), action, contentArgs(action))).toMatchObject({ outcome: 'failed' })
    expectCas()
    expectNoEffects()
    expect(getChapterBaseline('r', 'c')).toBeNull()
    expect(consume).not.toHaveBeenCalled()
  })

  it.each(actions)('%s successful CAS preserves publication and stays in the effect transaction', async action => {
    const consume = vi.fn()
    m.reviewGuard.mockResolvedValue(consume)
    const after = action === 'chapter_append' ? 'Before\n\nAfter' : 'After'
    // The shared legacy/durable CAS reads its exact new revision under the
    // same row lock. The fixture must honor that revision predicate too.
    m.tx.chapter.findFirst.mockImplementation(async ({ where }) => where.revision === 5 ? { ...row, revision: 5, content: after } : row)
    expect((await executeDurableChapter(durable(action), action, contentArgs(action))).display).toMatchObject({ revision: 5 })
    expectCas()
    expect(m.stats).toHaveBeenCalledWith(tx, 'n')
    expect(m.memory.mock.calls[0][1]).toBe(tx)
    expect(m.compiler.mock.calls[0][1]).toBe(tx)
    expect(m.db.chapter.updateMany).not.toHaveBeenCalled()
    expect(consume).toHaveBeenCalledTimes(1)
  })

  it('non-cursor durable writes throw conflict rather than manufacturing success', async () => {
    m.tx.chapter.updateMany.mockResolvedValue({ count: 0 })
    await expect(executeDurableChapter(durable('chapter_write', false), 'chapter_write', contentArgs('chapter_write'))).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    expectNoEffects()
  })

  it.each(['archived', 'stale', 'race'])('durable rename rejects %s with no successful rename effect', async scenario => {
    if (scenario === 'archived') m.tx.chapter.findFirst.mockResolvedValue(null)
    if (scenario === 'stale') m.tx.chapter.findFirst.mockResolvedValue({ ...row, revision: 5 })
    if (scenario === 'race') m.tx.chapter.updateMany.mockResolvedValue({ count: 0 })
    expect(await executeDurableChapterRename(durable('chapter_rename'), chapterRenameTool as AgentTool, { chapterId: 'c', title: 'After' })).toMatchObject({ outcome: 'failed' })
    if (scenario === 'race') expectCas()
    else expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
  })

  it('durable rename now uses count-checked owner/revision/active CAS', async () => {
    expect((await executeDurableChapterRename(durable('chapter_rename'), chapterRenameTool as AgentTool, { chapterId: 'c', title: 'After' })).outcome).toBeUndefined()
    expectCas()
    expect(m.stats).toHaveBeenCalledWith(tx, 'n')
  })

  it('unchanged durable body/title still requires an active source and produces no content mutation', async () => {
    await executeDurableChapter(durable('chapter_write'), 'chapter_write', contentArgs('chapter_write', true))
    await executeDurableChapterRename(durable('chapter_rename'), chapterRenameTool as AgentTool, { chapterId: 'c', title: 'Title' })
    expect(m.tx.chapter.updateMany).not.toHaveBeenCalled()
    expectNoEffects()
    m.tx.chapter.findFirst.mockResolvedValue(null)
    expect(await executeDurableChapter(durable('chapter_write'), 'chapter_write', contentArgs('chapter_write', true))).toMatchObject({ outcome: 'failed' })
    expect(await executeDurableChapterRename(durable('chapter_rename'), chapterRenameTool as AgentTool, { chapterId: 'c', title: 'Title' })).toMatchObject({ outcome: 'failed' })
  })
})
