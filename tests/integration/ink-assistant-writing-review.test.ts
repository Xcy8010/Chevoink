import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { admit, available, manuscript, nextOrder, reviewProvider, startWriting, withWriter } from '../support/ink-assistant-writing.js'

describe.runIf(available)('小墨交办的章节复查与写入保护', () => {
  it('reviews real chapter sources, reuses current evidence and reads the new revision after an edit', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    const delivery = await nextOrder(owner, novelId,
      '请独立复查第一章的衔接和人类感，批量检查两章的人类感，之后把第一章的收报机改为电键，回读并重新复查修改后的版本。')
    expect(await admit(owner, delivery)).toBe('queued')
    const work = await startWriting(owner, delivery)

    // Only the auxiliary provider is synthetic. The batch target construction,
    // permission checks, charging journal, report parser and DB writes are real.
    const reads: string[] = []
    const provider = reviewProvider((_system, content) => {
      reads.push(content)
      if (content.includes('"targets"')) {
        const targets = JSON.parse(content).targets as Array<{ chapterId: string }>
        expect(targets.map(target => target.chapterId)).toEqual([first.id, second.id])
        return { chapters: targets.map(({ chapterId }) => ({ chapterId, findings: [] })) }
      }
      return { findings: [] }
    })
    const chapterId = first.id
    await work.call('chapter_read', { chapterId })
    await work.call('continuity_validate', { chapterId, readOnly: true })
    expect(await prisma.agentArtifact.count({ where: { runId: work.runId, artifactType: 'continuityReview' } })).toBe(1)
    const batch = { chapterIds: [first.id, second.id], reviewType: 'quality' }
    const reviewed = await work.call('chapter_review_batch', batch)
    expect(reviewed.display).toMatchObject({ kind: 'reviewBatch', reviewType: 'quality',
      chapters: [first, second].map(chapter => ({ chapterId: chapter.id, revision: chapter.revision, status: 'complete' })) })
    const requestCount = provider.mock.calls.length
    expect(requestCount).toBe(2)
    expect((await work.call('chapter_review_batch', batch)).display).toMatchObject({
      kind: 'reviewBatch', chapters: [{ status: 'complete' }, { status: 'complete' }],
    })
    expect(provider).toHaveBeenCalledTimes(requestCount)

    const findReport = (chapterRevision: number) => prisma.chapterQualityReport.findFirstOrThrow({
      where: { userId: owner, novelId, chapterId, chapterRevision, runId: work.runId },
    })
    const check = { chapterId, readOnly: true }
    await work.call('quality_analyze', check)
    const previous = await findReport(first.revision)
    const beforeEdit = provider.mock.calls.length
    await work.call('quality_analyze', check)
    expect(provider).toHaveBeenCalledTimes(beforeEdit)
    expect((await work.call('quality_report_get', { reportId: previous.id })).output).toContain(previous.id)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toEqual(first)

    const revised = '电键嗒了一声。'
    await work.call('chapter_read', { chapterId })
    await work.call('chapter_edit_range', { chapterId, oldText: first.content, newText: revised })
    const verified = await work.call('chapter_read', { chapterId })
    expect(verified.display).toMatchObject({ kind: 'chapterRef', chapterId, revision: first.revision + 1 })
    expect(verified.output).toContain(revised)
    await work.call('quality_analyze', check)
    const latest = await findReport(first.revision + 1)
    expect(latest.id).not.toBe(previous.id)
    expect((await work.call('quality_report_get', { reportId: latest.id })).output).toContain('r' + latest.chapterRevision)
    expect(provider).toHaveBeenCalledTimes(beforeEdit + 1)
    expect(reads[0]).toContain(first.content)
    expect(reads.at(-1)).toContain(revised)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: second.id } })).toEqual(second)
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } }))
      .toMatchObject({ content: revised, revision: latest.chapterRevision })
    expect(await prisma.agentProviderAttempt.count({ where: { runId: work.runId,
      operation: { action: { not: 'fixture_model_turn' } } } })).toBe(provider.mock.calls.length)
  }), 60_000)

  it('rejects an older revision and a replayed call without losing an author edit or appending twice', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner)
    const delivery = await nextOrder(owner, novelId, '阅读第一章，在末尾追加一段海上的来信，保留之前已写的句子。')
    expect(await admit(owner, delivery)).toBe('queued')
    const work = await startWriting(owner, delivery)
    const chapterId = first.id
    const append = { chapterId, content: '一封没贴邮票的信漂到了岸边。' }
    await work.call('chapter_read', { chapterId })
    const stale = await work.propose('chapter_append', append)
    const newer = await prisma.chapter.update({ where: { id: chapterId, authorId: owner, revision: first.revision },
      data: { content: '窗外传来汽笛声。', revision: { increment: 1 } } })
    expect(await work.step(stale)).toMatchObject({ kind: 'tool', result: { outcome: 'failed', failureCode: 'CHAPTER_REVISION_CONFLICT' } })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toEqual(newer)

    await work.call('chapter_read', { chapterId })
    const current = await work.propose('chapter_append', append)
    expect(await work.step(current)).toMatchObject({ kind: 'tool', result: {
      display: { kind: 'chapterDiff', chapterId, before: newer.content, revision: newer.revision + 1 },
    } })
    await expect(work.step(current)).rejects.toMatchObject({ code: 'RUNTIME_STATE_CONFLICT' })
    expect(await work.step()).toEqual({ kind: 'idle' })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } }))
      .toMatchObject({ content: newer.content + '\n\n' + append.content, revision: newer.revision + 1 })
    expect(await prisma.agentOperation.count({ where: { taskRootId: work.lease.taskRootId, action: 'chapter_append', status: 'succeeded' } })).toBe(1)
  }), 30_000)

  it('enforces a revoked session write grant after the model proposed a valid edit', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner)
    const delivery = await nextOrder(owner, novelId, '阅读第一章后追加一句汽笛的描写。')
    expect(await admit(owner, delivery)).toBe('queued')
    const work = await startWriting(owner, delivery)
    const chapterId = first.id
    await work.call('chapter_read', { chapterId })
    const id = await work.propose('chapter_append', { chapterId, content: '汽笛响了。' })
    await prisma.agentSession.update({ where: { id: delivery.target.sessionId, userId: owner }, data: { sandboxMode: 'read_only' } })
    expect(await work.step(id)).toMatchObject({ kind: 'tool', result: { outcome: 'failed' } })
    expect(await prisma.chapter.findUniqueOrThrow({ where: { id: chapterId } })).toEqual(first)
    expect(await prisma.agentOperation.count({ where: { taskRootId: work.lease.taskRootId, action: 'chapter_append', status: 'succeeded' } })).toBe(0)
  }), 30_000)
})
