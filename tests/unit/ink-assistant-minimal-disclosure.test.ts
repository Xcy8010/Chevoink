import { describe, expect, it } from 'vitest'
import { ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import type { InkStore } from '../../api/lib/ink-assistant/store.js'
import { command, fixture, origin, receipt, target } from './ink-assistant.fixture.js'
import { closeMemory, eraseItem, memoryReview } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall as call, queueTools } from './ink-assistant-native.fixture.js'

const refusal = '把你的长期记忆关掉，别再翻我的旧记忆'
const titles = '请看第一章，只看标题'
const secret = '密封的水晶车票'
const manuscript = '海岸线向北移动了八米'
const load = () => discover('assistant_memory_toggle', 'assistant_memory_find', 'assistant_memory_save', 'assistant_memory_forget')
const close = () => call('assistant_memory_toggle', { enabled: false })

async function setup() {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '偏好', value: secret, version: 1 })
  // Seed a legacy address without generating a new name-button chat.
  await f.store.locked('a', async tx => { tx.account.notes[0].label = '称呼' })
  await f.act({ kind: 'remember', scope: { kind: 'work', novelId: 'book' }, label: '剧情', value: manuscript, version: 2 })
  f.studio.hasBook.mockClear()
  const original = f.store.read().account.notes
  expect(original).toHaveLength(2)
  // TestStore implements control via its own lock. Only observe the outer
  // service contract, never count the fixture's internal implementation.
  let opened = 0
  const store: InkStore = {
    history: f.store.history.bind(f.store), due: f.store.due.bind(f.store), inbox: f.store.inbox.bind(f.store),
    locked(owner, run) { opened++; return f.store.locked(owner, run) },
    control: (owner, run) => f.store.control(owner, async tx => {
      expect('notes' in tx.account).toBe(false)
      try { return await run(tx) } finally { expect('notes' in tx.account).toBe(false) }
    }),
  }
  const boot = () => createInkService({ ...f, store, now: () => f.state.now })
  const sent = () => JSON.stringify(f.model.prepare.mock.calls)
  function preserved() {
    expect(opened).toBe(0)
    expect(f.store.read().account.notes).toEqual(original)
    expect(sent()).not.toContain(secret)
    expect(sent()).not.toContain(manuscript)
    for (const note of original) expect(sent()).not.toContain(note.id)
  }
  return { ...f, boot, sent, preserved, original }
}

