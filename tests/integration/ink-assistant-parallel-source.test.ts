import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { readParallelSource } from '../../api/lib/ink-assistant/parallel-source.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'

describe.runIf(available)('小墨并行分析的受限原件', () => {
  it('isolates exact targets, tracks revision changes, rejects mismatched sessions and refuses partial data after revocation', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    const other = await manuscript(owner, '另一部作品。')
    const session = await prisma.agentSession.create({ data: { novelId, userId: owner, title: '阅读核对', sandboxMode: 'read_only' } })
    const target = { novelId, sessionId: session.id }
    const studio = studioBridge(prisma)
    const expectedBookTitle = '雾港来信'
    await studio.saveSetting!(owner, novelId, { expectedBookTitle, turnId: 'synthetic', title: '灯塔法则', memoryType: 'worldbuilding', content: '熄灯即禁航。' })
    await studio.saveSetting!(owner, novelId, { expectedBookTitle, turnId: 'synthetic', title: '林舟', memoryType: 'characterCard', content: '林舟是海员。' })
    await studio.savePlan!(owner, novelId, { expectedBookTitle, title: '归航大纲', planKind: 'outline', content: '穿过风暴。' })
    const counts = async () => [await prisma.agentRun.count({ where: { novelId } }), await prisma.projectMemoryEntry.count({ where: { novelId } }),
      await prisma.agentArtifact.count({ where: { run: { novelId } } }), await prisma.aiUsageLog.count({ where: { userId: owner } })]
    const before = await counts()
    const source = { chapterOrder: 1, planTitle: '归航大纲', character: '林舟', world: '灯塔法则' }
    const get = () => readParallelSource(prisma, owner, target, source)
    const result = await get()
    expect(JSON.parse(result.data)).toMatchObject({ chapter: { content: first.content, order: 1 }, plan: { content: '穿过风暴。' },
      character: { content: '林舟是海员。' }, world: { content: '熄灯即禁航。' } })
    expect(result.data).not.toContain(second.content)
    expect(result.data).not.toContain(novelId)
    expect(result.data).not.toContain(owner)
    expect(result.readTools).toEqual(['account_novels', 'chapter_read', 'plan_read', 'memory_search'])
    expect((await get()).version).toBe(result.version)
    await prisma.chapter.update({ where: { id: first.id }, data: { revision: { increment: 1 } } })
    expect((await get()).version).not.toBe(result.version)
    await expect(readParallelSource(prisma, owner, { ...target, novelId: other.novelId }, { chapterOrder: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(readParallelSource(prisma, owner, target, { ...source, world: '不存在' })).rejects.toMatchObject({ code: 'PARALLEL_SOURCE_UNAVAILABLE' })
    await prisma.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'memory_search', permission: 'deny' }] } })
    await expect(get()).rejects.toMatchObject({ code: 'PARALLEL_SOURCE_UNAVAILABLE' })
    expect(JSON.parse((await readParallelSource(prisma, owner, target, { chapterOrder: 1 })).data)).toMatchObject({ chapter: { content: first.content } })
    expect(await counts()).toEqual(before)
  }), 30_000)
})
