import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import type { InkStore, RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { command, fixture, iso } from './ink-assistant.fixture.js'
import { closeMemory, memoryReview } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

it.each([false, true])('keeps chapter directory fields separate across tool rounds (author titles only %s)', async restricted => {
  const f = fixture()
  await f.adopt()
  const heading = { 作品: '冬港', 卷号: 1, 章号: 7, 章节: '浅滩' }
  const detail = { 字数: 4021, 版本: 63, 保存时间: iso(0) }
  const summary = { title: '浅滩', lastVolume: 1, lastChapter: 7, words: 4021, revision: 63, updatedAt: iso(0) }
  const page = { 页码: 1, 还有下页: false }
  f.studio.library.mockResolvedValue({ novelId: 'book', dependencies: [], facts: { ...summary,
    章节查询: { ...page, 条目: [{ ...heading, ...detail, 原文片段: '正文标记' }] },
    任务会话: { 页码: 1, 总页数: 1, 总数: 1, 本页: [{ 作品: '冬港', 会话: '跨来源标记' }] },
    其他资料: '额外标记' } })
  const list = (titleOnly: boolean) => nativeCall('ink_find', { area: 'chapters', current: 'book', titleOnly })
  queueTools(f, [[list(false)], [list(true)]], '已查看目录。')
  await f.act({ kind: 'chat', novelId: 'book', text: restricted ? '请看第一章，只看标题' : '查一下这部作品的章节目录。' })
  const messages = f.model.prepare.mock.calls.at(-1)![0].messages
  const replies = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content).data)
  const limited = { 章节查询: { ...page, 条目: [heading] } }
  const normal = { ...summary, 章节查询: { ...page, 条目: [{ ...heading, ...detail }] } }
  expect(replies).toEqual([restricted ? limited : normal, limited])
  expect(f.studio.library.mock.calls.map(([, q]) => Boolean(q.titleOnly))).toEqual([restricted, true])
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toMatch(/正文标记|跨来源标记|额外标记/u)
})

it('publishes and deduplicates a restricted shutdown without reading other turns', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'remember', label: '偏好', value: '封存的笔记', scope: { kind: 'personal' }, version: 1 })
  const notes = f.store.read().account.notes
  expect(notes).toHaveLength(1)
  const request = command({ kind: 'chat', text: '不要查我的作品和资料，我希望你把长期记忆关掉' })
  const denied: string[] = []
  const forbid = (name: string) => (): never => { denied.push(name); throw Error(name) }
  let positions = 0
  const store: InkStore = {
    due: f.store.due.bind(f.store), inbox: f.store.inbox.bind(f.store),
    locked: forbid('locked'), history: forbid('history'),
    control: (owner, run) => f.store.control(owner, tx => {
      expect('notes' in tx.account).toBe(false)
      return run({ ...tx, entries: forbid('entries'), recent: forbid('recent'), taskRows: forbid('tasks'),
        recall: forbid('recall'), canMovePreview: forbid('preview'), upload: forbid('upload'),
        latestVisibleId: () => { positions++; return tx.latestVisibleId() },
        entry: id => id === request.id ? tx.entry(id) : forbid('other turn')() })
    }),
  }
  const boot = () => createInkService({ ...f, store, now: () => f.state.now })
  memoryReview(f, closeMemory)
  queueTools(f, [[discover('assistant_memory_toggle')], [nativeCall('assistant_memory_toggle', { enabled: false })]],
    '小墨记忆目前已关闭。')
  await boot().execute('a', request)
  const initial = f.store.read()
  expect(initial.account).toMatchObject({ notes, version: 3, assistantMemoryDisabled: true })
  expect(initial.entries.get(request.id)?.replySequence).toBeDefined()
  expect(positions).toBeGreaterThan(0)
  await boot().execute('a', request)
  expect(f.store.read()).toEqual(initial)
  expect(denied).toEqual([])
  expect(f.review).toHaveBeenCalledOnce()
  expect(JSON.stringify([f.model.prepare.mock.calls, f.review.mock.calls])).not.toContain('封存的笔记')
})

it('preserves insertion order, visibility and a bounded confirmation window in the memory journal', async () => {
  const f = fixture()
  const row = (offset: number): RecordEntry => ({ epoch: 0, version: 1, fingerprint: randomUUID(),
    chatBubbles: true, phase: 'done', turn: { id: randomUUID(), at: iso(offset), message: '问候', reply: { text: '好' } } })
  const first = row(10), second = row(0), hidden = row(20)
  await f.store.control('a', async tx => {
    expect(await tx.latestVisibleId()).toBeUndefined()
    await tx.save(first)
    await tx.save(second)
    await tx.save({ ...hidden, hidden: true, tools: { steps: [] } })
    expect(await tx.latestVisibleId()).toBe(second.turn.id)
    expect(await tx.canMovePreview(hidden.turn.id)).toBe(false)
    expect(await tx.canMovePreview(first.turn.id)).toBe(true)
    for (const block of [{ tools: { steps: [] } }, { accountContext: true }, { chatBubbles: undefined }]) {
      await tx.save({ ...second, ...block })
      expect(await tx.canMovePreview(first.turn.id)).toBe(false)
    }
    await tx.save(second)
    for (let i = 0; i < 99; i++) await tx.save(row(i))
    expect(await tx.canMovePreview(first.turn.id)).toBe(true)
    await tx.save(row(100))
    expect(await tx.canMovePreview(first.turn.id)).toBe(false)
    expect(await tx.canMovePreview(second.turn.id)).toBe(true)
    await tx.save(first, 'resend')
    expect(await tx.latestVisibleId()).toBe(first.turn.id)
    expect(await tx.canMovePreview(first.turn.id)).toBe(true)
  })
  await f.store.control('b', async tx => {
    expect(await tx.latestVisibleId()).toBeUndefined()
    expect(await tx.canMovePreview(first.turn.id)).toBe(false)
  })
})
