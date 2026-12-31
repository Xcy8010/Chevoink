import { expect, it } from 'vitest'
import type { ContextRef } from '../../shared/contracts/context-refs.js'
import type { InkSituation } from '../../shared/contracts/ink-assistant.js'
import { ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { address, command, fixture, origin, target } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const stale = {
  previous: 'editor', setting: 'old-setting',
  chapter: { id: 'chapter-2', savedAt: origin, start: 10, end: 12 },
  recent: { ...address, at: origin },
} as const
const full = { page: 'editor', mode: 'full', entry: 'pet', ...stale } as const
const editor = { mode: 'window', page: 'editor', entry: 'sidebar', ...stale } as const
const facts = (f: ReturnType<typeof fixture>, index = -1) =>
  JSON.parse(f.model.prepare.mock.calls.at(index)![0].messages[1].content.slice('参考资料\n'.length)).墨域资料

it.each([
  full, { ...full, entry: 'studio' }, { ...full, entry: 'chat' }, { ...full, entry: 'sidebar' },
  { ...stale, page: 'assistant', entry: 'pet' }, { ...editor, page: 'assistant' },
] satisfies InkSituation[])('keeps a full assistant global despite stale hints from $entry on $page', async situation => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async ({ account }) => {
    account.notes.push({ id: 'note', label: '星图', value: '仅旧书的秘密设定', updated: origin, scope: { kind: 'work', novelId: 'book' } })
  })
  const input = command({ kind: 'chat', text: '星图是什么？', ...address, situation })
  await f.service.execute('a', input)
  expect(facts(f)).toMatchObject({ 可查当前作品: false, 可查当前会话: false, 界面线索: { page: 'assistant', entry: situation.entry } })
  expect(JSON.stringify(f.model.prepare.mock.calls[0][0].messages)).not.toMatch(/旧书的秘密设定|最近浏览|编辑章节|old-setting|previous/)
  expect(f.studio.hasBook).not.toHaveBeenCalled()
  expect(f.store.read().entries.get(input.id)?.scope).toBeUndefined()
})

it.each(['settings', 'reading', 'account', 'community', 'other'] as const)('clears a background editor from a %s window', async page => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'chat', text: '这里能做什么？', ...address, situation: { ...editor, page } })
  const surface = facts(f)
  expect(surface).toMatchObject({ 可查当前作品: false, 可查当前会话: false, 界面线索: { mode: 'window', page } })
  expect(surface.界面线索.setting).toBe(page === 'settings' ? stale.setting : undefined)
  expect(surface.界面线索.最近浏览).toBeUndefined()
  expect(surface.界面线索.编辑章节).toBeUndefined()
  expect(f.studio.hasBook).not.toHaveBeenCalled()
})

it('gives an editor window only metadata until its selection is explicitly read and verified', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.chapter.mockResolvedValueOnce({ title: '章节', text: '海浪' })
  queueTools(f, [[discover('workspace_context', 'chapter_read')], [
    nativeCall('workspace_context', { source: 'current' }), nativeCall('chapter_read', { current: true, selection: true }),
  ]], '这处选区可以保留。')
  await f.act({ kind: 'chat', text: '这两字放这里怎么样？', ...address, situation: editor })
  expect(facts(f, 0)).toMatchObject({ 可查当前作品: true, 可查当前会话: true, 界面线索: {
    mode: 'window', page: 'editor', 编辑章节: { savedAt: origin, 选中字符数: 2 }, 最近浏览: { at: origin, task: true },
  } })
  expect(JSON.stringify(f.model.prepare.mock.calls[0][0].messages)).not.toMatch(/chapter-2|海浪|old-setting|雾港来信/)
  expect(f.studio.chapter).toHaveBeenCalledExactlyOnceWith('a', { novelId: 'book', chapterId: 'chapter-2', savedAt: origin }, { start: 10, end: 12 })
  expect(f.studio.target).toHaveBeenCalledWith('a', 'book', 'thread')
  const last = JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)
  expect(last).toContain('海浪')
  expect(last).toContain(target.novelTitle)
})

