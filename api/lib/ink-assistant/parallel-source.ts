import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'

const exact = z.string().trim().min(1).max(120)
const kinds = { character: 'characterCard', world: 'worldbuilding', location: 'locationCard', item: 'itemCard', event: 'timelineEvent' } as const
export const sourceSchema = z.strictObject({
  chapterOrder: z.int().positive().max(2147483647).optional(), planTitle: exact.optional(),
  character: exact.optional(), world: exact.optional(), location: exact.optional(), item: exact.optional(), event: exact.optional(),
  page: z.int().min(1).max(10000).optional().describe('长材料单独指定一项后分页，自1起'),
}).refine(value => {
  const n = Object.entries(value).filter(([k, v]) => k !== 'page' && v !== undefined).length
  return n >= 1 && n <= 4 && (n === 1 || (value.page ?? 1) === 1)
}, '指定一至四项精确目标，翻页时只选一项。')

export type ParallelSource = z.infer<typeof sourceSchema>
type Db = Prisma.TransactionClient
type Target = { novelId: string; sessionId?: string }
type Result = { data: string; version: string; readTools: string[] }

// The schema is loaded by the public tool catalog. Keep the writing runtime
// and database dependencies out of that path.
export async function readParallelSource(db: PrismaClient, owner: string, target: Target, source: ParallelSource): Promise<Result> {
  const { DataAccessError } = await import('../prisma.js')
  function unavailable(): never {
    throw new DataAccessError(409, 'PARALLEL_SOURCE_UNAVAILABLE', '无法完整核对指定资料、版本或读取范围。')
  }
  const parsed = sourceSchema.safeParse(source)
  const { novelId, sessionId } = target
  if (!parsed.success || !owner || !novelId || sessionId !== undefined && !sessionId) unavailable()
  const wanted = parsed.data
  const cards = (Object.keys(kinds) as (keyof typeof kinds)[]).filter(key => wanted[key] !== undefined)
  const tools = [...(wanted.chapterOrder ? ['chapter_read'] : []), ...(wanted.planTitle ? ['plan_read'] : []),
    ...(cards.length ? ['memory_search'] : [])]
  const readTools = ['account_novels', ...tools]
  const { contentAccess } = await import('./content-access.js')
  const { reader } = await import('./read-scope.js')
  const { accountToolsAllowed } = await import('./account-context.js')
  const { activeChapterScope } = await import('../data/internal.js')
  const { digest, materialScope, inkSettingScope, owned } = await import('./catalog-access.js')
  const { containsCredential } = await import('./disclosure.js')
  const page = wanted.page ?? 1
  const limit = Math.floor(4800 / (cards.length + Number(!!wanted.chapterOrder) + Number(!!wanted.planTitle)))

  async function read(tx: Db): Promise<Result> {
    if (!await accountToolsAllowed(tx, owner, readTools)) unavailable()
    const title = await contentAccess(tx, owner, novelId, sessionId, { mode: 'build', tools })
    const book = await tx.novel.findFirst({ where: { id: novelId, ...owned(owner) }, select: { manuscriptRevision: true, title: true } })
    if (!book || title !== book.title) unavailable()
    const parts: Record<string, unknown> = {}
    const versions: unknown[] = [owner, novelId, sessionId, book, wanted]
    function append(key: string, row: { id: string; title: string; content: string; updatedAt: Date },
      version: unknown, fields: Record<string, unknown> = {}) {
      if (!row.content.trim() || containsCredential(row.title) || containsCredential(row.content)) unavailable()
      const start = (page - 1) * limit
      if (start >= row.content.length) unavailable()
      // Align both boundaries so a non-BMP character belongs to one page.
      const boundary = (offset: number) => offset > 0 && /[\uDC00-\uDFFF]/u.test(row.content.charAt(offset)) ? offset - 1 : offset
      const end = boundary(start + limit)
      parts[key] = { title: row.title, ...fields, content: row.content.slice(boundary(start), end), page,
        ...(end < row.content.length && { nextPage: page + 1 }) }
      versions.push([key, row.id, row.title, row.updatedAt, version, digest(row.content)])
    }
    if (wanted.chapterOrder) {
      const rows = await tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner, orderIndex: wanted.chapterOrder },
        take: 2, select: { id: true, revision: true, updatedAt: true, title: true, content: true } })
      if (rows.length !== 1) unavailable()
      append('chapter', rows[0], rows[0].revision, { order: wanted.chapterOrder })
    }
    if (wanted.planTitle) {
      const rows = await tx.agentArtifact.findMany({
        where: { title: wanted.planTitle, AND: [materialScope(owner, novelId, 'plans'), { run: { session: { novelId } } }] },
        take: 2, select: { id: true, title: true, content: true, updatedAt: true } })
      if (rows.length !== 1 || rows[0].title !== wanted.planTitle) unavailable()
      append('plan', rows[0], rows[0].updatedAt)
    }
    if (cards.length) {
      const { projectStoryMemoryAt } = await import('../agent/story-profile.js')
      const rows = await tx.projectMemoryEntry.findMany({
        where: { ...await inkSettingScope(tx, owner, novelId), OR: cards.map(key => ({ memoryType: kinds[key], title: wanted[key] })) },
        select: { id: true, title: true, content: true, memoryType: true, sourceChapterId: true, profileTracked: true,
          updatedAt: true, status: true, version: true, reviewStatus: true,
          evidence: { where: { sourceType: 'chapter' }, select: { sourceId: true, revision: true }, orderBy: { id: 'asc' } },
          profileChanges: { where: { chapterId: { not: null } }, select: { chapterId: true }, distinct: ['chapterId'] } },
        take: cards.length + 1,
      })
      if (rows.length !== cards.length) unavailable()
      const visible = await projectStoryMemoryAt(tx, novelId, rows, { publicOnly: true, atChapterOrder: wanted.chapterOrder })
      const ids = [...new Set(visible.flatMap(r => [...r.profileChanges.flatMap(c => c.chapterId ? [c.chapterId] : []),
        ...(r.sourceChapterId ? [r.sourceChapterId] : []), ...r.evidence.map(e => e.sourceId)]))]
      const sources = ids.length ? await tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner, id: { in: ids } },
        select: { id: true, revision: true, orderIndex: true }, orderBy: { id: 'asc' } }) : []
      if (sources.length !== ids.length) unavailable()
      versions.push(sources)
      for (const key of cards) {
        const match = visible.filter(r => r.title === wanted[key] && r.memoryType === kinds[key])
        if (match.length !== 1) unavailable()
        const row = match[0]
        for (const chapter of sources) {
          const evidence = row.evidence.filter(e => e.sourceId === chapter.id && e.revision !== null)
          if (evidence.length && !evidence.some(e => e.revision === chapter.revision)) unavailable()
        }
        append(key, row, [row.version, row.reviewStatus, row.status, row.evidence], { status: row.status })
      }
    }
    const data = JSON.stringify(parts)
    if (Buffer.byteLength(data) > 20000 || containsCredential(data)) unavailable()
    return { data, version: digest(versions), readTools }
  }
  const tx = reader(db)
  return tx === db ? db.$transaction(read, { isolationLevel: 'RepeatableRead' }) : read(tx)
}
