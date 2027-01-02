import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { plainChapterTitle } from '../../../shared/structure/chapter-title.js'
import { composeChapterBody } from '../agent/tools/chapter-body.js'
import { normalizeAgentChapterBody } from '../agent/tools/chapter-heading.js'
import { isAgent2FeatureEnabled } from '../agent2-feature-flags.js'
import { changeSetFieldHash } from '../data/changeset.js'
import { activeChapterScope, recalculateNovelStats, updateActiveChapter } from '../data/internal.js'
import { placeCreatedChapter, resolveChapterPlacement } from '../data/volume.js'
import { DataAccessError } from '../prisma.js'
import { digest, owned } from './catalog-access.js'
import { contentAccess, inTransaction } from './content-access.js'
import { checkProseContext, neighbors, type ProseContext } from './prose-context.js'

type Db = Prisma.TransactionClient
const fields = { id: true, title: true, content: true, revision: true, orderIndex: true, updatedAt: true } as const
export type InkStoredProse = Prisma.ChapterGetPayload<{ select: typeof fields }> & {
  boundPlan?: { id: string; savedAt: number }
  refreshed?: { id: string; before: number; savedAt: number }[]
}
export type ExportRange = { orderIndices: number[] } | { volumeOrder: number }
export type ExportChapters = { book: string; chapters: Pick<InkStoredProse, 'id' | 'orderIndex' | 'updatedAt'>[] }

export function exportChapters(db: PrismaClient, owner: string, novelId: string, range: ExportRange, sessionId?: string) {
  return inTransaction(db, false, async (tx): Promise<ExportChapters> => {
    const book = await contentAccess(tx, owner, novelId, sessionId, { mode: 'build', tools: ['chapter_read'] })
    const chapters = await tx.chapter.findMany({
      where: { ...activeChapterScope(novelId), authorId: owner, novel: { ...owned(owner), title: book },
        ...('orderIndices' in range ? { orderIndex: { in: range.orderIndices } }
          : { volume: { novelId, archivedAt: null, orderIndex: range.volumeOrder } }) },
      orderBy: { orderIndex: 'asc' }, select: { id: true, orderIndex: true, updatedAt: true },
    })
    return { book, chapters }
  })
}
export type InkProseView = {
  book: string; manuscriptRevision: number; chapter: InkStoredProse | null
  nextOrderIndex: number; tailVersion: string
  continuity?: { orderIndex: number; adjacent: InkStoredProse[] }
}
export type InkProseDraft = {
  expectedBookTitle: string; manuscriptRevision: number; orderIndex: number; content: string
  context?: ProseContext; memoryIds?: string[]
} & (
  | { intent: 'create'; tailVersion: string; title: string; preserveChapterHeading?: boolean }
  | { intent: 'write' | 'append' | 'rewrite'; chapterId: string; expectedRevision: number; preserveChapterHeading?: boolean }
  | { intent: 'edit'; chapterId: string; expectedRevision: number; original: string
      selection?: { start: number; end: number; savedAt: number } }
)

function conflict(): never {
  throw new DataAccessError(409, 'CHAPTER_REVISION_CONFLICT', '作品、章序或原稿版本发生变化，未写入。')
}

// Bind the position to the actual last active chapter, even when the book
// ends with an empty volume. Import/restore can also change an empty book.
async function placement(tx: Db, owner: string, novelId: string) {
  const book = await tx.novel.findFirst({
    where: { id: novelId, ...owned(owner) },
    select: { manuscriptRevision: true,
      chapters: { where: activeChapterScope(novelId), orderBy: { orderIndex: 'desc' }, take: 1,
        select: { id: true, authorId: true, revision: true, orderIndex: true, volumeId: true } },
      volumes: { where: { archivedAt: null }, orderBy: { orderIndex: 'desc' }, take: 1, select: { id: true, revision: true } },
    },
  })
  if (!book) conflict()
  const tail = book.chapters[0]
  if (tail && tail.authorId !== owner) conflict()
  return { manuscriptRevision: book.manuscriptRevision, nextOrderIndex: (tail?.orderIndex ?? 0) + 1,
    volumeId: tail?.volumeId ?? book.volumes[0]?.id, tailVersion: digest([novelId, book.manuscriptRevision, tail ?? book.volumes[0]]) }
}