it.each([full, { ...editor, page: 'settings' }] satisfies InkSituation[])(
  'does not let current/recent tools, selection reads or a writing offer recover old IDs on $page in $mode mode', async situation => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('workspace_context', 'chapter_read', 'studio_delegate')], [
      nativeCall('workspace_context', { source: 'current' }), nativeCall('workspace_context', { source: 'recent' }),
      nativeCall('chapter_read', { current: true, selection: true }), nativeCall('studio_delegate', { current: true }),
    ]], '请指明作品。')
    const input = command({ kind: 'chat', text: '请交给当前会话核对人名', ...address, situation })
    const reply = await f.service.execute('a', input)
    expect(f.store.read().entries.get(input.id)?.tools?.steps.slice(1).map(s => s.state)).toEqual(['failed', 'failed', 'failed', 'failed'])
    expect(reply.component).toBeUndefined()
    expect(f.studio.chapter).not.toHaveBeenCalled()
    expect(f.studio.target).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

it('never reuses a different recent book or session in a live window', async () => {
  const f = fixture()
  await f.adopt()
  for (const recent of [{ ...stale.recent, novelId: 'other' }, { ...stale.recent, sessionId: 'other' }]) {
    await f.act({ kind: 'chat', text: '现在呢？', ...address, situation: { ...editor, recent, page: 'studio' } })
    expect(facts(f).界面线索.最近浏览).toBeUndefined()
    expect(facts(f).界面线索.编辑章节).toBeUndefined()
    expect(facts(f).可查当前作品).toBe(true)
  }
})

it('preserves an explicit quotation and attachment through a global retry without turning its book into the current page', async () => {
  const f = fixture()
  await f.adopt()
  const quote = command({ kind: 'chat', text: '那封信是什么颜色？', ...address, situation: editor })
  await f.service.execute('a', quote)
  const input = command({ kind: 'chat', text: '看看附件', novelId: 'unrelated', sessionId: 'stale', situation: full,
    replyTo: { turnId: quote.id, side: 'user' }, document: { name: '提纲.txt', text: '海浪卷起信纸' } })
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  await f.service.execute('a', input)
  const row = f.store.read().entries.get(input.id)!
  expect(row.scope).toBe('book')
  const saved = row.chatRetry!
  expect(saved.originalBook).toBeUndefined()
  expect(saved.sessionId).toBeUndefined()
  expect(saved.situation).toEqual({ mode: 'full', page: 'assistant', entry: 'pet' })
  const before = f.model.prepare.mock.calls.at(-1)![0].messages
  expect(JSON.stringify(before)).toContain('海浪卷起信纸')
  expect(JSON.stringify(before)).toContain('那封信是什么颜色')
  await f.say('换个话题')
  queueTools(f, [[discover('workspace_context')], [nativeCall('workspace_context', { source: 'current' })]], '看到了附件。')
  const start = f.model.prepare.mock.calls.length
  await f.boot().retry('a', { attempt: saved.attempt, request: input.id, epoch: 0 })
  expect(f.model.prepare.mock.calls[start][0].messages).toEqual(before)
  expect(f.store.read().entries.get(input.id)?.tools?.steps.at(-1)).toMatchObject({ name: 'workspace_context', state: 'failed' })
})

it('keeps a window destination through retry and approval even after subsequent global chats', async () => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '交给当前会话核对人名', ...address, situation: { ...editor, page: 'studio' } })
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  await f.service.execute('a', input)
  const saved = f.store.read().entries.get(input.id)!.chatRetry!
  const before = f.model.prepare.mock.calls[0][0].messages
  await f.act({ kind: 'chat', text: '换个话题', situation: full, novelId: 'unrelated' })
  queueTools(f, [[discover('studio_delegate')], [nativeCall('studio_delegate', { current: true })]], '请确认。')
  const start = f.model.prepare.mock.calls.length
  const offer = await f.boot().retry('a', { attempt: saved.attempt, request: input.id, epoch: 0 })
  expect(f.model.prepare.mock.calls[start][0].messages).toEqual(before)
  expect(offer.component?.kind).toBe('action')
  expect(f.studio.send).not.toHaveBeenCalled()
  await f.act({ kind: 'chat', text: '稍后再看', situation: { ...editor, page: 'account' } })
  await f.boot().execute('a', command({ kind: 'actionConfirm', offerId: input.id }))
  expect(f.studio.send).toHaveBeenCalledOnce()
  expect(f.studio.send.mock.calls[0][1].target).toEqual(target)
})

