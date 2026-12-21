import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { DataAccessError } from '../../api/lib/prisma.js'
const original = vi.hoisted(() => ({ prompt: '完成指定的两章并复查', taskId: 'task', spec: { intent: 'write' } }))
const native = vi.hoisted(() => ({ state: vi.fn(), evidence: vi.fn(), snapshot: vi.fn() }))
vi.mock('../../api/lib/agent/original-request.js', () => ({ originalTaskRunIds: vi.fn(async () => ['original', 'continue']) }))
vi.mock('../../api/lib/agent/writing-scope.js', () => ({ readEffectiveWritingRequest: vi.fn(async () => original) }))
vi.mock('../../api/lib/agent/runtime-state.js', () => ({ readExecutionStateInTransaction: native.state }))
vi.mock('../../api/lib/agent/runtime-evidence.js', () => ({ collectDurableToolEvidence: native.evidence }))
vi.mock('../../api/lib/agent/continuity-review.js', () => ({ buildContinuitySnapshot: native.snapshot }))
import { readWritingCollaborationDigest, WRITING_COLLABORATION_GUIDANCE } from '../../api/lib/agent/writing-collaboration.js'
const subject = { userId: 'author', novelId: 'novel', runId: 'continue' }
const content = '原稿保留。'
const contentHash = createHash('sha256').update(content).digest('hex')
function database() {
  return { agentRun: { findFirst: vi.fn(async () => ({ taskRootId: null as string | null })) },
    agentExecutionState: { findUnique: vi.fn(async () => ({ taskRootId: 'root' })) },
    agentMessage: { findMany: vi.fn(async () => [{ parts: [{ type: 'tool-call', toolName: 'chapter_write', status: 'success', display: { chapterId: 'chapter' } }] }]) },
    chapter: { findMany: vi.fn(async () => [{ id: 'chapter', title: '目标章', orderIndex: 2, revision: 3, content }]) },
    agentArtifact: { findFirst: vi.fn(async () => null as { metadata: unknown } | null) },
    chapterQualityReport: { findFirst: vi.fn(async () => null as { id: string; chapterRevision: number; status: string; deterministicMetrics: unknown } | null) },
    agentOperation: { findMany: vi.fn(async () => [{ id: 'effect', inputSnapshot: { input: { args: {} } },
      effectReceipt: { resultHash: 'result', result: { toolResult: { display: { kind: 'chapterRef', chapterId: 'chapter' } } } } }]) },
  }
}
const read = (db: ReturnType<typeof database>) => readWritingCollaborationDigest(db as unknown as Prisma.TransactionClient, subject)
beforeEach(() => { vi.clearAllMocks(); native.state.mockResolvedValue({ frame: { revision: 5 } }); native.evidence.mockResolvedValue({ effects: [] }); native.snapshot.mockResolvedValue({ contextHash: 'current-dependencies' }) })

it('retains original multi-chapter goal and distinguishes saved text from both missing checks', async () => {
  const db = database(), digest = await read(db)
  expect(digest).toContain(original.prompt)
  expect(digest).toContain('"body":"当前已有保存正文"')
  expect(digest).toContain('"continuity":"未调用"')
  expect(digest).toContain('"humanity":"未调用"')
  expect(digest).toContain('未调用、未完成和过期是检查状态，不自动形成待办')
  expect(db.agentMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ runId: { in: ['original', 'continue'] }, run: { userId: 'author', novelId: 'novel' } }) }))
  expect(db.chapter.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: ['chapter'] }, authorId: 'author', novelId: 'novel' }) }))
})
it('does not invent a chapter workflow before a real relevant tool result', async () => {
  const db = database(); db.agentMessage.findMany.mockResolvedValue([])
  expect(await read(db)).toBe('')
  expect(db.chapter.findMany).not.toHaveBeenCalled()
})
it('includes a review-only target without requiring a body mutation', async () => {
  const db = database(); db.agentMessage.findMany.mockResolvedValue([{ parts: [{ type: 'tool-call', toolName: 'continuity_validate', status: 'success', display: { chapterId: 'chapter' } }] }])
  expect(await read(db)).toContain('"chapterId":"chapter"')
})

