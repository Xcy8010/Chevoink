import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { getReaderPayloadData } from '../../api/lib/data/chapter.js'
import { getNovelDetailData, updateNovelData } from '../../api/lib/data/novel.js'
import { publishInTransaction } from '../../api/lib/data/publication.js'
import { preparePublication } from '../../api/lib/ink-assistant/publication-plan.js'
import { sweepPublications } from '../../api/lib/ink-assistant/publication-sweep.js'
import { prisma } from '../../api/lib/prisma.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'

async function fixture(owner: string, test: (book: Awaited<ReturnType<typeof manuscript>>) => Promise<void>) {
  const data = await manuscript(owner)
  const { novelId } = data
  const cover = await prisma.coverAsset.create({ data: { novelId, ownerUserId: owner, sourceType: 'upload', imageUrl: '/fixture.png' } })
  try {
    await prisma.novel.update({ where: { id: novelId }, data: { coverAssetId: cover.id, tagNames: ['科幻'] } })
    await test(data)
  } finally {
    await prisma.publicationJob.deleteMany({ where: { owner, novelId } })
    await prisma.novel.update({ where: { id: novelId }, data: { coverAssetId: null } })
    await prisma.coverAsset.delete({ where: { id: cover.id } })
  }
}

describe.runIf(available)('小墨发布和阅读权限', () => {
  it('filters the directory, reader, follower changes and private switch without leaking a later draft', () =>
    withWriter(owner => fixture(owner, async ({ novelId, first, second }) => {
      const viewer = await prisma.user.create({ data: { nickname: '合成读者', id: randomUUID(), passwordHash: 'synthetic' } })
      const link = { followerId: viewer.id, followingId: owner }
      try {
        await prisma.$transaction(tx => publishInTransaction(tx, owner, novelId, [{ id: first.id, visibility: 'public' },
          { id: second.id }], 'followers'))
        await prisma.chapter.update({ where: { id: first.id }, data: { content: '创作区新版本', revision: { increment: 1 } } })
        const guest = await getNovelDetailData(novelId, null)
        expect(guest?.chapters.map(c => c.id)).toEqual([first.id])
        expect(guest?.novel.wordCount).toBe(first.wordCount)
        expect(await getReaderPayloadData(novelId, first.id, null)).toMatchObject({
          currentChapter: { content: first.content }, nextChapterId: null })
        expect(await getReaderPayloadData(novelId, second.id, viewer.id)).toBeNull()
        await prisma.userFollow.create({ data: link })
        expect((await getNovelDetailData(novelId, viewer.id))?.chapters).toHaveLength(2)
        expect((await getReaderPayloadData(novelId, second.id, viewer.id))?.previousChapterId).toBe(first.id)
        await prisma.userFollow.deleteMany({ where: link })
        expect(await getReaderPayloadData(novelId, second.id, viewer.id)).toBeNull()
        await updateNovelData(owner, novelId, { visibility: 'private' })
        expect(await getNovelDetailData(novelId, viewer.id)).toBeNull()
        await updateNovelData(owner, novelId, { visibility: 'followers' })
        expect(await getReaderPayloadData(novelId, first.id, null)).toBeNull()
      } finally {
        await prisma.novelRead.deleteMany({ where: { userId: viewer.id } })
        await prisma.userFollow.deleteMany({ where: link })
        await prisma.user.delete({ where: { id: viewer.id } })
      }
    })), 30000)

  it('does not substitute the latest draft for a missing pinned revision, and leaves the next release independent', () =>
    withWriter(owner => fixture(owner, async ({ novelId, first, second }) => {
      const target = { novelId, book: '雾港来信', stamp: '', query: { book: '雾港来信', view: 'publication', intent: 'edit' } } as const
      const start = new Date(Date.now() + 60000)
      await prisma.$transaction(async tx => {
        const proposal = await preparePublication(tx, owner, target, { action: 'publication', startsAt: start.toISOString(),
          chapters: [{ order: 1, revision: first.revision }, { order: 2, visibility: 'private' }] })
        await proposal.save()
      })
      await prisma.chapter.update({ where: { id: first.id }, data: { content: '新内容', revision: { increment: 1 } } })
      const reasons: string[] = []
      await sweepPublications(prisma, async input => {
        if (input.reason) reasons.push(input.reason)
        return { ready: true }
      }, start, owner)
      expect(reasons).toHaveLength(1)
      expect(await prisma.chapter.findUnique({ where: { id: first.id } })).toMatchObject({ publishedContent: null })
      expect(await prisma.chapter.findUnique({ where: { id: second.id } })).toMatchObject({
        visibility: 'private', publishedContent: second.content })
      expect(await getReaderPayloadData(novelId, second.id, null)).toBeNull()
      const retry = vi.fn(async () => ({ ready: true }))
      await sweepPublications(prisma, retry, start, owner)
      expect(retry).not.toHaveBeenCalled()
    })), 30000)

  it('does not republish drafts on a visibility change, and revokes pending work on private switch', () =>
    withWriter(owner => fixture(owner, async ({ novelId, first, second }) => {
      const target = { novelId, book: '雾港来信', stamp: '', query: { book: '雾港来信', view: 'publication', intent: 'edit' } } as const
      await prisma.$transaction(tx => publishInTransaction(tx, owner, novelId, [{ id: first.id }], 'public'))
      await prisma.chapter.update({ where: { id: first.id }, data: { content: '尚未发布的修改', revision: { increment: 1 } } })
      const start = new Date(Date.now() + 60000)
      await prisma.$transaction(async tx => {
        const proposal = await preparePublication(tx, owner, target, { action: 'publication', startsAt: start.toISOString(),
          chapters: [{ order: 2, visibility: 'public' }] })
        await proposal.save()
        const visibility = await preparePublication(tx, owner, target, { action: 'publication', visibilityOnly: true,
          bookVisibility: 'private', chapters: [] })
        await visibility.save()
      })
      expect(await getNovelDetailData(novelId, null)).toBeNull()
      expect(await prisma.chapter.findUnique({ where: { id: first.id } })).toMatchObject({
        visibility: 'private', publishedContent: first.content })
      const review = vi.fn(async () => ({ ready: true }))
      await sweepPublications(prisma, review, start, owner)
      expect(review).not.toHaveBeenCalled()
      expect(await prisma.publicationJob.findFirst({ where: { novelId, owner, chapterId: second.id } }))
        .toMatchObject({ state: 'cancelled', generation: 2 })
    })), 30000)

  it('claims each due release once, reads latest at dispatch and fences cancellation during model review', () =>
    withWriter(owner => fixture(owner, async ({ novelId, first, second }) => {
      const target = { novelId, book: '雾港来信', stamp: '', query: { book: '雾港来信', view: 'publication', intent: 'edit' } } as const
      const start = new Date(Date.now() + 60000)
      await prisma.$transaction(async tx => {
        const proposal = await preparePublication(tx, owner, target, { action: 'publication', bookVisibility: 'followers',
          startsAt: start.toISOString(), intervalMinutes: 10, chapters: [{ order: 1 }, { order: 2 }] })
        await proposal.save()
      })
      await prisma.chapter.update({ where: { id: first.id }, data: { content: '定稿', wordCount: 2, revision: { increment: 1 } } })
      const review = vi.fn(async () => ({ ready: true }))
      await Promise.all([sweepPublications(prisma, review, start, owner), sweepPublications(prisma, review, start, owner)])
      expect(review).toHaveBeenCalledOnce()
      expect(await prisma.chapter.findUnique({ where: { id: first.id } })).toMatchObject({ publishedContent: '定稿', visibility: 'followers' })
      const next = await prisma.publicationJob.findFirstOrThrow({ where: { owner, novelId, chapterId: second.id } })
      await sweepPublications(prisma, async input => {
        await prisma.$transaction(async tx => {
          const cancel = await preparePublication(tx, owner, target, { action: 'publication_cancel', planId: next.planId })
          await cancel.save()
        })
        expect(await input.isCurrent()).toBe(false)
        return { ready: true }
      }, next.dueAt, owner)
      expect(await prisma.chapter.findUnique({ where: { id: second.id } })).toMatchObject({ publishedContent: null })
      expect((await prisma.publicationJob.findMany({ where: { owner, novelId }, orderBy: { dueAt: 'asc' } })).map(j => j.state))
        .toEqual(['published', 'cancelled'])
      expect(await prisma.agentRun.count({ where: { novelId } })).toBe(0)
    })), 30000)
})
