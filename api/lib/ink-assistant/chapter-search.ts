import type { Prisma } from '@prisma/client'
import type { LibraryQuery } from './catalog-query.js'
import type { LibraryPage } from './library.js'

type Match = {
  id: string; book: string; work: string; volume: number; chapter: number
  heading: string; saved: Date; sample: string | null
}

// The catalog and its last chapter share one owner-filtered snapshot.
// The final chapter in volume order can be outside this page and need
// not be the most recently edited one. Neither query selects content.
async function directory(db: Prisma.TransactionClient, owner: string, book: string, volume: number | null,
  page: LibraryPage, number: number) {
  const size = 24
  type Row = Omit<Match, 'sample' | 'book'> & { words: number; revision: number; terminal: boolean }
  const rows = await db.$queryRaw<Row[]>`
    WITH listed AS (
      SELECT c.id, n.title AS work, v.order_index AS volume, c.order_in_volume AS chapter,
             c.title AS heading, c.word_count AS words, c.revision, c.updated_at AS saved
      FROM chapters c JOIN volumes v ON v.id = c.volume_id AND v.novel_id = c.novel_id
        JOIN novels n ON n.id = c.novel_id AND n.author_id = c.author_id
      WHERE c.author_id = ${owner} AND n.id = ${book} AND n.status <> 'archived'
        AND v.archived_at IS NULL AND c.archived_at IS NULL
        AND (${volume}::int IS NULL OR v.order_index = ${volume})
    )
    (SELECT *, false AS terminal FROM listed ORDER BY volume, chapter, id LIMIT ${size + 1} OFFSET ${(number - 1) * size})
    UNION ALL
    (SELECT *, true AS terminal FROM listed ORDER BY volume DESC, chapter DESC, id DESC LIMIT 1)
    ORDER BY terminal, volume, chapter, id
  `
  const items = rows.filter(row => !row.terminal)
  const last = rows.find(row => row.terminal)
  const visible = items.slice(0, size)
  for (const row of visible) page.dependencies.push({ novelId: book, chapterId: row.id, savedAt: row.saved.getTime() })
  if (last) {
    if (!visible.some(row => row.id === last.id)) {
      page.dependencies.push({ novelId: book, chapterId: last.id, savedAt: last.saved.getTime() })
    }
    Object.assign(page.facts, { title: last.heading, lastVolume: last.volume, lastChapter: last.chapter,
      words: last.words, revision: last.revision, updatedAt: last.saved.toISOString() })
  }
  page.facts.章节查询 = { 页码: number, 还有下页: items.length > size, 条目: visible.map(row => ({
    作品: row.work, 卷号: row.volume, 章号: row.chapter, 章节: row.heading,
    字数: row.words, 版本: row.revision, 保存时间: row.saved.toISOString(),
  })) }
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
  if (address && !query.titleOnly && !index && !word) return directory(db, owner, address, volume, page, query.page)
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
      ...(!browse && row.sample != null && { 原文片段: row.sample }) }
  })
  if (!browse && visible.length === 1 && query.page === 1) {
    const [row] = visible
    page.novelId = row.book
    page.passage = { novelId: row.book, title: row.work, chapterTitle: row.heading, chapterId: row.id, savedAt: row.saved.getTime() }
  }
  page.facts.章节查询 = { 页码: query.page, 还有下页: rows.length > take, 条目: items }
}