export function readProse(db: PrismaClient, owner: string, novelId: string, target?: number | string, sessionId?: string,
  continuity?: 'write' | 'existing') {
  return inTransaction(db, false, async (tx): Promise<InkProseView> => {
    const book = await contentAccess(tx, owner, novelId, sessionId, { mode: 'build', tools: ['chapter_read'] })
    const { manuscriptRevision, nextOrderIndex, tailVersion } = await placement(tx, owner, novelId)
    const index = target ?? (nextOrderIndex > 1 ? nextOrderIndex - 1 : 1)
    const chapter = index === nextOrderIndex ? null : await tx.chapter.findFirst({
      where: { ...activeChapterScope(novelId), authorId: owner, novel: { ...owned(owner), manuscriptRevision, title: book },
        ...(typeof index === 'number' ? { orderIndex: index } : { id: index }) },
      select: fields,
    })
    if (!chapter && index !== nextOrderIndex) throw new DataAccessError(404, 'CHAPTER_NOT_FOUND', '没有该章，不能跳章或改用另一章。')
    const orderIndex = continuity === 'write' && target === undefined && chapter?.content.trim() ? nextOrderIndex
      : chapter?.orderIndex ?? nextOrderIndex
    return { book, chapter, nextOrderIndex, tailVersion, manuscriptRevision,
      ...(continuity && { continuity: { orderIndex, adjacent: await neighbors(tx, owner, novelId, orderIndex) } }) }
  })
}

function compose(before: InkStoredProse, draft: Exclude<InkProseDraft, { intent: 'create' }>) {
  if (draft.intent === 'edit') {
    const { original, selection } = draft
    const { after, ranges } = composeChapterBody(before.content, 'range', { oldText: original, newText: draft.content }, 1)
    if (selection && (selection.savedAt !== before.updatedAt.getTime() || selection.start < 0 ||
        selection.end > before.content.length || selection.end <= selection.start ||
        ranges?.some(range => range.start < selection.start || range.end > selection.end))) {
      throw new DataAccessError(409, 'AUTHOR_SCOPE_PROTECTED', '只能更改原选区内的文字。')
    }
    if (ranges?.some(range => range.start === 0 && range.end === before.content.length) || !after.trim()) {
      throw new DataAccessError(409, 'AUTHOR_SCOPE_PROTECTED', '局改不能整体替换或清空已有正文。')
    }
    return after
  }
  if (draft.intent === 'write' && before.content.trim()) {
    throw new DataAccessError(409, 'AUTHOR_SCOPE_PROTECTED', '此章已有正文，不能整体覆盖。')
  }
  const content = normalizeAgentChapterBody(draft.content, before, draft.preserveChapterHeading)
  return composeChapterBody(before.content, draft.intent === 'append' ? 'append' : 'replace', { content }).after
}

