import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { readLimitedWritingDelivery, assertLimitedWritingDelivery } from '../../api/lib/agent/writing-delivery-limitations.js'
import { available, fixture } from '../support/agent-durable-runtime-fixture.js'

const prompt = '请读一下开场，再续写两人在渡口相遇的情节'

describe.runIf(available)('legacy saved chapter with a missing optional review', () => {
  it.each(['optional', 'required', 'no-read', 'late-read', 'changed', 'wrong-call', 'late-return', 'held-edit', 'numbered', 'natural-revision'] as const)('%s', variant => fixture(async f => {
    const body = '船停靠渡口时，两人第一次隔着跳板相望。'
    const chapter = await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: body, revision: 2 } })
    const pending = [{ chapterId: f.chapterId, compilationId: null, revision: 2, toolName: 'quality_analyze' as const, callId: 'critic' }]
    const usage = { promptTokens: 30, completionTokens: 10, totalTokens: 40, checkpoint: { version: 2, origin: 'system_default', controlPolicy: 'until_completion',
      activeExecutionMs: 1000, runStartedAt: Date.now(), resumeCount: 1, compactionCount: 0, maxTurns: 10, tokenBudget: 2000,
      writeProgress: 1, writeBaseline: 0, readProgress: 1, readBaseline: 0, progressSignatures: [], pendingReviews: pending } }
    await prisma.agentRun.update({ where: { id: f.runId }, data: { taskRootId: null, runtimeProtocolVersion: 0, status: 'running', usage } })
    const writeAt = new Date()
    if (variant !== 'no-read') await prisma.agentRunEvent.create({ data: { runId: f.runId, type: 'tool.result', seq: variant === 'late-read' ? 4 : 1,
      createdAt: new Date(writeAt.getTime() + (variant === 'late-read' ? 100 : -100)), payload: {
        callId: 'opening', toolName: 'chapter_read', ok: true, display: { kind: 'chapterRef', chapterId: f.chapterId, range: { start: 0, end: 2 }, revision: 1 } } } })
    await prisma.agentRunEvent.create({ data: { runId: f.runId, type: 'tool.result', seq: 2, createdAt: writeAt, payload: { callId: 'save',
      toolName: 'chapter_write', ok: true, display: { kind: 'chapterDiff', chapterId: f.chapterId, before: '原文', after: body, revision: 2 } } } })
    await prisma.agentMessage.create({ data: { runId: f.runId, sessionId: f.sessionId, role: 'assistant', parts: [{ type: 'tool-call', callId: 'save',
      toolName: 'chapter_write', status: 'success', display: { kind: 'chapterDiff', chapterId: f.chapterId, before: '原文', after: body, revision: 2 } }] } })
    const source = await prisma.agentRunEvent.create({ data: { runId: f.runId, type: 'tool.call', seq: 3, payload: {
      callId: variant === 'wrong-call' ? 'another-critic' : 'critic', toolName: 'quality_analyze', args: { chapterId: f.chapterId } } } })
    const proof = await prisma.$transaction(tx => readLimitedWritingDelivery(tx, f, pending))
    if (['required', 'no-read', 'late-read', 'wrong-call'].includes(variant)) { expect(proof).toBeNull(); return }
    expect(proof).toMatchObject({ version: 3, calls: [{ sourceId: source.id, ...pending[0] }],
      chapters: [{ id: chapter.id, revision: 2 }], outcome: { kind: 'delivered_with_limitations' } })
    if (!proof) throw new Error('expected saved chapter delivery')
    expect(proof.text).toContain('质量检查未返回。')
    if (['changed', 'late-return', 'held-edit'].includes(variant)) {
      if (variant === 'changed') await prisma.chapter.update({ where: { id: f.chapterId }, data: { content: '作者稍后的版本', revision: 3 } })
      else if (variant === 'late-return') await prisma.agentRunEvent.create({ data: { runId: f.runId, type: 'tool.result', seq: 5,
        payload: { callId: 'critic', toolName: 'quality_analyze', ok: true, summary: '原检查已返回。' } } })
      else await prisma.agentRunEvent.create({ data: { runId: f.runId, type: 'tool.deferred', seq: 5, payload: { callId: 'edit', toolName: 'chapter_edit_range',
        execution: 'not_dispatched', reason: '独立检查仍有未确认的请求；本次只允许普通读取，未派发新检查模型、未执行写入。' } } })
      await expect(prisma.$transaction(tx => assertLimitedWritingDelivery(tx, f, proof))).rejects.toMatchObject({ code: 'WRITING_DELIVERY_STALE' })
      expect(await prisma.$transaction(tx => readLimitedWritingDelivery(tx, f, pending))).toBeNull()
    } else {
      await prisma.$transaction(tx => assertLimitedWritingDelivery(tx, f, proof))
      expect((await prisma.agentRun.findUniqueOrThrow({ where: { id: f.runId } })).usage).toEqual(usage)
      expect(await prisma.aiUsageLog.count({ where: { agentRunId: f.runId } })).toBe(0)
    }
  }, undefined, variant === 'required' ? prompt + '。必须复查后才交付。' : variant === 'numbered' ? '润色第一章。'
    : variant === 'natural-revision' ? '把这一章的对白润色得自然一些' : prompt, { freezeWriting: variant === 'numbered' }))
})
