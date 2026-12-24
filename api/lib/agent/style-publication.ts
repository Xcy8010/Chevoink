import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { publicationSchema, styleRuleSchema, type PublicationAction, type PublishedStyle, type StyleCatalog } from '../../../shared/contracts/style-learning.js'
import { DataAccessError, prisma } from '../prisma.js'
import { assertAccess, lockNovel, owned } from './style-access.js'

// A published profile is a new, immutable collection of rules. Its only private
// link is the source FK so revoking that source also revokes the publication.
// Reader profiles store only a reference, never a copy of the author's rules.
const published = 'published-rules.v1'
const linked = 'applied-rules.v1'
export const personalLinkType = 'applied-personal.v1'
export const personalLink = (userId: string, novelId: string) => ({
  kind: 'corpus' as const, userId, novelId, documentId: null,
  stats: { path: ['type'], equals: personalLinkType },
})
const visible = {
  kind: 'corpus', confirmed: true, documentId: null, userId: { not: null }, novelId: { not: null },
  source: { rightsStatus: 'approved', sourceClass: 'author_private' },
  stats: { path: ['type'], equals: published },
} satisfies Prisma.StyleProfileWhereInput
const receipt = (userId: string, novelId: string) => ({
  kind: 'corpus' as const, userId, novelId, documentId: null, sourceId: null,
  stats: { path: ['type'], equals: linked },
})
const projection = { id: true, name: true, stats: true, user: { select: { nickname: true } } } as const
const publicRules = z.array(styleRuleSchema.pick({ dimension: true, rule: true })).min(1).max(48)
function project(row: Prisma.StyleProfileGetPayload<{ select: typeof projection }>): PublishedStyle {
  return { id: row.id, title: row.name, author: row.user!.nickname, rules: publicRules.parse((row.stats as Prisma.JsonObject).rules) }
}
const missing = () => new DataAccessError(404, 'STYLE_PUBLICATION_NOT_FOUND', '这份文笔已撤回或不可用。')

export async function readPublishedRules(db: Prisma.TransactionClient, userId:string, ids:string[], lock=false) {
  if (!ids.length) return new Map<string, PublishedStyle>()
  if (lock) await db.$queryRaw`SELECT id FROM style_profiles WHERE id = ANY(${ids}::text[]) ORDER BY id FOR SHARE`
  const rows = await db.styleProfile.findMany({where:{...visible, NOT:{userId}, id:{in:ids}}, select:projection})
  return new Map(rows.map(row=>[row.id, project(row)]))
}

export async function browseStyles(userId: string, novelId: string, cursor?: string): Promise<StyleCatalog> {
  await assertAccess(userId, novelId)
  // Opaque public ids provide stable keyset pagination even if an item is withdrawn.
  const items = await prisma.styleProfile.findMany({
    where: { ...visible, ...(cursor ? { id: { gt: cursor } } : {}) },
    orderBy: { id: 'asc' }, take: 21, select: { ...projection, userId: true, sourceId: true },
  })
  return { items: items.slice(0, 20).map(row => ({ ...project(row),
    ...(row.userId === userId && row.sourceId ? { mine: { sourceId: row.sourceId } } : {}),
  })), next: items.length > 20 ? items[19].id : null }
}

export async function myPublications(userId: string, novelId: string) {
  const profiles = await prisma.styleProfile.findMany({
    where: { ...visible, userId, novelId }, select: { sourceId: true, id: true, name: true },
  })
  return profiles.map(p => ({ sourceId: p.sourceId!, id: p.id, title: p.name }))
}

export async function getAppliedStyle(userId: string, novelId: string, db: Prisma.TransactionClient = prisma) {
  const ref = await db.styleProfile.findFirst({ where: { ...receipt(userId, novelId), confirmed: true }, select: { stats: true } })
  if (!ref) return null
  const id = z.string().uuid().parse((ref.stats as Prisma.JsonObject).publicationId)
  const current = await db.styleProfile.findFirst({ where: { ...visible, id, NOT: { userId } }, select: projection })
  return current ? project(current) : null
}

export async function clearAppliedStyle(tx: Prisma.TransactionClient, userId: string, novelId: string) {
  await tx.styleProfile.deleteMany({ where: { OR: [receipt(userId, novelId), personalLink(userId, novelId)] } })
}

