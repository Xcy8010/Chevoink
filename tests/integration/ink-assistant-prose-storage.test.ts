import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import * as flags from '../../api/lib/agent2-feature-flags.js'
import type { InkProseDraft, InkProseView } from '../../api/lib/ink-assistant/prose-storage.js'
import { rollbackChangeSetData } from '../../api/lib/data/changeset.js'
import { inJournal } from '../../api/lib/ink-assistant/read-scope.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { prisma } from '../../api/lib/prisma.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'

const studio = studioBridge(prisma)
const read = studio.readProse!
const save = studio.saveProse!
const next = (view: InkProseView): InkProseDraft => ({
  expectedBookTitle: view.book, manuscriptRevision: view.manuscriptRevision, orderIndex: view.nextOrderIndex,
  tailVersion: view.tailVersion, intent: 'create', title: '《第三章 起雾》', content: '# 第三章 起雾\n\n港灯亮了。',
})
const target = (view: InkProseView) => ({
  expectedBookTitle: view.book, manuscriptRevision: view.manuscriptRevision, orderIndex: view.chapter!.orderIndex,
  chapterId: view.chapter!.id, expectedRevision: view.chapter!.revision,
})

describe.runIf(available)('小墨直接读写章节正文', () => {
  it('stores exact rewrite history atomically without changing published text, and rolls back only the current revision', () => withWriter(async owner => {
    const { novelId, second } = await manuscript(owner)
    const where = { id: second.id }
    await prisma.chapter.update({ where, data: { publishedContent: '读者可见旧稿', publishedRevision: second.revision } })
    const view = await read(owner, novelId, 2, undefined, 'existing')
    const draft = { ...target(view), intent: 'rewrite' as const, content: '潮水退到了石阶下。' }
    const saved = await save(owner, novelId, draft)
    await expect(save(owner, novelId, draft)).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    expect(await prisma.chapter.findUnique({ where })).toMatchObject({ content: draft.content, publishedContent: '读者可见旧稿',
      publishedRevision: second.revision, revision: second.revision + 1 })
    const rows = await prisma.changeSet.findMany({ where: { userId: owner, novelId }, include: { patches: true } })
    expect(rows).toMatchObject([{ status: 'applied', patches: [{ targetId: second.id, field: 'content',
      before: second.content, after: saved.content, expectedRevision: second.revision, appliedRevision: saved.revision }] }])
    await rollbackChangeSetData(owner, rows[0].id)
    expect(await prisma.chapter.findUnique({ where })).toMatchObject({ content: second.content,
      publishedContent: '读者可见旧稿', revision: saved.revision + 1 })
  }), 30_000)

  it('checks neighboring chapters and the plan revision, then binds the selected future detail to the saved draft', () => withWriter(async owner => {
    const { novelId, second } = await manuscript(owner)
    const outline = await studio.savePlan!(owner, novelId, { title: '总纲', content: '在港口等人。', planKind: 'outline' })
    const detail = await studio.savePlan!(owner, novelId, { title: '第三章细纲', content: '入夜亮灯。', planKind: 'detail',
      parentPlanId: outline.id, expectedParentPlanHash: outline.planHash, target: { kind: 'future', targetOrderIndex: 3 } })
    const view = await read(owner, novelId, 3, undefined, 'write')
    expect(view.continuity).toMatchObject({ orderIndex: 3, adjacent: [{ id: second.id, content: second.content }] })
    const context = { orderIndex: 3, adjacent: [{ id: second.id, revision: second.revision, orderIndex: 2 }],
      plan: { outlineId: outline.id, outlineHash: outline.planHash, detailId: detail.id, detailHash: detail.planHash } }
    await expect(save(owner, novelId, { ...next(view), context: { ...context, adjacent: [] } })).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    await expect(save(owner, novelId, { ...next(view), context: { ...context, plan: { ...context.plan, detailHash: 'old' } } }))
      .rejects.toMatchObject({ code: 'PLAN_CONTEXT_STALE' })
    const saved = await save(owner, novelId, { ...next(view), context })
    expect(saved.boundPlan?.id).toBe(detail.id)
    const plans = await studio.readPlans!(owner, novelId)
    expect(plans.find(p => p.id === detail.id)).toMatchObject({ target: { kind: 'chapter', chapterId: saved.id }, reviewState: 'current' })
    expect(await prisma.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
  }), 30_000)

  it('creates a single draft in the last occupied volume under contention, with no writer, queue or publication', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    await prisma.volume.create({ data: { novelId, title: '下一卷', orderIndex: 2 } })
    const view = await read(owner, novelId)
    expect(view.chapter).toMatchObject({ id: second.id, orderIndex: 2 })
    expect((await read(owner, novelId, 3)).chapter).toBeNull()
    await expect(read(owner, novelId, 4)).rejects.toMatchObject({ code: 'CHAPTER_NOT_FOUND' })
    const create = () => save(owner, novelId, next(view))
    const results = await Promise.allSettled([create(), create()])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'CHAPTER_REVISION_CONFLICT' }) }))
    const chapters = await prisma.chapter.findMany({ where: { novelId }, orderBy: { orderIndex: 'asc' } })
    expect(chapters).toEqual([first, second, expect.objectContaining({
      volumeId: second.volumeId, orderIndex: 3, orderInVolume: 3, title: '起雾', content: '港灯亮了。',
      status: 'draft', publishedRevision: null, publishedAt: null, publishedContent: null,
    })])
    expect(await prisma.novel.findUnique({ where: { id: novelId } })).toMatchObject({
      wordCount: first.wordCount + second.wordCount + '港灯亮了。'.length, chapterCount: 3, lastChapterTitle: '起雾',
    })
    for (const count of [
      prisma.agentRun.count({ where: { userId: owner } }), prisma.agentSession.count({ where: { userId: owner } }),
      prisma.agentQueuedRequest.count({ where: { userId: owner } }), prisma.aiUsageLog.count({ where: { userId: owner } }),
    ]) expect(await count).toBe(0)
    const jobs = await prisma.memoryExtractionJob.findMany({ where: { novelId } })
    if (flags.isAgent2FeatureEnabled('memory2', owner)) {
      expect(jobs).toEqual([expect.objectContaining({ chapterId: chapters[2].id, chapterRevision: chapters[2].revision, status: 'completed' })])
      expect(await prisma.projectMemoryEntry.findFirst({ where: { novelId, sourceChapterId: chapters[2].id, memoryType: 'chapterSummary' } }))
        .toMatchObject({ content: expect.stringContaining('港灯亮了。'), status: 'inferred' })
    } else expect(jobs).toEqual([])
  }), 30000)

  it('respects disabled extraction and exports only active chapters in manuscript order', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    vi.spyOn(flags, 'isAgent2FeatureEnabled').mockReturnValue(false)
    await save(owner, novelId, next(await read(owner, novelId)))
    expect(await prisma.memoryExtractionJob.count({ where: { novelId } })).toBe(0)
    expect((await studio.exportChapters!(owner, novelId, { orderIndices: [2, 1] })).chapters.map(c => c.id)).toEqual([first.id, second.id])
    expect((await studio.exportChapters!(owner, novelId, { volumeOrder: 1 })).chapters).toHaveLength(3)
    expect((await studio.exportChapters!(owner, novelId, { volumeOrder: 2 })).chapters).toHaveLength(0)
  }))

  it('creates the first volume and chapter together with the journal and rolls both back with it', () => withWriter(async owner => {
    const { id } = await prisma.novel.create({ data: { authorId: owner, title: '空书', summary: '', slug: randomUUID() } })
    const view = await read(owner, id)
    expect(view).toMatchObject({ chapter: null, nextOrderIndex: 1 })
    await expect(prisma.$transaction(tx => inJournal(prisma, tx, async () => {
      const saved = await save(owner, id, { ...next(view), title: '开篇', content: '# 开篇\n\n甲', preserveChapterHeading: true })
      expect(saved).toMatchObject({ orderIndex: 1, title: '开篇', content: '# 开篇\n\n甲' })
      expect((await read(owner, id, saved.id)).chapter).toEqual(saved)
      throw Error('rollback receipt')
    }))).rejects.toThrow('rollback receipt')
    expect(await prisma.chapter.count({ where: { novelId: id } })).toBe(0)
    expect(await prisma.volume.count({ where: { novelId: id } })).toBe(0)
    expect(await prisma.memoryExtractionJob.count({ where: { novelId: id } })).toBe(0)
  }))

  it('fills an empty chapter, preserves formatting and public snapshots, and fences previous revisions', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner, '')
    const blank = await read(owner, novelId, 1)
    const draft = { ...target(blank), intent: 'write' as const, content: '# 收报\n\n　　晚钟响了。\n\n雾起。' }
    const saved = await save(owner, novelId, draft)
    expect(saved).toMatchObject({ id: first.id, content: '　　晚钟响了。\n\n雾起。', revision: first.revision + 1 })
    await expect(save(owner, novelId, draft)).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    const filled = await read(owner, novelId, 1)
    await expect(save(owner, novelId, { ...draft, ...target(filled) })).rejects.toMatchObject({ code: 'AUTHOR_SCOPE_PROTECTED' })
    await prisma.chapter.update({ where: { id: first.id }, data: { status: 'published', publishedRevision: saved.revision,
      publishedContent: saved.content, publishedAt: new Date() } })
    const append = { ...target(await read(owner, novelId, 1)), intent: 'append' as const, content: '　　钟停了。' }
    const appended = await save(owner, novelId, append)
    expect(appended.content).toBe(saved.content + '\n\n　　钟停了。')
    await expect(save(owner, novelId, append)).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    const edit = { ...target(await read(owner, novelId, 1)), intent: 'edit' as const, original: '晚钟', content: '船钟' }
    const edited = await save(owner, novelId, edit)
    expect(edited.content).toBe(appended.content.replace('晚钟', '船钟'))
    expect(await prisma.chapter.findUnique({ where: { id: first.id } })).toMatchObject({
      revision: first.revision + 3, wordCount: edited.content.length, publishedRevision: saved.revision, publishedContent: saved.content,
    })
  }))

  it('keeps ambiguous anchors, whole-body replacements and changes outside the actual selection out of the journal', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner, '雨下了。雨停了。')
    const view = await read(owner, novelId, 1)
    const patch = { ...target(view), intent: 'edit' as const, original: '雨下了', content: '风起了' }
    const selection = { start: 0, end: 3, savedAt: first.updatedAt.getTime() }
    await prisma.$transaction(tx => inJournal(prisma, tx, async () => {
      for (const original of ['雨', '不存在']) {
        await expect(save(owner, novelId, { ...patch, original })).rejects.toMatchObject({ code: 'CHAPTER_ANCHOR_CONFLICT' })
      }
      for (const bad of [{ ...patch, original: first.content }, { ...patch, selection: { ...selection, savedAt: 1 } },
        { ...patch, selection, original: '雨停了' }]) {
        await expect(save(owner, novelId, bad)).rejects.toMatchObject({ code: 'AUTHOR_SCOPE_PROTECTED' })
      }
      expect((await read(owner, novelId, 1)).chapter).toEqual(view.chapter)
      expect((await save(owner, novelId, { ...patch, selection })).content).toBe('风起了。雨停了。')
    }))
    expect((await read(owner, novelId, 1)).chapter?.revision).toBe(first.revision + 1)
  }), 30000)

  it('rechecks session policy, account rules, ownership, title, order, chapter identity and import boundaries', () => withWriter(async owner => {
    const { novelId, first } = await manuscript(owner)
    const other = await manuscript(owner)
    const session = await prisma.agentSession.create({ data: { userId: owner, novelId, title: '当前窗口', sandboxMode: 'read_only' } })
    const view = await read(owner, novelId, 1, session.id)
    const append = { ...target(view), intent: 'append' as const, content: '风声。' }
    const write = (draft: InkProseDraft = append) => save(owner, novelId, draft, session.id)
    await expect(write()).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    await expect(read(owner, other.novelId, 1, session.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(read(owner, novelId, other.first.id)).rejects.toMatchObject({ code: 'CHAPTER_NOT_FOUND' })
    await prisma.agentSession.update({ where: { id: session.id }, data: { sandboxMode: 'workspace', toolPolicy: { contentWrite: 'ask' } } })
    await expect(write()).rejects.toMatchObject({ code: 'CONTENT_APPROVAL_REQUIRED' })
    await prisma.agentSession.update({ where: { id: session.id }, data: { toolPolicy: { contentWrite: 'allow' } } })
    await expect(write({ ...append, expectedBookTitle: '同名书' })).rejects.toMatchObject({ code: 'CONTENT_REVISION_CONFLICT' })
    for (const change of [{ chapterId: other.first.id }, { orderIndex: 2 }]) {
      await expect(write({ ...append, ...change })).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    }
    await prisma.novel.update({ where: { id: novelId }, data: { manuscriptRevision: { increment: 1 } } })
    await expect(write()).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    await expect(write(next(view))).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
    const fresh = await read(owner, novelId, 1)
    await prisma.agentPersonalization.create({ data: { userId: owner, toolRules: [
      { toolName: 'chapter_create', permission: 'deny' }, { toolName: 'chapter_append', permission: 'ask' },
    ] } })
    await expect(write(next(fresh))).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    await expect(write({ ...append, ...target(fresh) })).rejects.toMatchObject({ code: 'CONTENT_APPROVAL_REQUIRED' })
    await prisma.agentPersonalization.update({ where: { userId: owner }, data: { toolRules: [{ toolName: 'chapter_read', permission: 'deny' }] } })
    await expect(read(owner, novelId, 1)).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    await expect(write(next(fresh))).rejects.toMatchObject({ code: 'CONTENT_ACCESS_DENIED' })
    expect(await prisma.chapter.findUnique({ where: { id: first.id } })).toEqual(first)
  }), 30000)
})
