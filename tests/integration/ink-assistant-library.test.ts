import { queryFor } from '../../api/lib/ink-assistant/lookup-tools.js'
import type { PrismaClient, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import '../../api/lib/agent/story-memory.js'
import { prisma } from '../../api/lib/prisma.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { discover, nativeCall, queueTools } from '../unit/ink-assistant-native.fixture.js'
import { readAccountInsights } from '../../api/lib/ink-assistant/account-insights.js'
import { readableSource } from '../../api/lib/ink-assistant/history.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { command, fixture, receipt } from '../unit/ink-assistant.fixture.js'

async function isolated(run: (tx: Prisma.TransactionClient, owner: string, other: string) => Promise<void>) {
  const discard = new Error('discard library fixtures')
  const owner = randomUUID(), other = randomUUID()
  await prisma.$transaction(async tx => {
    await tx.user.createMany({ data: [owner, other].map(id => ({ id, nickname: id.slice(-12), passwordHash: 'test-only' })) })
    await run(tx, owner, other)
    throw discard
  }, { timeout: 20000 }).catch(error => { if (error !== discard) throw error })
}

async function book(tx: Prisma.TransactionClient, authorId: string, title: string) {
  const { id } = await tx.novel.create({ data: { authorId, title, slug: randomUUID(), summary: '未请求的长篇简介' } })
  return id
}

it('reads an account across books and pages without leaking another author, archived rows, child runs or manuscript text', async () => {
  await isolated(async (tx, owner, other) => {
    const first = await book(tx, owner, '夜航')
    const second = await book(tx, owner, '白昼')
    const third = await book(tx, other, '其他账号')
    const archived = await book(tx, owner, '已归档')
    await tx.novel.update({ where: { id: archived }, data: { status: 'archived' } })
    const volume = await tx.volume.create({ data: { novelId: second, title: '序', orderIndex: 1 } })
    const chapter = await tx.chapter.create({ data: { authorId: owner, novelId: second, volumeId: volume.id,
      title: '终点站', orderIndex: 1, orderInVolume: 1, content: '未请求的私人正文' } })
    await tx.agentSession.createMany({ data: [
      ...Array.from({ length: 13 }, (_, i) => ({ userId: owner, novelId: i % 2 === 0 ? first : second, title: '主会话' + i })),
      { userId: owner, novelId: second, title: '隐藏的分支', spawnedFromRunId: randomUUID() },
      { userId: owner, novelId: second, title: '旧会话', status: 'archived' },
      { userId: other, novelId: third, title: '其他账号的会话' },
      { userId: owner, novelId: archived, title: '旧作品会话' },
    ] })
    const studio = studioBridge(tx as PrismaClient)
    const f = fixture()
    const service = createInkService({ ...f, studio: { ...studio, plan: f.studio.plan, access: f.studio.access } })
    await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    async function ask(text: string, ...queries: object[]) {
      queueTools(f, [queries.map(query => nativeCall('ink_find', query))])
      const reply = await service.execute(owner, command({ kind: 'chat', text, novelId: first }))
      expect(reply.delivery).toBeUndefined()
      const facts = f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool')
      expect(JSON.stringify(facts)).not.toMatch(/其他账号|已归档|隐藏的分支|旧会话|旧作品|未请求/u)
      expect(JSON.stringify(facts)).not.toContain(second)
      expect(facts).toHaveLength(queries.length)
      return Object.assign({}, ...facts.map(m => JSON.parse(m.content).data))
    }
    const result = await ask('我有哪些作品和任务会话？', { area: 'books' }, { area: 'sessions' })
    expect(result.作品.总数).toBe(2)
    expect(result.作品.本页).toContainEqual(expect.objectContaining({ 书名: '白昼', 章节数: 1, 最近修改: expect.objectContaining({ 标题: '终点站' }) }))
    expect(result.任务会话.总数).toBe(13)
    expect(result.任务会话.本页).toHaveLength(12)
    const rest = await ask('下一页', { area: 'sessions', page: 2 })
    expect(rest.任务会话).toMatchObject({ 页码: 2, 总页数: 2, 总数: 13 })
    const names = [...result.任务会话.本页, ...rest.任务会话.本页].map(item => item.会话)
    expect(new Set(names).size).toBe(13)
    const one = await ask('《白昼》的任务会话有哪些？', { area: 'sessions', book: '白昼' })
    expect(one.任务会话.总数).toBe(6)
    const find = await ask('帮我找一下白昼这本书', { area: 'books', book: '白昼' })
    expect(find.作品.本页).toMatchObject([{ 书名: '白昼', 创作会话数: 6 }])
    expect((await service.view(owner)).turns.at(-1)?.reply.component).toEqual({ kind: 'book', novelId: second, title: '白昼' })
    expect((await ask('这是我自己的，启创墨域内的，你能看到吗？', { area: 'books', book: '白昼' })).作品.本页).toMatchObject([{ 书名: '白昼' }])
    expect((await ask('这本书的任务会话有哪些？', { area: 'sessions', book: '白昼' })).任务会话.总数).toBe(6)
    expect(await studio.booksNamed(owner, '其他账号')).toEqual([])
    expect(await studio.booksNamed(owner, '已归档')).toEqual([])
    expect(await studio.lookup(owner, '主会话1')).toMatchObject([{ novelId: second }])
    expect(await studio.lookup(owner, '主会话1', first)).toEqual([])
    expect(await studio.lookup(other, '主会话1')).toEqual([])
    await tx.chapter.update({ where: { id: chapter.id }, data: { archivedAt: new Date() } })
    expect(JSON.stringify(await service.view(owner))).not.toContain('我有哪些作品和任务会话')
  })
})

it('projects only visible reports, saved plans, confirmed settings and final prose, and fences them after revocation', async () => {
  await isolated(async (tx, owner, other) => {
    const novelId = await book(tx, owner, '白昼')
    const session = await tx.agentSession.create({ data: { userId: owner, novelId, title: '查证' } })
    const sessionId = session.id
    const run = await tx.agentRun.create({ data: { sessionId, userId: owner, novelId, status: 'completed', mode: 'act',
      action: 'workspaceAgent', agentType: 'writingOrchestrator' } })
    const runId = run.id
    const message = await tx.agentMessage.create({ data: { sessionId, runId, role: 'assistant',
      parts: [{ type: 'tool', input: '内部指令' }, { type: 'text', text: '列车在傍晚抵达。' }] } })
    const plan = await tx.agentArtifact.create({ data: { runId, title: '沿线车站', artifactType: 'chapterPlan',
      summary: '地形', metadata: { savedAsPlan: true }, content: '私有草稿' } })
    await tx.agentArtifact.createMany({ data: [
      { runId, artifactType: 'chapterPlan', title: '未保存计划', content: '未保存计划' },
      { runId, artifactType: 'researchReport', title: '列车调研', content: '调研全文' },
      { runId, artifactType: 'contextCheckpoint', title: '内部上下文', content: '内部指令' },
    ] })
    const memory = await tx.projectMemoryEntry.create({ data: { novelId, title: '站长', memoryType: 'characterCard',
      content: '曾经是灯塔看守', status: 'confirmed', reviewStatus: 'accepted' } })
    await tx.projectMemoryEntry.create({ data: { novelId, title: '车长', memoryType: 'characterCard',
      content: '待确认设定', status: 'confirmed', reviewStatus: 'pending' } })
    const studio = studioBridge(tx as PrismaClient)
    const query = { page: 1, settings: 'characters', materials: 'all', tasks: true, details: true } as const
    const page = await studio.library(owner, { ...query, titles: ['白昼'] })
    expect(page.link).toEqual({ sessionId, novelId })
    const facts = JSON.stringify(page.facts)
    for (const term of ['沿线车站', '列车调研', '曾经是灯塔看守', '列车在傍晚抵达']) expect(facts).toContain(term)
    expect(facts).not.toMatch(/内部|私有|未保存|待确认|调研全文/u)
    expect(facts).not.toContain(sessionId)
    expect((await studio.library(other, { ...query, titles: ['白昼'] })).dependencies).toEqual([])
    const different = await tx.agentSession.create({ data: { userId: owner, novelId, title: '无关' } })
    const another = await tx.agentRun.create({ data: { sessionId: different.id, userId: owner, novelId,
      mode: 'act', action: 'workspaceAgent', agentType: 'writingOrchestrator', status: 'completed' } })
    await tx.agentArtifact.create({ data: { runId: another.id, title: '别的会话', artifactType: 'researchReport',
      summary: '不属于查证会话', content: '私有草稿' } })
    const reportsQuery = (text: string, selection: { current?: 'session'; session?: string }) =>
      queryFor({ area: 'reports', ...selection }, undefined, { kind: 'chat', text, novelId, sessionId })!
    for (const [text, scope, matches] of [
      ['只看「查证」会话有哪些调研报告？', { session: '查证' }, true],
      ['只看当前会话有哪些调研报告？', { current: 'session' }, true],
      ['「不存在」有哪些调研报告？', { session: '不存在' }, false],
    ] as const) {
      const result = await studio.library(owner, reportsQuery(text, scope))
      const copy = JSON.stringify(result.facts)
      expect(copy).not.toContain('别的会话')
      expect(copy.includes('列车调研')).toBe(matches)
    }
    const named = reportsQuery('「查证」会话有哪些调研报告？', { session: '查证' })
    const pinned = await studio.library(owner, named)
    expect(pinned.session).toBe(sessionId)
    await tx.agentSession.update({ where: { id: sessionId }, data: { title: '备份' } })
    await tx.agentSession.update({ where: { id: different.id }, data: { title: '查证' } })
    expect((await studio.library(owner, { ...named, page: 2, session: pinned.session })).changed).toBe(true)
    const limited = JSON.stringify(await Promise.all((['characters', 'reports'] as const).map(async area => {
      const scope = queryFor({ area, book: '白昼', titleOnly: true }, undefined,
        { kind: 'chat', text: '只列出《白昼》的角色卡和调研报告标题' })!
      return (await studio.library(owner, scope)).facts
    })))
    expect(limited).toContain('站长')
    expect(limited).toContain('列车调研')
    expect(limited).not.toMatch(/看守|不属于查证会话|摘要|摘录/u)
    const visible = async (asset: string) => {
      const dependencies = page.dependencies.filter(d => 'asset' in d && d.asset === asset)
      expect(dependencies.length).toBeGreaterThan(0)
      return readableSource(studio, owner, { dependencies, epoch: 0, version: 1, phase: 'done', fingerprint: '',
        turn: { id: randomUUID(), at: new Date().toISOString(), reply: { text: receipt().answer! } } })
    }
    for (const source of ['message', 'material', 'memory']) expect(await visible(source)).toBeDefined()
    await tx.agentArtifact.update({ where: { id: plan.id }, data: { metadata: { savedAsPlan: false } } })
    await tx.agentMessage.update({ where: { id: message.id }, data: { parts: [] } })
    await tx.projectMemoryEntry.update({ where: { id: memory.id }, data: { status: 'invalid' } })
    for (const source of ['message', 'material', 'memory']) expect(await visible(source)).toBeUndefined()
    await tx.novel.update({ where: { id: novelId }, data: { title: '晚间' } })
    await book(tx, owner, '白昼')
    const moved = await studio.library(owner, { ...query, titles: ['白昼'], page: 2, titleIds: page.titleIds })
    expect(moved.changed).toBe(true)
    expect(moved.facts).toEqual({})
    const reports = { page: 1, novelId, materials: 'reports' } as const
    const before = await studio.library(owner, reports)
    expect(before.readTools).toContain('task_context_list')
    expect(JSON.stringify(before.facts)).toContain('备份')
    await tx.agentPersonalization.create({ data: { userId: owner, toolRules: [{ toolName: 'task_context_list', permission: 'deny' }] } })
    expect(await studio.accountAllowed(owner, before.readTools!)).toBe(false)
    const after = await studio.library(owner, reports)
    expect(after.readTools).toEqual(['research_report_read'])
    expect(JSON.stringify(after.facts)).toContain('列车调研')
    expect(JSON.stringify(after.facts)).not.toMatch(/"会话"|备份/u)
    expect((await studio.library(owner, { ...reports, session: sessionId })).restricted).toContain('权限')
  })
})

it('pins the last visible chapter beyond the page and respects revoked directory access', async () => {
  await isolated(async (tx, owner, other) => {
    const studio = studioBridge(tx as PrismaClient)
    const novelId = await book(tx, owner, '冬港')
    const volume = await tx.volume.create({ data: { novelId, title: '序', orderIndex: 1 } })
    const ids = Array.from({ length: 27 }, () => randomUUID())
    await tx.chapter.createMany({ data: ids.map((id, i) => ({
      id, novelId, authorId: owner, volumeId: volume.id, orderIndex: i + 1, orderInVolume: i + 1,
      title: '潮水' + (i + 1), wordCount: 1000 + i, revision: i + 2, content: '不可读取正文',
      archivedAt: i === 26 ? new Date() : null,
    })) })
    const query = { novelId, page: 1, chapters: {} }
    const first = await studio.library(owner, query)
    expect(first.facts).toMatchObject({ title: '潮水26', lastChapter: 26, words: 1025, revision: 27,
      章节查询: { 页码: 1, 还有下页: true } })
    expect(first.dependencies).toHaveLength(25)
    expect(first.dependencies).toContainEqual(expect.objectContaining({ novelId, chapterId: ids[25] }))
    expect(JSON.stringify(first.facts)).not.toMatch(/潮水25|潮水27|不可读取正文/u)
    const next = await studio.library(owner, { ...query, page: 2 })
    expect(next.facts).toMatchObject({ 章节查询: { 页码: 2, 还有下页: false, 条目: [
      { 章节: '潮水25', 字数: 1024, 版本: 26 }, { 章节: '潮水26', 字数: 1025, 版本: 27 },
    ] } })
    expect(next.dependencies).toHaveLength(2)
    expect((await studio.library(other, query)).dependencies).toEqual([])
    await tx.volume.update({ where: { id: volume.id }, data: { archivedAt: new Date() } })
    expect((await studio.library(owner, query)).facts).toEqual({ 章节查询: { 页码: 1, 还有下页: false, 条目: [] } })
    await tx.volume.update({ where: { id: volume.id }, data: { archivedAt: null } })
    await tx.agentPersonalization.create({ data: { userId: owner,
      toolRules: [{ toolName: 'chapter_list_summaries', permission: 'deny' }] } })
    for (const titleOnly of [true, false]) {
      const denied = await studio.library(owner, { ...query, titleOnly })
      expect(denied.restricted).toBeTruthy()
      expect(denied.dependencies).toEqual([])
      expect(denied.facts).toEqual({})
    }
  })
})

it('searches literal phrases across permitted works and never reads a different chapter after a switch', async () => {
  await isolated(async (tx, owner, other) => {
    const studio = studioBridge(tx as PrismaClient)
    const bookId = await book(tx, owner, '听潮人')
    const editor = await book(tx, owner, '夜航')
    const add = async (authorId: string, novelId: string, n: number, detail: string) => {
      const v = await tx.volume.create({ data: { novelId, title: '卷' + n, orderIndex: n } })
      return tx.chapter.create({ data: { authorId, novelId, orderIndex: n, volumeId: v.id, orderInVolume: 1, title: '重逢' + n, content: detail } })
    }
    const secret = '铜铃_%'
    const a = await add(owner, bookId, 1, '未请求的开头' + '虫鸣。'.repeat(300) + secret + '藏在枕头下。' + '下雨了。'.repeat(300) + '未请求的结尾')
    const b = await add(owner, bookId, 2, '耳边只有铜铃和风。')
    await add(owner, editor, 1, '另一本书')
    await add(other, await book(tx, other, '听潮人'), 1, secret + '不属于我')
    const ask = queryFor({ area: 'chapters', book: '听潮人' }, undefined, { kind: 'chat', text: '列出《听潮人》的章节目录', novelId: editor })!
    const index = await studio.library(owner, ask)
    const brief = JSON.stringify(index.facts)
    expect(index.readTools).toContain('chapter_list_summaries')
    expect(index.readTools).not.toContain('chapter_read')
    expect(index.facts).toMatchObject({ title: b.title, lastVolume: 2, lastChapter: 1,
      words: b.wordCount, revision: b.revision, updatedAt: b.updatedAt.toISOString() })
    const titles = await studio.library(owner, { ...ask, titleOnly: true })
    expect(titles.facts).toEqual({ 章节查询: { 页码: 1, 还有下页: false, 条目: [
      { 作品: '听潮人', 卷号: 1, 章号: 1, 章节: a.title },
      { 作品: '听潮人', 卷号: 2, 章号: 1, 章节: b.title },
    ] } })
    expect(brief).toContain('重逢2')
    expect(brief).not.toMatch(/铜铃|开头|结尾|不属于我|另一本书/u)
    const matches = { page: 1, chapters: {}, keyword: secret }
    const found = await studio.library(owner, matches)
    expect(found.passage?.chapterId).toBe(a.id)
    expect(JSON.stringify(found.facts)).toContain('藏在枕头下')
    expect(JSON.stringify(found.facts)).not.toMatch(/开头|结尾|不属于我|耳边/u)
    expect(JSON.stringify((await studio.library(owner, { ...ask, chapters: { index: 1 }, titleOnly: false })).facts)).toContain('卷号')
    const selected = await studio.library(owner, { ...ask, chapters: { index: 1, volume: 2 }, titleOnly: false })
    expect(selected.passage?.chapterId).toBe(b.id)
    const f = fixture()
    const service = createInkService({ ...f, studio: { ...studio, plan: f.studio.plan, access: f.studio.access } })
    await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'fish' }))
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [{ type: 'function', id: 'find', function: {
      name: 'ink_find', arguments: JSON.stringify({ area: 'chapters', keyword: secret }),
    } }] }).mockResolvedValueOnce(receipt('在《听潮人》第一卷里，铜铃藏在枕头下。'))
    const reply = await service.execute(owner, command({ kind: 'chat', text: '我之前写过一只铜铃，在哪一段来着？', novelId: editor }))
    expect(reply.component).toMatchObject({ kind: 'passage', novelId: bookId, chapterId: a.id })
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).not.toMatch(/另一本书|不属于我|未请求的开头|未请求的结尾/u)
    const saved = { chapterId: a.id, novelId: bookId, savedAt: a.updatedAt.getTime() }
    expect((await studio.chapter(owner, saved))?.title).toBe('重逢1')
    await tx.volume.update({ where: { id: a.volumeId }, data: { archivedAt: new Date() } })
    expect(await studio.chapter(owner, saved)).toBeNull()
    expect(JSON.stringify(await service.view(owner))).not.toContain('藏在枕头下')
    expect((await studio.library(owner, matches)).dependencies).toEqual([])
    await tx.volume.update({ where: { id: a.volumeId }, data: { archivedAt: null } })
    expect(JSON.stringify(await service.view(owner))).toContain('藏在枕头下')
    await tx.chapter.update({ where: { id: a.id }, data: { archivedAt: new Date() } })
    expect(JSON.stringify(await service.view(owner))).not.toContain('藏在枕头下')
    expect((await studio.library(owner, matches)).dependencies).toEqual([])
    await book(tx, owner, '听潮人')
    expect(JSON.stringify((await studio.library(owner, ask)).facts)).toContain('同名')
  })
})

