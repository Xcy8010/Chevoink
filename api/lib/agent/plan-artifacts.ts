import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import type { Prisma } from '@prisma/client'

import { DataAccessError, prisma } from '../prisma.js'
import { activeChapterScope } from '../data/internal.js'
import { orderPlanFiles } from '../../../shared/plan-order.js'
import type { PlanLinkFields, PlanMetadataPatch } from '../../../shared/contracts/novel-plans.js'
import { applyPlanMetadataPatch, planKind, planLinkFields, planMetadata, type PlanRow } from './novel-plan-contract.js'
import { chapterPlanOrderingEnabled } from './sequential-writing-rollout.js'

/**
 * 作品维度的「计划文件夹」产物服务（自 run-service.ts 模块级拆分而来，行为原样保留）。
 * 聚合 savedAsPlan 的 chapterPlan 产物，供任务窗口体系的计划树消费。
 */

export type NovelPlanArtifact = PlanLinkFields & {
  id: string
  runId: string
  title: string
  content: string
  createdAt: string
  updatedAt: string
  orderIndex: number | null
}

export function toNovelPlanArtifact(artifact: {
  id: string
  runId: string
  title: string
  content: string
  createdAt: Date
  updatedAt: Date
  metadata?: Prisma.JsonValue | null
}, plans: PlanRow[] = []): NovelPlanArtifact {
  const metadata = artifact.metadata && typeof artifact.metadata === 'object' && !Array.isArray(artifact.metadata)
    ? artifact.metadata as Record<string, unknown>
    : {}
  return {
    ...planLinkFields({ ...artifact, metadata: artifact.metadata }, plans),
    id: artifact.id,
    runId: artifact.runId,
    title: artifact.title,
    content: artifact.content,
    createdAt: artifact.createdAt.toISOString(),
    updatedAt: artifact.updatedAt.toISOString(),
    orderIndex: typeof metadata.planOrder === 'number' && Number.isInteger(metadata.planOrder)
      ? metadata.planOrder
      : null,
  }
}