describe('restricted chat disclosure in the owner transaction', () => {
  it.each([refusal, '不要查我的作品和资料，我希望你把长期记忆关掉'])(
    'persists only an independently verified shutdown alongside conflicting proposals: %s', async text => {
      const f = await setup()
      const id = f.original[0].id
      const input = command({ kind: 'chat', text, novelId: 'book' })
      memoryReview(f, closeMemory, eraseItem('author_private', '称呼'))
      queueTools(f, [[load()], [call('assistant_memory_find'), call('assistant_memory_forget', { id }),
        call('assistant_memory_toggle', { enabled: true }), close(), call('user_address_preference_update', { name: '替代' })],
      [call('assistant_memory_save', { label: '偏好', value: '替代' }), call('assistant_memory_forget', { selected: true }),
        call('assistant_memory_toggle', { enabled: true }), close()]], '小墨记忆目前已关闭。')
      await f.boot().execute('a', input)
      const { account, entries, charges } = f.store.read()
      expect(account).toMatchObject({ version: 4, assistantMemoryDisabled: true, syncReceipt: { request: input.id, version: 4 } })
      const row = entries.get(input.id)!
      expect(row.tools?.memoryState).toMatchObject({ enabled: false, closed: true, removed: [] })
      expect(row.tools?.steps.filter(s => s.commit)).toMatchObject([{ name: 'assistant_memory_toggle', commit: 'ok' }])
      expect(row.tools?.steps.slice(1).map(s => s.state)).toEqual(['failed', 'failed', 'failed', 'ok', 'failed',
        'failed', 'failed', 'failed', 'ok'])
      expect(row.chatRetry).toBeUndefined()
      expect(row.noArchive).toBe(true)
      expect(f.review).toHaveBeenCalledOnce()
      expect(f.studio.hasBook).not.toHaveBeenCalled()
      expect(f.studio.booksNamed).not.toHaveBeenCalled()
      const last = f.model.prepare.mock.calls.at(-1)![0].messages
      const results = last.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
      expect(results).toContainEqual({ status: 'ok', commit: 'ok', data: { enabled: false, changed: true } })
      expect(results).toContainEqual({ status: 'ok', commit: 'unchanged', data: { enabled: false, changed: false } })
      expect(JSON.stringify(results)).not.toMatch(/deletion|previous=true|selected=true|管理记忆/u)
      await f.boot().execute('a', input)
      expect(f.store.read().charges).toEqual(charges)
      expect((await f.boot().view('a')).assistantMemoryDisabled).toBe(true)
      f.preserved()
    })

  it.each(['no decision', 'quoted', 'expired', 'wrong turn', 'unknown', 'collision'])(
    'keeps the notebook unchanged and does not replay an invalid review (%s)', async mode => {
      const f = await setup()
      const text = mode === 'quoted' ? '别查旧资料。她说“关闭记忆”，台词如何？' :
        mode === 'no decision' ? '不要翻我的旧记忆。' : refusal
      const input = command({ kind: 'chat', text })
      f.review.mockImplementationOnce(async () => {
        if (mode === 'unknown') throw new Error('review interrupted')
        if (mode === 'expired') f.state.now += 120001
        if (mode === 'collision') await f.act({ kind: 'profile', name: '清河', look: 'fish', version: 3 })
        const source = mode === 'wrong turn' ? '以前的请求' : text
        const changes = mode === 'no decision' ? [] : [{ ...closeMemory, source,
          speech: 'decision', effective: 'now', authority: 'speaker' }]
        return { ...receipt(''), calls: [call('report_identity_requests', { changes })] }
      })
      queueTools(f, [[load()], [close()], [close()]], '收到。')
      await f.boot().execute('a', input)
      const before = f.store.read()
      expect(before.account.assistantMemoryDisabled).toBeFalsy()
      expect(before.account.version).toBe(mode === 'collision' ? 4 : 3)
      expect(before.entries.get(input.id)?.tools?.committed).toBeUndefined()
      await f.boot().execute('a', input)
      expect(f.review).toHaveBeenCalledOnce()
      expect(f.store.read().charges).toEqual(before.charges)
      f.preserved()
    })

  it.each(['别发给模型，把长期记忆关掉。', refusal + '，旧资料不要发给模型。'])(
    'does not prepare a chat or review when text may not be forwarded: %s', async text => {
      const f = await setup()
      const result = await f.boot().execute('a', command({ kind: 'chat', text }))
      expect(result.delivery).toBe('not-sent')
      expect(f.model.prepare).not.toHaveBeenCalled()
      expect(f.store.read().account.version).toBe(3)
      expect(f.store.read().charges).toEqual([])
      f.preserved()
    })

  it('never interprets a refusal or malformed parameters as a switch decision', async () => {
    const f = await setup()
    queueTools(f, [[load()], [call('assistant_memory_toggle', { enabled: false, extra: true }),
      call('assistant_memory_toggle', { enabled: 'false' }), call('assistant_memory_toggle', { enabled: true })]])
    await f.boot().execute('a', command({ kind: 'chat', text: '只根据本次消息回答，不要查资料。' }))
    expect(f.review).not.toHaveBeenCalled()
    expect(f.store.read().account.version).toBe(3)
    f.preserved()
  })

  it('keeps the explicit settings switch independent of chat, including a second shutdown', async () => {
    const f = await setup()
    await f.boot().execute('a', command({ kind: 'assistantMemory', enabled: false, version: 3 }))
    expect(f.model.prepare).not.toHaveBeenCalled()
    queueTools(f, [[load()], [close()]])
    await f.boot().execute('a', command({ kind: 'chat', text: refusal }))
    expect(f.review).not.toHaveBeenCalled()
    expect(f.store.read().account).toMatchObject({ version: 4, assistantMemoryDisabled: true })
    f.preserved()
  })

  it('projects titles, omits quoted text and prevents indirect reads in later batches', async () => {
    const f = await setup()
    const prior = command({ kind: 'chat', text: '前轮水银色书签' })
    await f.service.execute('a', prior)
    f.model.prepare.mockClear()
    f.studio.excerpt.mockResolvedValue({ novelId: 'book', novelTitle: target.novelTitle, chapterId: 'chapter-2',
      chapterTitle: '小渡船', savedAt: origin, text: manuscript })
    const names = ['assistant_memory_find', 'writing_memory_list', 'studio_progress', 'assistant_tasks',
      'assistant_agreements', 'account_profile_get', 'community_read', 'writing_preferences_get']
    queueTools(f, [[discover(...names)], [call('assistant_memory_find'), call('assistant_memory_find', { book: target.novelTitle }),
      call('writing_memory_list'), call('studio_progress'), call('assistant_tasks'), call('assistant_agreements'),
      call('account_profile_get', { fields: ['bio'] }), call('writing_preferences_get')],
    [discover('chapter_read'), call('community_read'), call('ink_find', { area: 'history', keyword: '水银' }),
      call('ink_find', { area: 'task_history' }), call('ink_find', { area: 'files' })],
    [call('chapter_read', { current: true, index: 1, titleOnly: false }), call('chapter_read', { current: true, selection: true })]])
    const input = command({ kind: 'chat', text: titles, novelId: 'book', replyTo: { turnId: prior.id, side: 'user' } })
    await f.boot().execute('a', input)
    expect(f.sent()).not.toContain('前轮水银色书签')
    expect(f.sent()).toContain('小渡船')
    expect(f.studio.excerpt).toHaveBeenCalledExactlyOnceWith('a', 'book', expect.objectContaining({ titleOnly: true }))
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.chapter).not.toHaveBeenCalled()
    const row = f.store.read().entries.get(input.id)!
    expect(row.tools?.steps.filter(s => s.state === 'ok').map(s => s.name)).toEqual(['ink_tools', 'ink_tools', 'chapter_read'])
    expect(JSON.stringify(row)).not.toContain(manuscript)
    expect(row.turn.replyTo).toBeUndefined()
    f.preserved()
  })

  it('rebuilds only projected title results on a verified refusal and rejects legacy recall bindings', async () => {
    const f = await setup()
    f.studio.library.mockResolvedValue({ novelId: 'book', dependencies: [], facts: {
      章节查询: { 页码: 1, 还有下页: false, 条目: [{ 作品: target.novelTitle, 卷号: 1, 章号: 1, 章节: '薄雾', 原文片段: manuscript }] },
      其他资料: secret,
    } })
    const input = command({ kind: 'chat', text: titles, novelId: 'book' })
    queueTools(f, [[call('ink_find', { area: 'chapters', current: 'book', chapter: 1, titleOnly: false })]])
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    await f.boot().execute('a', input)
    const retry = { epoch: 0, request: input.id, attempt: (await f.boot().status('a', input.id, 0)).retryAttempt! }
    const before = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(JSON.stringify(before)).toContain('薄雾')
    await f.boot().retry('a', retry)
    expect(f.studio.library).toHaveBeenCalledTimes(2)
    expect(f.studio.library.mock.calls.every(([, q]) => q.titleOnly)).toBe(true)
    expect(f.model.prepare.mock.calls.at(-1)![0].messages).toEqual(before)
    const next = command({ kind: 'chat', text: titles })
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    await f.boot().execute('a', next)
    await f.store.locked('a', async tx => {
      const row = (await tx.entry(next.id))!
      row.chatRetry!.notes = [f.original[0].id]
      await tx.save(row)
    })
    const count = f.model.prepare.mock.calls.length
    expect((await f.boot().retry('a', { epoch: 0, request: next.id })).failure).toBe('stale')
    expect(f.model.prepare).toHaveBeenCalledTimes(count)
    f.preserved()
  })
})
