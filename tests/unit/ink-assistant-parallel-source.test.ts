import type { Prisma, PrismaClient } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { inJournal } from '../../api/lib/ink-assistant/read-scope.js'
import { readParallelSource, sourceSchema, type ParallelSource } from '../../api/lib/ink-assistant/parallel-source.js'

const checks = vi.hoisted(() => ({ access: vi.fn(), allowed: vi.fn() }))
vi.mock('../../api/lib/ink-assistant/content-access.js', () => ({ contentAccess: checks.access }))
vi.mock('../../api/lib/ink-assistant/account-context.js', () => ({ accountToolsAllowed: checks.allowed }))
vi.mock('../../api/lib/agent/story-memory.js', () => ({ currentStoryMemoryWhere: () => ({ status: { not: 'invalid' } }) }))

const target = { novelId: 'novel', sessionId: 'session' }
const row = { id: 'private-id', updatedAt: new Date('2025-09-15'), title: '收报', content: '船靠岸了。' }
const chapter = { ...row, revision: 2 }
const card = { ...row, memoryType: 'characterCard', title: '林舟', content: '海员。', version: 2, status: 'inferred',
  reviewStatus: 'unreviewed', sourceChapterId: null, evidence: [], profileTracked: false, profileChanges: [] }

function fake() {
  const tx = {
    novel: { findFirst: vi.fn(async () => ({ title: '雾港', manuscriptRevision: 4 })) },
    chapter: { findMany: vi.fn().mockResolvedValue([chapter]) },
    agentArtifact: { findMany: vi.fn().mockResolvedValue([{ ...row, title: '开篇', content: '首章抵达。' }]) },
    projectMemoryEntry: { findMany: vi.fn().mockResolvedValue([card]) },
    storyProfileChange: { findMany: vi.fn() },
  }
  const db = { $transaction: vi.fn(fn => fn(tx)) } as unknown as PrismaClient
  const read = (input: ParallelSource) => readParallelSource(db, 'owner', target, input)
  return { db, tx, read }
}

beforeEach(() => {
  checks.access.mockReset().mockResolvedValue('雾港')
  checks.allowed.mockReset().mockResolvedValue(true)
})

describe('每个小墨子任务只读取原先指定的资料', () => {
  it.each([{}, { page: 2 }, { chapterOrder: 0 }, { chapterOrder: 1.5 }, { character: ' ' }, { history: true },
    { character: '林舟', owner: 'other' }, { chapterOrder: 1, page: 2, world: '海港' },
    { chapterOrder: 1, character: '林舟', world: '海港', location: '工棚', item: '吊车' },
  ])('refuses an invalid or overbroad request before opening a transaction (%j)', async input => {
    expect(sourceSchema.safeParse(input).success).toBe(false)
    const { db, read } = fake()
    await expect(read(input as ParallelSource)).rejects.toMatchObject({ code: 'PARALLEL_SOURCE_UNAVAILABLE' })
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('binds the existing journal, owner, active session and exactly one chapter without internal ids', async () => {
    const { db, tx, read } = fake()
    const result = await inJournal(db, tx as unknown as Prisma.TransactionClient, () => read({ chapterOrder: 2 }))
    expect(db.$transaction).not.toHaveBeenCalled()
    expect(checks.access).toHaveBeenCalledExactlyOnceWith(tx, 'owner', 'novel', 'session', { mode: 'build', tools: ['chapter_read'] })
    expect(tx.chapter.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      authorId: 'owner', orderIndex: 2, novelId: 'novel', archivedAt: null,
    }) }))
    expect(result.readTools).toEqual(['account_novels', 'chapter_read'])
    expect(JSON.parse(result.data)).toEqual({ chapter: { order: 2, page: 1, title: '收报', content: '船靠岸了。' } })
    expect(tx.agentArtifact.findMany).not.toHaveBeenCalled()
    expect(tx.projectMemoryEntry.findMany).not.toHaveBeenCalled()
    expect(result.version).toMatch(/^[a-f0-9]{64}$/)
  })

  it('never reads chapters or a shelf just because a plan was requested and stamps the full original', async () => {
    const { tx, read } = fake()
    const prefix = '潮'.repeat(4799)
    const plan = { ...row, title: '开篇', content: prefix + '🌊回港' }
    tx.agentArtifact.findMany.mockResolvedValue([plan])
    const a = await read({ planTitle: '开篇' })
    const b = await read({ planTitle: '开篇', page: 2 })
    expect(JSON.parse(a.data).plan.content + JSON.parse(b.data).plan.content).toBe(plan.content)
    tx.agentArtifact.findMany.mockResolvedValue([{ ...plan, content: prefix + '🌊离港' }])
    const c = await read({ planTitle: '开篇' })
    expect(c.data).toBe(a.data)
    expect(c.version).not.toBe(a.version)
    expect(tx.chapter.findMany).not.toHaveBeenCalled()
    expect(tx.projectMemoryEntry.findMany).not.toHaveBeenCalled()
  })

  it('projects public character sections only, never private author knowledge, dialogue history or profile ids', async () => {
    const { read, tx } = fake()
    tx.projectMemoryEntry.findMany.mockResolvedValue([{ ...card, profileTracked: true, content: '海员。\n\n## 隐情\n密令' }])
    tx.storyProfileChange.findMany.mockResolvedValue([
      { memoryId: card.id, section: '', body: '海员。', chapterId: null, restricted: false, knownBy: [] },
      { memoryId: card.id, section: '隐情', body: '密令', chapterId: null, restricted: true, knownBy: [] },
    ])
    const result = await read({ character: '林舟' })
    expect(JSON.parse(result.data)).toEqual({ character: { page: 1, title: '林舟', content: '海员。', status: 'inferred' } })
    expect(result.readTools).toEqual(['account_novels', 'memory_search'])
    expect(tx.projectMemoryEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: [{ title: '林舟', memoryType: 'characterCard' }] }),
    }))
  })

  it('rejects missing, ambiguous, stale and sensitive sources without returning other material', async () => {
    const { read, tx } = fake()
    const group = { chapterOrder: 2, character: '林舟' }
    for (const rows of [[], [card, card], [{ ...card, memoryType: 'authorProfile' }], [{ ...card, title: '他人' }],
      [{ ...card, content: 'reader@example.org' }], [{ ...card, evidence: [{ sourceId: chapter.id, revision: 1 }] }]]) {
      tx.projectMemoryEntry.findMany.mockResolvedValueOnce(rows)
      await expect(read(group)).rejects.toMatchObject({ code: 'PARALLEL_SOURCE_UNAVAILABLE' })
    }
  })

  it('checks every required permission before touching prose or plans', async () => {
    const { read, tx } = fake()
    checks.allowed.mockResolvedValueOnce(false)
    await expect(read({ chapterOrder: 2, planTitle: '开篇' })).rejects.toMatchObject({ code: 'PARALLEL_SOURCE_UNAVAILABLE' })
    expect(checks.access).not.toHaveBeenCalled()
    checks.access.mockRejectedValueOnce(new Error('denied'))
    await expect(read({ chapterOrder: 2, planTitle: '开篇' })).rejects.toThrow('denied')
    expect(tx.chapter.findMany).not.toHaveBeenCalled()
    expect(tx.agentArtifact.findMany).not.toHaveBeenCalled()
  })
})
