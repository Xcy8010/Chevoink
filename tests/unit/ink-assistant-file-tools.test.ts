import { describe, expect, it, vi } from 'vitest'
import { command, fixture, origin, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

async function setup() {
  const f = fixture()
  await f.adopt()
  const readable = f.studio.readable.getMockImplementation()!
  f.studio.readable.mockImplementation(async (owner, batch) => ({
    ...await readable(owner, batch), names: new Map([['book', target.novelTitle]]),
  }))
  const chapter = { id: 'chapter-2', title: '远灯', orderIndex: 2, content: '正文不出现在链接中', revision: 1, updatedAt: new Date(origin) }
  Object.assign(f.studio, { readProse: vi.fn(async () => ({ book: target.novelTitle, chapter })) })
  return f
}

describe('XiaoMo work files and panel destinations', () => {
  it.each([{ orderIndices: [2, 3] }, { volumeOrder: 1 }])('limits a partial export to the resolved IDs %j', async range => {
    const f = await setup()
    const chapters = [2, 3].map(orderIndex => ({ id: 'chapter-' + orderIndex, orderIndex, updatedAt: new Date(origin) }))
    const lookup = vi.fn(async () => ({ book: target.novelTitle, chapters }))
    const readable = f.studio.readable.getMockImplementation()!
    f.studio.readable.mockImplementation(async (owner, batch) => {
      const result = await readable(owner, batch)
      result.chapters.set('chapter-3', { novelId: 'book', savedAt: origin })
      return result
    })
    Object.assign(f.studio, { exportChapters: lookup })
    queueTools(f, [[discover('novel_export')], [nativeCall('novel_export', { book: target.novelTitle, ...range })]], '点这里导出。')
    const reply = await f.say('导出雾港来信的指定章节。')
    expect(lookup).toHaveBeenCalledWith('a', 'book', range, undefined)
    expect(reply.links).toEqual([expect.objectContaining({ operation: 'export', chapterIds: ['chapter-2', 'chapter-3'] })])
  })

  it('offers only the requested plan folder without manuscript access', async () => {
    const f = await setup()
    queueTools(f, [[discover('novel_export')], [nativeCall('novel_export', { book: target.novelTitle,
      includeChapters: false, includePlans: true })]], '点这里导出。')
    expect((await f.say('只导出雾港来信的计划。')).links).toEqual([expect.objectContaining({
      operation: 'export', includeChapters: false, includePlans: true,
    })])
  })
  it('offers only the selected turn of the local file, no upload or writing queue', async () => {
    const f = await setup()
    queueTools(f, [[discover('novel_import')], [nativeCall('novel_import', { current: true })]], '点这里导入。')
    const cmd = command({ kind: 'chat', text: '把这份文件导入到当前书。', novelId: 'book', localOriginals: 1 })
    const reply = await f.service.execute('a', cmd)
    expect(reply.links).toEqual([{ kind: 'workFile', operation: 'import', turnId: cmd.id, novelId: 'book', title: target.novelTitle }])
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(reply.component).toBeUndefined()
  })

  it('binds the exact chapter without forwarding text, local paths or paid advice', async () => {
    const f = await setup()
    queueTools(f, [[discover('novel_export')], [nativeCall('novel_export', { book: target.novelTitle, orderIndex: 2 })]], '点标题导出。')
    const reply = await f.say('导出雾港来信的第二章。')
    expect(reply.links).toEqual([expect.objectContaining({ operation: 'export', chapterId: 'chapter-2', chapterTitle: '远灯' })])
    expect(JSON.stringify(reply)).not.toContain('正文不出现在链接中')
    expect(f.studio.send).not.toHaveBeenCalled()
    f.state.allowed = false
    expect(JSON.stringify((await f.view()).turns)).not.toContain('远灯')
  })

  it.each([
    ['novel_export', { book: '其他人的书' }],
    ['novel_export', { book: target.novelTitle, orderIndex: 1 }],
    ['novel_export', { book: target.novelTitle, orderIndex: 2, includePlans: true }],
    ['novel_export', { book: target.novelTitle, orderIndices: [1, 1] }],
    ['novel_export', { book: target.novelTitle, volumeOrder: 1, orderIndex: 1 }],
    ['novel_export', { book: target.novelTitle, includeChapters: false }],
    ['novel_import', { book: target.novelTitle }],
    ['novel_import', { current: true, file: '/etc/example' }],
    ['settings_link', { book: '其他人的书', page: 'meta' }],
  ] as const)('does not offer unsafe or missing destinations %s %j', async (name, args) => {
    const f = await setup()
    queueTools(f, [[discover(name)], [nativeCall(name, args)]], '请核对原件和目标。')
    const reply = await f.say('只核对目标。')
    expect(reply.links).toBeUndefined()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each(['meta', 'export', 'work-memory', 'import-history', 'cover', 'invite'])('binds the %s surface to the requested book', async page => {
    const f = await setup()
    queueTools(f, [[discover('settings_link')], [nativeCall('settings_link', { page, book: target.novelTitle })]], '可以在这里查看。')
    const reply = await f.say('怎么打开雾港来信的面板？')
    expect(reply.links).toEqual([{ kind: 'settings', page, novelId: 'book' }])
    expect(f.studio.send).not.toHaveBeenCalled()
  })
})