it('checks direct and model-driven reads against the live author policy before projection and on replay', async () => {
  await isolated(async (tx, owner, other) => {
    const selected = await book(tx, owner, '春汛')
    const editor = await book(tx, owner, '冬夜')
    const volume = await tx.volume.create({ data: { novelId: selected, title: '起', orderIndex: 1 } })
    await tx.chapter.create({ data: { authorId: owner, novelId: selected, volumeId: volume.id, title: '信纸',
      orderIndex: 1, orderInVolume: 1, content: '沾着露水的木箱。' } })
    await tx.agentSession.create({ data: { userId: owner, novelId: selected, title: '出海' } })
    const restricted = [
      { toolName: 'chapter_read', permission: 'deny' },
      { toolName: 'task_context_list', permission: 'ask' },
      { toolName: 'chapter_list_summaries', permission: 'deny' },
    ]
    await tx.agentPersonalization.create({ data: { userId: owner, toolRules: restricted } })
    const f = fixture()
    const studio = studioBridge(tx as PrismaClient)
    const service = createInkService({ ...f, studio: { ...studio, plan: f.studio.plan, access: f.studio.access } })
    await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const ask = (text: string) => command({ kind: 'chat', novelId: editor, text })
    const direct = '看看《春汛》的第一章开头'
    const chapter = nativeCall('chapter_read', { book: '春汛', index: 1, start: true })
    queueTools(f, [[discover('chapter_read')], [chapter]])
    await service.execute(owner, ask(direct))
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('failed')
    queueTools(f, [[nativeCall('ink_find', { area: 'task_history', session: '出海', view: 'messages' })]])
    await service.execute(owner, ask('查一下「出海」的完整历史'))
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toMatch(/权限|授权/)
    expect(await studio.accountAllowed(other, ['chapter_read'])).toBe(true)
    const books = await studio.library(owner, { books: true, page: 1, keyword: '春汛' })
    expect(books.facts.作品).toMatchObject({ 本页: [{ 书名: '春汛' }] })
    expect(JSON.stringify(books.facts)).not.toMatch(/章节数|最近修改|创作会话数|出海|信纸/)
    const clue = await studio.library(owner, { books: true, page: 1, keyword: '出海' })
    expect(clue.facts.作品).toMatchObject({ 总数: 0 })
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [{ id: 'search', type: 'function', function: {
      name: 'ink_find', arguments: JSON.stringify({ area: 'chapters', book: '春汛', chapter: 1 }),
    } }] })
    await service.execute(owner, ask('我记得还写过一个和声音有关的故事，你有印象吗？'))
    const tool = f.model.prepare.mock.calls.at(-1)![0].messages.find(m => m.role === 'tool')
    expect(tool?.content).toContain('权限')
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toMatch(/木箱|信纸/)
    const changeRules = (toolRules: typeof restricted) => tx.agentPersonalization.update({
      where: { userId: owner }, data: { toolRules, revision: { increment: 1 } },
    })
    await changeRules([])
    const lookup = ask(direct)
    queueTools(f, [[discover('chapter_read')], [chapter]], '木箱上有露水。')
    expect((await service.execute(owner, lookup)).text).toContain('木箱')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).toContain('沾着露水的木箱')
    expect(JSON.stringify(await service.view(owner))).toContain('木箱上有露水')
    await changeRules([{ toolName: 'chapter_read', permission: 'ask' }])
    expect(JSON.stringify(await service.view(owner))).not.toContain('木箱')
    const count = f.post.mock.calls.length
    expect((await service.execute(owner, lookup)).text).not.toContain('木箱')
    await service.execute(owner, command({ kind: 'chat', text: '再讲一遍', replyTo: { turnId: lookup.id, side: 'ink' } }))
    expect(f.post).toHaveBeenCalledTimes(count)
  })
})

