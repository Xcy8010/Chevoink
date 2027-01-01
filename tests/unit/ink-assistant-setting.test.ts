import { describe, expect, it, vi } from 'vitest'
import { digest, sourceKey } from '../../api/lib/ink-assistant/catalog-access.js'
import type { InkStoredSetting } from '../../api/lib/ink-assistant/setting-storage.js'
import { command, fixture, origin } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const book = '雾港来信'
const card = { title: '阿舟', memoryType: 'characterCard' as const, content: '## 身份\n\n灯塔看守。\n\n## 当前处境\n\n失去联系。' }
const existing: InkStoredSetting = { ...card, id: 'card', version: 2, importance: 80, aliases: ['船长'], status: 'inferred',
  sourceChapterId: null, reviewStatus: 'none', updatedAt: new Date(2222).toISOString() }
const read = (intent = 'create', more = {}) => nativeCall('setting_read', { book, intent, ...more })
const save = (more = {}) => nativeCall('setting_save', { book, ...card, ...more })

async function setup(items: InkStoredSetting[] = []) {
  const f = fixture()
  await f.adopt()
  const readable = f.studio.readable.getMockImplementation()!
  f.studio.readable.mockImplementation(async (owner, batch) => ({
    ...await readable(owner, batch), names: new Map([['book', book]]),
    assets: new Set([...(batch.assets?.values() ?? [])].map(sourceKey)),
  }))
  const readSettings = vi.fn(async () => items)
  const saveSetting = vi.fn(async () => existing)
  const chapter = { id: 'chapter-2', orderIndex: 2, revision: 10, title: '落潮', content: '阿舟回到港口。', updatedAt: new Date(origin) }
  const readProse = vi.fn(async () => ({ book, chapter, nextOrderIndex: 3, tailVersion: 'tail', manuscriptRevision: 4 }))
  Object.assign(f.studio, { readSettings, saveSetting, readProse })
  queueTools(f, [[discover('setting_read', 'prose_read')]])
  return { f, readSettings, saveSetting, chapter }
}