it('retains completed batch review version and status during restore without suggesting it was never checked', async () => {
  const db = database()
  db.agentMessage.findMany.mockResolvedValue([{ parts: [{
    type: 'tool-call', toolName: 'chapter_review_batch', status: 'success',
    display: { kind: 'reviewBatch', reviewType: 'continuity', chapters: [{ chapterId: 'chapter', revision: 2, status: 'complete' }] } as never,
  }, {
    type: 'tool-call', toolName: 'chapter_read', status: 'success',
    display: { kind: 'chapterRef', chapterId: 'chapter', title: '目标章', wordCount: 50, revision: 3, range: { start: 10, end: 20 } },
  }] }])
  const digest = await read(db)
  expect(digest).toContain('"revision":3')
  expect(digest).toContain('"batchReviewReceipts":{"continuity":{"version":2,"status":"complete"}}')
  expect(digest).toContain('"lastRead":{"revision":3,"range":{"start":10,"end":20}}')
  expect(digest).not.toContain('"continuity":"未调用"')
  expect(digest).toContain('"humanity":"未调用"')
})
it.each([false, true])('directs local readback only for a corrected reviewed chapter and keeps unrelated reads out of the work list (%s)', async readAfter => {
  const db = database()
  const call = (toolName: string, display: object) => ({ type: 'tool-call', status: 'success', toolName, display })
  const write = (chapterId: string, revision: number, before = '') => call('chapter_write',
    { kind: 'chapterDiff', chapterId, before, after: content, appliedDirectly: true, revision })
  const book = (id: string, orderIndex: number, revision: number) => ({ id, orderIndex, revision, title: id, content })
  db.chapter.findMany.mockResolvedValue([book('reference', 1, 1), book('first', 2, 3), book('next', 3, 3)])
  const parts = [call('chapter_read', { chapterId: 'reference', kind: 'chapterRef', revision: 1 }),
    write('first', 2), write('next', 2), call('chapter_review_batch', { kind: 'reviewBatch', reviewType: 'continuity',
      chapters: [{ chapterId: 'first', revision: 2, status: 'complete' }, { chapterId: 'next', revision: 2, status: 'incomplete' }] }),
    call('chapter_read', { chapterId: 'first', kind: 'chapterRef', revision: 2 }),
    write('first', 3, '需要改的地方'), write('next', 3, '需要改的地方')]
  if (readAfter) parts.push(call('chapter_read', { chapterId: 'first', kind: 'chapterRef', revision: 3, range: { start: 0, end: 40 } }))
  db.agentMessage.findMany.mockResolvedValue([{ parts: parts as never }])
  const digest = await readWritingCollaborationDigest(db as unknown as Prisma.TransactionClient, subject, true)
  const [reference, first, next] = JSON.parse(digest.split('当前章节：')[1].split('\n')[0])
  expect(reference.referenceOnly).toBe(true)
  expect(reference).not.toHaveProperty('continuity')
  expect(first.afterReview).toContain(readAfter ? '改后已有回读' : 'chapter_read')
  expect(first.batchReviewReceipts.continuity).toEqual({ version: 2, status: 'complete' })
  expect(next.batchReviewReceipts.continuity.status).toBe('incomplete')
  expect(next).not.toHaveProperty('afterReview')
  expect(digest).toContain('chapter_review_batch')
  expect(digest).toContain('只有作者指定回改')
  expect(digest).toContain('严重矛盾')
  expect(digest).not.toContain('需要改的地方')
})
it.each([2, 3])('does not count an unchanged rewrite as progress or repeat stale advice (saved revision %i)', async revision => {
  const db = database()
  db.agentMessage.findMany.mockResolvedValue([{ parts: [{ type: 'tool-call', toolName: 'chapter_write', status: 'success',
    display: { kind: 'chapterDiff', chapterId: 'chapter', appliedDirectly: true, revision, before: content, after: content } as never }] }])
  const digest = await readWritingCollaborationDigest(db as unknown as Prisma.TransactionClient, subject, true)
  expect(digest.includes('不要再整章重发')).toBe(revision === 3)
  expect(digest).not.toContain('writtenInTask')
})
it('reports empty native creations from durable evidence even when UI projection has not run', async () => {
  const db = database(); db.agentRun.findFirst.mockResolvedValue({ taskRootId: 'root' })
  native.evidence.mockResolvedValue({ effects: [{ operationId: 'effect', resultHash: 'result', action: 'chapter_create', outcome: 'succeeded' }] })
  db.chapter.findMany.mockResolvedValue([{ id: 'chapter', title: '目标章', orderIndex: 2, revision: 1, content: '' }])
  expect(await read(db)).toContain('空章，正文未写入')
  expect(db.agentMessage.findMany).not.toHaveBeenCalled()
})
it('rejects missing or mismatched batch receipts rather than losing a chapter update', async () => {
  const db = database(); db.agentRun.findFirst.mockResolvedValue({ taskRootId: 'root' })
  for (const operationId of ['effect', 'missing']) {
    native.evidence.mockResolvedValue({ effects: [{ operationId, resultHash: 'changed', action: 'chapter_create', outcome: 'succeeded' }] })
    await expect(read(db)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
  }
})
it('does not turn failed native effects into saved chapter progress', async () => {
  const db = database(); db.agentRun.findFirst.mockResolvedValue({ taskRootId: 'root' })
  native.evidence.mockResolvedValue({ effects: [{ operationId: 'effect', resultHash: 'result', action: 'chapter_create', outcome: 'failed' }] })
  expect(await read(db)).toBe('')
  expect(db.agentOperation.findMany).not.toHaveBeenCalled()
})
it('checks complete continuity against actual current predecessor/plan dependencies, not just body revision', async () => {
  const db = database(); db.agentArtifact.findFirst.mockResolvedValue({ metadata: { continuityReport: { chapterId: 'chapter', revision: 3, contentHash, contextHash: 'old-predecessor-set', complete: true, billingKnown: true } } })
  expect(await read(db)).toContain('"continuity":"已过期"')
  native.snapshot.mockResolvedValue({ contextHash: 'old-predecessor-set' })
  expect(await read(db)).toContain('当前版本报告已取得，意见另行判断')
})
it('keeps unknown billing, incomplete report and stale quality separate from pass', async () => {
  const db = database(); db.agentArtifact.findFirst.mockResolvedValue({ metadata: { continuityReport: { revision: 3, contentHash, contextHash: 'current-dependencies', complete: true, billingKnown: false } } })
  db.chapterQualityReport.findFirst.mockResolvedValue({ id: 'q', chapterRevision: 3, status: 'repaired', deterministicMetrics: { contentHash, independentCheck: 'complete' } })
  expect(await read(db)).toContain('费用或结果待核')
  expect(await read(db)).toContain('当前正文尚无完整独立报告')
  db.agentArtifact.findFirst.mockResolvedValue({ metadata: { continuityReport: { revision: 3, contentHash, contextHash: 'current-dependencies', complete: false, billingKnown: true } } })
  expect(await read(db)).toContain('报告未完成')
})
it.each(['PLAN_CONTEXT_STALE', 'PLAN_CONTEXT_INVALID', 'CHAPTER_NOT_FOUND'])('keeps advisory %s recoverable without stopping normal chapter work', async code => {
  const db = database(); db.agentArtifact.findFirst.mockResolvedValue({ metadata: { continuityReport: { revision: 3, contentHash, contextHash: 'current-dependencies', complete: true, billingKnown: true } } })
  native.snapshot.mockRejectedValue(new DataAccessError(409, code, '参考版本已变'))
  expect(await read(db)).toContain('依赖需重新核对，未当作通过')
  expect(await read(db)).toContain('当前已有保存正文')
})
it('does not swallow real receipt or ownership corruption as advisory staleness', async () => {
  const db = database(); db.agentArtifact.findFirst.mockResolvedValue({ metadata: { continuityReport: {} } })
  native.snapshot.mockRejectedValue(new DataAccessError(409, 'RUNTIME_RECEIPT_INVALID', '回执损坏'))
  await expect(read(db)).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
})
it('distinguishes an earlier reference read from reading back the latest local revision', async () => {
  const db = database()
  const part = (toolName: string, display: object) => ({ type: 'tool-call', toolName, status: 'success', display: { chapterId: 'chapter', ...display } })
  const edit = part('chapter_edit_range', { kind: 'chapterDiff', before: '旧文', after: content, appliedDirectly: true, revision: 3 })
  const reread = (revision: number) => part('chapter_read', { kind: 'chapterRef', revision, range: { start: 0, end: 3 } })
  db.agentMessage.findMany.mockResolvedValue([{ parts: [reread(2), edit] }])
  expect(await read(db)).toContain('尚未回读这个版本的改动处')
  db.agentMessage.findMany.mockResolvedValue([{ parts: [reread(2), edit, reread(3)] }])
  const digest = await read(db)
  expect(digest).not.toContain('尚未回读这个版本的改动处')
  expect(digest).toContain('"lastRead":{"revision":3,"range":{"start":0,"end":3}}')
})

it('states collaboration responsibilities without creating a save or review permission gate', () => {
  expect(WRITING_COLLABORATION_GUIDANCE).toContain('部分检查失败时保留可用结果，其他正文与章节继续')
  expect(WRITING_COLLABORATION_GUIDANCE).toContain('局部回读只能说明实际核对的位置')
  expect(WRITING_COLLABORATION_GUIDANCE).toContain('人类感')
})

it('distinguishes a previous skill review range from the current batch without inferring quality or continuity', async () => {
  const db = database()
  db.agentRun.findFirst.mockResolvedValue({ taskRootId: 'root' })
  native.state.mockResolvedValue({ frame: { revision: 5 }, configuration: { pinnedSkillVersions: [{ id: 'voice', version: '2.0.0' }] } })
  native.evidence.mockResolvedValue({ effects: ['creative_critique', 'chapter_review_batch'].map(action => ({
    operationId: action, action, resultHash: 'result', outcome: 'succeeded',
  })) })
  const metadata = { phase: 'critique', chapterId: 'chapter', revision: 2, start: 1, end: 4, skillIds: ['clue'], skillVersions: ['1.0.0'] }
  const batch = { kind: 'reviewBatch', reviewType: 'custom', chapters: [{ chapterId: 'chapter', revision: 3, status: 'complete' }] }
  db.agentOperation.findMany.mockResolvedValue([
    { id: 'creative_critique', inputSnapshot: { input: { args: { chapterId: 'chapter' }, work: { review: { metadata } } } },
      effectReceipt: { resultHash: 'result', result: { toolResult: {} } } },
    { id: 'chapter_review_batch', inputSnapshot: { input: { args: { skillIds: ['voice'] } } },
      effectReceipt: { resultHash: 'result', result: { toolResult: { display: batch } } } },
  ] as never)
  const digest = await read(db)
  expect(digest).toContain('"skillReviewReceipts":[{"revision":2,"status":"stale","skillIds":["clue"],"skillVersions":["1.0.0"],"range":[1,4]}')
  expect(digest).toContain('"revision":3,"status":"complete","skillIds":["voice"],"skillVersions":["2.0.0"]')
  expect(digest).toContain('"continuity":"未调用"')
  expect(digest).toContain('"humanity":"未调用"')
})