export function saveProse(db: PrismaClient, owner: string, novelId: string, draft: InkProseDraft, sessionId?: string) {
  return inTransaction(db, true, async (tx): Promise<InkStoredProse> => {
    const tools = draft.intent === 'create' ? ['chapter_create', 'chapter_write']
      : [draft.intent === 'edit' ? 'chapter_edit_range' : draft.intent === 'append' ? 'chapter_append' : 'chapter_write']
    await contentAccess(tx, owner, novelId, sessionId, { mode: 'build', tools: ['chapter_read', ...tools], draft })
    const scope = await placement(tx, owner, novelId)
    if (draft.manuscriptRevision !== scope.manuscriptRevision) conflict()
    const bind = draft.context && await checkProseContext(tx, owner, novelId, sessionId,
      draft.context, draft.orderIndex, draft.intent === 'create' ? undefined : draft.chapterId)
    if (!draft.content.trim() && draft.intent !== 'edit') throw new DataAccessError(400, 'EMPTY_CONTENT', '正文不能为空。')
    const where = { ...activeChapterScope(novelId), authorId: owner, orderIndex: draft.orderIndex }
    let chapterId: string
    let original = ''
    if (draft.intent === 'create') {
      if (draft.orderIndex !== scope.nextOrderIndex || draft.tailVersion !== scope.tailVersion) conflict()
      const title = plainChapterTitle(draft.title)
      if (!title || title.length > 120) throw new DataAccessError(400, 'INVALID_TITLE', '请填写有效章名。')
      const content = normalizeAgentChapterBody(draft.content, { title, content: '' }, draft.preserveChapterHeading)
      const { volume, position, count } = await resolveChapterPlacement(tx, novelId, scope.volumeId)
      const created = await tx.chapter.create({ data: {
        authorId: owner, novelId, volumeId: volume.id, orderIndex: -draft.orderIndex, orderInVolume: -(count + 1),
        title, content, wordCount: content.length, status: 'draft',
      } })
      await placeCreatedChapter(tx, novelId, created, volume.id, position)
      chapterId = created.id
    } else {
      chapterId = draft.chapterId
      const before = await tx.chapter.findFirst({ where: { ...where, id: chapterId, revision: draft.expectedRevision }, select: fields })
      if (!before || before.revision !== draft.expectedRevision) conflict()
      const content = compose(before, draft)
      original = before.content
      if (content === before.content) throw new DataAccessError(409, 'CHAPTER_UNCHANGED', '正文未变化。')
      await updateActiveChapter(tx, { ...where, id: chapterId, novelId, revision: before.revision },
        { content, wordCount: content.length, revision: { increment: 1 } })
    }
    const saved = await tx.chapter.findFirst({ where: { ...where, id: chapterId }, select: fields })
    if (!saved) conflict()
    if (draft.intent === 'rewrite') {
      if (saved.revision !== draft.expectedRevision + 1) conflict()
      // Persist the exact read-back, including heading normalization. This
      // applied patch is reversible only while the chapter is still current.
      const id = randomUUID()
      await tx.changeSet.create({ data: {
        id, snapshotId: id, userId: owner, novelId, taskSpecId: 'ink-rewrite-' + id,
        status: 'applied', baseRevision: draft.expectedRevision, validations: [],
        patches: { create: {
          targetType: 'chapter', targetId: chapterId, field: 'content', beforeHash: changeSetFieldHash(original),
          before: original, after: saved.content, expectedRevision: draft.expectedRevision,
          appliedRevision: saved.revision, reason: '小墨整章重写',
        } },
      } })
    }
    await recalculateNovelStats(tx, novelId)
    const boundPlan = await bind?.(chapterId)
    const refreshed: NonNullable<InkStoredProse['refreshed']> = []
    if (isAgent2FeatureEnabled('memory2', owner)) {
      const { enqueueChapterMemoryExtraction, applyMemoryExtractionJob } = await import('../agent/story-memory.js')
      const watched = draft.memoryIds?.length ? await tx.projectMemoryEntry.findMany({
        where: { novelId, id: { in: draft.memoryIds } }, select: { id: true, updatedAt: true },
      }) : []
      const jobId = await enqueueChapterMemoryExtraction({ novelId, chapterId, chapterRevision: saved.revision,
        before: original, after: saved.content }, tx)
      // This extractor only derives database records. Keep evidence and the
      // revision it cites in the same transaction as the assistant receipt.
      const result = await applyMemoryExtractionJob(tx, jobId)
      if (result.status !== 'applied') conflict()
      const before = new Map(watched.map(row => [row.id, row.updatedAt.getTime()]))
      const ids = result.memoryIds.filter(id => before.has(id))
      if (ids.length) {
        const updated = await tx.projectMemoryEntry.findMany({ where: { novelId, id: { in: ids } }, select: { id: true, updatedAt: true } })
        for (const row of updated) refreshed.push({ id: row.id, before: before.get(row.id)!, savedAt: row.updatedAt.getTime() })
      }
    }
    return { ...saved, ...(boundPlan && { boundPlan }), ...(refreshed.length && { refreshed }) }
  })
}
