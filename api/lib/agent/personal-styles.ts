import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { personalStyleSchema, styleRuleSchema, type PersonalStyle, type PersonalStyleAction, type StyleRule, type PublishedStyle } from '../../../shared/contracts/style-learning.js'
import { DataAccessError, prisma } from '../prisma.js'
import { assertAccess, lockNovel, owned, personalLibrary } from './style-access.js'
import { mergeCatalog, mergePlan, readMerge } from './style-merge.js'
import { checkPrivateText, clearAppliedStyle, getAppliedStyle, personalLink, personalLinkType } from './style-publication.js'
import { isAgent2FeatureEnabled } from '../agent2-feature-flags.js'

type Db = Prisma.TransactionClient
const ready = { status: 'ready', error: null, rules: { not: [] as Prisma.InputJsonValue[] } }
const otherBooks = (userId: string, novelId: string) => ({ ...personalLibrary(userId), novelId: { not: novelId } })
const unavailable = () => new DataAccessError(409, 'STYLE_REFERENCE_CHANGED', '这份文笔已更新，请重新选择。')
const fingerprint = (id: string, rules: PublishedStyle['rules']) =>
  createHash('sha256').update(JSON.stringify([id, rules])).digest('hex')

// Consult one version at a time. The shelf only needs names and availability.
// A book receives reusable rules, never the source text, evidence or reports.
async function resolveRules(db: Db, userId: string, novelId: string, jobId: string, revision?: number, includeLocal = false) {
  const job = await db.styleLearningJob.findFirst({
    where: { id: jobId, revision, ...ready, profile: includeLocal ? personalLibrary(userId) : otherBooks(userId, novelId) },
    select: { id: true, revision: true, status: true, chunks: true, rules: true, reports: true,
      profile: { select: { id: true, sourceId: true, name: true } } },
  })
  if (!job?.profile.sourceId) return
  const blend = mergePlan(job)
  const rows = blend
    ? readMerge(job, await mergeCatalog(db, userId, [job], [], revision !== undefined)).rules
    : styleRuleSchema.array().safeParse(job.rules).data
  if (!rows?.length) return
  const rules = rows.map(({ dimension, rule }) => ({ dimension, rule }))
  if (!blend) {
    const evidence = (job.reports as unknown as {rules:StyleRule[]}[]).flatMap(r => r.rules)
    checkPrivateText('', rules, job.chunks as unknown as { name:string; content:string }[],
      [...rows, ...evidence].map(r => r.evidence), '写法中包含原文，请在来源作品中修改后再使用。')
  }
  return { jobId, revision: job.revision, profileId: job.profile.id, sourceId: job.profile.sourceId,
    name: job.profile.name, rules, contentHash: fingerprint(jobId, rules) }
}

export async function readReferenceStyle(db: Db, userId: string, novelId: string, jobId: string, revision: number) {
  await assertAccess(userId, novelId, true, db)
  const result = await resolveRules(db, userId, novelId, jobId, revision, true)
  if (!result) throw unavailable()
  return result.rules
}

export async function readPersonalRules(userId: string, novelId: string, jobId: string) {
  await assertAccess(userId, novelId)
  const result = await resolveRules(prisma, userId, novelId, jobId)
  if (!result) throw unavailable()
  return { revision: result.revision, rules: result.rules }
}

export async function appliedPersonalStyle(db: Db, userId: string, novelId: string) {
  const link = await db.styleProfile.findFirst({
    where: { ...personalLink(userId, novelId), confirmed: true }, select: { stats: true, sourceId: true, contentHash: true },
  })
  if (!link?.sourceId) return
  const jobId = (link.stats as Prisma.JsonObject).jobId
  if (typeof jobId !== 'string') return
  try {
    const result = await resolveRules(db, userId, novelId, jobId)
    if (result?.sourceId === link.sourceId && result.contentHash === link.contentHash) return result
  } catch (error) {
    if (!(error instanceof DataAccessError && error.code === 'STYLE_PRIVATE_QUOTE')) throw error
  }
}

