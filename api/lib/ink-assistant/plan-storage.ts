import type { Prisma, PrismaClient } from '@prisma/client'
import type { PlanTarget } from '../../../shared/contracts/novel-plans.js'
import { MAIN_RUN_FILTER } from '../agent/main-run-filter.js'
import { createNovelPlanArtifact, toNovelPlanArtifact, updateNovelPlanArtifact, type NovelPlanArtifact } from '../agent/plan-artifacts.js'
import { activeChapterScope } from '../data/internal.js'
import { DataAccessError } from '../prisma.js'
import { materialScope, visible } from './catalog-access.js'

import { contentAccess, inTransaction } from './content-access.js'

type Db = Prisma.TransactionClient
export type InkStoredPlan = NovelPlanArtifact & { chapterOrderIndex?: number }
export type InkPlanDraft = {
  title: string; content: string; planKind: 'outline' | 'detail'; expectedBookTitle?: string
  parentPlanId?: string; expectedParentPlanHash?: string; target?: PlanTarget
  planId?: string; expectedPlanHash?: string; expectedUpdatedAt?: string
}

async function savedPlans(tx: Db, owner: string, novelId: string, background?: boolean): Promise<InkStoredPlan[]> {
  const rows = await tx.agentArtifact.findMany({
    where: materialScope(owner, novelId, 'plans'), orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    ...(background && { take: -24 }),
    select: { id: true, title: true, content: true, runId: true, createdAt: true, updatedAt: true, metadata: true },
  })
  const items: InkStoredPlan[] = rows.map(row => toNovelPlanArtifact(row, rows))
  const ids = items.flatMap(item => item.target?.kind === 'chapter' ? [item.target.chapterId] : [])
  if (ids.length) {
    const chapters = await tx.chapter.findMany({ where: { ...activeChapterScope(novelId), authorId: owner, id: { in: ids } },
      select: { id: true, orderIndex: true } })
    const orders = new Map(chapters.map(chapter => [chapter.id, chapter.orderIndex]))
    for (const item of items) if (item.target?.kind === 'chapter') item.chapterOrderIndex = orders.get(item.target.chapterId)
  }
  return items
}

export function readPlans(db: PrismaClient, owner: string, novelId: string, sessionId?: string, background?: boolean) {
  return inTransaction(db, false, async tx => {
    await contentAccess(tx, owner, novelId, sessionId, { mode: 'plan', tools: ['plan_read'] })
    return savedPlans(tx, owner, novelId, background)
  })
}

async function resolveTarget(tx: Db, owner: string, novelId: string, target?: PlanTarget) {
  if (target?.kind !== 'future') return target
  const chapter = await tx.chapter.findFirst({
    where: { ...activeChapterScope(novelId), authorId: owner, orderIndex: target.targetOrderIndex }, select: { id: true },
  })
  return chapter ? { kind: 'chapter' as const, chapterId: chapter.id } : target
}

function sameTarget(left: PlanTarget | null | undefined, right: PlanTarget | undefined) {
  if (!left || !right) return !left && !right
  return left.kind === 'chapter' ? right.kind === 'chapter' && left.chapterId === right.chapterId
    : right.kind === 'future' && left.targetOrderIndex === right.targetOrderIndex
}

export function savePlan(db: PrismaClient, owner: string, novelId: string, draft: InkPlanDraft, sessionId?: string) {
  return inTransaction(db, true, async tx => {
    await contentAccess(tx, owner, novelId, sessionId, { mode: 'plan', tools: ['plan_read', 'plan_save'], draft })
    const { planId, planKind, title, content, parentPlanId, expectedParentPlanHash, expectedPlanHash, expectedUpdatedAt } = draft
    const plans = await savedPlans(tx, owner, novelId)
    if (planKind === 'detail') {
      if (!parentPlanId || !plans.some(item => item.id === parentPlanId && item.planKind === 'outline')) {
        throw new DataAccessError(409, 'PLAN_PARENT_INVALID', '请指定当前作品里已保存的大纲。')
      }
      if (!draft.target) throw new DataAccessError(400, 'PLAN_TARGET_INVALID', '细纲需要明确的目标章节。')
    }
    const target = await resolveTarget(tx, owner, novelId, draft.target)
    const link = { planKind, parentPlanId, expectedParentPlanHash, target }
    const conflict = new DataAccessError(409, 'PLAN_REVISION_CONFLICT', '请先核对已有计划的编号与最新版本，未覆盖原稿。')
    if (planId !== undefined) {
      const before = plans.find(item => item.id === planId)
      if (!before || !expectedPlanHash || !expectedUpdatedAt || before.title !== title) throw conflict
      const previous = await resolveTarget(tx, owner, novelId, before.target ?? undefined)
      if (before.planKind !== planKind || before.parentPlanId !== (parentPlanId ?? null) || !sameTarget(previous, target)) {
        throw new DataAccessError(409, 'PLAN_TARGET_CONFLICT', '计划类型、父大纲或目标章节不一致，未改写原计划。')
      }
      return (await updateNovelPlanArtifact(owner, planId, { ...link, content, expectedPlanHash, expectedUpdatedAt }, tx)).item
    }
    if (expectedPlanHash !== undefined || expectedUpdatedAt !== undefined) throw conflict
    const matches = plans.filter(item => item.planKind === planKind && (item.title.trim() === title ||
      planKind === 'detail' && item.parentPlanId === parentPlanId && (sameTarget(item.target, target) || sameTarget(item.target, draft.target))))
    if (matches.length) {
      const [same] = matches
      if (matches.length === 1 && same.title === title && same.content === content && same.parentPlanId === (parentPlanId ?? null) &&
          same.parentPlanHash === (expectedParentPlanHash ?? null) && (planKind === 'outline' || same.reviewState === 'current') &&
          sameTarget(same.target, target)) return same
      throw conflict
    }
    // The manual plan folder requires a run FK. Never make the result part of
    // a live task, an inline child or an inaccessible session.
    const runScope = { ...MAIN_RUN_FILTER, status: 'completed' as const, session: { ...visible(owner), novelId } }
    return (await createNovelPlanArtifact(owner, novelId, title, link, tx, { content, runScope })).item
  })
}
