import { expectToolDenied } from '../support/expect-tool-denied.js'
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { lockNovelActiveScope } from '../../api/lib/data/novel-write-lock.js'
import { activeChapterScope } from '../../api/lib/data/internal.js'
import { createChapterData, getChapterData, getReaderPayloadData, updateChapterData } from '../../api/lib/data/chapter.js'
import { searchProjectData } from '../../api/lib/data/changeset.js'
import { createVolumeData, getStructureReportData } from '../../api/lib/data/volume.js'
import { assertAgentManuscriptCurrent } from '../../api/lib/agent/manuscript-scope.js'
import { prepareStoryCompilation } from '../../api/lib/agent/story-compiler.js'
import { chapterCreateTool } from '../../api/lib/agent/tools/chapter-tools.js'
import { applyMemoryExtractionJob, saveStoryMemory } from '../../api/lib/agent/story-memory.js'
import { mergeStoryBranch } from '../../api/lib/agent/productivity.js'
import { continueLoopRun } from '../../api/lib/agent/run-service.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'
import { buildTaskSpec } from '../../api/lib/agent/task-spec.js'
import { freezeWritingScope } from '../../api/lib/agent/writing-scope.js'

// Root test preflight validates the exact isolated database and least-privilege
// role before this module loads. This suite never starts HTTP/model/native work.
const available = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
afterAll(async () => { await prisma.$disconnect() })

async function fixture() {
  return prisma.$transaction(async tx => {
    const suffix = randomUUID()
    const user = await tx.user.create({ data: { nickname: `Import fence ${suffix}`, passwordHash: 'unused-test-only', isAuthor: true } })
    const novel = await tx.novel.create({ data: { authorId: user.id, slug: `import-fence-${suffix}`, title: 'Fixture', summary: 'Synthetic fixture', status: 'published', visibility: 'public' } })
    const volume = await tx.volume.create({ data: { novelId: novel.id, title: 'Retained volume', orderIndex: 1 } })
    const chapter = await tx.chapter.create({ data: { authorId: user.id, novelId: novel.id, volumeId: volume.id,
      title: 'Draft title', content: 'Draft body', wordCount: 10, orderIndex: 1, orderInVolume: 1, revision: 4,
      status: 'published', visibility: 'public', publishedTitle: 'Public title', publishedContent: 'Public body',
      publishedWordCount: 11, publishedRevision: 2, publishedAt: new Date('2026-01-01') } })
    const session = await tx.agentSession.create({ data: { userId: user.id, novelId: novel.id, title: 'Fixture session' } })
    const run = await tx.agentRun.create({ data: { userId: user.id, novelId: novel.id, sessionId: session.id,
      mode: 'act', action: 'planChapter', agentType: 'storyPlanner', status: 'paused', engine: 'loop', manuscriptRevision: novel.manuscriptRevision } })
    return { user, novel, volume, chapter, session, run }
  })
}

async function clean(f: Awaited<ReturnType<typeof fixture>>) {
  // Only our random fixture's rows, never truncate/shared cleanup.
  await prisma.$transaction(async tx => {
    await tx.memoryExtractionJob.deleteMany({ where: { novelId: f.novel.id } })
    await tx.projectMemoryEntry.deleteMany({ where: { novelId: f.novel.id } })
    await tx.storyBranch.deleteMany({ where: { novelId: f.novel.id } })
    await tx.agentRun.deleteMany({ where: { novelId: f.novel.id } })
    await tx.agentSession.deleteMany({ where: { novelId: f.novel.id } })
    await tx.chapter.deleteMany({ where: { novelId: f.novel.id } })
    await tx.volume.deleteMany({ where: { novelId: f.novel.id } })
    await tx.novel.delete({ where: { id: f.novel.id } })
    await tx.user.delete({ where: { id: f.user.id } })
  })
}