export async function listOtherStyles(db: Db, userId: string, novelId: string): Promise<PersonalStyle[]> {
  const [profiles, applied] = await Promise.all([
    db.styleProfile.findMany({
      where: otherBooks(userId, novelId), orderBy: { createdAt: 'desc' },
      select: { id: true, sourceId: true, name: true, documentId: true, novel: { select: { id: true, title: true } },
        learningJobs: { where: ready, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, revision: true } } },
    }),
    appliedPersonalStyle(db, userId, novelId),
  ])
  const blendIds = profiles.flatMap(p => !p.documentId ? p.learningJobs.map(j => j.id) : [])
  const blends = blendIds.length ? await db.styleLearningJob.findMany({
    where: { id: { in: blendIds }, ...ready, profile: { ...otherBooks(userId, novelId), documentId: null } },
    select: { id: true, status: true, chunks: true, rules: true, reports: true },
  }) : []
  const catalog = await mergeCatalog(db, userId, blends)
  const missing = new Set(blends.filter(job => mergePlan(job) && readMerge(job, catalog).merge.unavailable).map(job => job.id))
  return profiles.flatMap(profile => {
    if (!profile.novel) return []
    const { id, name } = profile
    const job = profile.learningJobs[0]
    const selected = applied?.profileId === id ? applied : undefined
    const withdrawn = !selected && !!job && missing.has(job.id)
    const result = selected ? { jobId: selected.jobId, revision: selected.revision }
      : job && !withdrawn ? { jobId: job.id, revision: job.revision } : undefined
    return [{ id, name, ...(profile.sourceId ? { sourceId: profile.sourceId } : {}), novelId: profile.novel.id, novelTitle: profile.novel.title, enabled: !!selected, withdrawn, result }]
  })
}

export async function changePersonalStyle(userId: string, novelId: string, raw: PersonalStyleAction, transaction?: Db) {
  const input = personalStyleSchema.parse(raw)
  await assertAccess(userId, novelId, false, transaction)
  const change = async (tx: Db) => {
    await lockNovel(tx, userId, novelId)
    await assertAccess(userId, novelId, input.action === 'apply', tx)
    if (input.action === 'remove') {
      const removed = await tx.styleProfile.deleteMany({ where: { ...personalLink(userId, novelId),
        AND: [{ stats: { path: ['jobId'], equals: input.jobId } }] } })
      if (!removed.count) throw unavailable()
      return
    }
    // Avoid waiting on reciprocal book selections. An edit in progress leaves the original choice intact.
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT j.id FROM style_learning_jobs j
      JOIN style_profiles p ON p.id = j.profile_id
      WHERE j.id = ${input.jobId} AND j.revision = ${input.revision} AND p.user_id = ${userId}
      AND p.novel_id <> ${novelId} FOR SHARE OF j, p SKIP LOCKED`
    if (!locked.length) throw unavailable()
    const job = await resolveRules(tx, userId, novelId, input.jobId, input.revision)
    if (!job) throw unavailable()
    await clearAppliedStyle(tx, userId, novelId)
    await tx.styleLearningJob.updateMany({ where: { profile: owned(userId, novelId), enabled: true },
      data: { enabled: false, revision: { increment: 1 } } })
    await tx.styleProfile.create({ data: {
      userId, novelId, kind: 'corpus', name: '个人文笔引用', confirmed: true, sampleCount: 0, sampleChars: 0,
      sourceId: job.sourceId, contentHash: job.contentHash, stats: { type: personalLinkType, jobId: job.jobId },
    } })
  }
  return transaction ? change(transaction) : prisma.$transaction(change)
}

// Only called while committing a new ready result under the same book lock
// as manual selections. Reading a finished job must never undo a later stop.
export async function useFirstLearnedStyle(tx: Db, userId: string, novelId: string, id: string) {
  if (!isAgent2FeatureEnabled('craftLibrary', userId) || !await assertAccess(userId, novelId, false, tx)) return
  const active = await tx.styleLearningJob.findFirst({
    where: { enabled: true, status: 'ready', profile: owned(userId, novelId) },
    select: { id: true, chunks: true, rules: true, reports: true, status: true },
  })
  if (active && (!mergePlan(active) || readMerge(active, await mergeCatalog(tx, userId, [active])).rules.length)) return
  if (await getAppliedStyle(userId, novelId, tx) || await appliedPersonalStyle(tx, userId, novelId)) return
  if (active) await tx.styleLearningJob.update({ where: { id: active.id }, data: { enabled: false, revision: { increment: 1 } } })
  await clearAppliedStyle(tx, userId, novelId)
  await tx.styleLearningJob.update({ where: { id }, data: { enabled: true } })
}
