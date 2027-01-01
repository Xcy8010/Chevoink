import type { Prisma } from '@prisma/client'
import { novelKeywordOr, publicChapterWhere, searchableNovelWhere } from '../data-access.js'

// Do not merge the owner's unpublished works into public references. As on
// the reader surface, only release snapshots can supply text or titles.
function published(now: Date) {
  const chapter = { ...publicChapterWhere, publishedTitle: { not: null }, publishedContent: { not: null },
    OR: [{ publishedAt: null }, { publishedAt: { lte: now } }] } satisfies Prisma.ChapterWhereInput
  const book = { ...searchableNovelWhere, status: { in: ['published', 'completed'] },
    chapters: { some: chapter } } satisfies Prisma.NovelWhereInput
  return { chapter, book }
}
const metadata = { id: true, displayTitle: true, title: true, tagNames: true, categoryName: true,
  author: { select: { nickname: true } } } as const
function describe(book: Prisma.NovelGetPayload<{ select: typeof metadata }>) {
  return { novelId: book.id, title: book.displayTitle || book.title, author: book.author.nickname,
    category: book.categoryName, tags: book.tagNames.slice(0, 10) }
}

export async function searchReleased(db: Prisma.TransactionClient, query: string) {
  const rows = await db.novel.findMany({ where: { ...published(new Date()).book, OR: novelKeywordOr(query) },
    select: metadata, orderBy: [{ viewCount: 'desc' }, { favoriteCount: 'desc' }, { lastPublishedAt: 'desc' }, { id: 'asc' }], take: 8 })
  return rows.map(describe)
}

export type ReleasedPage = { novelId: string; chapterId?: string; offset?: number; page?: number }
export async function readReleased(db: Prisma.TransactionClient, { novelId, chapterId, offset = 0, page = 1 }: ReleasedPage) {
  const { chapter, book } = published(new Date())
  if (!chapterId) {
    const row = await db.novel.findFirst({ where: { ...book, id: novelId },
      select: { ...metadata, summary: true, chapters: { where: chapter,
        select: { id: true, publishedTitle: true }, orderBy: [{ orderIndex: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * 12, take: 13 } } })
    if (!row) return
    return { ...describe(row), summary: row.summary.slice(0, 500),
      chapters: row.chapters.slice(0, 12).map(c => ({ chapterId: c.id, title: c.publishedTitle })),
      ...(row.chapters.length > 12 && { nextPage: page + 1 }) }
  }
  const row = await db.chapter.findFirst({ where: { ...chapter, id: chapterId, novelId, novel: book },
    select: { publishedContent: true, publishedTitle: true, publishedRevision: true } })
  if (!row?.publishedContent || offset >= row.publishedContent.length) return
  let content = row.publishedContent.slice(offset, offset + 2400)
  while (Buffer.byteLength(JSON.stringify(content)) > 8600) content = content.slice(0, Math.floor(content.length * 0.85))
  content = content.replace(/[\uD800-\uDBFF]$/u, '')
  if (!content) return
  const next = offset + content.length
  return { novelId, chapterId, title: row.publishedTitle, revision: row.publishedRevision, content,
    ...(next < row.publishedContent.length && { nextOffset: next }) }
}