it('rejects an old assistant retry with a retained workspace scope before reading its data', async () => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '接着看', ...address, situation: editor })
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  await f.service.execute('a', input)
  await f.store.locked('a', async tx => {
    const row = (await tx.entry(input.id))!
    row.chatRetry!.situation = { ...stale, entry: 'pet', page: 'assistant' }
    await tx.save(row)
  })
  const reply = await f.boot().retry('a', { attempt: input.id, request: input.id, epoch: 0 })
  expect(reply.failure).toBe('stale')
  expect(f.post).toHaveBeenCalledOnce()
})

it('retains the exact fact shape of a clean legacy assistant retry', async () => {
  const f = fixture()
  await f.adopt()
  const situation = { page: 'assistant', entry: 'studio' } as const
  const input = command({ kind: 'chat', text: '接着聊', situation })
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  await f.service.execute('a', input)
  const saved = f.store.read().entries.get(input.id)!.chatRetry!
  expect(saved.situation).toEqual(situation)
  expect(facts(f).界面线索).toEqual(situation)
  await f.boot().retry('a', { attempt: saved.attempt, request: input.id, epoch: 0 })
  expect(f.post).toHaveBeenCalledTimes(2)
  expect(f.model.prepare.mock.calls[1][0].messages).toEqual(f.model.prepare.mock.calls[0][0].messages)
})

it('keeps an explicit versioned chapter reference outside the ambient workspace', async () => {
  const f = fixture()
  await f.adopt()
  const ref = { kind: 'chapter', id: 'chapter-2', novelId: 'book', version: 'saved', offset: 0 } as const
  const data = [{ kind: 'chapter', name: '卷首', offset: 0, content: '明确选中的片段' }]
  Object.assign(f.studio, {
    contextRefLabels: async (_owner: string, refs: ContextRef[]) => new Map(refs.map(r => [r, '卷首'])),
    contextRefs: async (owner: string, _text: string, refs: ContextRef[]) => {
      expect(owner).toBe('a')
      expect(refs).toEqual([ref])
      return { data, tools: ['chapter_read'], json: JSON.stringify(data) }
    },
  })
  const input = command({ kind: 'chat', text: '这段怎么样？', contextRefs: [ref], novelId: 'unrelated', situation: full })
  await f.service.execute('a', input)
  expect(facts(f)).toMatchObject({ 本轮只读引用: data, 可查当前作品: false, 可查当前会话: false })
  expect(f.store.read().entries.get(input.id)).toMatchObject({ contextRefs: [ref], noArchive: true })
  expect(f.studio.hasBook).not.toHaveBeenCalled()
  expect(f.studio.chapter).not.toHaveBeenCalled()
})

it('keeps a verified prior work distinct from the global surface and does not inject its notes or prose', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async ({ account }) => {
    account.notes.push({ id: 'note', label: '星图', value: '仅旧书的秘密设定', updated: origin, scope: { kind: 'work', novelId: 'book' } })
  })
  const book = { novelId: address.novelId, title: target.novelTitle }
  f.studio.library.mockResolvedValueOnce({ novelId: book.novelId, book, titleIds: [book.novelId],
    dependencies: [{ book: true, novelId: book.novelId }], readTools: ['account_novels'], facts: { 作品: [book.title] } })
  queueTools(f, [[nativeCall('ink_find', { area: 'books', book: book.title })]], '仅留在旧书页的答复。')
  const first = command({ kind: 'chat', text: '查一下《雾港来信》的星图', ...address, situation: editor })
  await f.service.execute('a', first)
  expect(JSON.stringify(f.model.prepare.mock.calls[0][0].messages)).toContain('仅旧书的秘密设定')
  f.state.now += 3600000
  const next = command({ kind: 'chat', text: '继续说说星图', situation: full, novelId: 'unrelated' })
  await f.boot().execute('a', next)
  expect(facts(f)).toMatchObject({ 最近明确讨论: { 作品名: book.title }, 可查当前作品: false, 可查当前会话: false })
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/仅旧书的秘密设定|仅留在旧书页的答复/)
  const entry = f.store.read().entries.get(next.id)!
  expect(entry.scope).toBeUndefined()
  expect(entry.discussionSource?.id).toBe(first.id)
})
