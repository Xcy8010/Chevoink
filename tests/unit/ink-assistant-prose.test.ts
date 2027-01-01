import { describe, expect, it, vi } from 'vitest'
import type { InkProseView, InkStoredProse } from '../../api/lib/ink-assistant/prose-storage.js'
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
