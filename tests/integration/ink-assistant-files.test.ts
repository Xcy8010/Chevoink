import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, unlink, rmdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({ model: vi.fn() }))
vi.mock('../../api/lib/ai-service.js', async original => ({ ...await original<typeof import('../../api/lib/ai-service.js')>(), chatWithTools: fake.model }))
vi.mock('../../api/lib/novel-import/model-router.js', async original => ({ ...await original<typeof import('../../api/lib/novel-import/model-router.js')>(), resolveImportModelRoute: async () => ({ runtime: { tier: 'basic', modelName: 'isolated-fake', provider: 'compatible', contextWindowTokens: 128000, multiplierBps: 10000 }, route: { kind: 'basic', modelName: 'isolated-fake', fingerprint: 'b'.repeat(64), reasoningEffort: 'low' } }) }))
import app from '../../api/app.js'
import { prisma } from '../../api/lib/prisma.js'
import { buildSessionTokens } from '../../api/lib/auth-session.js'
import { verifyTestDatabase } from '../support/database-preflight.js'
import { isTestDatabaseRequired } from '../support/database-availability.js'
import { buildNovelExportZip } from '../../api/lib/export-service.js'
import { JSZip, zipFiles } from '../unit/novel-import-parser.fixtures.js'
const available = await verifyTestDatabase(isTestDatabaseRequired())
const userId = randomUUID(), novelId = randomUUID()
const cookie = `chevoink_session=${buildSessionTokens(userId, 0).accessToken}`
const base = `/api/novels/${novelId}/imports`
let directory = ''
beforeAll(async () => {
  if (!available) return
  directory = await mkdtemp(path.join(os.tmpdir(), 'import-ai-fixture-'))
  vi.stubEnv('NOVEL_IMPORT_STORAGE_DIR', directory); vi.stubEnv('NOVEL_IMPORT_ENABLED', 'true')
  await prisma.user.create({ data: { id: userId, nickname: 'AI-isolated-test', passwordHash: 'fixture' } })
  await prisma.novel.create({ data: { id: novelId, authorId: userId, title: '测试', summary: '', slug: randomUUID(), visibility: 'private' } })
})
afterAll(async () => {
  if (available) {
    await prisma.memoryExtractionJob.deleteMany({ where: { novelId } })
    await prisma.agentArtifact.deleteMany({ where: { run: { userId, novelId } } })
    await prisma.projectMemoryEntry.deleteMany({ where: { novelId } })
    await prisma.aiUsageLog.deleteMany({ where: { userId } })
    await prisma.agentRun.deleteMany({ where: { userId, novelId } })
    await prisma.agentSession.deleteMany({ where: { userId, novelId } })
    await prisma.chapter.deleteMany({ where: { novelId, authorId: userId } })
    await prisma.volume.deleteMany({ where: { novelId } })
    await prisma.novel.deleteMany({ where: { id: novelId, authorId: userId } })
    await prisma.user.deleteMany({ where: { id: userId } })
    const files = directory ? await readdir(directory) : []
    for (const filename of files) {
      if (!/^[a-f0-9-]{36}\.blob$/.test(filename)) throw new Error('Unexpected fixture file')
      await unlink(path.join(directory, filename))
    }
    await prisma.novelImportGarbage.deleteMany({ where: { storageKey: { in: files } } })
    if (directory) await rmdir(directory)
  }
  vi.unstubAllEnvs(); await prisma.$disconnect()
})
describe.skipIf(!available)('小墨文件入口复用创作区导入和导出', () => {
  it('按原件分流章节、计划、人物和世界观，导出一章不会夹带其他内容', async () => {
    fake.model.mockResolvedValue({ content: JSON.stringify({ chapters: [] }), finishReason: 'stop' })
    const post = (url: string, body: object) => request(app).post(base + url).set('Cookie', cookie).send(body)
    const pre = await post('/preflight', { appendOnly: true })
    expect(pre.status).toBe(200)
    const create = await post('', { intentId: pre.body.data.intentId, replaceUnfinished: false })
    expect(create.status, JSON.stringify(create.body)).toBe(200)
    const id = create.body.data.jobId as string
    const source = zipFiles({
      '海港/正文/第一章 灯塔.txt': '第一章 灯塔\n苏禾捡到了船票。',
      '海港/正文/第二章 船坞.txt': '第二章 船坞\n晨雾笼罩浮桥。',
      '海港/计划/全书大纲.md': '寻回失散的家人。',
      '海港/角色卡/角色卡-苏禾.txt': '苏禾是守灯人。',
      '海港/世界观/世界观-群岛.txt': '潮汐由风铃控制。',
    })
    expect((await request(app).put(`${base}/${id}/source?filename=work.zip`).set('Cookie', cookie).type('application/octet-stream').send(source)).status).toBe(200)
    expect((await post('/' + id + '/analyze', {})).status).toBe(200)
    const read = () => prisma.novelImportJob.findUniqueOrThrow({ where: { id } })
    await vi.waitFor(async () => expect(['ready', 'needs_review']).toContain((await read()).status), { timeout: 10000 })
    const status = await request(app).get(base + '/' + id).set('Cookie', cookie)
    expect(status.status).toBe(200)
    const { targetHash, sourceHash, manifestHash } = status.body.data
    const result = await post('/' + id + '/direct', { targetHash, sourceHash, manifestHash })
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    const chapters = await prisma.chapter.findMany({ where: { novelId }, orderBy: { orderIndex: 'asc' } })
    expect(chapters).toHaveLength(2)
    const cards = await prisma.projectMemoryEntry.findMany({ where: { novelId } })
    expect(cards).toEqual(expect.arrayContaining([
      expect.objectContaining({ memoryType: 'characterCard', content: expect.stringContaining('守灯人') }),
      expect.objectContaining({ memoryType: 'worldbuilding', content: expect.stringContaining('风铃') }),
    ]))
    expect(await prisma.agentArtifact.count({ where: { run: { novelId }, artifactType: 'chapterPlan', content: { contains: '家人' } } })).toBe(1)
    const resultZip = await buildNovelExportZip(userId, novelId, { includeChapters: true, includeCatalog: false,
      includeInfo: false, includePlans: false, includeMemories: false, chapterIds: [chapters[0].id] })
    const archive = await JSZip.loadAsync(resultZip.buffer)
    const entries = Object.values(archive.files).filter(item => !item.dir)
    expect(entries).toHaveLength(1)
    const content = await entries[0].async('string')
    expect(content).toContain('船票')
    expect(content).not.toMatch(/浮桥|家人|守灯人|风铃/u)
  }, 30000)
})
