import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { DataAccessError } from '../../api/lib/prisma.js'
import { analyzeDeterministicQuality, repeatedNarrativeEnding } from '../../api/lib/agent/quality-signals.js'
const original = vi.hoisted(() => ({ prompt: '完成指定的两章并复查', taskId: 'task', spec: { intent: 'write' } }))
const native = vi.hoisted(() => ({ state: vi.fn(), evidence: vi.fn(), snapshot: vi.fn() }))
vi.mock('../../api/lib/agent/original-request.js', () => ({ originalTaskRunIds: vi.fn(async () => ['original', 'continue']) }))
vi.mock('../../api/lib/agent/writing-scope.js', () => ({ readEffectiveWritingRequest: vi.fn(async () => original) }))
vi.mock('../../api/lib/agent/runtime-state.js', () => ({ readExecutionStateInTransaction: native.state }))
vi.mock('../../api/lib/agent/runtime-evidence.js', () => ({ collectDurableToolEvidence: native.evidence }))
vi.mock('../../api/lib/agent/continuity-review.js', () => ({ buildContinuitySnapshot: native.snapshot }))
import { manuscriptLength, readWritingCollaborationDigest, WRITING_COLLABORATION_GUIDANCE } from '../../api/lib/agent/writing-collaboration.js'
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
beforeEach(() => { vi.clearAllMocks(); native.state.mockResolvedValue({ configuration: { qualityMode: 'balanced' }, frame: { revision: 5, state: { messages: [] } } }); native.evidence.mockResolvedValue({ effects: [] }); native.snapshot.mockResolvedValue({ contextHash: 'current-dependencies' }) })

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
  native.state.mockResolvedValue({ frame: { revision: 5, state: { messages: [] } }, configuration: { pinnedSkillVersions: [{ id: 'voice', version: '2.0.0' }] } })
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

it('ignores direct speech and keeps exact UTF-16 offsets for a possible repeated action', () => {
  expect(repeatedNarrativeEnding('“他把门从里面锁上了。”\n「他把门从里面锁上了。」')).toBeUndefined()
  const prose = '🌙她随手把门从里面锁上了。\n一阵风吹过。\n他也把门从里面锁上了。'
  const cue = repeatedNarrativeEnding(prose)!
  expect(prose.slice(cue.start, cue.end)).toBe('从里面锁上了')
  expect(cue.start).toBe(prose.lastIndexOf('从里面锁上了'))
})

