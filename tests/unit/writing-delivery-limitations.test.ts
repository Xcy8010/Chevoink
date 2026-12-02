import { describe, expect, it, vi } from 'vitest'
import { allowsLimitedWritingDelivery, allowsLimitedWritingContract, limitedReviewDependency, limitedWritingDeliverySchema, readLimitedWritingDelivery, readRunLimitedWritingOutcome } from '../../api/lib/agent/writing-delivery-limitations.js'
import type { Prisma } from '@prisma/client'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'

const sources = vi.hoisted(() => ({ original: vi.fn(), delivery: vi.fn() }))
vi.mock('../../api/lib/agent/original-request.js', async importOriginal => ({
  ...await importOriginal<object>(), readOriginalTaskRequest: sources.original, originalTaskRunIds: async () => ['run'],
}))
vi.mock('../../api/lib/agent/writing-scope.js', async importOriginal => ({
  ...await importOriginal<object>(), readRecoveredChapterDelivery: sources.delivery,
}))
vi.mock('../../api/lib/agent/tools/todo-tools.js', async importOriginal => ({
  ...await importOriginal<object>(), loadSessionTodoItems: async () => [],
}))

describe('limited writing delivery contract', () => {
  it.each(['写下一章', '写第一章，只要标题和正文', '修改本章正文', '回读第45章，然后写第46章并保存正文。'])('accepts an original writing artifact: %s', prompt => {
    expect(allowsLimitedWritingDelivery(prompt)).toBe(true)
  })
  it.each(['检查本章连续性', '写下一章，检查通过后才能交付', '写下一章，必须通过所有检查', '写下一章，并生成封面', '写下一章，同时给出完整分析报告', '全书审阅', '回读第45章，另写一首诗，然后写第46章并保存正文。', '回读第45章，必须复查通过，然后写第46章并保存正文。'])('does not waive independent or hard requirements: %s', prompt => {
    expect(allowsLimitedWritingDelivery(prompt)).toBe(false)
  })
  it.each(['完成连续性检查及章节终态提交', '完成质量检查及章节终态提交', '提交章节桥', 'continuity check and chapter_bridge_commit', 'quality check and chapter_bridge_commit'])('recognizes only explicit review dependencies: %s', content => {
    expect(limitedReviewDependency(content)).toBe(true)
  })
  it.each(['完成正文写作并检查连续性', '检查第二章连续性', '检查第二章质量', '完成质量分析报告', '提交封面及章节终态', '完成场景写作', '保存大纲', '分析连续性原因'])('keeps unrelated or uncertain work pending: %s', content => {
    expect(limitedReviewDependency(content)).toBe(false)
  })
  it('does not interpret ordinary historical usage as a limited completion', () => {
    expect(readRunLimitedWritingOutcome({ promptTokens: 10 })).toBeNull()
    expect(() => readRunLimitedWritingOutcome({ outcome: { kind: 'delivered_with_limitations', summary: 'unbound' } })).toThrow()
    expect(limitedWritingDeliverySchema.safeParse({ version: 1, taskId: 'task', chapters: [] }).success).toBe(false)
  })
  it('uses the same frozen hard requirements for main and parent limited delivery', () => {
    const spec = buildTaskSpec({ runId: 'run', novelId: 'novel', prompt: '写下一章' })
    expect(allowsLimitedWritingContract(spec, '写下一章')).toBe(true)
    spec.hardConstraints.push({ id: 'author', kind: 'author_directive', text: '不得跳过连续性检查，必须复核通过才能交付' })
    expect(allowsLimitedWritingContract(spec, '写下一章')).toBe(false)
    spec.hardConstraints = []
    spec.expectedOutputs.push({ kind: 'validation_report', description: '完整连续性报告', required: true })
    expect(allowsLimitedWritingContract(spec, '写下一章')).toBe(false)
  })
})

it.each([4, 3])('binds the original numbered read receipt to the current source before limited delivery at r%s', async readRevision => {
  const prompt = '回读第45章，然后写第46章并保存正文。'
  const subject = { userId: 'author', novelId: 'book', runId: 'run' }
  const spec = buildTaskSpec({ runId: 'run', novelId: 'book', chapterId: 'c45', prompt })
  const check = { compilationId: null, toolName: 'continuity_validate' as const, callId: 'check-45', chapterId: 'c45', revision: 4 }
  sources.original.mockResolvedValue({ taskId: spec.id, sourceRunId: 'run', prompt, spec })
  sources.delivery.mockResolvedValue({ chapters: [{ id: 'c46', title: '归灯', revision: 2, contentHash: 'a'.repeat(64) }], text: '第46章已保存。' })
  const checkpoint = {
    version: 2, controlPolicy: 'until_completion', origin: 'system_default', runStartedAt: 1,
    activeExecutionMs: 1000, resumeCount: 1, compactionCount: 0, maxTurns: 10, tokenBudget: 1000,
    writeProgress: 1, writeBaseline: 0, readProgress: 1, readBaseline: 0, progressSignatures: [], pendingReviews: [check],
  }
  const tx = {
    agentRun: { findFirst: async () => ({ runtimeProtocolVersion: 0, status: 'running', sessionId: 'session',
      chapterId: 'c45', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, checkpoint } }) },
    chapter: { findFirst: async () => ({ id: 'c45', revision: 4 }) },
    agentSubtaskRun: { count: async () => 0 },
    agentRunEvent: { findMany: vi.fn()
      .mockResolvedValueOnce([
        { payload: { toolName: 'chapter_read', display: { kind: 'chapterRef', chapterId: 'c45', revision: readRevision, range: { start: 0, end: 26 } } } },
        { payload: { toolName: 'chapter_write', display: { kind: 'chapterDiff', chapterId: 'c46', revision: 2 } } },
      ])
      .mockResolvedValueOnce([{ id: 'old-check', runId: 'run', type: 'tool.call', seq: 1, payload: { ...check, args: { chapterId: 'c45' } } }])
      .mockResolvedValue([]) },
  } as unknown as Prisma.TransactionClient

  const proof = await readLimitedWritingDelivery(tx, subject, [check])
  if (readRevision !== 4) expect(proof).toBeNull()
  else expect(proof).toMatchObject({ version: 3, calls: [{ ...check, sourceId: 'old-check' }],
    chapters: [{ id: 'c46', revision: 2 }], outcome: { kind: 'delivered_with_limitations' } })
})
