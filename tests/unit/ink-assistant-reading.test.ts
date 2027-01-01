import { memoryReview, personalNote, workNote } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { readChapter, withoutWorkspace } from '../../api/lib/ink-assistant/reading.js'
import { address, command, fixture, origin, receipt, target } from './ink-assistant.fixture.js'

function tool(f: ReturnType<typeof fixture>, name: string, args: object, answer?: string) {
  queueTools(f, [[discover(name)], [nativeCall(name, args)]], answer)
}

const selection = { index: 2, zone: 'Asia/Shanghai', start: false }
describe('scoped reading and task progress', () => {
  it.each([
    ['看看《雾港来信》的第一章开头。', 1, true], ['第十二章提前暴露了凶手吗？', 12, false],
    ['第一百零一章结尾帮我看看', 101, false], ['核对第33章原文', 33, false], ['第九百九十九章开篇伏笔够吗？', 999, true],
    ['核对第 1 卷第 2 章原文', 2, false, 1], ['帮我核对第二卷第一章原文', 1, false, 2],
  ] as const)('forwards model-selected chapter coordinates for %s', async (text, index, start, volume?: number) => {
    const f = fixture()
    await f.adopt()
    tool(f, 'chapter_read', { current: true, index, start, volume })
    await f.say(text, 'book')
    expect(f.studio.excerpt).toHaveBeenCalledWith('a', 'book', expect.objectContaining({ index, start, ...(volume && { volume }) }))
  })
  it.each(['“帮我看第一章原文。”', '不用去查原文', '怎么写第一章', '我刚开了第一章', '假设你看过我的原文', '看看天气'])(
    'does not fetch drafts for %s', async text => {
      const f = fixture()
      await f.adopt()
      await f.say(text, 'book')
      expect(f.studio.excerpt).not.toHaveBeenCalled()
    })
  it('uses only catalog metadata for a title-only request, without handing off the manuscript', async () => {
    const f = fixture()
    await f.adopt()
    const findMany = vi.fn(async () => [{ id: 'chapter-2' }])
    const findFirst = vi.fn(async () => ({ id: 'chapter-2', title: '灯塔下的信', novelId: 'book', updatedAt: new Date(origin),
      volume: { novelId: 'book', orderIndex: 1 }, novel: { title: '雾港来信' } }))
    const db = { $queryRaw: vi.fn(async () => []), chapter: { findFirst, findMany } } as unknown as Prisma.TransactionClient
    f.studio.excerpt.mockImplementation((owner, novel, focus) => readChapter(db, owner, novel, focus))
    for (const text of ['请看第一章，只看标题', '看看第一章的标题', '第一章的章名是什么？']) {
      tool(f, 'chapter_read', { current: true, index: 1, titleOnly: true })
      await f.say(text, 'book')
      expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('灯塔下的信')
      expect(findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
        select: expect.objectContaining({ title: true, content: false }),
      }))
    }
    expect(findFirst).toHaveBeenCalledTimes(3)
  })
  it('rejects unresolved targets, invalid coordinates and wall time', async () => {
    const f = fixture()
    await f.adopt()
    for (const [text, args] of [
      ['核对第二章原文', { current: true, index: 2 }], ['比较《海》和《天》开头', { book: ['海', '天'] }],
      ['看看第一章和第二章的伏笔', { index: [1, 2] }], ['检查第0章', { index: 0 }],
    ] as const) {
      tool(f, 'chapter_read', args)
      await f.say(text)
    }
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    for (const [text, day] of [['昨天写到哪了？', '2026-12-17'], ['今天写到哪了？', '2026-12-18']]) {
      tool(f, 'chapter_read', { day })
      await f.say(text)
      expect(f.studio.excerpt).toHaveBeenLastCalledWith('a', undefined, expect.objectContaining({ day }))
    }
    const db = {} as Prisma.TransactionClient
    expect(await readChapter(db, 'a', 'book', { ...selection, zone: 'invalid' })).toMatchObject({ problem: expect.stringContaining('时区') })
  })
  it('reads a bounded passage by catalog order and refuses an ambiguous or stale selection', async () => {
    const findMany = vi.fn(async () => [{ id: 'b' }])
    const findFirst = vi.fn(async () => ({ id: 'c', novelId: 'b', updatedAt: new Date(origin), title: '第二章',
      orderInVolume: 2, volume: { orderIndex: 1, novelId: 'b' }, content: '开头' + '甲'.repeat(2400) + '末尾', novel: { title: '书' } }))
    const byNumber = vi.fn(async () => [{ id: 'c' }])
    const port = { $queryRaw: vi.fn(async () => []), novel: { findMany }, chapter: { findFirst, findMany: byNumber } } as unknown as Prisma.TransactionClient
    const read = await readChapter(port, 'a', undefined, { ...selection, title: '书', start: true })
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { authorId: 'a', title: '书', status: { not: 'archived' } }, take: 2 }))
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'c', novelId: 'b', archivedAt: null, authorId: 'a', novel: { title: '书', authorId: 'a', status: { not: 'archived' } },
        orderInVolume: 2, volume: { novelId: 'b', archivedAt: null } },
    }))
    expect(read).toMatchObject({ novelId: 'b', chapterId: 'c', savedAt: origin, text: expect.stringContaining('开头') })
    expect(JSON.stringify(read)).not.toContain('末尾')
    expect(await readChapter(port, 'a', 'b', { ...selection, day: '2026-12-17' })).toMatchObject({ problem: expect.stringContaining('还原') })
    expect(await readChapter(port, 'a', 'b', selection)).toMatchObject({ text: expect.stringContaining('末尾') })
    findMany.mockResolvedValueOnce([{ id: 'x' }, { id: 'y' }])
    expect(await readChapter(port, 'a', undefined, { ...selection, title: '书' })).toMatchObject({ problem: expect.stringContaining('同名') })
    findMany.mockResolvedValueOnce([])
    expect(await readChapter(port, 'a', undefined, { ...selection, title: '书' })).toMatchObject({ problem: expect.stringContaining('没找到') })
    expect(await readChapter(port, 'a', undefined, selection)).toBeUndefined()
    byNumber.mockResolvedValueOnce([{ id: 'x' }, { id: 'y' }])
    expect(await readChapter(port, 'a', 'b', selection)).toMatchObject({ problem: expect.stringContaining('第几卷') })
    expect(findFirst).toHaveBeenCalledTimes(3)
    const focus = { ...selection, volume: 1 }
    expect(focus).toMatchObject({ volume: 1, index: 2 })
    await readChapter(port, 'a', 'b', focus!)
    expect(findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({
      orderInVolume: 2, volume: { orderIndex: 1, archivedAt: null, novelId: 'b' },
    }) }))
  })
  it('scopes a global question to its real source, opens the original and removes the link when no longer authorized', async () => {
    const f = fixture()
    await f.adopt()
    memoryReview(f, workNote('陈伯', '陈伯是老邮差'))
    tool(f, 'assistant_memory_save', { label: '陈伯', value: '陈伯是老邮差', book: target.novelTitle })
    await f.say('记住，陈伯是老邮差。', 'book')
    tool(f, 'chapter_read', {})
    const answer = await f.say('我最近在写哪本书？')
    expect(f.studio.excerpt).toHaveBeenCalledWith('a', undefined, expect.objectContaining({ start: false }))
    expect(answer.component).toMatchObject({ kind: 'passage', novelId: 'book', chapterId: 'chapter-2' })
    expect(JSON.stringify(f.model.prepare.mock.calls)).toContain('老邮差')
    expect(JSON.stringify(await f.view())).not.toContain('邮戳上是明天')
    f.state.allowed = false
    expect(JSON.stringify(await f.view())).not.toMatch(/chapter-2|老邮差|邮戳/u)
  })
  it.each(['别读我的正文', '什么是原文？', '不要碰原文，只讲讲结构', '第一章是什么概念？',
    '正文一般多长', '别去看稿子', '我不希望你翻我的稿子', '翻译“核对原文”这几个字', '最近在看哪部电影'])(
    'does not use a private chapter for an opt-out or an unrelated term (%s)', async text => {
      const f = fixture()
      await f.adopt()
      await f.say(text, 'book')
      await f.say(text)
      expect(f.studio.excerpt).not.toHaveBeenCalled()
    })
  it.each([
    '看看第一章标题，别读里面的内容，也别改正文', '核对第一章有没有伏笔，别把内容发给模型',
    '不查作品，单凭这段私聊，你知道我写的信物具体是什么吗？', '不要读取我的任何记忆，只回答你好',
    '只根据这条消息回答，你知道我叫什么吗？', '请看第一章，不要上传里面的文字',
    '这次用不上我的记忆。就说早上好。', '不参考以前的聊天，随便问候一下。',
  ])('keeps restricted notes, history and draft text out of a bound request: %s', async text => {
    const f = fixture()
    await f.adopt()
    memoryReview(f, personalNote('笔名', '夜风'))
    tool(f, 'assistant_memory_save', { label: '笔名', value: '夜风' })
    await f.say('记住：我的笔名：夜风')
    memoryReview(f, workNote('信物', '信物是一把绀青裁纸刀'))
    tool(f, 'assistant_memory_save', { label: '信物', value: '信物是一把绀青裁纸刀', book: target.novelTitle })
    await f.say('记住，信物是一把绀青裁纸刀。', 'book')
    await f.say('下周要去盐田。', 'book')
    tool(f, 'chapter_read', { current: true, index: 1 })
    await f.say(text, 'book')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(JSON.stringify(messages)).toContain(text)
    expect(JSON.stringify(messages)).not.toMatch(/夜风|裁纸刀|盐田|邮戳上是明天/u)
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    expect(f.store.read().account.notes).toHaveLength(2)
  })
  it.each(['请看第一章，别改正文', '你帮我看看，第一章是不是太早暴露寄信人了？给我一个具体的修改建议，别改正文。',
    '不要改动原文，帮我看看第一章。', '看看第一章，别改我的稿子。'])(
    'honors read-only feedback without treating it as a ban on reading: %s', async text => {
      const f = fixture()
      await f.adopt()
      tool(f, 'chapter_read', { current: true, index: 1 })
      await f.say(text, 'book')
      expect(f.studio.excerpt).toHaveBeenCalledWith('a', 'book', expect.objectContaining({ index: 1 }))
      expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0])).toContain('邮戳上是明天')
      expect(f.studio.send).not.toHaveBeenCalled()
    })
  it.each(['别直接改稿', '请不要直接修改手稿', '别帮我直接改动稿子', '不要改稿',
    '不用替我写正文', '不要帮我续写正文', '别代写我的稿子'])(
    'keeps the no-edit instruction verbatim without suppressing the model’s choice of a short opening: %s', async restriction => {
      const f = fixture()
      await f.adopt()
      const text = '帮我分析父女俩的关系，' + restriction + '。她给父亲留了一把钥匙。'
      queueTools(f, [[nativeCall('begin_long_answer', { format: 'text', opening: ['我来看看父女之间的事。', '原稿先不动。'] })]],
        '钥匙可以是邀请，也可以代表她想交还家的责任。')
      await f.say(text)
      const draft = f.model.prepare.mock.calls[0][0]
      expect(draft.messages.at(-1)).toMatchObject({ role: 'user', content: text })
      expect(draft.tools?.map(t => t.function.name)).toEqual(expect.arrayContaining([
        'begin_long_answer', 'compare_materials', 'assistant_message_send', 'studio_delegate', 'ink_tools',
      ]))
      expect(draft.tools).toHaveLength(16)
      expect(withoutWorkspace(text)).toBe(false)
      expect((await f.view()).turns.filter(t => t.modelMessageOf).map(t => t.reply.text)).toEqual(['我来看看父女之间的事。', '原稿先不动。'])
      expect(f.studio.send).not.toHaveBeenCalled()
      expect(f.studio.library).not.toHaveBeenCalled()
    })
  it.each(['别直接改稿，别读作品', '别看我的笔记，别直接改稿', '只看这一段，别直接改稿', '别直接读稿', '别直接改稿和查原文',
    '别直接把原稿传给模型', '不要直接看手稿', '别直接改稿，不查历史',
    '不用替我写正文，别看作品', '别读取手稿。不要帮我续写正文', '不要代写正文和查原稿',
    '不要替我写正文，别把原文发给模型', '只看本次材料，不要替我写正文', '不用替我写正文也不要看稿子',
    '回复里不要写原文', '不要写正文内容', '不要替我写原文', '不要把手稿发出去。别代写正文'])('retains a distinct privacy restriction: %s', text => {
      expect(withoutWorkspace(text)).toBe(true)
    })

  it('keeps a no-edit modifier distinct from a no-read instruction during delegation', async () => {
    const f = fixture()
    await f.adopt()
    const text = '让当前会话帮忙复查这一章道具出现的顺序，不要替我动正文。'
    expect(withoutWorkspace(text)).toBe(false)
    queueTools(f, [[nativeCall('studio_delegate', { current: true, mode: 'review' })]], '先核对道具出场顺序。')
    const reply = await f.act({ kind: 'chat', text, ...address })
    expect(reply.component?.kind).toBe('action')
    expect(f.studio.send).not.toHaveBeenCalled()
    const card = (await f.view()).turns.find(t => t.reply.component?.kind === 'action')!
    await f.act({ kind: 'actionConfirm', offerId: card.id })
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect(JSON.stringify(f.studio.send.mock.calls)).toContain(text)
  })
  it.each(['不要替我读正文，别改正文', '不要替我动正文，也不要读取章节', '不能看？不要帮我动正文，别查作品', '看看第一章，不过不要读原文，别改正文', '别改正文，不要查作品，看看第一章',
    '别改正文也别看章节，我只想聊聊第一章', '不要看原文也不要改正文，看看第一章'])(
    'preserves the explicit opt-out alongside a no-edit request: %s', text => {
      expect(withoutWorkspace(text)).toBe(true)
    })
  it('does not select a manuscript across the whole account on an unbound instruction', async () => {
    const f = fixture()
    await f.adopt()
    tool(f, 'chapter_read', { current: true })
    await f.say('核对一下原文')
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('failed')
  })
  it('delivers a late reading after an agreed reminder without weakening its scope or recharging', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remind', text: '整理笔记', due: new Date(origin + 2000).toISOString(), zone: 'Asia/Shanghai' })
    tool(f, 'chapter_read', { current: true, index: 2 })
    f.post.mockImplementationOnce(async () => {
      f.state.now += 3000
      expect(await f.service.due()).toHaveLength(1)
      return receipt()
    })
    const request = command({ kind: 'chat', text: '核对一下第二章原文', novelId: 'book' })
    const answer = await f.service.execute('a', request)
    const turns = (await f.boot().view('a')).turns
    expect(turns.at(-1)).toMatchObject({ reply: answer, replyTo: { turnId: request.id, side: 'user' } })
    expect(await f.service.execute('a', request)).toEqual(answer)
    expect(f.post).toHaveBeenCalledTimes(3)
    f.state.allowed = false
    expect(JSON.stringify(await f.view())).not.toContain('盐痕')
  })
  it('resolves a named book without substituting the current book on missing or stale data', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.excerpt.mockResolvedValueOnce({ problem: '有两部同名作品。' })
    tool(f, 'chapter_read', { book: '海', index: 2 })
    await f.say('看看《海》的第二章原文', 'book')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('同名')
    expect(f.studio.excerpt).toHaveBeenCalledWith('a', undefined, expect.objectContaining({ title: '海', index: 2 }))
    f.studio.excerpt.mockResolvedValueOnce(undefined)
    tool(f, 'chapter_read', { current: true, index: 3 })
    await f.say('核对第3章原文', 'book')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('未找到')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('failed')
  })
  it('reads status only, excludes tool telemetry, and revokes the link with its session', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[nativeCall('ink_find', { area: 'sessions', current: 'session' })]], '还差你确认这一步。')
    const observed = await f.service.execute('a', command({ kind: 'chat', text: '这个任务做到哪儿了？', ...address }))
    expect(observed.text).toBe('还差你确认这一步。')
    expect(observed.component).toEqual({ kind: 'session', ...address })
    expect(f.studio.tasks).toHaveBeenCalledWith('a', expect.objectContaining({ session: address.sessionId, novelId: 'book' }))
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content).toContain('等你确认')
    queueTools(f, [[nativeCall('ink_find', { area: 'sessions', session: target.title })]])
    await f.say('创作会话「灯塔下的信」完成了吗？')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content).toContain('灯塔下的信')
    queueTools(f, [[nativeCall('ink_find', { area: 'sessions', current: 'session' })]])
    await f.say('当前会话进度')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content).toContain('failed')
    f.studio.tasks.mockResolvedValueOnce([])
    queueTools(f, [[nativeCall('ink_find', { area: 'sessions' })]])
    await f.say('最近的创作任务有哪些？')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content).toContain('"总数":0')
    f.state.allowed = false
    expect(JSON.stringify(await f.view())).not.toContain('灯塔下的信')
    expect(f.post).toHaveBeenCalledTimes(8)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})
