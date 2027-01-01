import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { MAIN_RUN_FILTER } from '../agent/main-run-filter.js'
import type { LibraryQuery } from './catalog-query.js'

type Db = Prisma.TransactionClient
export const owned = (authorId: string) => ({ authorId, status: { not: 'archived' as const } })
export const visible = (userId: string) => ({
  userId, status: 'active' as const, spawnedFromRunId: null, novel: owned(userId),
})
export type Source =
  | { asset: 'material' | 'memory'; id: string; novelId: string; savedAt: number; setting?: true }
  | { asset: 'message' | 'files'; id: string; novelId: string; thread: string; digest: string }
  | { asset: 'task-history'; id: string; novelId: string; thread: string; digest: string; document?: string }
export type Dependency = Source | { novelId: string } & ({ sessionId: string } | { chapterId: string; savedAt: number } | { book: true })

export function sourceKey(ref: Dependency) {
  if ('asset' in ref) return JSON.stringify([ref.asset, ref.novelId, ref.id,
    ...('thread' in ref ? [ref.thread, ref.digest] : [ref.savedAt]),
    ...(ref.asset === 'memory' && ref.setting ? ['setting'] : []),
    ...(ref.asset === 'task-history' && ref.document ? [ref.document] : [])])
  if ('book' in ref) return 'b:' + ref.novelId
  if ('sessionId' in ref) return 's:' + ref.sessionId
  return 'c:' + ref.chapterId + ':' + ref.savedAt
}
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const completed = (userId: string) => ({
  ...MAIN_RUN_FILTER, userId, status: 'completed' as const, session: visible(userId), novel: owned(userId),
})

export function materialScope(owner: string, novelId?: string, kind?: LibraryQuery['materials']): Prisma.AgentArtifactWhereInput {
  const plan = { artifactType: 'chapterPlan' as const, metadata: { path: ['savedAsPlan'], equals: true } }
  const report = { artifactType: 'researchReport' as const }
  return {
    run: { ...completed(owner), novelId },
    OR: kind === 'plans' ? [plan] : kind === 'reports' ? [report] : [plan, report],
  }
}

export async function memoryScope(db: Db, owner: string, novelId: string): Promise<Prisma.ProjectMemoryEntryWhereInput> {
  return currentMemories(db, owner, novelId, { status: 'confirmed' })
}

async function currentMemories(db: Db, owner: string, novelId: string, status: Prisma.ProjectMemoryEntryWhereInput) {
  const { currentStoryMemoryWhere } = await import('../agent/story-memory.js')
  return { AND: [
    { novelId, novel: owned(owner), reviewStatus: { notIn: ['pending', 'rejected'] }, ...status },
    await currentStoryMemoryWhere(db, novelId),
  ] } satisfies Prisma.ProjectMemoryEntryWhereInput
}

// Studio's card editor includes generated cards. Keep the catalog's
// confirmed-only projection and its earlier receipts separate.
export function inkSettingScope(db: Db, owner: string, novelId: string) {
  return currentMemories(db, owner, novelId, { status: { in: ['confirmed', 'inferred'] } })
}

export async function filesFor(db: Db, userId: string, novelId: string, sessionId: string) {
  const { readSessionFileReferences } = await import('../agent/session-attachment-inventory.js')
  return readSessionFileReferences(db, { userId, novelId, sessionId })
}

// Re-resolve author access when sending, settling, quoting and replaying.
// The journal retains identities and revisions, never the underlying documents.
export async function readableAssets(db: Db, owner: string, sources: Source[], sessions: Map<string, string>) {
  const keys = new Set<string>()
  const history = sources.filter(s => s.asset === 'task-history')
  if (history.length) {
    const { verifyTaskHistory } = await import('./task-history.js')
    for (const key of await verifyTaskHistory(db, owner, history, sessions)) keys.add(key)
  }
  const materials = sources.filter(s => s.asset === 'material')
  if (materials.length) {
    const rows = await db.agentArtifact.findMany({
      where: { ...materialScope(owner), id: { in: materials.map(m => m.id) } },
      select: { id: true, updatedAt: true, run: { select: { novelId: true, session: { select: { novelId: true } } } } },
    })
    for (const { id, updatedAt, run } of rows) if (run.novelId === run.session.novelId) {
      keys.add(sourceKey({ asset: 'material', id, novelId: run.novelId, savedAt: updatedAt.getTime() }))
    }
  }
  for (const setting of [undefined, true] as const) {
    const memories = sources.filter(s => s.asset === 'memory' && s.setting === setting)
    for (const novelId of new Set(memories.map(m => m.novelId))) {
      const scope = setting ? inkSettingScope : memoryScope
      const ids = memories.filter(m => m.novelId === novelId).map(m => m.id)
      const rows = await db.projectMemoryEntry.findMany({
        where: { ...await scope(db, owner, novelId), id: { in: ids } },
        select: { id: true, updatedAt: true },
      })
      for (const { id, updatedAt } of rows) keys.add(sourceKey({ asset: 'memory', setting, id, novelId, savedAt: updatedAt.getTime() }))
    }
  }
  const messages = sources.filter(s => s.asset === 'message')
  if (messages.length) {
    const rows = await db.agentMessage.findMany({
      where: { role: 'assistant', id: { in: messages.map(m => m.id) }, run: completed(owner) },
      select: { id: true, parts: true, sessionId: true, run: { select: { sessionId: true, novelId: true } } },
    })
    for (const { id, sessionId, parts, run } of rows) if (run.sessionId === sessionId && sessions.get(sessionId) === run.novelId) {
      keys.add(sourceKey({ asset: 'message', id, novelId: run.novelId, thread: sessionId, digest: digest(parts) }))
    }
  }
  for (const ref of sources) if (ref.asset === 'files' && sessions.get(ref.thread) === ref.novelId) {
    const files = await filesFor(db, owner, ref.novelId, ref.thread)
    if (digest(files) === ref.digest) keys.add(sourceKey(ref))
  }
  return keys
}
