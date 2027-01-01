import { describe, expect, it } from 'vitest'
import { describeActivity } from '../../api/lib/ink-assistant/activity.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import type { InkActivity } from '../../shared/ink-activity.js'
import { address, fixture, origin, receipt, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

describe('public activity evidence', () => {
  it.each([
    ['请看第一章，只看标题', { current: true, index: 1, titleOnly: false }, '已查询章节标题'],
    ['看一下第一章开头', { current: true, index: 1, start: true }, '已查询章节原文'],
    ['这里写得怎么样？', { current: true, selection: true }, '已查询章节选区'],
  ] as const)('uses the actual chapter projection and withdraws it on access loss (%s)', async (text, args, title) => {
    const f = fixture()
    await f.adopt()
    f.studio.excerpt.mockResolvedValue({ novelId: 'book', novelTitle: target.novelTitle, chapterId: 'chapter-2',
      chapterTitle: '私有标题', savedAt: origin, text: '私有原文' })
    f.studio.chapter.mockResolvedValue({ title: '私有标题', text: '选段' })
    queueTools(f, [[discover('chapter_read')], [nativeCall('chapter_read', args)]])
    let live: InkActivity | undefined, again: InkActivity | undefined, denied: InkActivity | undefined
    f.post.mockImplementationOnce(async () => {
      live = (await f.view()).turns.at(-1)?.activity
      again = (await f.boot().view('a')).turns.at(-1)?.activity
      f.state.allowed = false
      denied = (await f.view()).turns.at(-1)?.activity
      f.state.allowed = true
      return receipt('我看过了。')
    })
    await f.act({ kind: 'chat', text, novelId: 'book', situation: { page: 'editor', entry: 'pet',
      chapter: { id: 'chapter-2', savedAt: origin, start: 0, end: 2 } } })
    expect(live?.steps.filter(s => s.nonNavigable)).toEqual([{ title, side: 'ack', state: 'done', nonNavigable: true }])
    expect(again).toEqual(live)
    expect(denied).toBeUndefined()
    expect(JSON.stringify(live)).not.toMatch(/私有|选段|chapter-2|chapter_read|reading":/u)
    expect((await f.view()).turns.at(-1)?.activity).toBeUndefined()
  })

  it('shows a long live query chain once, checks access on each read and retires it with the chat', async () => {
    const f = fixture()
    await f.adopt()
    const lookup = (n: number) => nativeCall('ink_find', { area: 'books', keyword: '私有检索词' + n })
    f.studio.library.mockResolvedValue({ facts: { title: '私有结果' }, dependencies: [{ book: true, novelId: 'book' }] })
    queueTools(f, [[lookup(1), lookup(1), lookup(2), lookup(3), lookup(4), lookup(5), lookup(6)]])
    let live: InkActivity | undefined, again: InkActivity | undefined, denied: InkActivity | undefined
    f.post.mockImplementationOnce(async () => {
      live = (await f.view()).turns.at(-1)?.activity
      again = (await f.boot().view('a')).turns.at(-1)?.activity
      f.state.allowed = false
      denied = (await f.view()).turns.at(-1)?.activity
      f.state.allowed = true
      return receipt('我查过了。')
    })
    await f.say('查一下《保密书名》。')
    expect(live).toMatchObject({ kind: 'books', state: 'running' })
    expect(live!.steps.length).toBeGreaterThan(6)
    expect(live!.steps.filter(s => s.nonNavigable)).toEqual(Array(6).fill({
      side: 'ack', title: '已收到检索结果', state: 'done', nonNavigable: true,
    }))
    expect(live!.steps.at(-1)).toMatchObject({ state: 'running' })
    expect(again).toEqual(live)
    expect(denied).toBeUndefined()
    expect(JSON.stringify(live)).not.toMatch(/私有|保密|ink_find|target|request|duration|subject/u)
    expect((await f.view()).turns.some(t => t.activity)).toBe(false)
    expect(f.studio.library).toHaveBeenCalledTimes(6)
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('tracks a single approval and the late result on the original request without replay', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'search', ...address, query: '潮汐' })
    const original = (await f.view()).turns.at(-1)!
    expect(original.activity?.summary).toBe('已排队，尚未开始')
    f.studio.inspect.mockResolvedValue({ kind: 'approval', key: 'private-key' })
    await f.service.status('a', original.id)
    await f.boot().status('a', original.id)
    const waiting = (await f.view()).turns
    const root = waiting.find(t => t.id === original.id)!
    expect(root.answeredBy).toBe(waiting.at(-1)?.id)
    expect(root.activity).toMatchObject({ state: 'attention', summary: '等待你确认' })
    expect(root.activity?.steps.at(-1)).toMatchObject({ side: 'ink', state: 'attention', title: '等待你确认' })
    expect(waiting.filter(t => t.resultOf === original.id)).toHaveLength(1)
    f.studio.inspect.mockResolvedValue('done')
    f.studio.result.mockResolvedValue({ sources: [{ title: '私有标题', url: 'https://example.com' }] })
    await f.service.status('a', original.id)
    const rows = (await f.boot().view('a')).turns
    const result = rows.filter(t => t.activity)
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ id: original.id, answeredBy: rows.at(-1)?.id, activity: { state: 'done' } })
    expect(rows.at(-1)?.resultOf).toBe(original.id)
    expect(result[0].activity!.steps.at(-2)).toMatchObject({ nonNavigable: true, summary: '1 条来源' })
    expect(result[0].activity!.steps.at(-1)).toMatchObject({ side: 'ink', state: 'done' })
    expect(JSON.stringify([root.activity, result[0].activity])).not.toMatch(/private-key|私有|example|潮汐/u)
    f.state.allowed = false
    expect((await f.view()).turns.some(t => t.activity || t.resultOf)).toBe(false)
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect(f.studio.inspect).toHaveBeenCalledTimes(3)
  })

  it('distinguishes a reply without a public source from a delivered search result', async () => {
    const f = fixture()
    await f.adopt()
    f.state.status = 'done'
    await f.act({ kind: 'search', ...address, query: '潮汐' })
    expect((await f.view()).turns.at(-1)?.activity).toMatchObject({ state: 'attention', summary: '会话已回复，暂未取到来源' })
  })

  it.each(['refused', 'stopped', 'pending'] as const)('does not invent a cancellation or success for a %s image', async state => {
    const f = fixture()
    await f.adopt()
    f.pictures.draw.mockResolvedValueOnce({ state })
    await f.act({ kind: 'draw', prompt: '绘制《私有书名》扉页。', shape: 'wide' })
    const work = (await f.view()).turns.at(-1)?.activity
    expect(work).toMatchObject(state === 'pending'
      ? { state: 'running', summary: '尚未收到绘图结果' }
      : { state: 'attention', summary: '未收到可展示的图片' })
    expect(JSON.stringify(work)).not.toMatch(/私有|扉页|已取消|已发到对话/u)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })

  it('does not infer a completed step from legacy, private, failed or uncertain evidence', () => {
    const row: RecordEntry = { epoch: 0, version: 1, phase: 'pending', fingerprint: 'private', work: 'reading',
      turn: { at: new Date(0).toISOString(), id: 'private', message: '《保密书名》', reply: { text: '已经完成' } } }
    const view = () => describeActivity(row, new Set())
    expect(view()?.steps.map(s => s.side)).toEqual(['user', 'ink'])
    const read = { source: 'model', readOnly: true, name: 'chapter_read', state: 'ok', at: 1 } as const
    row.tools = { steps: [{ ...read, state: 'failed', error: 'denied' }, { ...read, state: 'unknown' },
      { ...read, state: 'pending' }, { ...read, name: 'assistant_memory_find' }, { ...read, name: 'unavailable' },
      { ...read, commit: 'failed' }, { ...read, readOnly: false }, { ...read, source: undefined }] }
    expect(view()?.steps).toHaveLength(2)
    expect(JSON.stringify(view())).not.toMatch(/保密|进度|完成|private|denied|chapter_read/u)
    row.tools.steps.push(read)
    expect(view()?.steps[1]).toMatchObject({ title: '已查询章节', nonNavigable: true })
    row.tools.steps.pop()
    row.tools.steps.push({ ...read, reading: 'excerpt' })
    expect(view()?.steps[1]).toMatchObject({ title: '已查询章节原文', nonNavigable: true })
    row.tools.private = true
    expect(view()?.steps).toHaveLength(2)
    row.phase = 'unknown'
    expect(view()).toBeUndefined()
    row.phase = 'done'
    expect(view()).toBeUndefined()
  })
})
