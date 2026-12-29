import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { prisma } from '../../api/lib/prisma.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { writingCatalog } from '../../api/lib/ink-assistant/studio-catalog.js'
import { command, fixture, receipt } from '../unit/ink-assistant.fixture.js'
import { available, manuscript, startWriting, withWriter } from '../support/ink-assistant-writing.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'

describe.runIf(available)('小墨按当前写作会话发现操作，确认后由写作助手执行', () => {
  it('matches current mode, sandbox and owner, and does not return parameters or private configuration', () => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    const { id: sessionId } = await prisma.agentSession.create({ data: { userId: owner, novelId, title: '改短标题' } })
    const scope = { novelId, sessionId, mode: 'build' as const }
    const catalog = await writingCatalog(prisma, owner, scope)
    expect(catalog?.find(t => t.name === 'chapter_rename')).toMatchObject({ read: false })
    expect(JSON.stringify(catalog)).not.toMatch(/parameters|modelConfigId|userId|toolPolicy|goal_report|task_respond/u)
    expect(await writingCatalog(prisma, randomUUID(), scope)).toBeNull()
    expect(await writingCatalog(prisma, owner, { ...scope, novelId: randomUUID() })).toBeNull()
    expect((await writingCatalog(prisma, owner, { ...scope, mode: 'review' }))?.some(t => t.name === 'chapter_rename')).toBe(false)
    await prisma.agentSession.update({ where: { id: sessionId }, data: { sandboxMode: 'read_only' } })
    const limited = await writingCatalog(prisma, owner, scope)
    expect(limited?.some(t => t.name === 'chapter_rename')).toBe(false)
    expect(limited?.some(t => t.name === 'chapter_read')).toBe(true)
  }), 30_000)

  it('binds only the original sentence to a visible session and commits one native rename after the user clicks', () => withWriter(async owner => {
    const { novelId, first, second } = await manuscript(owner)
    const { id: sessionId } = await prisma.agentSession.create({ data: { userId: owner, novelId, title: '改短标题' } })
    const prompt = '有件事想请写作助手处理，把开篇那一节的标题换成听见潮声，内容不变。'
    const saved = await temporaryJournal(owner, async db => {
      const f = fixture()
      const store = postgresInkStore(db)
      const studio = studioBridge(db)
      const service = createInkService({ ...f, store, studio: { ...studio, plan: f.studio.plan, check: f.studio.check }, now: () => f.state.now })
      await service.execute(owner, command({ kind: 'adopt', name: 'Nova', look: 'ink' }))
      f.post.mockResolvedValueOnce({ ...receipt(''), calls: [{ type: 'function', id: 'select-operation',
        function: { name: 'ink_studio', arguments: JSON.stringify({ action: 'prepare', keyword: 'chapter_rename', current: true }) } }] })
        .mockResolvedValueOnce(receipt('只改开篇标题，交给「改短标题」处理吗？'))
      const req = command({ kind: 'chat', novelId, sessionId, text: prompt })
      const offer = await service.execute(owner, req)
      expect(offer.component, offer.text).toMatchObject({ kind: 'studio', label: expect.stringContaining('改短标题') })
      expect(await db.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
      const choice = command({ kind: 'studioConfirm', offerId: req.id })
      const result = await service.execute(owner, choice)
      expect(await service.execute(owner, choice)).toEqual(result)
      const item = await store.locked(owner, tx => tx.entry(choice.id))
      if (!item?.delivery) throw new Error(result.text)
      expect(item.delivery).toMatchObject({ prompt, sender: 'Nova', target: { novelId, sessionId } })
      expect(await db.agentQueuedRequest.count({ where: { userId: owner } })).toBe(1)
      return item.delivery
    })
    const native = await startWriting(owner, saved)
    const rename = { chapterId: first.id, title: '听见潮声' }
    const rejected = await native.step(await native.propose('chapter_rename', rename))
    expect(rejected).toMatchObject({ kind: 'tool', result: { outcome: 'failed', output: expect.stringContaining('chapter_read') } })
    expect((await native.call('chapter_read', { chapterId: first.id })).output).toContain(first.content)
    await native.call('chapter_rename', rename)
    expect(await prisma.chapter.findUnique({ where: { id: first.id } })).toMatchObject({ title: '听见潮声', content: first.content })
    expect(await prisma.chapter.findUnique({ where: { id: second.id } })).toMatchObject({ title: second.title, content: second.content })
  }), 45_000)
})
