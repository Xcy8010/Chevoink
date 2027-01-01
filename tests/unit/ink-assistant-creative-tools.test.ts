import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { creativeTools } from '../../api/lib/ink-assistant/creative-tools.js'
import { creativeBridge } from '../../api/lib/ink-assistant/creative-storage.js'
import { prepareChapter, reviewChapter } from '../../api/lib/ink-assistant/creative-chapters.js'
import { readReleased, searchReleased } from '../../api/lib/ink-assistant/creative-public.js'
import type { ToolContext } from '../../api/lib/ink-assistant/tool-contract.js'
import { skillCatalog } from '../../api/lib/agent/skills/index.js'
import * as skills from '../../api/lib/agent/skills/service.js'

const mocks = vi.hoisted(() => ({ access: vi.fn(async () => '雾港'), continuity: vi.fn() }))
vi.mock('../../api/lib/ink-assistant/content-access.js', () => ({
  contentAccess: mocks.access,
  inTransaction: (db: PrismaClient, write: boolean, run: (db: PrismaClient) => unknown) => {
    expect(write).toBe(false)
    return run(db)
  },
}))
vi.mock('../../api/lib/agent/writing-continuity-reference.js', () => ({ readWritingContinuityReference: mocks.continuity }))

const book = '雾港'
const row = { id: 'one', title: '灯塔', orderIndex: 1, revision: 2, content: '只写了两个字：“明天见”。', updatedAt: new Date(10000) }
function fixture() {
  const inspect = vi.fn().mockResolvedValue({ book, data: { title: '灯塔' }, refs: [{ chapterId: 'one', savedAt: 10000 }] })
  const read = vi.fn()
  const search = vi.fn().mockResolvedValue([{ novelId: 'public', title: '公海' }])
  const accountAllowed = vi.fn().mockResolvedValue(true)
  const entry = { dependencies: [], readTools: [] }
  const ctx = { owner: 'user', action: { novelId: 'own', sessionId: 'session' }, runtime: {}, entry,
    studio: { booksNamed: vi.fn().mockResolvedValue(['own']), accountAllowed, creative: { inspect, read, search } } } as unknown as ToolContext
  const call = (name: string, args: object) => creativeTools.find(t => t.definition.function.name === name)!.run(ctx, args)
  return { accountAllowed, inspect, read, search, call, entry }
}
describe('小墨直接评阅、承接和阅读', () => {
  it.each([
    ['quality_report_get', { orderIndex: 1, analyze: true }, ['quality_report_get', 'chapter_read', 'quality_analyze']],
    ['chapter_bridge_get', { orderIndex: 2 }, ['chapter_bridge_get', 'chapter_read']],
    ['skill_catalog', { phase: 'draft' }, ['skill_catalog']],
    ['skill_load', { skillId: 'a', phase: 'draft' }, ['skill_load', 'skill_catalog']],
  ] as const)('binds owner, book, session and permission receipts for %s', async (name, options, permissions) => {
    const f = fixture()
    expect(await f.call(name, { current: true, ...options })).toEqual({ data: { book, title: '灯塔' } })
    expect(f.accountAllowed).toHaveBeenCalledWith('user', ['account_novels', ...permissions])
    expect(f.entry.readTools).toEqual(['account_novels', ...permissions])
    expect(f.inspect).toHaveBeenCalledWith({ owner: 'user', novelId: 'own', sessionId: 'session' }, expect.objectContaining({ name, ...options }))
    expect(f.entry.dependencies).toContainEqual({ novelId: 'own', chapterId: 'one', savedAt: 10000 })
    f.accountAllowed.mockResolvedValue(false)
    expect((await f.call(name, { book, ...options })).status).toBe('failed')
    expect((await f.call(name, { book, ...options, runId: 'other' })).status).toBe('failed')
    expect(f.inspect).toHaveBeenCalledTimes(1)
  })
  it('reads the actual current version and runs local quality checks without trusting stale evidence', async () => {
    const hash = (s: string) => createHash('sha256').update(s).digest('hex')
    const report = { status: 'needs_repair', chapterRevision: 2, deterministicMetrics: { independentCheck: 'complete', contentHash: hash(row.content) },
      findings: [{ startOffset: 0, endOffset: 2, evidenceExcerpt: '只写', evidenceHash: hash('只写'), explanation: '核对引文', suggestion: '对照字数' }] }
    const tx = { chapter: { findFirst: vi.fn(async () => row) }, chapterQualityReport: { findFirst: vi.fn(async () => report) } } as unknown as Prisma.TransactionClient
    const check = () => reviewChapter(tx, 'user', 'own', 1, 1, true)
    expect((await check())?.data).toMatchObject({ currentReport: 'needs_repair', localMetrics: { quoteLengthChecks: [expect.stringContaining('3个汉字')] },
      findings: [expect.objectContaining({ source: 'report', evidence: '只写' })] })
    report.findings[0].evidenceHash = 'wrong'
    expect((await check())?.data.currentReport).toBeNull()
    report.findings[0].evidenceHash = hash('只写')
    report.deterministicMetrics.contentHash = 'stale'
    expect((await check())?.data.currentReport).toBeNull()
    expect((await reviewChapter(tx, 'user', 'own', 1, 1, false))?.data.localMetrics).toBeUndefined()
  })
  it('checks source chapter versions before returning inherited terminal facts', async () => {
    const tx = { chapter: { findMany: vi.fn(async () => [row]) } } as unknown as Prisma.TransactionClient
    const context = (revision: number) => ({ facts: [{ field: 'location', claim: '仍在港口', preserved: true, sources: [{ chapterId: row.id, revision }] }] })
    mocks.continuity.mockResolvedValueOnce(context(2)).mockResolvedValueOnce(context(1))
    expect((await prepareChapter(tx, 'user', 'own', 2, 1))?.data).toMatchObject({ previous: { ending: row.content },
      carriedFacts: [{ claim: '仍在港口', preserved: true, sourceOrders: [1] }] })
    expect(await prepareChapter(tx, 'user', 'own', 2, 1)).toBeUndefined()
    expect(await prepareChapter(tx, 'user', 'own', 4, 1)).toBeUndefined()
  })
  it('loads only an enabled published skill version from this novel, with no run identity', async () => {
    const db = {} as PrismaClient
    const bridge = creativeBridge(db)
    const scope = { owner: 'user', novelId: 'own' }
    const skill = skillCatalog[0]
    const selected = { id: skill.id, version: skill.version, active: true, enabled: true, name: skill.name, hash: skill.version, stamp: undefined }
    const shelf = vi.spyOn(skills, 'readNovelSkillShelf').mockResolvedValue([selected])
    const enabled = vi.spyOn(skills, 'resolveEnabledRuntimeSkills').mockResolvedValue([skill])
    const load = () => bridge.inspect(scope, { name: 'skill_load', phase: skill.phases[0], freedom: 'balanced', offset: 0, skillId: skill.id })
    try {
      expect((await bridge.inspect(scope, { name: 'skill_catalog', page: 1 }))?.data).toMatchObject({ skills: [{ skillId: skill.id }] })
      expect((await load())?.data).toMatchObject({ content: expect.stringContaining(skill.id) })
      expect(enabled).toHaveBeenCalledWith('user', 'own', undefined, db)
      selected.enabled = false
      expect(await load()).toBeUndefined()
      selected.enabled = true
      selected.version = 'retired'
      expect(await load()).toBeUndefined()
    } finally { shelf.mockRestore(); enabled.mockRestore() }
  })
  it('searches only public books and projects release snapshots rather than mutable draft bodies', async () => {
    const findMany = vi.fn(async () => [])
    const findFirst = vi.fn(async () => ({ publishedTitle: '原题', publishedContent: '公开版', publishedRevision: 2, content: '未发布的改动' }))
    const db = { novel: { findMany }, chapter: { findFirst } } as unknown as Prisma.TransactionClient
    await searchReleased(db, '公海')
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ visibility: 'public',
      status: { in: ['published', 'completed'] }, chapters: { some: expect.objectContaining({ visibility: 'public', status: 'published', OR: expect.any(Array) }) } }) }))
    const data = await readReleased(db, { novelId: 'public', chapterId: 'c' })
    expect(data).toEqual({ novelId: 'public', chapterId: 'c', title: '原题', content: '公开版', revision: 2 })
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      id: 'c', novelId: 'public', visibility: 'public', status: 'published', novel: expect.objectContaining({ visibility: 'public' }),
      OR: [{ publishedAt: null }, { publishedAt: { lte: expect.any(Date) } }],
    }), select: { publishedContent: true, publishedTitle: true, publishedRevision: true } }))
  })
  it('requires actual search and directory results, limits both operations, refuses stale pagination and revoked access', async () => {
    const { call, read, search, accountAllowed } = fixture()
    const book = { novelId: 'public' }
    const chapter = { ...book, chapterId: 'c' }
    const open = (args: object) => call('platform_novel_read', args)
    expect((await open(book)).status).toBe('failed')
    for (let i = 0; i < 6; i++) await call('platform_novel_search', { query: '公海' })
    expect(search).toHaveBeenCalledTimes(5)
    expect((await open(chapter)).status).toBe('failed')
    expect(read).not.toHaveBeenCalled()
    read.mockResolvedValueOnce({ ...book, chapters: [{ chapterId: 'c', title: '灯塔' }] })
      .mockResolvedValueOnce({ ...chapter, title: '灯塔', revision: 2, content: '真的原文', nextOffset: 4 })
      .mockResolvedValueOnce({ ...chapter, title: '灯塔', revision: 3, content: '新版本' })
      .mockResolvedValue({ ...book, chapters: [] })
    await open(book)
    expect((await open(chapter)).data).toMatchObject({ content: '真的原文' })
    expect((await open({ ...chapter, offset: 4 })).status).toBe('failed')
    accountAllowed.mockResolvedValueOnce(false)
    expect((await open(book)).status).toBe('failed')
    expect(read).toHaveBeenCalledTimes(3)
    for (let i = 0; i < 9; i++) await open(book)
    expect(read).toHaveBeenCalledTimes(8)
  })
})
