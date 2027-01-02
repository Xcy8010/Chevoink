import { createHash } from 'node:crypto'
import type { z } from 'zod'
import type { MemoryGraphProposal } from '../agent/memory-graph-proposal.js'
import { activeChapterScope } from '../data/internal.js'
import type { Prisma, PrismaClient, ProjectMemoryEntry } from '@prisma/client'
import { storyMemoryTypeSchema } from '../agent/memory-tool-parameters.js'
import { DataAccessError } from '../prisma.js'
import { digest, inkSettingScope } from './catalog-access.js'

// Volume summaries have their own source/revision
// requirements. Personalization is never a work setting.
export const settingType = storyMemoryTypeSchema.exclude(['authorProfile', 'stylePreference', 'volumeSummary'])
// saveStoryMemory invalidates this derived rollup on every card revision.
// It must never become a dependency of the receipt for that same revision.
const systemBible = { memoryType: 'storyBible', title: '故事圣经（系统增量）' } as const
export type InkStoredSetting = Pick<ProjectMemoryEntry, 'id' | 'memoryType' | 'title' | 'content' | 'aliases' |
  'importance' | 'version' | 'status' | 'reviewStatus' | 'sourceChapterId'> & {
    updatedAt: string; graphRequired?: 'event' | 'relation'
    sourceOrderIndex?: number; sourceHash?: string; staleSources?: string[]; staleSourceOrders?: number[]
  }
export type InkSettingDraft = {
  memoryType: z.infer<typeof settingType>; title: string; content: string; importance?: number; section?: string
  memoryId?: string; expectedVersion?: number; expectedUpdatedAt?: string; expectedContentHash?: string; expectedSourceHash?: string
  expectedBookTitle: string; turnId: string; graph?: MemoryGraphProposal; authorOnly?: true
  source?: { id: string; revision: number; orderIndex: number; quote?: string }
}

