import { describe, expect, it, vi } from 'vitest'
import type { InkProseView, InkStoredProse } from '../../api/lib/ink-assistant/prose-storage.js'
import { conversationDiscussion } from '../../api/lib/ink-assistant/context-facts.js'
import { proseTools } from '../../api/lib/ink-assistant/prose-tools.js'
import { modelReply, emptyReason, ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import type { StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { address, command, fixture, origin, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const book = target.novelTitle
const chapter: InkStoredProse = { id: 'chapter-2', orderIndex: 2, title: '夜航', revision: 7,
  updatedAt: new Date(origin), content: '雨停了。\n\n汽笛鸣响。' }
const view: InkProseView = { book, chapter, nextOrderIndex: 3, tailVersion: 'seen', manuscriptRevision: 1 }
const read = (intent: string, fields = {}) => nativeCall('prose_read', { book, intent, ...fields })
const save = (fields = {}) => nativeCall('prose_save', { book, orderIndex: 2, content: '　　灯亮了。', ...fields })
async function setup(content = chapter.content) {
  const f = fixture()
  await f.adopt()
  const readProse = vi.fn<NonNullable<StudioBridge['readProse']>>(async () => ({ ...view, chapter: { ...chapter, content } }))
  const saveProse = vi.fn<NonNullable<StudioBridge['saveProse']>>(async () => ({ ...chapter, revision: 8 }))
  Object.assign(f.studio, { readProse, saveProse })
  queueTools(f, [[discover('prose_read')]])
  return { f, readProse, saveProse }
}

describe('小墨正文操作', () => {
  it('按作者要求给已有该章入口，不触发保存或委派', async () => {
    const { f, saveProse } = await setup()
    queueTools(f, [[nativeCall('prose_read', { book, intent: 'read', orderIndex: 2, link: true })]], '点标题打开。')
    const reply = await f.say('帮我打开雾港来信的' + chapter.title)
    expect(reply.links).toContainEqual({ kind: 'chapter', novelId: 'book', chapterId: chapter.id, title: chapter.title })
    expect(saveProse).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('核对整章后重写并返回原章节入口，保留服务器版本约束', async () => {
    const { f, saveProse } = await setup()
    queueTools(f, [[read('rewrite', { orderIndex: 2 })], [save()]], '第二章已保存。')
    const reply = await f.say('按我纠正的设定重写第二章。')
    expect(saveProse).toHaveBeenCalledWith('a', 'book', expect.objectContaining({
      intent: 'rewrite', chapterId: chapter.id, expectedRevision: chapter.revision, manuscriptRevision: 1,
    }), undefined)
    expect(reply.links).toContainEqual({ kind: 'chapter', novelId: 'book', chapterId: chapter.id, title: chapter.title })
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('建书后在同一轮绑定新作写章，切换页面后只保留有权查阅的版本回执', async () => {
    const { f, readProse, saveProse } = await setup()
    Object.assign(f.studio, { createBlankBook: vi.fn(async () => ({ kind: 'created', book: { novelId: 'book', title: book } })) })
    readProse.mockResolvedValue({ ...view, chapter: null, nextOrderIndex: 1 })
    saveProse.mockResolvedValue({ ...chapter, orderIndex: 1, revision: 1 })
    queueTools(f, [[nativeCall('novel_blank_create', { title: book, titleSource: 'suggested' })],
      [nativeCall('prose_read', { created: true, intent: 'write' })], [save({ orderIndex: 1, title: chapter.title })]], '第一章已保存。')
    const cmd = command({ kind: 'chat', text: '帮我建一本海港题材的新书，取个书名，接着写第一章。' })
    const reply = await f.service.execute('a', cmd)
    expect(saveProse).toHaveBeenCalledWith('a', 'book', expect.objectContaining({ intent: 'create', orderIndex: 1 }), undefined)
    expect(reply.links).toContainEqual({ kind: 'chapter', novelId: 'book', chapterId: chapter.id, title: chapter.title })
    expect(reply.text).toBe('第一章已保存。')
    const { account, entries } = f.store.read()
    const resume = () => conversationDiscussion(account, f.studio, 'a', [entries.get(cmd.id)!], f.state.now + 5, 'other')
    expect((await resume()).discussion?.hint).toMatchObject({ 作品名: book, 指代: expect.stringContaining('第1章已写入版本1') })
    f.state.allowed = false
    expect(await resume()).toEqual({ discussionUnresolved: true })
  })

  it('第三章沿用上一轮已保存章节，聊天试写不改变该版本', async () => {
    const { f, saveProse } = await setup()
    queueTools(f, [[read('rewrite', { orderIndex: 2 })], [save()]], '第二章已保存。')
    await f.say('按我纠正的设定重写第二章。')
    queueTools(f, [], '试读片段。')
    await f.say('第三章先在聊天里试写几句。')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages.at(-1)?.content).toBe('第三章先在聊天里试写几句。')
    expect(messages[1].content).toContain('第2章已写入版本8')
    expect(saveProse).toHaveBeenCalledTimes(1)
    queueTools(f, [[nativeCall('prose_read', { intent: 'write' })], [save({ orderIndex: 3, title: '起雾' })]], '第三章已保存。')
    saveProse.mockResolvedValueOnce({ ...chapter, title: '起雾', orderIndex: 3, id: 'chapter-3', revision: 1 })
    await f.say('第三章')
    const resumed = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(resumed.some(item => item.content.includes('试读片段。'))).toBe(true)
    expect(saveProse).toHaveBeenLastCalledWith('a', 'book', expect.objectContaining({ intent: 'create', orderIndex: 3 }), undefined)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('再次改写同一章后，已核对的新版不会让本轮后续工具和回复失效', async () => {
    const { f, saveProse, readProse } = await setup()
    queueTools(f, [[read('rewrite')], [save()]], '第二章已保存。')
    await f.say('重写雾港来信的第二章。')
    readProse.mockResolvedValue({ ...view, chapter: { ...chapter, revision: 8 } })
    saveProse.mockImplementationOnce(async () => {
      f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map(),
        chapters: new Map([[chapter.id, { novelId: 'book', savedAt: origin + 1 }]]) })
      return { ...chapter, revision: 9, updatedAt: new Date(origin + 1) }
    })
    queueTools(f, [[read('rewrite')], [save({ content: '船已靠岸。' })]], '新版改好了。')
    const result = await f.say('再改一版，结尾停在靠岸。')
    expect(saveProse).toHaveBeenCalledTimes(2)
    expect(result.text).toBe('新版改好了。')
  })

  it('写入前中断仍可核对作者纠正，短指代不会自动重发原操作', async () => {
    const { f, saveProse } = await setup()
    queueTools(f, [[read('rewrite', { orderIndex: 2 })]])
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    await f.say('第二章设定纠正，角色戴眼罩仍能看见。按此重写。')
    queueTools(f, [], '我先核对。')
    await f.say('第三章')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages.some(item => item.role === 'user' && item.content.includes('历史请求中断') &&
      item.content.includes('戴眼罩仍能看见'))).toBe(true)
    expect(saveProse).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('accepts a long manuscript only in a single advertised write', () => {
    const call = save({ content: '潮'.repeat(5300) })
    const envelope = (calls: typeof call[]) => ({ id: crypto.randomUUID(), usage: { prompt_tokens: 10, completion_tokens: 5300 },
      choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: calls } }] })
    const draft = { tools: proseTools.map(t => t.definition) }
    expect(modelReply(envelope([call]), false, undefined, draft).calls).toEqual([call])
    expect(emptyReason(modelReply(envelope([call]), false))).toBe('invalid_call')
    expect(emptyReason(modelReply(envelope([read('append'), call]), false, undefined, draft))).toBe('invalid_call')
  })

  it.each(['不要转交，自己续写雾港来信第二章。', '不要写入人物卡，续写雾港来信第二章。', '不要覆盖原稿，续写雾港来信第二章。'])('appends in the same selected session without handing off and replays only the saved receipt: %s', async text => {
    const { f, readProse, saveProse } = await setup()
    queueTools(f, [[read('append', { orderIndex: 2 })], [save()]], '第二章《夜航》已续写。')
    const cmd = command({ kind: 'chat', text, ...address })
    const reply = await f.service.execute('a', cmd)
    expect(readProse).toHaveBeenCalledExactlyOnceWith('a', 'book', 2, 'thread', 'existing')
    expect(reply.contentSaved).toMatchObject({ novelId: 'book', chapterId: chapter.id })
    expect(reply.links).toContainEqual({ ...address, kind: 'chapter', chapterId: chapter.id, title: chapter.title })
    await f.boot().execute('a', cmd)
    expect(saveProse).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({
      expectedBookTitle: book, manuscriptRevision: 1, intent: 'append', expectedRevision: 7, chapterId: chapter.id, content: '　　灯亮了。',
    }), 'thread')
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('uses the observed tail when creating and keeps the result after a failed closing message', async () => {
    const { f, saveProse } = await setup()
    saveProse.mockResolvedValue({ ...chapter, title: '起雾', orderIndex: 3 })
    queueTools(f, [[read('write')], [save({ orderIndex: 3, title: '起雾' })]])
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    const reply = await f.say('写雾港来信下一章。')
    expect(saveProse).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({
      intent: 'create', orderIndex: 3, title: '起雾', tailVersion: view.tailVersion,
    }), undefined)
    expect(reply.contentSaved).toMatchObject({ novelId: 'book' })
    queueTools(f, [], '我先核对。')
    await f.say('继续')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages[1].content).toContain('第3章已写入版本7')
    expect(saveProse).toHaveBeenCalledTimes(1)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('uses a server-bound editor selection for local changes', async () => {
    const { f, readProse, saveProse } = await setup()
    queueTools(f, [[nativeCall('prose_read', { current: true, intent: 'edit' })], [save({ original: '雨停了' })]], '选区已修改。')
    const selection = { savedAt: origin, start: 0, end: 3 }
    await f.act({ kind: 'chat', ...address, text: '把选中的内容改一下。', situation: {
      page: 'editor', entry: 'sidebar', chapter: { id: chapter.id, ...selection },
    } })
    expect(readProse).toHaveBeenCalledWith('a', 'book', chapter.id, 'thread', 'existing')
    expect(saveProse).toHaveBeenCalledWith('a', 'book', expect.objectContaining({ intent: 'edit', original: '雨停了',
      selection, chapterId: chapter.id, expectedRevision: 7 }), 'thread')
  })

  it.each([
    ['read', {}, '先看看雾港来信。'], ['write', {}, '写雾港来信第二章。'],
    ['append', { orderIndex: 1 }, '续写雾港来信第二章。'], ['edit', {}, '局改第二章。'],
    ['append', { book: '错书' }, '续写第二章。'], ['append', { content: '待补充' }, '续写第二章。'],
    ['write', { orderIndex: 3, title: '雾起' }, '写雾港来信下一章，先给我看，不要写入。'],
    ['rewrite', {}, '先讨论第二章的重写方向，不要覆盖。'],
    ['append', { expectedRevision: 8 }, '续写第二章。'],
  ] as const)('rejects an unbound or held save with %s %j', async (intent, fields, text) => {
    const { f, saveProse } = await setup()
    queueTools(f, [[read(intent)], [save(fields)]], '请再核对一下。')
    await f.say(text)
    expect(saveProse).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('rejects simultaneous revisions and incomplete readings', async () => {
    for (const partial of [true, false]) {
      const { f, saveProse } = await setup(partial ? '港'.repeat(5000) : undefined)
      queueTools(f, [[read('append')], partial ? [save()] : [save(), save({ content: '另一段。' })]], '请再核对。')
      await f.say('自己续写第二章。')
      expect(saveProse).not.toHaveBeenCalled()
    }
  })
})