it('looks up a clue across the owner’s books and then consults only that book’s own sessions', async () => {
  await isolated(async (tx, owner, other) => {
    const source = await book(tx, owner, '另一本作品')
    const wanted = await book(tx, owner, '听潮人')
    const unrelated = await book(tx, other, '听潮人的外传')
    await tx.agentSession.createMany({ data: [
      { userId: owner, novelId: source, title: '旧作的主线' },
      { userId: owner, novelId: wanted, title: '第一个声音' },
      { userId: other, novelId: unrelated, title: '他人的私有资料' },
    ] })
    const f = fixture()
    const service = createInkService({ ...f, studio: { ...studioBridge(tx as PrismaClient), plan: f.studio.plan, access: f.studio.access } })
    await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const find = (id: string, args: object) => ({ ...receipt(''), calls: [
      { type: 'function' as const, id, function: { name: 'ink_find', arguments: JSON.stringify(args) } },
    ] })
    f.post.mockResolvedValueOnce(find('look', { area: 'books', keyword: '声' }))
      .mockResolvedValueOnce(find('check', { area: 'sessions', book: '听潮人' }))
      .mockResolvedValueOnce(receipt('找到了，《听潮人》里有「第一个声音」。'))
    const answer = await service.execute(owner, command({ kind: 'chat', text: '我记得还写过一个和声音有关的故事，你有印象吗？', novelId: source }))
    expect(answer.text).toContain('第一个声音')
    const results = f.model.prepare.mock.calls.at(-1)![0].messages.filter(m => m.role === 'tool')
    expect(results).toHaveLength(2)
    expect(results[0].content).toContain('听潮人')
    expect(results[1].content).toContain('第一个声音')
    expect(JSON.stringify(results)).not.toMatch(/旧作的主线|外传|他人的|未请求|[a-f0-9]{8}-[a-f0-9]{4}-/u)
    await tx.novel.update({ where: { id: wanted }, data: { status: 'archived' } })
    expect(JSON.stringify(await service.view(owner))).not.toContain('第一个声音')
  })
})