export async function savedSettings(tx: Prisma.TransactionClient, owner: string, novelId: string, id?: string, limit?: number): Promise<InkStoredSetting[]> {
  const { projectStoryMemoryAt } = await import('../agent/story-profile.js')
  const rows = await tx.projectMemoryEntry.findMany({
    ...(limit && { take: limit }),
    where: { ...await inkSettingScope(tx, owner, novelId), id, memoryType: { in: settingType.options },
      NOT: { OR: [systemBible, { memoryType: 'chapterSummary', title: { startsWith: '章节:' } }] } },
    select: { id: true, title: true, content: true, memoryType: true, importance: true, version: true, status: true,
      aliases: true, reviewStatus: true, profileTracked: true, sourceChapterId: true, updatedAt: true, graphProposal: true,
      evidence: { where: { sourceType: 'chapter' }, select: { sourceId: true, revision: true } },
      profileChanges: { where: { chapterId: { not: null } }, select: { chapterId: true }, distinct: ['chapterId'] },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
  })
  // Use the same current chapter projection as the Studio card editor.
  const projected = await projectStoryMemoryAt(tx, novelId, rows, {})
  // A tracked profile stores chapter bindings on its sections instead of
  // sourceChapterId. Chapter edits can invalidate those facts without
  // changing either the memory's version or its projected Markdown.
  const sources = projected.map(row => {
    const ids = new Set(row.profileChanges.flatMap(change => change.chapterId ? [change.chapterId] : []))
    if (row.sourceChapterId) ids.add(row.sourceChapterId)
    if (!ids.size) for (const e of row.evidence) ids.add(e.sourceId)
    return [...ids].sort()
  })
  const ids = [...new Set(sources.flat())]
  const chapters = ids.length ? await tx.chapter.findMany({
    where: { ...activeChapterScope(novelId), authorId: owner, id: { in: ids } },
    select: { id: true, orderIndex: true, revision: true },
  }) : []
  const byId = new Map(chapters.map(c => [c.id, c]))
  return projected.map(({ updatedAt, graphProposal, evidence, profileChanges, ...row }, i): InkStoredSetting => {
    const item: InkStoredSetting = { ...row, updatedAt: updatedAt.toISOString() }
    if (graphProposal !== null) {
      if (row.memoryType === 'relationshipState') item.graphRequired = 'relation'
      if (row.memoryType === 'timelineEvent') item.graphRequired = 'event'
    }
    if (sources[i].length) {
      const source = sources[i].map(id => byId.get(id))
      item.sourceHash = digest(source)
      item.sourceOrderIndex = source.reduce((order, chapter) => Math.max(order, chapter?.orderIndex ?? 0), 0)
      item.staleSources = sources[i].filter(id => {
        const chapter = byId.get(id)
        if (!chapter) return !profileChanges.length
        const versions = evidence.filter(e => e.sourceId === id && e.revision !== null)
        return versions.length > 0 && !versions.some(e => e.revision === chapter.revision)
      })
      if (item.staleSources.length) item.staleSourceOrders = item.staleSources.flatMap(id => byId.get(id)?.orderIndex ?? [])
    }
    return item
  })
}

export async function readSettings(db: PrismaClient, owner: string, novelId: string, sessionId?: string, background?: boolean) {
  const { contentAccess, inTransaction } = await import('./content-access.js')
  return inTransaction(db, false, async tx => {
    await contentAccess(tx, owner, novelId, sessionId, { mode: 'build', tools: ['memory_search'] })
    return savedSettings(tx, owner, novelId, undefined, background ? 48 : undefined)
  })
}

async function evidenceFor(tx: Prisma.TransactionClient, owner: string, novelId: string, draft: InkSettingDraft) {
  const { source } = draft
  if (!source) return { sourceType: 'artifact' as const, sourceId: 'ink-setting:' + digest(draft.turnId).slice(0, 48), confidence: 0.5 }
  const chapter = await tx.chapter.findFirst({
    where: { ...activeChapterScope(novelId), id: source.id, authorId: owner, revision: source.revision, orderIndex: source.orderIndex },
    select: { content: true },
  })
  const conflict = new DataAccessError(409, 'MEMORY_SOURCE_REQUIRED', '来源章节或引文已变化，请重新核对。')
  if (!chapter) throw conflict
  const evidence = { sourceType: 'chapter' as const, sourceId: source.id, revision: source.revision, confidence: 0.8 }
  if (!source.quote) return evidence
  const start = chapter.content.indexOf(source.quote)
  if (start < 0 || chapter.content.indexOf(source.quote, start + 1) >= 0) throw conflict
  return { ...evidence, span: { start, end: start + source.quote.length, quoteHash: createHash('sha256').update(source.quote).digest('hex') } }
}

export async function saveSetting(db: PrismaClient, owner: string, novelId: string, draft: InkSettingDraft, sessionId?: string) {
  const { contentAccess, inTransaction } = await import('./content-access.js')
  const { findAvailableStoryMemory, saveStoryMemory } = await import('../agent/story-memory.js')
  return inTransaction(db, true, async tx => {
    const tools = ['memory_search', 'memory_save']
    if (draft.graph) tools.push(draft.graph.kind === 'relation' ? 'memory_relation_save' : 'memory_event_save')
    if (draft.source) tools.push('chapter_read')
    await contentAccess(tx, owner, novelId, sessionId, { mode: 'build', tools, draft })
    const { memoryId, memoryType, section, expectedVersion, expectedUpdatedAt, expectedContentHash } = draft
    const title = draft.title.trim()
    const content = draft.content.trim()
    const conflict = new DataAccessError(409, 'CONTENT_REVISION_CONFLICT', '请核对同名资料、原卡和最新版本，未写入。')
    if (!settingType.safeParse(memoryType).success || !content || !title || title.length > 160 ||
        memoryType === systemBible.memoryType && title === systemBible.title ||
        memoryType === 'chapterSummary' && (!draft.source || title.startsWith('章节:')) || draft.graph && (section || draft.authorOnly ||
          memoryType !== (draft.graph.kind === 'event' ? 'timelineEvent' : 'relationshipState'))) throw conflict
    const evidence = await evidenceFor(tx, owner, novelId, draft)
    // saveStoryMemory normally upserts by title or alias, including cards
    // outside the companion's read scope. Check under the same writer locks.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`memory:${novelId}`}, 0))::text`
    let before: InkStoredSetting | undefined
    if (memoryId !== undefined) {
      if (!memoryId) throw conflict
      ;[before] = await savedSettings(tx, owner, novelId, memoryId)
      if (!before || before.memoryType !== memoryType || before.title !== title || before.version !== expectedVersion ||
          before.updatedAt !== expectedUpdatedAt || digest(before.content) !== expectedContentHash) throw conflict
      if (before.status === 'confirmed' || before.reviewStatus === 'accepted') {
        throw new DataAccessError(409, 'AUTHOR_SCOPE_PROTECTED', '该资料已经作者确认，不能自动覆盖。')
      }
      if (before.graphRequired && before.graphRequired !== draft.graph?.kind) {
        throw new DataAccessError(409, 'MEMORY_GRAPH_REQUIRED', '请沿用原卡的图谱类型和结构，未改动关系或事件。')
      }
      if (before.sourceHash !== draft.expectedSourceHash) throw conflict
      if (before.sourceHash) {
        const { source } = draft
        const missing = new DataAccessError(409, 'MEMORY_SOURCE_REQUIRED', '请核对来源章，纠正旧章时提供该章原小节与当前唯一引文。')
        if (!source) throw missing
        const stale = before.staleSources ?? []
        const correcting = stale.includes(source.id)
        if (stale.length && (!correcting || !source.quote || content === before.content)) throw missing
        if (source.orderIndex < (before.sourceOrderIndex ?? 0) || stale.length > 1) {
          // Only an actual change to a section at the invalidated chapter
          // can be backdated. Never replay the whole latest profile there.
          if (!correcting || !section) throw missing
          const prior = await tx.storyProfileChange.findFirst({
            where: { memoryId, chapterId: source.id, section }, orderBy: { id: 'desc' }, select: { body: true },
          })
          if (!prior || prior.body === null || prior.body === content) throw missing
        }
      }
      if (!draft.source && !draft.graph && !draft.authorOnly && !section && before.content === content && (draft.importance ?? before.importance) === before.importance) return before
    } else if (section || expectedVersion !== undefined || expectedUpdatedAt !== undefined || expectedContentHash !== undefined || draft.expectedSourceHash !== undefined ||
        await findAvailableStoryMemory(tx, { novelId, memoryType, title, sourceChapterId: draft.source?.id })) throw conflict

    const graph = draft.graph
    if (graph?.kind === 'relation') {
      if (title !== `${graph.fromName}→${graph.toName}:${graph.relationType}`) throw conflict
      const prior = await tx.entityRelation.findFirst({
        where: { fromEntity: { novelId, entityType: 'character', canonicalName: graph.fromName },
          toEntity: { novelId, entityType: 'character', canonicalName: graph.toName },
          relationType: graph.relationType, validFrom: graph.validFrom ?? null }, select: { sourceId: true },
      })
      if (prior && prior.sourceId !== memoryId) throw conflict
    }
    const result = await saveStoryMemory({
      userId: owner, novelId, title, content, memoryType, memoryId, section, sourceChapterId: draft.source?.id ?? before?.sourceChapterId,
      graphProposal: graph, knownBy: draft.authorOnly ? [] : undefined,
      importance: draft.importance ?? before?.importance ?? (graph ? 75 : 70),
      layer: ['novelSummary', 'storyBible', 'continuityRule'].includes(memoryType) ? 'L3' :
        ['chapterSummary', 'storyArc', 'sceneState', 'relationshipState'].includes(memoryType) ? 'L2' : 'L1',
      status: 'inferred', confidence: evidence.confidence, explicitSave: true, evidence,
    }, tx)
    // Reject a title-based upsert that targeted a different card.
    if (memoryId ? result.id !== memoryId : result.action !== 'created') throw conflict
    const [item] = await savedSettings(tx, owner, novelId, result.id)
    if (!item || item.title !== title) throw conflict
    return item
  })
}