describe('小墨直接读写作品设定', () => {
  it('按作者要求给已有单张卡入口，不触发保存或委派', async () => {
    const { f, saveSetting } = await setup([existing])
    queueTools(f, [[nativeCall('setting_read', { book, intent: 'read', memoryId: existing.id, link: true })]], '点标题打开。')
    const reply = await f.say('帮我打开雾港来信的' + existing.title)
    expect(reply.links).toContainEqual({ kind: 'memory', novelId: 'book', memoryId: existing.id, title: existing.title })
    expect(saveSetting).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each(['你自己给雾港来信做阿舟的角色卡，不要转交。', '雾港来信正文不要保存，只更新阿舟的人物卡。'])('persists the card and receipt once without handing off the task: %s', async text => {
    const { f, saveSetting } = await setup()
    const cmd = command({ kind: 'chat', text })
    queueTools(f, [[read()], [save()]], '阿舟的角色卡已经写入《雾港来信》。')
    const reply = await f.service.execute('a', cmd)
    expect(reply.contentSaved).toMatchObject({ novelId: 'book' })
    expect(reply.links).toContainEqual({ kind: 'memory', novelId: 'book', memoryId: 'card', title: '阿舟' })
    await f.boot().execute('a', cmd)
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({ ...card, expectedBookTitle: book }), undefined)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('binds a section change to the exact card and the prose revision just read', async () => {
    const { f, saveSetting } = await setup([existing])
    queueTools(f, [[nativeCall('prose_read', { book, orderIndex: 2 })], [read('revise', { query: '船长' })],
      [save({ memoryId: 'card', section: '当前处境', content: '已归港。', sourceOrderIndex: 2, sourceQuote: '回到港口' })]], '已修改阿舟的处境。')
    await f.say('根据雾港来信第二章更新阿舟的当前处境。')
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({
      expectedVersion: 2, expectedContentHash: digest(card.content), expectedUpdatedAt: existing.updatedAt,
      memoryId: 'card', section: '当前处境', source: { id: 'chapter-2', orderIndex: 2, revision: 10, quote: '回到港口' },
    }), undefined)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('appends prose, records the resulting change against the saved revision, and rereads both links without dispatch', async () => {
    const items = [existing]
    const { f, readSettings, saveSetting, chapter } = await setup(items)
    const continuation = '阿舟登上返航的船。'
    const saveProse = vi.fn(async () => ({ ...chapter, revision: 11, content: chapter.content + continuation }))
    Object.assign(f.studio, { saveProse })
    saveSetting.mockImplementation(async () => {
      items[0] = { ...existing, version: 3, content: card.content.replace('失去联系。', '已登船返航。'), updatedAt: new Date(3333).toISOString() }
      return items[0]
    })
    queueTools(f, [
      [nativeCall('prose_read', { book, orderIndex: 2, intent: 'append' })],
      [nativeCall('prose_save', { book, orderIndex: 2, content: continuation })],
      [read('revise', { query: '阿舟' })],
      [save({ memoryId: 'card', section: '当前处境', content: '已登船返航。', sourceOrderIndex: 2, sourceQuote: continuation })],
      [read('read', { memoryId: 'card' })],
    ], '《落潮》已经续写，阿舟的角色卡也已更新。')
    const reply = await f.say('续写雾港来信第二章，让阿舟登船返航，更新人物处境并核对。')
    expect(saveProse).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({ expectedRevision: 10, content: continuation }), undefined)
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({
      memoryId: existing.id, expectedVersion: existing.version, section: '当前处境',
      source: { id: chapter.id, revision: 11, orderIndex: 2, quote: continuation },
    }), undefined)
    expect(readSettings).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1))).toContain('已登船返航。')
    expect(reply.contentSaved).toEqual({ novelId: 'book', chapterId: chapter.id })
    expect(reply.links).toEqual(expect.arrayContaining([
      { kind: 'chapter', novelId: 'book', chapterId: chapter.id, title: chapter.title },
      { kind: 'memory', novelId: 'book', memoryId: existing.id, title: card.title },
    ]))
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('shows the graph and chapter requirements and refuses a plain edit to a graph-backed card', async () => {
    const item: InkStoredSetting = { ...existing, title: '抵港', content: '船靠岸。', memoryType: 'timelineEvent',
      graphRequired: 'event', sourceOrderIndex: 2, sourceHash: 'snapshot', staleSources: ['chapter-2'] }
    const { f, saveSetting } = await setup([item])
    queueTools(f, [[read('revise')], [save({ memoryId: item.id, memoryType: item.memoryType, title: item.title, content: '靠岸有误。' })]], '请先核对原文。')
    await f.say('修订雾港来信的抵港事件。')
    const messages = f.model.prepare.mock.calls.map(([draft]) => draft.messages.at(-1)?.content).join('\n')
    expect(messages).toContain('"graphRequired":"event"')
    expect(messages).toContain('"sourceOrderIndex":2')
    expect(messages).toContain('"staleSource":true')
    expect(saveSetting).not.toHaveBeenCalled()
  })

  it('identifies a stale earlier chapter and supplies its verified revision to the section correction', async () => {
    const item = { ...existing, sourceOrderIndex: 3, sourceHash: 'latest', staleSources: ['chapter-2'], staleSourceOrders: [2] }
    const { f, saveSetting } = await setup([item])
    queueTools(f, [[read('revise')], [nativeCall('prose_read', { book, orderIndex: 2 })],
      [save({ memoryId: item.id, section: '身份', content: '港口领航员。', sourceOrderIndex: 2, sourceQuote: '回到港口' })]], '已修正身份。')
    await f.say('按雾港来信第二章最新原文纠正阿舟的身份。')
    const messages = f.model.prepare.mock.calls.map(([draft]) => draft.messages.at(-1)?.content).join('\n')
    expect(messages).toContain('"staleSourceOrders":[2]')
    expect(messages).not.toContain('"staleSources"')
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({
      memoryId: item.id, section: '身份', expectedSourceHash: item.sourceHash,
      source: { id: 'chapter-2', orderIndex: 2, revision: 10, quote: '回到港口' },
    }), undefined)
  })

  it('uses the structured relation for both the card and graph', async () => {
    const { f, saveSetting } = await setup()
    const graph = { kind: 'relation', fromName: '阿舟', toName: '秦叔', relationType: '师徒', state: '重逢' }
    queueTools(f, [[read()], [nativeCall('setting_save', { book, memoryType: 'relationshipState', graph })]], '已保存。')
    await f.say('给雾港来信的阿舟和秦叔加一张师徒关系卡。')
    expect(saveSetting).toHaveBeenCalledWith('a', 'book', expect.objectContaining({ graph, title: '阿舟→秦叔:师徒',
      content: '阿舟与秦叔的关系为师徒，当前状态：重逢' }), undefined)
  })

  it.each([
    ['discussion', 'read', {}, existing],
    ['unexpected replacement', 'create', { memoryId: 'card' }, existing],
    ['unread id', 'revise', { memoryId: 'other' }, existing],
    ['wrong title', 'revise', { memoryId: 'card', title: '秦叔' }, existing],
    ['wrong type', 'revise', { memoryId: 'card', memoryType: 'locationCard' }, existing],
    ['wrong work', 'create', { book: '另一部' }, existing],
    ['unobserved source', 'create', { sourceOrderIndex: 2 }, existing],
    ['spoofed version', 'create', { expectedVersion: 1 }, existing],
    ['author card', 'revise', { memoryId: 'card' }, { ...existing, status: 'confirmed' as const }],
    ['truncated card', 'revise', { memoryId: 'card' }, { ...existing, content: '港'.repeat(7000) }],
  ] as const)('does not save or hand off on %s', async (_, intent, args, item) => {
    const { f, saveSetting } = await setup([item])
    queueTools(f, [[read(intent)], [save(args)]], '请核对目标。')
    await f.say('看一下雾港来信的角色卡。')
    expect(saveSetting).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('honors an explicit hold even if the model attempts to create a card', async () => {
    const { f, saveSetting } = await setup()
    queueTools(f, [[read()], [save()]], '先讨论一下。')
    await f.say('雾港来信的角色卡先讨论，不要写入。')
    expect(saveSetting).not.toHaveBeenCalled()
  })
})
