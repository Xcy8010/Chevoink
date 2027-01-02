import { assertGovernanceAllowed } from '../governance-access.js'
/**
 * 章节与创作/阅读视图域数据访问
 * 由 data-access.ts 按域拆分而来（声明顺序与原文件一致）；
 * 本文件为 api/lib/data-access.ts 桶文件的重导出源，禁止绕过桶文件新增消费者。
 */
import type { Prisma } from '@prisma/client'
import { plainChapterTitle } from '../../../shared/structure/chapter-title.js'
import type { Chapter, CreateChapterRequest, ReaderPayload, StudioPayload, UpdateChapterRequest, Visibility } from '../../../shared/contracts/index.js'
import { DataAccessError, prisma } from '../prisma.js'
import { CHAPTER_REVISION_CONFLICT_CODE, CHAPTER_REVISION_CONFLICT_MESSAGE, isChapterRevisionCurrent } from './chapter-revision.js'
import { PLACEHOLDER_NOVEL_TITLES, chapterListItemSelect, ensureNonEmptyText, ensureNovelOwner, recalculateNovelStats, resolveEffectiveNovelTitle, toChapter, toChapterListItem, toCoverAsset, toNovel, toPublishedChapter, toPublishedChapterListItem, toPublishedVolumeListItem, toVolumeListItem, volumeListItemInclude } from './internal.js'
import { normalizeCoverImageUrl } from './novel.js'
import { normalizeNovelStructure, placeCreatedChapter, resolveChapterPlacement } from './volume.js'
import { resolveAgent2FeatureFlags } from '../agent2-feature-flags.js'
import { activeChapterScope, activeVolumeWhere, assertActiveWriteCount, updateActiveChapter } from './internal.js'
import { chapterAudience, invalidatePublication, publicationSnapshot, viewerPublication } from './publication.js'
import { lockNovelActiveScope } from './novel-write-lock.js'



export async function getStudioPayloadData(userId: string, novelId: string): Promise<StudioPayload | null> {
  const novel = await ensureNovelOwner(userId, novelId)

  // 历史脏数据自愈：title 被回滚成占位默认值而 displayTitle 保留真实书名时，把真实书名写回 title
  const trimmedDisplayTitle = novel.displayTitle?.trim()
  if (trimmedDisplayTitle && PLACEHOLDER_NOVEL_TITLES.has(novel.title.trim())) {
    await prisma.novel.update({ where: { id: novelId }, data: { title: trimmedDisplayTitle } })
    novel.title = trimmedDisplayTitle
  }

  const [chapters, volumes, coverAssetRecords] = await prisma.$transaction([
    prisma.chapter.findMany({
      where: activeChapterScope(novelId),
      select: chapterListItemSelect,
      orderBy: { orderIndex: 'asc' },
    }),
    prisma.volume.findMany({
      where: { novelId, ...activeVolumeWhere },
      include: volumeListItemInclude,
      orderBy: { orderIndex: 'asc' },
    }),
    prisma.coverAsset.findMany({
      where: { novelId },
      orderBy: { createdAt: 'desc' },
      take: 24,
    }),
  ])

  // 存量 base64 封面懒迁移：读到即落盘转静态文件路径，避免巨型 data URL 拖垮 studio 首屏 payload
  const coverAssets = await Promise.all(
    coverAssetRecords.map(async (asset) => {
      if (!asset.imageUrl.startsWith('data:image/')) {
        return asset
      }
      const nextUrl = await normalizeCoverImageUrl(asset.imageUrl)
      if (nextUrl === asset.imageUrl) {
        return asset
      }
      await prisma.coverAsset.update({ where: { id: asset.id }, data: { imageUrl: nextUrl } })
      return { ...asset, imageUrl: nextUrl }
    }),
  )

  // 草稿章需要完整正文，单独按 id 补查一次，避免列表查询携带全部章节正文
  const draftChapterMeta = chapters.find((chapter) => chapter.status === 'draft') ?? null
  const draftChapter = draftChapterMeta
    ? await prisma.chapter.findFirst({ where: { id: draftChapterMeta.id, ...activeChapterScope(novelId) } })
    : null

  return {
    novel: toNovel(novel, userId),
    volumes: volumes.map(toVolumeListItem),
    chapters: chapters.map(toChapterListItem),
    draftChapter: draftChapter ? toChapter(draftChapter) : null,
    coverAssets: coverAssets.map(toCoverAsset),
    featureFlags: resolveAgent2FeatureFlags(userId),
  }
}