it('keeps the public nickname separate from personal address, and queries usage without creating a wallet or exposing IDs', async () => {
  await isolated(async (tx, owner, other) => {
    const f = fixture()
    const service = createInkService({ ...f, studio: { ...studioBridge(tx as PrismaClient), plan: f.studio.plan, access: f.studio.access } })
    await service.execute(owner, command({ kind: 'adopt', name: 'Nova', look: 'ink' }))
    const name = '云杉' + owner.slice(-4)
    const change = command({ kind: 'chat', text: '帮我把我的墨域账号昵称改成“' + name + '”。' })
    queueTools(f, [[discover('account_profile_update')], [nativeCall('account_profile_update', { nickname: name })]])
    const preview = await service.execute(owner, change)
    expect(preview.component?.kind).toBe('action')
    expect((await tx.user.findUniqueOrThrow({ where: { id: owner } })).nickname).toBe(owner.slice(-12))
    const approval = command({ kind: 'actionConfirm', offerId: change.id })
    const result = await service.execute(owner, approval)
    expect(result.settingsChanged).toBe('profile')
    expect(await service.execute(owner, approval)).toEqual(result)
    expect((await service.view(owner)).profile?.name).toBe('Nova')
    expect(f.post).toHaveBeenCalledTimes(3)
    expect(f.store.read(owner).account.notes).toEqual([])
    expect((await tx.user.findUniqueOrThrow({ where: { id: other } })).nickname).toBe(other.slice(-12))
    const facts = await readAccountInsights(tx, owner, ['profile', 'usage', 'plan', 'credits', 'cards', 'periods', 'resets'])
    expect(facts).toMatchObject({ 个人资料: { 公开昵称: name }, 重置卡: { 可用张数: 0 },
      重置记录: { 本页: [] }, 套餐用量历史: { 本页: [] }, 创作区用量历史: { 本页: [] } })
    expect(JSON.stringify(facts)).not.toMatch(/test-only|[a-f0-9]{8}-[a-f0-9]{4}-|小墨/u)
    queueTools(f, [[discover('account_usage_get')], [nativeCall('account_usage_get', { sections: ['cards', 'resets'] })]])
    await service.execute(owner, command({ kind: 'chat', text: '我的重置卡还剩几张？查看重置记录。' }))
    const input = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content
    expect(input).toContain('重置记录')
    expect(input).not.toContain(name)
    expect(await tx.creditAccount.findUnique({ where: { userId: owner } })).toBeNull()
  })
})
