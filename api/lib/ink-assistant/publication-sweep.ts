import type { Prisma, PrismaClient, PublicationJob } from '@prisma/client'
import { edition, publishInTransaction } from '../data/publication.js'
import { activeChapterScope, ensureNovelOwner } from '../data/internal.js'
import { assertGovernanceAllowed } from '../governance-access.js'
import { requireNovelPublishMetadata } from '../novel-publish.js'
import { DataAccessError } from '../prisma.js'
import { contentAccess } from './content-access.js'
import { digest } from './catalog-access.js'
import { scheduleDetails } from './publication-plan.js'
import type { PublicationInput } from './publication-model.js'
import { conflict } from './workbench-input.js'

type Review = (input: PublicationInput) => Promise<{ready: boolean; question?: string}>
const claim = ({ id, generation }: PublicationJob) => ({ id, generation, state: 'reviewing' })

async function load(tx: Prisma.TransactionClient, job: PublicationJob, now: number) {
  const { owner, novelId, chapterId } = job
  const d = scheduleDetails.parse(job.details)
  if (d.expiresAt && Date.parse(d.expiresAt) <= now) conflict()
  await contentAccess(tx, owner, novelId, d.sessionId, { mode: 'build', tools: ['novel_publish', 'chapter_read', 'novel_get_context',
    'chapter_list_summaries'], review: 'novel_publish', draft: { expectedBookTitle: d.book } })
  await assertGovernanceAllowed(owner, 'novel_publish', tx)
  const book = await ensureNovelOwner(owner, novelId, tx)
  if (book.status === 'archived' || (book.visibility !== d.previousAudience && book.visibility !== d.bookVisibility)) conflict()
  requireNovelPublishMetadata(book)
  if (!await tx.publicationJob.findFirst({ where: claim(job) })) conflict()
  const chapter = await tx.chapter.findFirst({ where: { ...activeChapterScope(novelId), id: chapterId, authorId: owner, orderIndex: d.order } })
  if (!chapter || (chapter.visibility !== d.chapterVisibility && chapter.visibility !== d.bookVisibility)) conflict()
  const draft = await edition(tx, owner, novelId, chapter, d.revision)
  return { draft, d, stamp: digest([draft, chapter.visibility, book.visibility, book.summary, book.tagNames, book.coverAssetId]) }
}

async function processJob(db: PrismaClient, job: PublicationJob, review: Review) {
  const { owner, novelId, chapterId } = job
  const where = claim(job)
  const executionId = job.id + ':' + job.generation
  let reviewed = false
  const isCurrent = async () => {
    const { expiresAt } = scheduleDetails.parse(job.details)
    return (!expiresAt || Date.parse(expiresAt) > Date.now()) && !!await db.publicationJob.findFirst({ where, select: { id: true } })
  }
  const pause = (reason: string) => db.publicationJob.updateMany({ where, data: { state: 'paused', receipt: { reason } } })
  try {
    const { draft, stamp } = await db.$transaction(tx => load(tx, job, Date.now()))
    const result = await review({ owner, novelId, chapterId, title: draft.title, content: draft.content,
      executionId, isCurrent, ...(!draft.content.trim() && { reason: '该章缺少正文' }) })
    reviewed = true
    if (!result.ready || !draft.content.trim()) return await pause('review')
    await db.$transaction(async tx => {
      const fresh = await load(tx, job, Date.now())
      if (fresh.stamp !== stamp) conflict()
      const { d } = fresh
      await publishInTransaction(tx, owner, novelId, [{ id: chapterId, revision: d.revision, visibility: d.visibility }],
        d.bookVisibility, job.planId)
      const receipt = await tx.publicationJob.updateMany({ where,
        data: { state: 'published', receipt: { revision: draft.revision, stamp, at: Date.now() } } })
      if (!receipt.count || (d.expiresAt && Date.parse(d.expiresAt) <= Date.now())) conflict()
    })
  } catch (error) {
    if (error instanceof DataAccessError && ['CHAPTER_REVISION_CONFLICT', 'CONTENT_REVISION_CONFLICT',
      'NOVEL_PUBLISH_METADATA_REQUIRED'].includes(error.code) && await isCurrent()) {
      const d = scheduleDetails.parse(job.details)
      await review({ owner, novelId, chapterId, content: '', title: '《' + d.book + '》第' + d.order + '章',
        executionId: reviewed ? executionId + ':changed' : executionId, isCurrent,
        reason: reviewed ? '复核期间版本或范围发生变化，未发布' : error.message }).catch(() => undefined)
    }
    // A failed acknowledgement cannot replace a receipt already committed with the release.
    await pause('recheck')
  }
}

export async function sweepPublications(db: PrismaClient, review: Review, now = new Date(), owner?: string) {
  // Never submit another paid review for an ambiguous, interrupted request.
  await db.publicationJob.updateMany({ where: { owner, state: 'reviewing', updatedAt: { lt: new Date(+now - 15*60000) } },
    data: { state: 'paused', generation: { increment: 1 }, receipt: { reason: 'unknown' } } })
  const due = await db.publicationJob.findMany({ where: { owner, state: 'queued', dueAt: { lte: now } },
    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], take: 16 })
  for (const job of due) {
    const result = await db.publicationJob.updateMany({ where: { id: job.id, generation: job.generation, state: 'queued' },
      data: { state: 'reviewing' } })
    if (result.count === 1) await processJob(db, job, review)
  }
}
