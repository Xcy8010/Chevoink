import { directReview } from '../unit/ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from '../unit/ink-assistant-native.fixture.js'
import { describe, expect, it, vi } from 'vitest'
import { createNovelData } from '../../api/lib/data-access.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { studioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { BOOTSTRAP_NOVEL_SUMMARY } from '../../shared/contracts/novel-publish.js'
import { command, fixture } from '../unit/ink-assistant.fixture.js'
import { available, manuscript, withWriter } from '../support/ink-assistant-writing.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'

const create = (f: ReturnType<typeof fixture>) =>
  queueTools(f, [[discover('novel_blank_create')], [nativeCall('novel_blank_create', { title: '春汛' })]], '请查看作品。')

describe.runIf(available)('只建书时复用 Studio 空白作品', () => {
  it('uses identical metadata, counters and first volume, emits once after commit and leaves the conversation empty', () => withWriter(async owner => {
    const manual = await createNovelData(owner, { title: '手动灯塔', summary: BOOTSTRAP_NOVEL_SUMMARY,
      visibility: 'private', status: 'draft', tags: [] })
    await temporaryJournal(owner, async db => {
      const signal = vi.fn()
      const f = fixture()
      const store = postgresInkStore(db, undefined, signal)
      const service = createInkService({ ...f, store, studio: { ...studioBridge(db), plan: f.studio.plan, check: f.studio.check }, now: () => f.state.now })
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      const request = command({ kind: 'chat', text: '小墨，帮我新建一本小说《春汛》' })
      directReview(f, { name: 'novel_blank_create', args: { title: '春汛' } })
      create(f)
      const [a, b] = await Promise.all([service.execute(owner, request), service.execute(owner, request)])
      expect(await service.execute(owner, request)).toEqual(a)
      if (b.component?.kind === 'recheck') expect(await service.status(owner, request.id)).toEqual(a)
      else expect(b).toEqual(a)
      const target = a.links?.[0]
      expect(target).toMatchObject({ kind: 'book', title: '春汛', label: '打开《春汛》' })
      if (target?.kind !== 'book') throw Error(a.text)
      expect(a.settingsChanged).toBe('library')
      expect(signal).toHaveBeenCalledExactlyOnceWith(owner, { created: true, library: true, novelId: target.novelId })
      const snapshot = (id: string) => db.novel.findUniqueOrThrow({ where: { id }, select: {
        authorId: true, status: true, summary: true, displayTitle: true, categoryId: true, tagNames: true,
        visibility: true, publishedAt: true, chapterCount: true, wordCount: true,
      } })
      expect(await snapshot(target.novelId)).toEqual(await snapshot(manual.id))
      const volumes = (novelId: string) => db.volume.findMany({ where: { novelId }, select: { title: true, orderIndex: true } })
      expect(await volumes(target.novelId)).toEqual(await volumes(manual.id))
      expect(await volumes(target.novelId)).toHaveLength(1)
      expect(await db.agentSession.count({ where: { userId: owner } })).toBe(0)
      expect(await db.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
      expect(await db.agentRun.count({ where: { userId: owner } })).toBe(0)
      directReview(f, { name: 'novel_blank_create', args: { title: '春汛' } })
      create(f)
      const duplicate = await service.execute(owner, command({ kind: 'chat', text: '新建一本叫春汛的小说' }))
      expect(duplicate.statusText).toContain('已有')
      expect(signal).toHaveBeenCalledTimes(1)
      expect(await db.user.findUniqueOrThrow({ where: { id: owner }, select: { novelCount: true } })).toEqual({ novelCount: 2 })
      expect(f.post).toHaveBeenCalledTimes(6)
      await expect(store.locked(owner, async tx => {
        tx.studioChanged?.({ novelId: target.novelId, library: true })
        throw Error('abort')
      })).rejects.toThrow('abort')
      expect(signal).toHaveBeenCalledTimes(1)
      expect((await service.view(owner)).turns.find(item => item.id === request.id)?.reply.links).toEqual(a.links)
    })
  }))
  it.each(['给这本书写第一章并保存', '给这本书创建并保存大纲', '写第一章并保存',
    '给刚建的书用清冷文笔起草第一章', '给刚刚创建的这本小说写第一章并保存'])('keeps the newly created target with an old editor open: %s', text => withWriter(async owner => {
    const { novelId } = await manuscript(owner)
    await temporaryJournal(owner, async db => {
      const { id: sessionId } = await db.agentSession.create({ data: { userId: owner, novelId, title: '旧书构思' } })
      const f = fixture()
      const store = postgresInkStore(db)
      const studio = studioBridge(db)
      const service = createInkService({ ...f, store, studio: { ...studio, plan: f.studio.plan, check: f.studio.check }, now: () => f.state.now })
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      directReview(f, { name: 'novel_blank_create', args: { title: '春汛' } })
      create(f)
      const created = await service.execute(owner, command({ kind: 'chat', text: '新建一本小说《春汛》', novelId, sessionId }))
      const book = created.links?.[0]
      if (book?.kind !== 'book') throw Error(created.text)
      expect(await db.agentSession.count({ where: { userId: owner, novelId: book.novelId } })).toBe(0)
      const write = command({ kind: 'chat', novelId, sessionId, text })
      queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', { book: '春汛', fresh: true })]], '请确认。')
      expect((await service.execute(owner, write)).component?.kind).toBe('action')
      expect(await db.agentQueuedRequest.count({ where: { userId: owner } })).toBe(0)
      const accept = command({ kind: 'actionConfirm', offerId: write.id })
      const result = await service.execute(owner, accept)
      const item = await store.locked(owner, tx => tx.entry(accept.id))
      expect(item?.delivery?.target.novelId, result.text).toBe(book.novelId)
      expect(item?.delivery?.target.sessionId).not.toBe(sessionId)
      expect(await db.agentQueuedRequest.count({ where: { userId: owner, sessionId } })).toBe(0)
      expect(await db.agentSession.count({ where: { userId: owner, novelId: book.novelId } })).toBe(1)
      expect(f.post).toHaveBeenCalledTimes(6)
    })
  }), 30_000)
})


describe.runIf(available)('autonomous private draft category persistence', () => {
  it('creates one private undecorated draft with the actual requested primary genre, no writing task', () => withWriter(async owner => {
    await temporaryJournal(owner, async db => {
      const f = fixture()
      const signal = vi.fn()
      const store = postgresInkStore(db, undefined, signal)
      const studio = studioBridge(db)
      const service = createInkService({ ...f, store, studio: { ...studio, plan: f.studio.plan, check: f.studio.check }, now: () => f.state.now })
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      const request = command({ kind: 'chat', text: '帮我创建一本玄幻类型的小说' })
      queueTools(f, [[discover('novel_blank_create')], [nativeCall('novel_blank_create', { title: '云荒纪', titleSource: 'suggested', genre: '玄幻' })]], '好')
      const answer = await service.execute(owner, request)
      const link = answer.links?.[0]
      if (link?.kind !== 'book') throw Error(JSON.stringify(answer))
      expect(answer.bookEffects).toEqual([{ kind: 'created', novelId: link.novelId, title: '云荒纪', genre: '玄幻' }])
      expect(await db.novel.findUniqueOrThrow({ where: { id: link.novelId }, select: {
        authorId: true, status: true, visibility: true, publishedAt: true, chapterCount: true, wordCount: true, tagNames: true,
      } })).toEqual({ authorId: owner, status: 'draft', visibility: 'private', publishedAt: null, chapterCount: 0, wordCount: 0, tagNames: ['玄幻'] })
      expect(await service.execute(owner, request)).toEqual(answer)
      expect(await db.novel.count({ where: { authorId: owner } })).toBe(1)
      expect(await db.agentRun.count({ where: { userId: owner } })).toBe(0)
      expect(await db.agentSession.count({ where: { userId: owner } })).toBe(0)
      expect(signal).toHaveBeenCalledOnce()
      expect(f.review).not.toHaveBeenCalled()
    })
  }))
})

describe.runIf(available)('private title update through the real Studio-backed tool', () => {
  it('updates title/displayTitle of one actual owned draft, with no writing task or duplicate effect', () => withWriter(async owner => {
    const novel = await createNovelData(owner, { title: '雾港来信', summary: BOOTSTRAP_NOVEL_SUMMARY,
      visibility: 'private', status: 'draft', tags: ['玄幻'] })
    await temporaryJournal(owner, async db => {
      const f = fixture()
      const signal = vi.fn()
      const store = postgresInkStore(db, undefined, signal)
      const studio = studioBridge(db)
      const service = createInkService({ ...f, store, studio: { ...studio, plan: f.studio.plan, check: f.studio.check }, now: () => f.state.now })
      await service.execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
      const request = command({ kind: 'chat', text: '给作品《雾港来信》改名为《潮汐留言》。不是你的名字。' })
      queueTools(f, [[nativeCall('novel_rename', { book: '雾港来信', title: '潮汐留言' })]], '好。')
      const reply = await service.execute(owner, request)
      expect(reply.settingsChanged).toBe('library')
      expect(reply.links).toContainEqual({ kind: 'book', novelId: novel.id, title: '潮汐留言', label: '打开《潮汐留言》' })
      const actual = await db.novel.findUniqueOrThrow({ where: { id: novel.id }, select: {
        authorId: true, title: true, displayTitle: true, visibility: true, status: true, tagNames: true,
      } })
      expect(actual).toEqual({ authorId: owner, title: '潮汐留言', displayTitle: '潮汐留言', visibility: 'private', status: 'draft', tagNames: ['玄幻'] })
      expect(await service.execute(owner, request)).toEqual(reply)
      expect(await db.agentRun.count({ where: { userId: owner } })).toBe(0)
      expect(await db.agentSession.count({ where: { userId: owner } })).toBe(0)
      expect(signal).toHaveBeenCalledExactlyOnceWith(owner, { novelId: novel.id, library: true })
      expect((await service.view(owner)).profile?.name).toBe('小墨')
    })
  }))
})
