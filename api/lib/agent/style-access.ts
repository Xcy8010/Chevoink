import { nextStyleName, styleNameKey } from '../../../shared/style-name.js'
import type { Prisma } from '@prisma/client'
import { requireAgent2Feature } from '../agent2-feature-flags.js'
import { DataAccessError, prisma } from '../prisma.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'

export const personalLibrary = (userId: string) => ({
  userId, kind: 'author' as const, novel: { authorId: userId }, source: { userId, rightsStatus: 'approved' as const },
})
export const owned = (userId: string, novelId: string) => ({ userId, novelId, kind: 'author' as const, source: { rightsStatus: 'approved' as const } })

export async function assertAccess(userId: string, novelId: string, requireEnabled = false, db: Prisma.TransactionClient = prisma) {
  requireAgent2Feature('craftLibrary', userId)
  if (!await db.novel.findFirst({ where: { id: novelId, authorId: userId }, select: { id: true } })) throw new DataAccessError(404, 'NOVEL_NOT_FOUND', '作品不存在或无权访问。')
  const control = await db.agentDataControl.findUnique({ where: { userId_novelId: { userId, novelId } } })
  if (requireEnabled && control?.privateStyleEnabled === false) throw new DataAccessError(409, 'PRIVATE_STYLE_DISABLED', '请先在技能的更多设置中开启文笔库。')
  return control?.privateStyleEnabled !== false
}
export async function lockNovel(tx: Prisma.TransactionClient, userId: string, novelId: string) {
  await lockNovelActiveScope(tx, novelId)
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`style:${userId}:${novelId}`}, 0))::text`
}

// The caller holds the novel lock while reserving the name and creating the profile.
export async function styleTitle(tx: Prisma.TransactionClient, userId:string, novelId:string, requested:string, replacesId?:string) {
  // Names appear together in the author's library, even when two books save at once.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`style-name:${userId}`}, 0))::text`
  const names = (await tx.styleProfile.findMany({
    where: { ...personalLibrary(userId), ...(replacesId ? { id: { not: replacesId } } : {}) }, select: {name:true},
  })).map(p=>p.name)
  const title = requested.trim() || nextStyleName((await tx.novel.findUniqueOrThrow({where:{id:novelId},select:{title:true}})).title, names)
  if (names.some(name=>styleNameKey(name)===styleNameKey(title))) throw new DataAccessError(409,'STYLE_NAME_TAKEN','已有同名文笔，请换个名称。')
  return title
}