describe.skipIf(!available)('import write fences: real isolated PostgreSQL', () => {
  it('prevents a delayed write after an undo fence and does not republish or touch the novel', async () => {
    const f = await fixture()
    const commits: number[] = []
    const request = { expectedRevision: 4, fenceUnconfirmed: true as const }
    const fence = (author: string) => updateChapterData(author, f.novel.id, f.chapter.id, request, revision => commits.push(revision))
    try {
      await expect(fence(randomUUID())).rejects.toMatchObject({ code: 'NOVEL_FORBIDDEN' })
      await expect(fence(f.user.id)).resolves.toMatchObject({ revision: 5, content: f.chapter.content, publishedRevision: 2 })
      await expect(fence(f.user.id)).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
      await expect(updateChapterData(f.user.id, f.novel.id, f.chapter.id, { expectedRevision: 4, content: 'late write' }))
        .rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
      expect(await prisma.chapter.findUnique({ where: { id: f.chapter.id } })).toEqual({ ...f.chapter, revision: 5 })
      expect(await prisma.novel.findUnique({ where: { id: f.novel.id } })).toEqual(f.novel)
      expect(commits).toEqual([])
    } finally { await clean(f) }
  })

  it('allows only one winner when a lost PATCH and the undo fence overlap behind the novel lock', async () => {
    const f = await fixture()
    let release!: () => void
    let locked!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const ready = new Promise<void>(resolve => { locked = resolve })
    const holding = prisma.$transaction(async tx => {
      await lockNovelActiveScope(tx, f.novel.id)
      locked()
      await gate
    }, { timeout: 10_000 })
    const commits: number[] = []
    const read = () => getChapterData(f.user.id, f.novel.id, f.chapter.id)
    try {
      await ready
      const patch = updateChapterData(f.user.id, f.novel.id, f.chapter.id,
        { expectedRevision: 4, content: 'late write' }, revision => commits.push(revision))
      const seen = await read()
      const fence = updateChapterData(f.user.id, f.novel.id, f.chapter.id,
        { expectedRevision: 4, fenceUnconfirmed: true }, revision => commits.push(revision))
      const both = Promise.allSettled([patch, fence])
      release()
      const results = await both
      expect(seen).toMatchObject({ revision: 4, content: f.chapter.content })
      expect(results.filter(outcome => outcome.status === 'rejected')).toMatchObject([{ reason: { code: 'CHAPTER_REVISION_CONFLICT' } }])
      expect(commits).toEqual(results[1].status === 'fulfilled' ? [] : [5])
      expect(await read()).toMatchObject({ revision: 5, content: results[1].status === 'fulfilled' ? f.chapter.content : 'late write' })
    } finally { release(); await holding; await clean(f) }
  })

  it('retains both row versions for a no-op, checks ownership and rejects stale identical edits', async () => {
    const f = await fixture()
    const commits: number[] = []
    const versions = () => prisma.$queryRaw<Array<{ chapter: string; novel: string }>>`
      SELECT c.xmin::text AS chapter, n.xmin::text AS novel
      FROM chapters c JOIN novels n ON n.id = c.novel_id
      WHERE c.id = ${f.chapter.id} AND n.id = ${f.novel.id}`
    try {
      const before = await versions()
      expect(before).toHaveLength(1)
      const save = (userId: string, expectedRevision: number) => updateChapterData(userId, f.novel.id, f.chapter.id, {
        title: '第1章《Draft title》', content: f.chapter.content, status: 'published', visibility: 'public', expectedRevision,
      }, revision => commits.push(revision))
      await expect(save(randomUUID(), 4)).rejects.toMatchObject({ code: 'NOVEL_FORBIDDEN' })
      await expect(save(f.user.id, 3)).rejects.toMatchObject({ code: 'CHAPTER_REVISION_CONFLICT' })
      await expect(save(f.user.id, 4)).resolves.toMatchObject({ revision: 4, updatedAt: f.chapter.updatedAt.toISOString() })
      expect(await versions()).toEqual(before)
      expect(commits).toEqual([])
    } finally { await clean(f) }
  })

  it('has one winning concurrent save, fresh text search and intact public text and paragraph marks', async () => {
    const f = await fixture()
    const commits: number[] = []
    const search = (query: string) => searchProjectData(f.user.id, f.novel.id, {
      query, fields: ['content'], mode: 'exact', limit: 5, caseSensitive: true,
    })
    try {
      const mark = await prisma.paragraphUnderline.create({ data: {
        userId: f.user.id, novelId: f.novel.id, chapterId: f.chapter.id, paragraphIndex: 0,
      } })
      const candidates = ['bravo body', 'delta body']
      const outcomes = await Promise.allSettled(candidates.map(content =>
        updateChapterData(f.user.id, f.novel.id, f.chapter.id, { expectedRevision: 4, content }, revision => commits.push(revision))))
      expect(outcomes.filter(row => row.status === 'rejected')).toMatchObject([{ reason: { code: 'CHAPTER_REVISION_CONFLICT' } }])
      expect(commits).toEqual([5])
      const winner = candidates[outcomes.findIndex(row => row.status === 'fulfilled')]
      expect(await search('Draft body')).toMatchObject({ total: 0 })
      expect(await search(winner)).toMatchObject({ total: 1, matches: [{ match: winner, revision: 5 }] })
      expect(await prisma.$queryRaw`
        SELECT id FROM chapters WHERE id = ${f.chapter.id}
          AND to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(content, ''))
          @@ plainto_tsquery('simple', ${winner})`).toEqual([{ id: f.chapter.id }])
      expect((await getReaderPayloadData(f.novel.id, f.chapter.id, null))?.currentChapter.content).toBe('Public body')
      const draft = await updateChapterData(f.user.id, f.novel.id, f.chapter.id, { expectedRevision: 5, status: 'draft' })
      expect(draft).toMatchObject({ content: winner, revision: 6, wordCount: winner.length, publishedAt: null })
      expect(await search(winner)).toMatchObject({ total: 1, matches: [{ revision: 6 }] })
      expect(await prisma.paragraphUnderline.findUnique({ where: { id: mark.id } })).toEqual(mark)
      expect(await prisma.chapter.findUnique({ where: { id: f.chapter.id } })).toMatchObject({ publishedContent: 'Public body', publishedRevision: 2 })
      const republished = await updateChapterData(f.user.id, f.novel.id, f.chapter.id, { expectedRevision: 6, status: 'published', visibility: 'private' })
      expect(republished).toMatchObject({ publishedRevision: 7, content: winner, status: 'published', visibility: 'private' })
      expect(await prisma.chapter.findUnique({ where: { id: f.chapter.id } })).toMatchObject({ publishedContent: winner, publishedRevision: 7 })
    } finally { await clean(f) }
  })

  it('blocks an old-volume create behind the import lock, then rejects instead of making an orphan', async () => {
    const f = await fixture()
    let release!: () => void
    let locked!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const ready = new Promise<void>(resolve => { locked = resolve })
    const importing = prisma.$transaction(async tx => {
      await lockNovelActiveScope(tx, f.novel.id)
      locked()
      await gate
      const archivedAt = new Date()
      await tx.chapter.updateMany({ where: activeChapterScope(f.novel.id), data: { archivedAt, revision: { increment: 1 } } })
      await tx.volume.updateMany({ where: { novelId: f.novel.id, archivedAt: null }, data: { archivedAt, revision: { increment: 1 } } })
      await tx.novel.update({ where: { id: f.novel.id }, data: { manuscriptRevision: { increment: 1 } } })
      await tx.volume.create({ data: { novelId: f.novel.id, title: 'Replacement', orderIndex: 1 } })
    }, { timeout: 10_000 })
    let creation: Promise<unknown> | undefined
    try {
      await ready
      let settled = false
      creation = createChapterData(f.user.id, f.novel.id, { volumeId: f.volume.id, title: 'Late create', content: 'Synthetic', status: 'draft' }, 'private')
        .then(value => ({ value }), error => ({ error })).finally(() => { settled = true })
      await new Promise(resolve => setTimeout(resolve, 80))
      expect(settled).toBe(false)
      release()
      await importing
      expect(await creation).toMatchObject({ error: { code: 'VOLUME_NOT_FOUND' } })
      expect(await prisma.chapter.count({ where: activeChapterScope(f.novel.id) })).toBe(0)
      expect(await prisma.chapter.count({ where: { novelId: f.novel.id } })).toBe(1)
      expect(await prisma.chapter.findUnique({ where: { id: f.chapter.id } })).toMatchObject({ publishedContent: 'Public body', revision: 5 })
    } finally {
      release()
      await Promise.allSettled([importing, ...(creation ? [creation] : [])])
      await clean(f)
    }
  })

  it('serializes concurrent structure creates and retains consecutive unique positions', async () => {
    const f = await fixture()
    try {
      await Promise.all(['Second', 'Third'].map(title => createVolumeData(f.user.id, f.novel.id, { title })))
      expect(await getStructureReportData(f.user.id, f.novel.id)).toMatchObject({ valid: true, volumeCount: 3, chapterCount: 1 })
      expect((await prisma.volume.findMany({ where: { novelId: f.novel.id }, orderBy: { orderIndex: 'asc' } })).map(v => v.orderIndex)).toEqual([1, 2, 3])
    } finally { await clean(f) }
  })

  it('fences old target-less Agent create across import AND restore ABA while a fresh run can write', async () => {
    const f = await fixture()
    try {
      const context = { userId: f.user.id, novelId: f.novel.id, runId: f.run.id, sessionId: f.session.id, chapterId: null,
        callId: randomUUID(), mode: 'build' as const, creativeFreedom: 'balanced' as const, qualityMode: 'premium' as const,
        signal: new AbortController().signal, emit: () => {} }
      for (const manuscriptRevision of [1, 2]) {
        await prisma.$transaction(async tx => {
          await lockNovelActiveScope(tx, f.novel.id)
          await tx.novel.update({ where: { id: f.novel.id }, data: { manuscriptRevision } })
        })
        await expectToolDenied(chapterCreateTool.execute(context, { title: 'Unauthorized next' }), { code: 'IMPORT_SCOPE_CHANGED' })
        await expect(continueLoopRun(f.user.id, f.run.id)).rejects.toMatchObject({ code: 'IMPORT_SCOPE_CHANGED' })
        expect(await prisma.chapter.count({ where: { novelId: f.novel.id } })).toBe(1)
      }
      const fresh = await prisma.agentRun.create({ data: { userId: f.user.id, novelId: f.novel.id, sessionId: f.session.id,
        mode: 'act', action: 'planChapter', agentType: 'storyPlanner', status: 'running', manuscriptRevision: 2,
        startRequest: { prompt: '写第二章。' } } })
      const task = await prisma.$transaction(tx => freezeWritingScope(tx, { userId: f.user.id, novelId: f.novel.id, runId: fresh.id },
        buildTaskSpec({ runId: fresh.id, novelId: f.novel.id, prompt: '写第二章。' }), '写第二章。'))
      await prisma.agentRun.update({ where: { id: fresh.id }, data: { taskSpec: JSON.parse(JSON.stringify(task)) } })
      await prisma.$transaction(tx => assertAgentManuscriptCurrent(tx, { userId: f.user.id, novelId: f.novel.id, runId: fresh.id }))
      await prepareStoryCompilation({ userId: f.user.id, novelId: f.novel.id, runId: fresh.id, targetOrderIndex: 2, mode: 'premium', intentSummary: '写第二章。', volumeDecision: { kind: 'continue', reason: '恢复导入后保留当前卷，继续尚未收束的主线' } })
      const result = await chapterCreateTool.execute({ ...context, runId: fresh.id }, { title: 'Authorized next' })
      expect(result.outcome).toBeUndefined()
      expect(await prisma.chapter.count({ where: activeChapterScope(f.novel.id) })).toBe(2)
    } finally { await clean(f) }
  })

  it('rejects archived-parent writes, branches and old background memory at unchanged chapter revision; preserves public reading', async () => {
    const f = await fixture()
    try {
      const branch = await prisma.storyBranch.create({ data: { userId: f.user.id, novelId: f.novel.id, chapterId: f.chapter.id,
        name: 'Old branch', baseRevision: f.chapter.revision, baseContent: f.chapter.content, headContent: 'Do not apply' } })
      const job = await prisma.memoryExtractionJob.create({ data: { novelId: f.novel.id, chapterId: f.chapter.id,
        chapterRevision: f.chapter.revision, idempotencyKey: randomUUID(), diff: { before: '', after: f.chapter.content } } })
      await prisma.$transaction(async tx => {
        await lockNovelActiveScope(tx, f.novel.id)
        await tx.volume.update({ where: { id: f.volume.id }, data: { archivedAt: new Date() } })
      })
      expect(await updateChapterData(f.user.id, f.novel.id, f.chapter.id, { content: 'Do not apply', expectedRevision: 4 })).toBeNull()
      await expect(mergeStoryBranch(f.user.id, branch.id)).rejects.toMatchObject({ code: 'CHAPTER_NOT_FOUND' })
      await expect(prisma.$transaction(tx => applyMemoryExtractionJob(tx, job.id))).resolves.toEqual({ status: 'stale', memoryIds: [] })
      await expect(saveStoryMemory({ userId: f.user.id, novelId: f.novel.id, sourceChapterId: f.chapter.id,
        memoryType: 'chapterSummary', title: 'Old derived memory', content: 'Do not project',
        layer: 'L2', importance: 60, confidence: 1, status: 'inferred',
        evidence: { sourceType: 'chapter', sourceId: f.chapter.id, revision: 4, confidence: 1 } })).rejects.toMatchObject({ code: 'MEMORY_SOURCE_REQUIRED' })
      expect(await prisma.chapter.findUnique({ where: { id: f.chapter.id } })).toEqual(f.chapter)
      const reader = await getReaderPayloadData(f.novel.id, f.chapter.id, null)
      expect(reader?.currentChapter).toMatchObject({ id: f.chapter.id, title: 'Public title', content: 'Public body', revision: 2 })
      expect(reader?.volumes[0].id).toBe(f.volume.id)
      expect(await prisma.projectMemoryEntry.count({ where: { novelId: f.novel.id } })).toBe(0)
    } finally { await clean(f) }
  })
})