/** 作品维度拉取“计划文件夹”内容：跨会话/跨任务窗口聚合 savedAsPlan 的产物 */
export async function listNovelPlanArtifacts(
  userId: string,
  novelId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<{ items: NovelPlanArtifact[] }> {
  const novel = await db.novel.findFirst({
    where: { id: novelId, authorId: userId },
    select: { id: true },
  })

  if (!novel) {
    throw new DataAccessError(404, 'NOT_FOUND', '作品不存在或无权访问。')
  }

  const { items } = await readOrderedPlans(db, userId, novelId, await chapterPlanOrderingEnabled(userId, db))
  return { items }
}

async function readOrderedPlans(db: Prisma.TransactionClient, userId: string, novelId: string, byChapter: boolean) {
  const artifacts = await db.agentArtifact.findMany({
    where: {
      artifactType: 'chapterPlan',
      metadata: { path: ['savedAsPlan'], equals: true },
      run: { userId, novelId },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, runId: true, title: true, content: true, metadata: true, createdAt: true, updatedAt: true },
  })

  // 同名去重（plan/14 §四 B3）：历史重复落盘的同名计划只保留最后更新的一份，无需数据迁移
  const latestByTitle = new Map<string, (typeof artifacts)[number]>()
  for (const artifact of artifacts) {
    if (planKind(artifact.metadata) !== 'legacy') continue
    const kept = latestByTitle.get(artifact.title)
    if (!kept || artifact.updatedAt >= kept.updatedAt) {
      latestByTitle.set(artifact.title, artifact)
    }
  }
  const items = artifacts
    .filter(artifact => planKind(artifact.metadata) !== 'legacy' || latestByTitle.get(artifact.title)?.id === artifact.id)
    .map(artifact => toNovelPlanArtifact(artifact, artifacts))
  const chapterIds = byChapter ? items.flatMap(item => item.orderIndex === null && item.planKind === 'detail' && item.target?.kind === 'chapter' ? [item.target.chapterId] : []) : []
  const chapters = chapterIds.length ? await db.chapter.findMany({
    where: { ...activeChapterScope(novelId), authorId: userId, id: { in: chapterIds } },
    select: { id: true, orderIndex: true },
  }) : []
  return { items: orderPlanFiles(items, chapters, byChapter), artifacts }
}

/** 手工新建计划：作者在作品树点「新建计划」时落一份空白计划，挂到该作品最近的 Agent 任务上 */
export async function createNovelPlanArtifact(
  userId: string,
  novelId: string,
  title?: string,
  options: PlanMetadataPatch = {},
  transaction?: Prisma.TransactionClient,
  initial?: { content: string; runScope: Prisma.AgentRunWhereInput },
): Promise<{ item: NovelPlanArtifact }> {
  if (!transaction) return prisma.$transaction(tx => createNovelPlanArtifact(userId, novelId, title, options, tx, initial))
  const db = transaction
  await lockNovelActiveScope(db, novelId)
  const novel = await db.novel.findFirst({
    where: { id: novelId, authorId: userId },
    select: { id: true, title: true },
  })

  if (!novel) {
    throw new DataAccessError(404, 'NOT_FOUND', '作品不存在或无权访问。')
  }

  const byChapter = await chapterPlanOrderingEnabled(userId, db)
  const content = initial?.content ?? ''
  const linkMetadata = await applyPlanMetadataPatch(db, userId, novelId, null, options, content)

  // 计划产物必须挂在 AgentRun 上：优先复用该作品最近一次任务，还没跑过任务时补一条载体
  let run = await db.agentRun.findFirst({
    where: { userId, novelId, ...(initial && { AND: initial.runScope }) },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  })

  if (!run) {
    const session = await db.agentSession.create({
      data: {
        userId,
        novelId,
        // 标题保留默认命名且不写 lastRunAt，这条载体不会出现在任务会话列表里
        title: `${novel.title} 写作会话`,
        status: 'active',
      },
      select: { id: true },
    })

    run = await db.agentRun.create({
      data: {
        sessionId: session.id,
        userId,
        novelId,
        mode: 'plan',
        action: 'planChapter',
        agentType: 'storyPlanner',
        status: 'completed',
        inputSummary: '作者手工新建计划',
        finishedAt: new Date(),
      },
      select: { id: true },
    })
  }

  // listNovelPlanArtifacts 会按标题折叠同名计划，这里自动排号，避免新建的空白计划与旧计划互相吞掉
  const existing = await db.agentArtifact.findMany({
    where: {
      artifactType: 'chapterPlan',
      metadata: { path: ['savedAsPlan'], equals: true },
      run: { userId, novelId },
    },
    select: { title: true, metadata: true },
  })
  const usedTitles = new Set(existing.filter(artifact => planKind(artifact.metadata) === (options.planKind ?? 'legacy')).map((artifact) => artifact.title.trim()))

  const baseTitle = title?.trim().slice(0, 60) || (options.planKind === 'outline' ? '未命名大纲' : options.planKind === 'detail' ? '未命名细纲' : '未命名计划')
  let nextTitle = baseTitle
  if (initial && usedTitles.has(baseTitle)) {
    throw new DataAccessError(409, 'PLAN_REVISION_CONFLICT', '已有同名计划，未另建副本。')
  }
  let suffix = 2
  while (usedTitles.has(nextTitle)) {
    nextTitle = `${baseTitle} ${suffix}`
    suffix += 1
  }

  const artifact = await db.agentArtifact.create({
    data: {
      runId: run.id,
      artifactType: 'chapterPlan',
      title: nextTitle,
      content,
      metadata: {
        ...linkMetadata,
        manualCreated: true,
        ...(byChapter && options.planKind === 'detail' ? {} : { planOrder: existing.reduce((maximum, item, index) => {
          const metadata = item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata)
            ? item.metadata as Record<string, unknown>
            : {}
          return Math.max(maximum, typeof metadata.planOrder === 'number' ? metadata.planOrder : index + 1)
        }, 0) + 1 }),
      } as Prisma.InputJsonValue,
    },
    select: { id: true, runId: true, title: true, content: true, metadata: true, createdAt: true, updatedAt: true },
  })

  return { item: (await readOrderedPlans(db, userId, novelId, byChapter)).items.find(item => item.id === artifact.id)! }
}

