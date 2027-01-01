import type { Prisma } from '@prisma/client'
import { activeChapterScope } from '../data/internal.js'
import { DataAccessError } from '../prisma.js'
import { novelPlanHash, planMetadata, planLinkFields } from '../agent/novel-plan-contract.js'
import { contentAccess } from './content-access.js'
import { materialScope } from './catalog-access.js'

type Db = Prisma.TransactionClient
type Neighbor = { id: string; orderIndex: number; revision: number; updatedAt: Date; title: string; content: string }
export type ProseContext = {
  orderIndex: number
  adjacent: Pick<Neighbor, 'id' | 'revision' | 'orderIndex'>[]
  plan?: { outlineId: string; outlineHash: string; detailId: string; detailHash: string }
}

export function neighbors(tx: Db, owner: string, novelId: string, orderIndex: number): Promise<Neighbor[]> {
  return tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner,
    orderIndex: { in: [orderIndex - 1, orderIndex + 1] } },
    select: { id: true, orderIndex: true, revision: true, updatedAt: true, title: true, content: true },
    orderBy: { orderIndex: 'asc' } })
}

// Recheck the exact passages the assistant used under the novel lock. An
// optional plan stays optional, but a chosen plan cannot silently change.
export async function checkProseContext(tx: Db, owner: string, novelId: string, sessionId: string | undefined,
  context: ProseContext, orderIndex: number, chapterId?: string) {
  const adjacent = await neighbors(tx, owner, novelId, orderIndex)
  if (context.orderIndex !== orderIndex || adjacent.length !== context.adjacent.length ||
      adjacent.some(({ id, revision, orderIndex }, i) => id !== context.adjacent[i].id ||
        revision !== context.adjacent[i].revision || orderIndex !== context.adjacent[i].orderIndex)) {
    throw new DataAccessError(409, 'CHAPTER_REVISION_CONFLICT', '相邻章节已变化，请重新核对承接处。')
  }
  const plan = context.plan
  if (!plan) return
  await contentAccess(tx, owner, novelId, sessionId, { mode: 'plan', tools: ['plan_read'] })
  const plans = await tx.agentArtifact.findMany({ where: { ...materialScope(owner, novelId, 'plans'),
    id: { in: [plan.detailId, plan.outlineId] } }, select: { id: true, title: true, content: true, metadata: true } })
  const detail = plans.find(p => p.id === plan.detailId)
  const fields = detail && planLinkFields(detail, plans)
  if (!detail || !fields || fields.reviewState !== 'current' || fields.parentPlanId !== plan.outlineId ||
      fields.parentPlanHash !== plan.outlineHash || novelPlanHash(detail) !== plan.detailHash ||
      !(fields.target?.kind === 'chapter' ? fields.target.chapterId === chapterId : fields.target?.targetOrderIndex === orderIndex)) {
    throw new DataAccessError(409, 'PLAN_CONTEXT_STALE', '本章大纲或细纲已变化，请重新核对。')
  }
  if (fields.target?.kind === 'chapter') return
  try {
    await contentAccess(tx, owner, novelId, sessionId, { mode: 'plan', tools: ['plan_save'] })
  } catch (error) {
    if (error instanceof DataAccessError && ['PLAN_ACCESS_DENIED', 'PLAN_APPROVAL_REQUIRED'].includes(error.code)) return
    throw error
  }
  // Like bindFutureWritingPlan, convert an ordinal exactly once, without
  // inventing a story compilation, an Agent run, or a quality review.
  return async (id: string) => {
    const metadata = { ...planMetadata(detail.metadata), target: { kind: 'chapter', chapterId: id } }
    const item = await tx.agentArtifact.update({ where: { id: detail.id }, data: { metadata: metadata as Prisma.InputJsonObject },
      select: { updatedAt: true } })
    return { id: detail.id, savedAt: item.updatedAt.getTime() }
  }
}