export function checkPrivateText(title: string, rules: PublishedStyle['rules'], chunks: { name: string; content: string }[], evidence: string[], message = '名称或规则里含有原文。请改成通用写法后再公开。') {
  const normalize = (s: string) => s.normalize('NFKC').replace(/[\s\p{P}\p{Cf}]/gu, '').toLowerCase()
  const text = [title, ...rules.map(r => r.rule)].map(normalize)
  const excerpts = [...new Set(evidence.map(normalize).filter(Boolean))]
  const copiesQuote = excerpts.some(quote => text.some(t => t === quote || (quote.length >= 2 && t.includes(quote))))
  const quotes = [title, ...rules.map(r => r.rule)].flatMap(value =>
    Array.from(value.matchAll(/["“‘「『']([^"”’」』'\n]{2,})["”’」』']/gu), match => normalize(match[1])).filter(Boolean))
  const copiesTitle = chunks.some(c => text.includes(normalize(c.name)))
  const sequence = new Set<string>()
  for (const line of text) for (let i = 0; i + 10 <= line.length; i++) sequence.add(line.slice(i, i + 10))
  const overlap = chunks.some(chunk => {
    const source = normalize(chunk.content)
    if (quotes.some(quote => source.includes(quote))) return true
    for (let i = 0; i + 10 <= source.length; i++) if (sequence.has(source.slice(i, i + 10))) return true
    return false
  })
  if (overlap || copiesQuote || copiesTitle) {
    throw new DataAccessError(400, 'STYLE_PRIVATE_QUOTE', message)
  }
}

export async function changePublication(userId: string, novelId: string, raw: PublicationAction) {
  const input = publicationSchema.parse(raw)
  await assertAccess(userId, novelId)
  return prisma.$transaction(async tx => {
    await lockNovel(tx, userId, novelId)
    await assertAccess(userId, novelId, input.action === 'apply', tx)
    if (input.action === 'publish') {
      const job = await tx.styleLearningJob.findFirst({
        where: { id: input.jobId, revision: input.revision, status: 'ready', profile: { ...owned(userId, novelId), documentId:{not:null} } },
        select: { profile: { select: { sourceId: true } }, rules: true, reports: true, chunks: true },
      })
      if (!job?.profile.sourceId) throw new DataAccessError(409, 'STYLE_NOT_READY', '请重新打开已学完的文笔，核对规则后再公开。')
      const sourceId = job.profile.sourceId
      const previous = await tx.styleProfile.findFirst({ where: { ...visible, sourceId, userId, novelId }, select: { id: true } })
      if (previous) throw new DataAccessError(409, 'STYLE_ALREADY_PUBLIC', '此文笔已有公开版本，请先撤回。')
      const rules = publicRules.parse(job.rules)
      const reports = z.array(z.object({ rules: z.array(styleRuleSchema) })).parse(job.reports)
      checkPrivateText(input.title, rules, job.chunks as unknown as { name: string; content: string }[],
        [...reports.flatMap(report => report.rules), ...z.array(styleRuleSchema).parse(job.rules)].map(r => r.evidence))
      const stats = { type: published, rules }
      const row = await tx.styleProfile.create({ data: {
        id: randomUUID(), userId, novelId, sourceId, kind: 'corpus', name: input.title, confirmed: true,
        contentHash: createHash('sha256').update(JSON.stringify(stats)).digest('hex'), sampleCount: 0, sampleChars: 0, stats,
      }, select: projection })
      return project(row)
    }
    if (input.action === 'withdraw') {
      const result = await tx.styleProfile.deleteMany({ where: { ...visible, id: input.id, userId, novelId } })
      if (!result.count) throw missing()
      return null
    }
    if (input.action === 'remove') {
      const result = await tx.styleProfile.deleteMany({ where: { ...receipt(userId, novelId),
        AND: [{ stats: { path: ['publicationId'], equals: input.id } }] } })
      if (!result.count) throw missing()
      return null
    }
    await tx.$queryRaw`SELECT id FROM style_profiles WHERE id = ${input.id} FOR SHARE`
    const row = await tx.styleProfile.findFirst({ where: { ...visible, id: input.id, NOT: { userId } }, select: projection })
    if (!row) throw missing()
    await clearAppliedStyle(tx, userId, novelId)
    await tx.styleLearningJob.updateMany({ where: { profile: owned(userId, novelId), enabled: true },
      data: { enabled: false, revision: { increment: 1 } } })
    await tx.styleProfile.create({ data: {
      userId, novelId, kind: 'corpus', name: '公开文笔引用', confirmed: true, sampleCount: 0, sampleChars: 0,
      contentHash: createHash('sha256').update(input.id).digest('hex'), stats: { type: linked, publicationId: input.id },
    } })
    return project(row)
  })
}