it.each(['allow', 'deny'])('offers an optional review only for the newly saved full chapter when quality is %s', async permission => {
  const db = database()
  db.agentRun.findFirst.mockResolvedValue({ taskRootId: 'root' })
  const messages = [{ role: 'tool', historyReceipt: { operationId: 'effect', target: { kind: 'chapter', id: 'chapter', revision: 3 } } }]
  native.state.mockResolvedValue({ frame: { revision: 5, state: { messages } },
    configuration: { qualityMode: 'premium', toolAuthority: [{ name: 'quality_analyze', permission }] } })
  native.evidence.mockResolvedValue({ effects: [{ operationId: 'effect', resultHash: 'result', action: 'chapter_write', outcome: 'succeeded' }] })
  db.agentOperation.findMany.mockResolvedValue([{ id: 'effect', inputSnapshot: { input: { args: {} } },
    effectReceipt: { resultHash: 'result', result: { toolResult: {
      display: { kind: 'chapterDiff', chapterId: 'chapter', appliedDirectly: true, revision: 3, before: '', after: content } as never,
    } } } }])
  const compact = () => readWritingCollaborationDigest(db as unknown as Prisma.TransactionClient, subject, true)
  db.chapter.findMany.mockResolvedValue([{ id: 'chapter', title: '目标章', orderIndex: 2, revision: 3, content: '掌柜把银票重新数了一遍，又点了一遍。'.repeat(3) }])
  const digest = await compact()
  expect(digest).toContain('编辑器字数')
  expect(digest).not.toContain('汉字数')
  expect(digest).toContain('本组已返回：chapter_write')
  expect(digest.includes('quality_analyze')).toBe(permission === 'allow')
  expect(digest.includes('非独立审查')).toBe(permission === 'allow')
  expect(digest.includes('检查当前保存版，再补记')).toBe(permission === 'allow')
  expect(digest).toContain('"humanity":"未调用"')
  const append = { operationId: 'effect', resultHash: 'result', action: 'chapter_append', outcome: 'succeeded' }
  native.evidence.mockResolvedValueOnce({ effects: [append] })
  expect((await compact()).includes('quality_analyze')).toBe(permission === 'allow')
  native.evidence.mockResolvedValueOnce({ effects: [append] })
  db.agentOperation.findMany.mockResolvedValueOnce([{ id: 'effect', inputSnapshot: { input: { args: {} } },
    effectReceipt: { resultHash: 'result', result: { toolResult: {
      display: { kind: 'chapterDiff', chapterId: 'chapter', appliedDirectly: true, revision: 3, before: '已有正文', after: content } as never,
    } } } }])
  expect(await compact()).not.toContain('quality_analyze')
  const resumed = [...messages, { role: 'system', content: '继续原任务，保留已有回执。' }]
  const configuration = { qualityMode: 'premium', toolAuthority: [{ name: 'quality_analyze', permission }] }
  native.state.mockResolvedValue({ frame: { revision: 6, state: { messages: resumed } }, configuration })
  db.chapter.findMany.mockResolvedValue([{ id: 'chapter', title: '目标章', orderIndex: 2, revision: 3,
    content: '她把信封塞进抽屉里，关上了门。\n半个钟头过去了。\n她又把那只信封塞进抽屉里。' }])
  const afterResume = await compact()
  expect(afterResume.includes('quality_analyze')).toBe(permission === 'allow')
  expect(afterResume.includes('核对动作是否重复发生')).toBe(permission === 'allow')
  native.state.mockResolvedValue({ frame: { revision: 7, state: { messages: [...messages,
    { role: 'assistant', content: '', reasoning: 'x'.repeat(8192) },
    { role: 'system', content: '[执行器恢复提示 digest] 原模型输出被截断。' }] } }, configuration })
  expect((await compact()).includes('quality_analyze')).toBe(permission === 'allow')
  native.state.mockResolvedValue({ frame: { revision: 7, state: { messages: [...resumed, { role: 'user', content: '先停下' }] } }, configuration })
  expect(await compact()).not.toContain('quality_analyze')
  expect(await compact()).not.toContain('本组已返回')
  native.state.mockResolvedValue({ frame: { revision: 8, state: { messages: [...messages,
    { role: 'assistant', toolCalls: [{ name: 'memory_search', id: 'one' }, { name: 'memory_search', id: 'two' }, { name: 'memory_save', id: 'pending' }] },
    { role: 'tool', toolCallId: 'one' }, { role: 'tool', toolCallId: 'two' }] } }, configuration })
  expect((await compact()).split('本组已返回：')[1]).toBe('memory_search')
  native.state.mockResolvedValue({ frame: { revision: 8, state: { messages } }, configuration })
  messages[0].historyReceipt.target.revision = 2
  expect(await compact()).not.toContain('quality_analyze')
  messages[0].historyReceipt.target.revision = 3
  messages[0].historyReceipt.operationId = 'later'
  expect(await compact()).not.toContain('quality_analyze')
  const saved = (await db.agentOperation.findMany())[0]
  const write = { operationId: 'effect', resultHash: 'result', action: 'chapter_write', outcome: 'succeeded' }
  const edit = { ...write, operationId: 'later', action: 'chapter_edit_range' }
  native.evidence.mockResolvedValue({ effects: [write, edit] })
  for (const revision of [4, 5]) {
    messages[0].historyReceipt.target.revision = revision
    db.chapter.findMany.mockResolvedValue([{ id: 'chapter', title: '目标章', orderIndex: 2, revision, content }])
    db.agentOperation.findMany.mockResolvedValue([saved, { ...saved, id: 'later',
      effectReceipt: { resultHash: 'result', result: { toolResult: { display: { kind: 'chapterDiff',
        chapterId: 'chapter', appliedDirectly: true, revision, before: '初稿', after: content } as never } } } }])
    const changed = await compact()
    expect(changed).toContain('本组已返回：chapter_edit_range')
    expect(changed.includes('quality_analyze')).toBe(permission === 'allow' && revision === 4)
    native.evidence.mockResolvedValueOnce({ effects: [edit] })
    expect(await compact()).not.toContain('quality_analyze')
  }
})

it('compares saved revisions using only the requested counting convention', () => {
  const text = '米'.repeat(894) + '。'.repeat(253)
  expect(manuscriptLength('写第一章，900字左右。', text, '米'.repeat(906))).toEqual({
    编辑器字数: 1147, 本次净增: 241, 篇幅参考: 900, 距参考字数: -247,
  })
  expect(manuscriptLength('900个汉字左右', text)).toEqual({ 汉字数: 894, 篇幅参考: 900, 距参考字数: 6 })
  for (const goal of ['至少900字', '800到900字左右', '先写900字左右，再加100字']) {
    expect(manuscriptLength(goal, text)).toEqual({ 编辑器字数: 1147 })
  }
})

it('flags an explicit quote length mismatch without changing ambiguous dialogue', () => {
  const text = '他说了三个字：“没短。”'
  const result = analyzeDeterministicQuality(text)
  expect(result.metrics.quoteLengthChecks).toEqual([expect.stringContaining('标明3个字，紧接的引文有2个汉字')])
  expect(result.findings).toEqual([])
  for (const line of ['两个字：「没短。」', '十三个字：“没短。”', '三个字：“没……”', '几个字：“没短。”']) {
    expect(analyzeDeterministicQuality(line).metrics.quoteLengthChecks).toBeUndefined()
  }
})
