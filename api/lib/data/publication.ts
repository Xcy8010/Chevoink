import type { Prisma, Visibility } from '@prisma/client'
import { assertGovernanceAllowed } from '../governance-access.js'
import { requireNovelPublishMetadata } from '../novel-publish.js'
import { DataAccessError } from '../prisma.js'
import { activeChapterScope, ensureNovelOwner, novelInclude, recalculateNovelStats, updateActiveChapter } from './internal.js'
import { lockNovelActiveScope } from './novel-write-lock.js'

type Db = Prisma.TransactionClient
export type ChapterRelease = { id: string; visibility?: Visibility; revision?: number }
type Edition = { title: string; summary: string | null; content: string; wordCount: number; revision: number }

export function publicationConflict(): never {
  throw new DataAccessError(409, 'CHAPTER_REVISION_CONFLICT', '章节、版本或发布范围已变化，请重新核对。')
}

export async function edition(tx: Db, owner: string, novelId: string, chapter: Edition & {
  id: string; publishedRevision: number | null; publishedContent: string | null; publishedTitle: string | null; publishedSummary: string | null
}, revision?: number): Promise<Edition> {
  if (revision === undefined || revision === chapter.revision) return { revision: chapter.revision, content: chapter.content,
    title: chapter.title, summary: chapter.summary, wordCount: chapter.wordCount }
  if (revision === chapter.publishedRevision && chapter.publishedContent && chapter.publishedTitle) {
    return { title: chapter.publishedTitle, summary: chapter.publishedSummary, content: chapter.publishedContent,
      wordCount: chapter.publishedContent.length, revision }
  }
  const patches = await tx.changeSetPatch.findMany({ where: { targetType: 'chapter', targetId: chapter.id, field: 'content',
    changeSet: { userId: owner, novelId, status: 'applied', taskSpecId: { startsWith: 'ink-rewrite-' } },
    OR: [{ expectedRevision: revision }, { appliedRevision: revision }] }, select: { before: true, after: true, expectedRevision: true } })
  const candidates = new Set(patches.map(p => p.expectedRevision === revision ? p.before : p.after))
  const [content] = candidates
  if (candidates.size !== 1 || !content) publicationConflict()
  return { title: chapter.title, summary: null, content, wordCount: content.length, revision }
}

export async function invalidatePublication(tx: Db, novelId: string, chapterId?: string, exceptPlan?: string) {
  await tx.publicationJob.updateMany({ where: { novelId, chapterId, ...(exceptPlan && { planId: { not: exceptPlan } }), state: { in: ['queued', 'reviewing', 'paused'] } },
    data: { state: 'cancelled', generation: { increment: 1 } } })
}

export async function changeAudience(tx: Db, novelId: string, visibility: Visibility, exceptPlan?: string) {
  // A private switch revokes all exceptions. Reopening cannot revive old samples.
  await tx.chapter.updateMany({ where: { novelId, ...(visibility === 'private' ? {} : { publicationScope: 'inherit' }) },
    data: { visibility, ...(visibility === 'private' && { publicationScope: 'private' }) } })
  await invalidatePublication(tx, novelId, undefined, exceptPlan)
}

// An ordinary republish must not turn a previously restricted chapter into a
// sample. NULL denotes legacy records whose original intent cannot be inferred.
export function chapterAudience(chapter: { status: string; visibility: Visibility; publicationScope: string | null },
  audience: Visibility, requested?: Visibility) {
  if (requested) return { visibility: requested, publicationScope: requested }
  if (audience !== 'private' && chapter.status === 'published' && chapter.publicationScope !== 'inherit') {
    if (chapter.publicationScope == null) {
      const visibility = audience === 'followers' && chapter.visibility === 'public' ? 'followers' : chapter.visibility
      return { visibility, publicationScope: visibility }
    }
    return { visibility: chapter.visibility, publicationScope: chapter.publicationScope }
  }
  return { visibility: audience, publicationScope: 'inherit' }
}

export function publicationSnapshot(draft: Edition, publishedRevision: number) {
  if (!draft.content.trim()) publicationConflict()
  return { publishedTitle: draft.title, publishedSummary: draft.summary, publishedContent: draft.content,
    publishedWordCount: draft.wordCount, publishedRevision }
}

export async function publishInTransaction(tx: Db, owner: string, novelId: string, chapters: ChapterRelease[],
  bookVisibility?: Visibility, scheduled: string | false = false, expectedTitle?: string) {
  await lockNovelActiveScope(tx, novelId)
  await assertGovernanceAllowed(owner, 'novel_publish', tx)
  const book = await ensureNovelOwner(owner, novelId, tx)
  if (book.status === 'archived' && scheduled) publicationConflict()
  if (expectedTitle && (book.displayTitle?.trim() || book.title) !== expectedTitle) publicationConflict()
  requireNovelPublishMetadata(book)
  const audience = bookVisibility ?? book.visibility
  if (audience === 'private' && chapters.some(c => c.visibility && c.visibility !== 'private')) publicationConflict()
  if (audience !== book.visibility) await changeAudience(tx, novelId, audience, scheduled || undefined)
  const selected = await tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner,
    id: { in: chapters.map(c => c.id) } } })
  if (selected.length !== chapters.length) publicationConflict()
  const now = new Date()
  for (const chapter of selected) {
    const requested = chapters.find(c => c.id === chapter.id)!
    const draft = await edition(tx, owner, novelId, chapter, requested.revision)
    if (!scheduled) await invalidatePublication(tx, novelId, chapter.id)
    await updateActiveChapter(tx, { id: chapter.id, novelId, revision: chapter.revision }, {
      status: 'published', ...chapterAudience(chapter, audience, requested.visibility),
      ...publicationSnapshot(draft, draft.revision === chapter.revision ? chapter.revision + 1 : draft.revision),
      revision: { increment: 1 }, publishedAt: chapter.publishedAt ?? now,
    })
  }
  await recalculateNovelStats(tx, novelId)
  return tx.novel.update({ where: { id: novelId }, data: { status: book.status === 'completed' ? 'completed' : 'published',
    visibility: audience, publishedAt: book.publishedAt ?? now }, include: novelInclude })
}

export function readerScope(book: { visibility: Visibility; status: string }, follower: boolean, now = new Date()): Prisma.ChapterWhereInput | null {
  if (book.visibility === 'private' || !['published','completed'].includes(book.status)) return null
  // Previously inaccessible NULL-scope follower releases remain closed until
  // the author sets an audience or republishes them explicitly.
  const scope: Prisma.ChapterWhereInput = follower ? { visibility: { in: ['public','followers'] },
    ...(book.visibility === 'followers' ? { publicationScope: { not: null } }
      : { AND: [{ OR: [{ visibility: 'public' }, { publicationScope: { not: null } }] }] }) }
    : { visibility: 'public', ...(book.visibility === 'followers' && { publicationScope: 'public' }) }
  return { status: 'published', ...scope, OR: [{ publishedAt: null }, { publishedAt: { lte: now } }] }
}

export async function viewerPublication(tx: Db, novel: { visibility: Visibility; status: string; authorId: string }, viewer?: string | null) {
  const follower = !!viewer && viewer !== novel.authorId && !!await tx.userFollow.findUnique({
    where: { followerId_followingId: { followerId: viewer, followingId: novel.authorId } }, select: { id: true },
  })
  return { follower, scope: readerScope(novel, follower) }
}