/** 更新计划：改名/改正文，或 saved=false 从计划文件夹移除（保留产物本体与任务历史） */
export async function updateNovelPlanArtifact(
  userId: string,
  artifactId: string,
  patch: { title?: string; content?: string; saved?: boolean; position?: number; expectedUpdatedAt?: string; expectedTitle?: string } & PlanMetadataPatch,
  transaction?: Prisma.TransactionClient,
): Promise<{ item: NovelPlanArtifact }> {
  if (!transaction) return prisma.$transaction(tx => updateNovelPlanArtifact(userId, artifactId, patch, tx))
  const db = transaction
  const owner = await db.agentArtifact.findFirst({ where: { id: artifactId, artifactType: 'chapterPlan', run: { userId } }, select: { run: { select: { novelId: true } } } })
  if (!owner?.run.novelId) throw new DataAccessError(404, 'NOT_FOUND', '计划不存在或无权访问。')
  await lockNovelActiveScope(db, owner.run.novelId)
  const artifact = await db.agentArtifact.findFirst({
    where: { id: artifactId, artifactType: 'chapterPlan', run: { userId } },
    include: { run: { select: { novelId: true } } },
  })

  if (!artifact) {
    throw new DataAccessError(404, 'NOT_FOUND', '计划不存在或无权访问。')
  }

  if ((patch.expectedUpdatedAt !== undefined && (artifact.updatedAt.toISOString() !== patch.expectedUpdatedAt || !planMetadata(artifact.metadata).savedAsPlan)) ||
      (patch.expectedTitle !== undefined && artifact.title !== patch.expectedTitle)) {
    throw new DataAccessError(409, 'PLAN_REVISION_CONFLICT', '计划已发生变化，未覆盖最新内容。')
  }
  const byChapter = await chapterPlanOrderingEnabled(userId, db)
  const metadata = await applyPlanMetadataPatch(db, userId, artifact.run.novelId!, artifact, patch, patch.content ?? artifact.content)

  if (typeof patch.saved === 'boolean') {
    metadata.savedAsPlan = patch.saved
  }

  if (typeof patch.position === 'number') {
    const { items, artifacts } = await readOrderedPlans(db, userId, artifact.run.novelId!, byChapter)
    const siblings = byChapter ? items : orderPlanFiles(artifacts.map(item => {
      const metadata = item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata) ? item.metadata : {}
      return { id: item.id, createdAt: item.createdAt.toISOString(), orderIndex: typeof metadata.planOrder === 'number' ? metadata.planOrder : null }
    }), [], false)
    const metadataById = new Map(artifacts.map(item => [item.id, item.metadata]))
    const currentIndex = siblings.findIndex((item) => item.id === artifact.id)
    if (currentIndex >= 0) {
      const [moved] = siblings.splice(currentIndex, 1)
      siblings.splice(Math.max(0, Math.min(patch.position - 1, siblings.length)), 0, moved)
      await Promise.all(siblings.map((item, index) => {
        if (item.id === artifact.id || byChapter && item.orderIndex === index + 1) return
        const previous = metadataById.get(item.id)
        const itemMetadata = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}
        return db.agentArtifact.update({
          where: { id: item.id },
          data: { metadata: { ...itemMetadata, planOrder: index + 1 } as Prisma.InputJsonValue },
        })
      }))
      metadata.planOrder = siblings.findIndex((item) => item.id === artifact.id) + 1
    }
  }

  const updated = await db.agentArtifact.updateMany({
    where: { id: artifact.id, updatedAt: artifact.updatedAt },
    data: {
      ...(typeof patch.title === 'string' ? { title: patch.title.slice(0, 160) || '未命名计划' } : {}),
      ...(typeof patch.content === 'string' ? { content: patch.content } : {}),
      metadata: metadata as Prisma.InputJsonValue,
    },
  })
  if (updated.count !== 1) throw new DataAccessError(409, 'PLAN_REVISION_CONFLICT', '计划已被并发修改，未覆盖作者内容。')
  return { item: (await readOrderedPlans(db, userId, artifact.run.novelId!, byChapter)).items.find(item => item.id === artifact.id)
    ?? toNovelPlanArtifact({ ...artifact, title: patch.title ?? artifact.title, content: patch.content ?? artifact.content, metadata: metadata as Prisma.JsonValue }) }
}
