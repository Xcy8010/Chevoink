import type { PrismaClient } from '@prisma/client'

type Signal = {
  owner: string; novelId: string; chapterId: string; revision: number; epoch: number
  savedAt: Date; ticket: bigint
}

// Never hold a chapter lock while reading an account or invoking application
// code. A crash before acknowledgement makes the signal visible again.
export async function consumeChapterSaves(db: PrismaClient, stopped: () => boolean,
  consume: (signal: Signal) => Promise<void>) {
  const rows = await db.$queryRaw<Signal[]>`
    WITH ready AS (
      SELECT chapter_id FROM ink_chapter_saves WHERE due_at <= statement_timestamp()
      ORDER BY due_at DESC, ticket DESC LIMIT 32 FOR UPDATE SKIP LOCKED
    )
    UPDATE ink_chapter_saves AS s SET due_at = statement_timestamp() + interval '1 minute'
      FROM ready WHERE s.chapter_id = ready.chapter_id
      RETURNING s.owner, s.novel_id AS "novelId", s.chapter_id AS "chapterId",
        s.revision, s.epoch, s.saved_at AS "savedAt", s.ticket
  `
  // Imported chapters commonly share their savedAt. Offer the last revision
  // first, consistent with the account's single most recent observation.
  rows.sort((a, b) => b.savedAt.getTime() - a.savedAt.getTime() || Number(b.ticket - a.ticket))
  for (const row of rows) {
    if (stopped()) return
    try {
      await consume(row)
      if (stopped()) return
      // Editing while a worker is busy replaces the ticket. Never acknowledge
      // a later save on its behalf.
      await db.$executeRaw`DELETE FROM ink_chapter_saves
        WHERE chapter_id = ${row.chapterId} AND ticket = ${row.ticket}`
    } catch {
      // A finite lease covers a transient failure. The next pass still
      // rechecks the original timestamp, epoch and chapter revision.
    }
  }
}