export async function getReaderPayloadData(
  novelId: string,
  chapterId: string,
  userId: string | null,
  allowOwnerAccess = true,
): Promise<ReaderPayload | null> {
  const [novel, currentChapter] = await prisma.$transaction([
    prisma.novel.findUnique({
      where: { id: novelId },
      include: { coverAsset: true },
    }),
    prisma.chapter.findUnique({
      where: { id: chapterId },
    }),
  ])

  if (!novel || !currentChapter || currentChapter.novelId !== novelId) return null
  const isOwner = allowOwnerAccess && userId !== null && novel.authorId === userId
  const access = isOwner ? null : await viewerPublication(prisma, novel, userId)
  if (!isOwner && (!access?.scope || currentChapter.status !== 'published' || currentChapter.visibility === 'private'
    || (currentChapter.publishedAt && currentChapter.publishedAt > new Date())
    || (!access.follower && (currentChapter.visibility !== 'public' ||
      (novel.visibility === 'followers' && currentChapter.publicationScope !== 'public'))))) return null
  const chapterWhere: Prisma.ChapterWhereInput = isOwner
    ? { novelId, status: { not: 'draft' } }
    : { novelId, ...access?.scope }
  const [chapterRecords, volumeRecords] = await prisma.$transaction([
    prisma.chapter.findMany({
      where: chapterWhere,
      select: chapterListItemSelect,
      // Retained editions may share display positions; make navigation stable.
      orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.volume.findMany({
      where: { novelId },
      include: {
        chapters: {
          where: chapterWhere,
          select: { wordCount: true, publishedWordCount: true, publishedRevision: true },
        },
      },
      orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),
  ])

  if (!isOwner && !chapterRecords.some(c => c.id === currentChapter.id && c.revision === currentChapter.revision)) return null

  // 阅读数 UV 口径：登录用户首次阅读该作品写入 novel_reads 去重表并 +1，重读不累加；
  // 匿名阅读不计入读者数（与微信读书登录态口径一致），草稿章不计。
  if (currentChapter.status !== 'draft' && userId) {
    await prisma.$transaction(async (tx) => {
      const created = await tx.novelRead.createMany({
        data: [{ userId, novelId }],
        skipDuplicates: true,
      })
      if (created.count > 0) {
        await tx.novel.update({
          where: { id: novelId },
          data: { viewCount: { increment: 1 } },
        })
      }
    })
  }

  const visibleChapters = chapterRecords.filter((chapter) => chapter.status !== 'draft')
  const currentIndex = visibleChapters.findIndex((chapter) => chapter.id === currentChapter.id)

  return {
    novel: {
      id: novel.id,
      title: resolveEffectiveNovelTitle(novel.title, novel.displayTitle),
      displayTitle: novel.displayTitle ?? null,
      slug: novel.slug,
      coverUrl: novel.coverAsset?.imageUrl ?? null,
    },
    currentChapter: toPublishedChapter(currentChapter),
    volumes: volumeRecords.filter(volume => isOwner || volume.chapters.length > 0).map(toPublishedVolumeListItem),
    chapterList: visibleChapters.map(toPublishedChapterListItem),
    previousChapterId: currentIndex > 0 ? visibleChapters[currentIndex - 1].id : null,
    nextChapterId:
      currentIndex >= 0 && currentIndex < visibleChapters.length - 1
        ? visibleChapters[currentIndex + 1].id
        : null,
  }
}



export async function createChapterData(
  userId: string,
  novelId: string,
  input: CreateChapterRequest,
  defaultVisibility: Visibility,
): Promise<Chapter | null> {
  if (input.status === 'published' && (input.visibility ?? defaultVisibility) !== 'private') await assertGovernanceAllowed(userId, 'novel_publish')
  await ensureNovelOwner(userId, novelId)

  const chapter = await prisma.$transaction(async (tx) => {
    await lockNovelActiveScope(tx, novelId)
    const initialScope = input.status === 'published'
      ? chapterAudience({ status: 'draft', visibility: defaultVisibility, publicationScope: null },
        (await ensureNovelOwner(userId, novelId, tx)).visibility, input.visibility)
      : { visibility: input.visibility ?? defaultVisibility }
    const placement = await resolveChapterPlacement(tx, novelId, input.volumeId, input.orderInVolume)
    const chapterCount = await tx.chapter.count({ where: activeChapterScope(novelId) })
    const created = await tx.chapter.create({
      data: {
        novelId,
        authorId: userId,
        title: ensureNonEmptyText(plainChapterTitle(input.title), 'title'),
        summary: input.summary?.trim() || null,
        content: input.content,
        volumeId: placement.volume.id,
        orderInVolume: -(placement.count + 1),
        orderIndex: -(chapterCount + 1),
        wordCount: input.content.length,
        status: input.status,
        ...initialScope,
        ...(input.status === 'published' && publicationSnapshot({ title: ensureNonEmptyText(plainChapterTitle(input.title), 'title'),
          summary: input.summary?.trim() || null, content: input.content, wordCount: input.content.length, revision: 1 }, 1)),
        publishedAt: input.status === 'published' ? new Date() : null,
      },
    })

    await placeCreatedChapter(tx, novelId, created, placement.volume.id, placement.position)
    await recalculateNovelStats(tx, novelId)
    return tx.chapter.findFirstOrThrow({ where: { id: created.id, ...activeChapterScope(novelId) } })
  })

  return toChapter(chapter)
}



export function listActiveChapterRevisions(ids: string[]) {
  return prisma.chapter.findMany({ where: { id: { in: ids }, ...activeChapterScope() },
    select: { id: true, novelId: true, revision: true, novel: { select: { authorId: true } } } })
}

export async function getChapterData(userId: string, novelId: string, chapterId: string): Promise<Chapter | null> {
  await ensureNovelOwner(userId, novelId)

  const chapter = await prisma.chapter.findFirst({
    where: { id: chapterId, ...activeChapterScope(novelId) },
  })

  if (!chapter || chapter.novelId !== novelId) {
    return null
  }

  return toChapter(chapter)
}



export async function updateChapterData(
  userId: string,
  novelId: string,
  chapterId: string,
  input: UpdateChapterRequest,
  onCommitted?: (revision: number) => void,
): Promise<Chapter | null> {
  await ensureNovelOwner(userId, novelId)

  const existing = await prisma.chapter.findFirst({
    where: { id: chapterId, ...activeChapterScope(novelId) },
  })

  if (!existing || existing.novelId !== novelId) {
    return null
  }

  if (!isChapterRevisionCurrent(input.expectedRevision, existing.revision)) {
    throw new DataAccessError(409, CHAPTER_REVISION_CONFLICT_CODE, CHAPTER_REVISION_CONFLICT_MESSAGE)
  }

  // An undo may read the original text while the disconnected PATCH is still
  // queued. Advance just the exact owned revision under the same mutation lock.
  // Ordinary no-op PATCHes below still perform no writes.
  if (input.fenceUnconfirmed === true) {
    if (input.expectedRevision === undefined ||
      Object.keys(input).some(key => key !== 'expectedRevision' && key !== 'fenceUnconfirmed')) {
      throw new DataAccessError(400, 'CHAPTER_RECOVERY_INVALID', '核对未确认保存时仅允许指定章节版本。')
    }
    const fenced = await prisma.$transaction(async tx => {
      await lockNovelActiveScope(tx, novelId)
      await ensureNovelOwner(userId, novelId, tx)
      await updateActiveChapter(tx, { id: chapterId, authorId: userId, novelId, revision: existing.revision },
        { revision: { increment: 1 }, updatedAt: existing.updatedAt })
      const current = await tx.chapter.findFirst({
        where: { id: chapterId, authorId: userId, ...activeChapterScope(novelId), revision: existing.revision + 1 },
      })
      if (!current) throw new DataAccessError(409, CHAPTER_REVISION_CONFLICT_CODE, CHAPTER_REVISION_CONFLICT_MESSAGE)
      return current
    })
    // No manuscript edit: do not schedule assistant observations. Existing
    // revision-stream reconciliation still refreshes other connected editors.
    return toChapter(fenced)
  }

  const nextStatus = input.status ?? existing.status
  const publishingForFirstTime = nextStatus === 'published' && existing.status !== 'published'
  if (nextStatus === 'published' && (input.visibility ?? existing.visibility) !== 'private'
    && (publishingForFirstTime || input.visibility !== undefined && input.visibility !== existing.visibility)) await assertGovernanceAllowed(userId, 'novel_publish')
  const nextTitle = input.title === undefined ? existing.title : ensureNonEmptyText(plainChapterTitle(input.title), 'title')
  const nextSummary = input.summary === undefined || (input.summary === '' && existing.summary === null) ? existing.summary : input.summary
  const nextContent = input.content ?? existing.content
  const nextRevision = existing.revision + 1
  const changes: Prisma.ChapterUpdateManyMutationInput = {}
  if (nextTitle !== existing.title) changes.title = nextTitle
  if (nextSummary !== existing.summary) changes.summary = nextSummary
  if (nextContent !== existing.content) changes.content = nextContent
  if (input.content !== undefined && nextContent.length !== existing.wordCount) changes.wordCount = nextContent.length
  if (nextStatus !== existing.status) changes.status = nextStatus
  if (input.visibility !== undefined && input.visibility !== existing.visibility) {
    changes.visibility = input.visibility
    changes.publicationScope = input.visibility
  }
  if (input.status === 'published' && !existing.publishedAt) changes.publishedAt = new Date()
  if (input.status === 'draft' && existing.publishedAt) changes.publishedAt = null

  // A full-form PATCH from an older client can be identical. Keep the same
  // import/restore boundary and revision fence, without touching either row.
  if (!Object.keys(changes).length) {
    const current = await prisma.$transaction(async tx => {
      await lockNovelActiveScope(tx, novelId)
      return tx.chapter.findFirst({ where: { id: chapterId, ...activeChapterScope(novelId), revision: existing.revision } })
    })
    if (!current) throw new DataAccessError(409, CHAPTER_REVISION_CONFLICT_CODE, CHAPTER_REVISION_CONFLICT_MESSAGE)
    return toChapter(current)
  }

  const updated = await prisma.$transaction(async (tx) => {
    await lockNovelActiveScope(tx, novelId)
    if (changes.status || changes.visibility) await invalidatePublication(tx, novelId, chapterId)
    const data: Prisma.ChapterUpdateManyMutationInput = {
      ...changes,
      revision: { increment: 1 },
      // 已发布章节的普通保存只更新创作稿；只有首次进入 published 才建立读者快照。
      ...(publishingForFirstTime && chapterAudience(existing, (await ensureNovelOwner(userId, novelId, tx)).visibility, input.visibility)),
      ...(publishingForFirstTime && publicationSnapshot({ title: nextTitle, summary: nextSummary, content: nextContent,
        wordCount: nextContent.length, revision: nextRevision }, nextRevision)),
    }

    // Even a legacy request without expectedRevision must not commit a snapshot
    // calculated from a row that changed (or was archived) after the read.
    await updateActiveChapter(tx, { id: chapterId, novelId, revision: existing.revision }, data)

    const record = await tx.chapter.findFirst({ where: { id: chapterId, ...activeChapterScope(novelId) } })
    if (!record) {
      throw new DataAccessError(404, 'CHAPTER_NOT_FOUND', '章节不存在或已被删除。')
    }

    await recalculateNovelStats(tx, novelId)
    return record
  })

  onCommitted?.(updated.revision)
  return toChapter(updated)
}



/** 删除后同时压缩卷内序与全书序，兼容既有调用点。 */
async function compactChapterOrder(tx: Prisma.TransactionClient, novelId: string) {
  await normalizeNovelStructure(tx, novelId)
}



export async function deleteChapterData(
  userId: string,
  novelId: string,
  chapterId: string,
  expectedRevision?: number,
): Promise<boolean> {
  await ensureNovelOwner(userId, novelId)

  const existing = await prisma.chapter.findFirst({
    where: { id: chapterId, ...activeChapterScope(novelId) },
  })

  if (!existing || existing.novelId !== novelId) {
    return false
  }

  if (!isChapterRevisionCurrent(expectedRevision, existing.revision)) {
    throw new DataAccessError(409, CHAPTER_REVISION_CONFLICT_CODE, CHAPTER_REVISION_CONFLICT_MESSAGE)
  }

  await prisma.$transaction(async (tx) => {
    await lockNovelActiveScope(tx, novelId)
    await invalidatePublication(tx, novelId, chapterId)
    const deleted = await tx.chapter.deleteMany({
      where: { id: chapterId, revision: existing.revision, ...activeChapterScope(novelId) },
    })
    assertActiveWriteCount(deleted.count, 'chapter')
    await compactChapterOrder(tx, novelId)
    await recalculateNovelStats(tx, novelId)
  })

  return true
}



/** 对读者可见的公开章节条件：已发布且公开 */
export const publicChapterWhere = {
  status: 'published',
  visibility: 'public',
} satisfies Prisma.ChapterWhereInput



/** 后台删除单章：复用普通删除的排序压缩与统计回算 */
export async function adminDeleteChapterData(chapterId: string): Promise<{ title: string; novelId: string } | null> {
  const existing = await prisma.chapter.findUnique({
    where: { id: chapterId },
    select: { id: true, title: true, novelId: true },
  })
  if (!existing) {
    return null
  }

  await prisma.$transaction(async (tx) => {
    await lockNovelActiveScope(tx, existing.novelId)
    await tx.chapter.delete({ where: { id: chapterId } })
    await compactChapterOrder(tx, existing.novelId)
    await recalculateNovelStats(tx, existing.novelId)
  })
  return { title: existing.title, novelId: existing.novelId }
}
