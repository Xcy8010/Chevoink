import type { Prisma } from '@prisma/client'
import type { LibraryQuery } from './catalog-query.js'
import type { LibraryPage } from './library.js'

type Match = {
  id: string; book: string; work: string; volume: number; chapter: number
  heading: string; saved: Date; sample: string | null
}

// Reading an index never selects a manuscript. For a text lookup return
// only the window around the literal match, not the complete stored chapter.
// Keep the relationship to the volume in the query, including archived data.
export async function chapterSearch(db: Prisma.TransactionClient, owner: string, query: LibraryQuery, page: LibraryPage) {
  const index = query.chapters?.index ?? null
  const volume = query.chapters?.volume ?? null
  const word = query.keyword?.trim() ?? ''
  const browse = query.titleOnly || (!index && !word)
  const address = page.novelId ?? query.novelId ?? null
  if (!address && (!word || word.length < 2 || index || volume)) {
    page.facts.章节查询 = '想查哪部作品？也可以用具体的词在作品中找。'
    return
  }
  const take = browse ? 24 : index ? 1 : 4
  const rows = await db.$queryRaw<Match[]>`
    SELECT c.id, n.id AS book, n.title AS work, v.order_index AS volume, c.order_in_volume AS chapter,
           c.title AS heading, c.updated_at AS saved,
           CASE WHEN ${!!browse} THEN NULL
                WHEN ${word} = '' THEN left(c.content, 1650)
                ELSE substring(c.content FROM greatest(1, strpos(lower(c.content), lower(${word})) - 90) FOR 240)
           END AS sample
    FROM chapters c JOIN volumes v ON v.id = c.volume_id AND v.novel_id = c.novel_id
      JOIN novels n ON n.id = c.novel_id AND n.author_id = c.author_id
    WHERE c.author_id = ${owner} AND c.archived_at IS NULL AND v.archived_at IS NULL AND n.status <> 'archived'
      AND (${address}::text IS NULL OR n.id = ${address})
      AND (${volume}::int IS NULL OR v.order_index = ${volume})
      AND (${index}::int IS NULL OR c.order_in_volume = ${index})
      AND (${word} = '' OR strpos(lower(c.title), lower(${word})) > 0
           OR (NOT ${!!query.titleOnly} AND strpos(lower(c.content), lower(${word})) > 0))
    ORDER BY n.id, v.order_index, c.order_in_volume, c.id
    LIMIT ${take + 1} OFFSET ${index ? 0 : (query.page - 1) * take}
  `
  if (index && rows.length > 1) {
    page.facts.章节查询 = '多卷有同一章号，需要先确认卷号。'
    return
  }
  const visible = rows.slice(0, take)
  const items = visible.map(row => {
    page.dependencies.push({ novelId: row.book, chapterId: row.id, savedAt: row.saved.getTime() })
    return { 作品: row.work, 卷号: row.volume, 章号: row.chapter, 章节: row.heading,
      ...(row.sample != null && { 原文片段: row.sample }) }
  })
  if (!browse && visible.length === 1 && query.page === 1) {
    const [row] = visible
    page.novelId = row.book
    page.passage = { novelId: row.book, title: row.work, chapterTitle: row.heading, chapterId: row.id, savedAt: row.saved.getTime() }
  }
  page.facts.章节查询 = { 页码: query.page, 还有下页: rows.length > take, 条目: items }
}
