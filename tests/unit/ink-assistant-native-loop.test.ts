import { expectedFirstTools } from './ink-assistant-native.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { memoryReview, closeMemory, personalNote } from './ink-assistant-memory.fixture.js'
import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { command, fixture, origin, receipt, target } from './ink-assistant.fixture.js'
import { ProviderRefusal, minimumChat, type ToolCall } from '../../api/lib/ink-assistant/model.js'
import { knownDiscovery, nativeTools, toolRegistry } from '../../api/lib/ink-assistant/tool-loop.js'

function call(name: string, args: unknown): ToolCall {
  return { type: 'function', id: randomUUID(), function: { name, arguments: JSON.stringify(args) } }
}
const request = (...calls: ToolCall[]) => ({ ...receipt(''), calls })

describe('native provider protocol with isolated assistant journal', () => {
  it('uses the verified private name if the final prose claims a different one', async () => {
    const f = fixture()
    await f.adopt()
    f.identity({ user_address: '青禾' })
    f.post.mockResolvedValueOnce(request(call('user_address_preference_update', { name: '青禾' })))
      .mockResolvedValueOnce(receipt('以后叫你晚风。'))
    const answer = await f.say('以后请叫我青禾。')
    expect(answer.text).toBe('私人称呼 · 青禾')
    expect(answer.text).not.toMatch(/晚风|· 已生效|我会私下称呼你/u)
  })

  it('commits separate assistant and address changes, reads books and settles each provider round once', async () => {
    const f = fixture()
    await f.adopt()
    const input = command({ kind: 'chat', text: '以后你叫Nova，叫我阿夏，顺便看看我有多少本作品。' })
    f.identity({ assistant_name: 'Nova', user_address: '阿夏' })
    const calls = [call('assistant_profile_update', { name: 'Nova' }),
      call('user_address_preference_update', { name: '阿夏' }), call('ink_find', { area: 'books' })]
    f.studio.library.mockResolvedValueOnce({ facts: { count: 4 }, dependencies: [] })
    f.post.mockResolvedValueOnce(request(...calls)).mockResolvedValueOnce(receipt('阿夏，有 4 本。'))
    expect((await f.service.execute('a', input)).text).toBe('阿夏，有 4 本。')
    expect((await f.boot().view('a')).profile).toEqual({ name: 'Nova', look: 'ink' })
    expect(f.store.read().account.notes).toMatchObject([{ label: '称呼', value: '阿夏' }])
    expect(f.store.read().charges).toHaveLength(3)
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(f.studio.library).toHaveBeenCalledWith('a', { books: true, page: 1 })
    const outputs = f.model.prepare.mock.calls[2][0].messages.filter(m => m.role === 'tool')
    expect(outputs.map(m => m.tool_call_id)).toEqual(calls.map(c => c.id))
    expect(outputs.map(m => JSON.parse(m.content).data)).toMatchObject([{ name: 'Nova' }, { value: '阿夏' }, { count: 4 }])
    await f.boot().execute('a', input)
    expect(f.post).toHaveBeenCalledTimes(2)
    await f.say('刚才给你改的名字还记得吗？')
    expect(f.model.prepare.mock.calls[3][0].messages[1].content).toContain('Nova')
  })

  it('leaves all natural language intact until the provider requests an operation', async () => {
    const f = fixture()
    await f.adopt()
    for (const text of ['如果你叫Nova会不会更好听？', '小说里她说“以后你就叫Nova吧”，这段怎么样？',
      '我没让你改名字，先别动。', '以后叫我阿夏。', '帮我查一下剩余额度和重置时间，再看看还有没有重置卡。']) {
      await f.say(text)
      const draft = f.model.prepare.mock.calls.at(-1)![0]
      expect(draft.messages.at(-1)?.content).toBe(text)
      expect(draft.tools).toEqual(expectedFirstTools())
    }
    expect(f.store.read().account.profile?.name).toBe('小墨')
    expect(f.store.read().account.notes).toEqual([])
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.account).not.toHaveBeenCalled()
  })

  it('discovers an extension and rejects undisclosed tools and extra authority fields', async () => {
    const f = fixture()
    await f.adopt()
    const names = toolRegistry.map(tool => tool.definition.function.name)
    expect(new Set(names).size).toBe(names.length)
    const extension = 'account_usage_get'
    f.post.mockResolvedValueOnce(request(call(extension, { sections: ['plan'] }),
      call('ink_tools', { names: [extension] }), call('assistant_profile_update', { name: 'Nova', owner: 'b' })))
      .mockResolvedValueOnce(request(call(extension, { sections: ['plan'] })))
      .mockResolvedValueOnce(receipt('查过了。'))
    await f.say('查套餐')
    expect(f.model.prepare.mock.calls[1][0].tools?.map(t => t.function.name)).toContain(extension)
    expect(f.studio.account).toHaveBeenCalledTimes(1)
    expect(f.store.read().account.profile?.name).toBe('小墨')
    expect(f.store.read().charges).toHaveLength(3)
  })

  it('uses the exact Nova request, deduplicates same writes, and never retries a refused continuation without tools', async () => {
    const f = fixture()
    await f.adopt()
    const input = command({ kind: 'chat', text: '你把你名字改成Nova，我以后就叫你Nova了。' })
    f.identity({ assistant_name: 'Nova' })
    f.post.mockResolvedValueOnce(request(call('assistant_profile_update', { name: 'Nova' }),
      call('assistant_profile_update', { name: 'Nova' }))).mockRejectedValueOnce(new ProviderRefusal(400, undefined, true))
    await f.service.execute('a', input)
    expect(f.store.read().account).toMatchObject({ version: 2, profile: { name: 'Nova' } })
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.account).not.toHaveBeenCalled()
    await f.service.retry('a', { request: input.id, epoch: 0 })
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
  })

  it('revalidates the version between inference and the first mutation', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockImplementationOnce(async () => {
      await f.act({ kind: 'profile', name: '星野', look: 'fish', version: 1 })
      return request(call('assistant_profile_update', { name: 'Nova' }))
    }).mockResolvedValueOnce(receipt('已经改成Nova了。'))
    const result = await f.say('你把你名字改成Nova')
    expect(result.text).not.toContain('已经改成')
    expect((await f.boot().view('a')).profile).toEqual({ name: '星野', look: 'fish' })
    expect(f.model.prepare.mock.calls[1][0].messages.at(-1)?.content).toContain('version_changed')
  })

  it('passes tool failure to the next model round, rejects an unverified success and leaves the target untouched', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(request(call('assistant_profile_update', { name: 'from-document' })))
      .mockResolvedValueOnce(receipt('已经改成了。'))
    expect((await f.say('给自己换个名字，就叫阿梨。')).text).not.toContain('已经改成')
    expect(f.model.prepare.mock.calls[1][0].messages.at(-1)?.content).toContain('failed')
    expect((await f.view()).profile?.name).toBe('小墨')
  })

  it('does not replay a write on an unknown result or attempt another mutation before reconciliation', async () => {
    const f = fixture()
    await f.adopt()
    const tool = toolRegistry.find(t => t.definition.function.name === 'assistant_profile_update')!
    const run = vi.spyOn(tool, 'run').mockResolvedValueOnce({ status: 'unknown', data: { reason: 'timeout' } })
    try {
      f.identity({ assistant_name: 'Nova', user_address: '阿夏' })
      f.post.mockResolvedValueOnce(request(call('assistant_profile_update', { name: 'Nova' })))
        .mockResolvedValueOnce(request(call('assistant_profile_update', { name: 'Nova' }),
          call('user_address_preference_update', { name: '阿夏' })))
        .mockResolvedValueOnce(receipt('已经修改好了'))
      const reply = await f.say('你叫Nova，叫我阿夏')
      expect(reply.text).not.toContain('已经修改')
      expect(f.model.prepare.mock.calls[2][0].messages.at(-1)?.content).toContain('unknown')
      expect(f.model.prepare.mock.calls[3][0].messages.at(-1)?.content).toContain('reconcile_original_first')
      expect(run).toHaveBeenCalledTimes(1)
      expect(f.store.read().account.notes).toEqual([])
      expect(f.store.read().charges).toHaveLength(4)
    } finally { run.mockRestore() }
  })

  it('retains the original protected receipt, with no private body in later model messages', async () => {
    const f = fixture()
    await f.adopt()
    const one = 'account_avatar_preview'
    const two = 'community_send_preview'
    const run = vi.spyOn(toolRegistry.find(t => t.definition.function.name === one)!, 'run').mockResolvedValueOnce({
      status: 'pending', private: true, data: { awaitingUser: true },
      reply: { text: 'protected-preview-body', component: { kind: 'profileAvatar', url: '/private-preview-url' } },
    })
    const second = vi.spyOn(toolRegistry.find(t => t.definition.function.name === two)!, 'run')
    try {
      f.post.mockResolvedValueOnce(request(call('ink_tools', { names: [one, two] })))
        .mockResolvedValueOnce(request(call(one, {}), call(two, {})))
        .mockResolvedValueOnce(receipt('已发布。'))
      const reply = await f.say('预览头像和帖子')
      expect(second).not.toHaveBeenCalled()
      expect(reply.component).toMatchObject({ kind: 'profileAvatar' })
      expect(reply.text).toBe('发送预览 · 未完成\n\nprotected-preview-body')
      expect(JSON.stringify(f.model.prepare.mock.calls[2][0].messages)).not.toMatch(/protected-preview|private-preview/)
    } finally { run.mockRestore(); second.mockRestore() }
  })

  it('keeps long-term memory off across restart, including history, work memory and new notes, with manual erasure still available', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remember', scope: { kind: 'work', novelId: 'book' }, label: '地点', value: '半山船坞', version: 1 })
    await f.act({ kind: 'assistantMemory', enabled: false, version: 2 })
    expect((await f.boot().view('a')).assistantMemoryDisabled).toBe(true)
    expect((await f.boot().workMemory('a', 'book', 'thread'))?.facts).toEqual([])
    f.post.mockResolvedValueOnce(request(call('ink_find', { area: 'history', keyword: '船坞' }),
      call('user_address_preference_update', { name: '阿夏' })))
    await f.say('叫我阿夏，记得船坞吗？', 'book')
    expect(JSON.stringify(f.model.prepare.mock.calls.map(([d]) => d.messages))).not.toContain('半山船坞')
    const saved = await f.service.memories('a')
    expect(saved.items).toHaveLength(1)
    await f.act({ kind: 'forget', noteId: saved.items[0].id, version: saved.version, manage: true })
    expect((await f.service.memories('a')).items).toEqual([])
    await f.act({ kind: 'assistantMemory', enabled: true, version: (await f.view()).version })
    expect((await f.view()).assistantMemoryDisabled).toBe(false)
  })

  it('queries an explicit book independently of the editor and stops before a revoked result can leave', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.library.mockResolvedValueOnce({ facts: { text: 'protected-book-result' }, dependencies: [{ novelId: 'other', book: true }] })
    f.post.mockResolvedValueOnce(request(call('ink_find', { area: 'chapters', book: '收声人', chapter: 1 })))
    await f.say('找收声人第一章', 'book')
    expect(f.studio.library).toHaveBeenCalledWith('a', { titles: ['收声人'], page: 1, chapters: { index: 1 } })
    expect(f.post).toHaveBeenCalledTimes(1)
    expect(f.store.read().charges).toHaveLength(1)
  })

  it('requires an actual mutation for an effect claim even on a zero-call or read-only answer', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('已改成Nova。'))
      .mockResolvedValueOnce(request(call('assistant_profile_get', {})))
      .mockResolvedValueOnce(receipt('改好了。'))
    expect((await f.say('你叫Nova')).text).not.toContain('已改成')
    expect((await f.say('你叫什么')).text).not.toContain('改好了')
    expect((await f.view()).profile?.name).toBe('小墨')
  })

  it('keeps separate dispositions for mixed results and accepts a corrected operation after an invalid one', async () => {
    const f = fixture()
    await f.adopt()
    f.identity({ assistant_name: 'Nova' })
    f.post.mockResolvedValueOnce(request(call('assistant_profile_update', { name: 'Nova' }),
      call('user_address_preference_update', { name: 'invented' })))
      .mockResolvedValueOnce(receipt('都改好了。'))
    const mixed = await f.say('你叫Nova，我叫阿夏')
    expect(mixed.text).toContain('伙伴名字和形象 · 已生效')
    expect(mixed.text).toContain('私人称呼 · 未完成')
    expect(mixed.text).not.toContain('都改好了')
    f.identity({ user_address: '阿夏' })
    f.post.mockResolvedValueOnce(request(call('user_address_preference_update', { name: 'invented' })))
      .mockResolvedValueOnce(request(call('user_address_preference_update', { name: '阿夏' })))
      .mockResolvedValueOnce(receipt('已经记住了，阿夏。'))
    expect((await f.say('我叫阿夏')).text).toBe('已经记住了，阿夏。')
    expect(f.store.read().account.notes).toMatchObject([{ value: '阿夏' }])
  })

  it('blocks every restricted data projection on an explicit privacy refusal without hiding the catalog', async () => {
    const f = fixture()
    await f.adopt()
    await f.store.locked('a', async ({ account }) => {
      account.notes.push({ id: randomUUID(), scope: { kind: 'personal' }, label: '偏好', value: '保护的私密内容', updated: origin })
    })
    const names = ['assistant_memory_find', 'studio_progress', 'chapter_read', 'assistant_tasks',
      'community_read', 'writing_memory_list', 'workspace_context']
    f.post.mockResolvedValueOnce(request(call('ink_tools', { names })))
      .mockResolvedValueOnce(request(...names.map(n => call(n, {})), call('ink_find', { area: 'books' })))
    await f.say('不要读取作品和记忆，只谈眼前这一句话。')
    const [first, loaded, answer] = f.model.prepare.mock.calls.map(([draft]) => draft)
    for (const name of names) {
      expect(JSON.stringify(first.tools)).toContain(name)
      expect(loaded.tools?.some(t => t.function.name === name)).toBe(true)
    }
    const results = answer.messages.filter(m => m.role === 'tool').slice(-8)
    expect(results).toHaveLength(8)
    expect(results.every(m => m.content.includes('private_scope'))).toBe(true)
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('保护的私密内容')
    expect(f.studio.chapter).not.toHaveBeenCalled()
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.account).not.toHaveBeenCalled()
  })

  it('binds editor selection to an exact stored revision and passes only the authorized slice', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.chapter.mockResolvedValueOnce({ title: '第二章', text: '雨夜' })
    f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['chapter_read', 'workspace_context'] })))
      .mockResolvedValueOnce(request(call('chapter_read', { current: true, selection: true }),
        call('workspace_context', { source: 'recent' })))
    await f.act({ kind: 'chat', text: '这里写得怎么样？', novelId: 'book', situation: {
      page: 'editor', entry: 'pet', chapter: { id: 'chapter-2', savedAt: origin, start: 2300, end: 2302 },
      recent: { novelId: 'book', sessionId: 'thread', at: origin - 1000 },
    } })
    expect(f.studio.chapter).toHaveBeenCalledExactlyOnceWith('a',
      { novelId: 'book', chapterId: 'chapter-2', savedAt: origin }, { start: 2300, end: 2302 })
    const final = JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)
    expect(final).toContain('雨夜')
    expect(final).toContain('雾港来信')
    expect(final).not.toContain('chapter-2')
    expect(final).not.toContain('thread')
  })

  it('preserves narrative completion language while refusing unrelated false operational claims', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('他已经完成了复仇。'))
    expect((await f.say('写一句故事结尾。')).text).toBe('他已经完成了复仇。')
  })

  it('drops a previously read note and invalidates the tool result before continuing a memory shutdown', async () => {
    const f = fixture()
    await f.adopt()
    await f.store.locked('a', async ({ account }) => {
      account.notes.push({ id: randomUUID(), scope: { kind: 'personal' }, label: '偏好', value: '只在旧版本出现', updated: origin })
    })
    memoryReview(f, closeMemory)
    f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['assistant_memory_find', 'assistant_memory_toggle'] })))
      .mockResolvedValueOnce(request(call('assistant_memory_find', {}), call('assistant_memory_toggle', { enabled: false })))
      .mockResolvedValueOnce(request(call('assistant_memory_find', {})))
    await f.say('看一眼记忆然后关闭记忆')
    const last = f.model.prepare.mock.calls.at(-1)?.[0].messages
    expect(last?.at(-1)?.content).toContain('小墨记忆已关闭')
    expect(JSON.stringify(last)).not.toContain('只在旧版本出现')
    expect(JSON.stringify(last)).toContain('memory_revision_changed')
    expect(f.store.read().account.assistantMemoryDisabled).toBe(true)
  })

  it('withholds a wrong-version selection or a stale recent object without querying a different target', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.chapter.mockResolvedValueOnce(null)
    f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['chapter_read', 'workspace_context'] })))
      .mockResolvedValueOnce(request(call('chapter_read', { current: true, selection: true }),
        call('workspace_context', { source: 'recent' })))
    await f.act({ kind: 'chat', text: '看看这里还有刚才的会话。', novelId: 'book', situation: {
      page: 'editor', entry: 'pet', chapter: { id: 'chapter-2', savedAt: origin - 100, start: 1, end: 3 },
      recent: { novelId: 'book', sessionId: 'thread', at: origin - 7200000 },
    } })
    expect(f.studio.chapter).toHaveBeenCalledOnce()
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    expect(f.studio.target).not.toHaveBeenCalled()
    const reports = f.model.prepare.mock.calls.at(-1)?.[0].messages.filter(m => m.role === 'tool').slice(-2)
    expect(reports?.map(r => JSON.parse(r.content).status)).toEqual(['failed', 'failed'])
  })

  it('removes an invalidated approval on both a fresh view and cached history check', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['image_prepare'] })))
      .mockResolvedValueOnce(request(call('image_prepare', { source: 'new', shape: 'square' })))
    await f.say('画一张月夜海港。')
    const offer = (await f.view()).turns.at(-1)!
    expect(offer.reply.component?.kind).toBe('action')
    await f.act({ kind: 'profile', version: 1, name: '星野', look: 'ink' })
    expect((await f.view()).turns.find(t => t.id === offer.id)?.reply.component).toBeUndefined()
    const delta = await f.service.checkHistory('a', { epoch: 0, items: [{ id: offer.id, stamp: offer.stamp }] })
    expect(delta.changed).toHaveLength(1)
    expect(delta.changed[0].reply.component).toBeUndefined()
    await f.act({ kind: 'actionConfirm', offerId: offer.id })
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })

  it.each([['books', 'books'], ['sessions', 'tasks'], ['chapters', 'reading'], ['characters', 'information']])(
    'projects a bounded public activity during %s lookups without exposing arguments or a false completion', async (area, kind) => {
      const f = fixture()
      await f.adopt()
      f.studio.library.mockResolvedValueOnce({ facts: { title: '受限的回执' }, dependencies: [] })
      let visible
      f.post.mockResolvedValueOnce(request(call('ink_find', { area, keyword: '私有检索词' })))
        .mockImplementationOnce(async () => {
          visible = (await f.view()).turns.at(-1)?.activity
          return receipt('已经核对过。')
        })
      await f.say('请看一下。')
      expect(visible).toMatchObject({ kind, state: 'running' })
      expect(JSON.stringify(visible)).not.toMatch(/ink_find|私有检索词|受限的回执/)
      expect((await f.view()).turns.at(-1)?.activity).toBeUndefined()
    })
})

it('does not use the assistant rename receipt to claim an unrelated public profile, reminder or artwork change', async () => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: 'Nova' })
  f.post.mockResolvedValueOnce(request(call('assistant_profile_update', { name: 'Nova' })))
    .mockResolvedValueOnce(receipt('我的名字已经改为Nova。你的公开昵称也改好了。提醒已创建。图片已生成。'))
  const result = await f.say('以后叫你Nova吧。')
  expect(result.text).toContain('我的名字已经改为Nova')
  expect(result.text).not.toMatch(/公开昵称|提醒已创建|图片已生成/u)
  expect(f.store.read().account.profile?.name).toBe('Nova')
  expect(f.store.read().account.agreements).toEqual([])
  expect(f.pictures.draw).not.toHaveBeenCalled()
})

it('normalizes equivalent reminder instants but keeps a distinct instruction independent', async () => {
  const f = fixture()
  await f.adopt()
  const first = { text: '喝水', due: '2026-12-19T02:00:00Z', zone: 'UTC' }
  directReview(f, { name: 'reminder_create', args: { text: '喝水', due: '2026-12-19T10:00:00+08:00', zone: 'Asia/Shanghai' } },
    { name: 'reminder_create', args: { text: '看书', due: '2026-12-19T10:00:00+08:00', zone: 'Asia/Shanghai' } })
  f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['reminder_create'] })))
    .mockResolvedValueOnce(request(call('reminder_create', first),
      call('reminder_create', { ...first, due: '2026-12-19T10:00:00+08:00', zone: 'Asia/Shanghai' }),
      call('reminder_create', { ...first, text: '看书' })))
  await f.say('明天十点提醒我喝水、看书')
  expect(f.store.read().account.agreements.map(a => a.text).sort()).toEqual(['喝水', '看书'].sort())
})

it('invalidates only the stale memory reads before a correction, never the subsequent read', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async ({ account }) => {
    account.notes.push({ id: randomUUID(), scope: { kind: 'personal' }, label: '交流偏好', value: '过时偏好', updated: origin })
  })
  const read = call('assistant_memory_find', { query: '交流偏好' })
  const fresh = call('assistant_memory_find', { query: '交流偏好' })
  memoryReview(f, personalNote('交流偏好', '直说重点', 'memory_correct'))
  f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['assistant_memory_find', 'assistant_memory_save'] })))
    .mockResolvedValueOnce(request(read, call('assistant_memory_save', { label: '交流偏好', value: '直说重点' })))
    .mockResolvedValueOnce(request(fresh))
  await f.say('查看交流偏好，然后记住交流偏好是直说重点，再查一遍。')
  const messages = f.model.prepare.mock.calls.at(-1)![0].messages
  expect(messages.find(m => m.tool_call_id === read.id)?.content).toContain('memory_revision_changed')
  expect(messages.find(m => m.tool_call_id === fresh.id)?.content).toContain('直说重点')
  expect(JSON.stringify(messages)).not.toContain('过时偏好')
})

it.each(['refusal', 'unknown', 'revoked'])('does not let a private receipt replace %s on initial HTTP delivery or replay', async mode => {
  const f = fixture()
  await f.adopt()
  const name = 'account_avatar_preview'
  const run = vi.spyOn(toolRegistry.find(t => t.definition.function.name === name)!, 'run')
    .mockImplementationOnce(async () => {
      if (mode === 'revoked') f.studio.access.mockResolvedValue({ text: '不可查看' })
      return { status: 'pending', private: true, data: { awaitingUser: true }, reply: { text: '只有本人可见的回执' } }
    })
  try {
    f.post.mockResolvedValueOnce(request(call('ink_tools', { names: [name] })))
      .mockResolvedValueOnce(request(call(name, {})))
      .mockRejectedValueOnce(mode === 'unknown' ? new Error('transport') : new ProviderRefusal(403))
    const input = command({ kind: 'chat', text: '看看头像预览' })
    const first = await f.service.execute('a', input)
    expect(run).toHaveBeenCalledOnce()
    expect(first.delivery).toBe(mode === 'unknown' ? 'unanswered' : 'not-sent')
    if (mode === 'unknown') {
      expect(first.component?.kind).toBe('recheck')
      expect(f.store.read().entries.get(input.id)?.phase).toBe('unknown')
    }
    expect(JSON.stringify([first, await f.boot().execute('a', input)])).not.toContain('只有本人可见的回执')
    expect(f.post).toHaveBeenCalledTimes(mode === 'revoked' ? 2 : 3)
  } finally { run.mockRestore() }
})

it('ties a claimed new identity to the actual account and preserves unrelated first-person fiction', async () => {
  const f = fixture()
  await f.adopt()
  f.identity({ user_address: '阿夏' })
  f.post.mockResolvedValueOnce(receipt('我终于完成了父亲的遗愿。'))
    .mockResolvedValueOnce(receipt('我现在叫 Nova 了。'))
    .mockResolvedValueOnce(request(call('user_address_preference_update', { name: '阿夏' })))
    .mockResolvedValueOnce(receipt('我现在叫 Nova 了。'))
  expect((await f.say('写一段第一人称。')).text).toBe('我终于完成了父亲的遗愿。')
  expect((await f.say('你叫什么？')).text).not.toContain('Nova')
  expect((await f.say('叫我阿夏')).text).not.toContain('Nova')
  expect(f.store.read().account.profile?.name).toBe('小墨')
})

it.each(['我叫你阿夏，可以吗？', '我叫小墨，是启创墨域的私人助理。', '我叫小墨，也可以直接叫我小墨哦 👋',
  '如果我叫 Nova 了，你还习惯吗？', '她说：“我叫星野。”'])('keeps ordinary output without forcing an effect: %s', async text => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(text))
  expect((await f.say('聊聊吧')).text).toBe(text)
})

it('drops a target picker when one of two same-title sessions lost access before the next call', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.lookup.mockResolvedValueOnce([target, { ...target, sessionId: 'other' }])
  f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['studio_delegate'] })))
    .mockResolvedValueOnce(request(call('studio_delegate', { session: target.title })))
  const input = command({ kind: 'chat', text: '小墨，发给「灯塔下的信」列两个疑点' })
  const reply = await f.service.execute('a', input)
  expect(reply.delivery).toBe('not-sent')
  expect(reply.component).toBeUndefined()
  expect((await f.boot().execute('a', input)).component).toBeUndefined()
  await f.adopt('b')
  const status = await f.boot().status('b', input.id, 0)
  const guessed = await f.act({ kind: 'actionConfirm', offerId: input.id }, 0, 'b')
  const quote = await f.act({ kind: 'chat', text: '继续', replyTo: { side: 'ink', turnId: input.id } }, 0, 'b')
  expect(JSON.stringify([status, guessed, quote, await f.view('b')])).not.toContain(target.title)
  expect(guessed.component).toBeUndefined()
  expect(f.post).toHaveBeenCalledTimes(2)
  expect(f.studio.send).not.toHaveBeenCalled()
})

it('loads the two Studio tools through the compact directory and keeps the selected scope', async () => {
  const f = fixture()
  await f.adopt()
  f.state.plan = 'free'
  f.policy.trial = minimumChat + 190000
  const load = call('ink_tools', { names: ['ink_studio', 'ink_find'] })
  expect(knownDiscovery(load)).toBe(true)
  const catalog = vi.fn().mockResolvedValue([{ title: '合并章节', name: 'chapter_merge', read: false, approval: true }])
  Object.assign(f.studio, { catalog })
  f.post.mockResolvedValueOnce(request(load))
    .mockResolvedValueOnce(request(call('ink_studio', { action: 'catalog', current: true }), call('ink_find', { area: 'books' })))
  await f.act({ kind: 'chat', text: '核对当前创作工具和我有多少书', novelId: 'book', sessionId: 'thread' })
  expect(f.model.prepare.mock.calls[0][0].tools?.map(t => t.function.name)).toEqual(['ink_tools', 'assistant_message_send'])
  expect(f.model.prepare.mock.calls[1][0].tools?.map(t => t.function.name)).toEqual(expect.arrayContaining(['ink_studio', 'ink_find']))
  expect(f.studio.library).toHaveBeenCalledOnce()
  expect(catalog).toHaveBeenCalledWith('a', expect.objectContaining({ novelId: 'book', sessionId: 'thread' }))
})

it('does not describe a directory or disclose arbitrary personal notes in a private-only turn', async () => {
  const f = fixture()
  await f.adopt()
  await f.store.locked('a', async ({ account }) => {
    account.notes.push({ id: randomUUID(), scope: { kind: 'personal' }, label: '风筝', value: '无关的偏好数据', updated: origin })
  })
  await f.say('我的喜好呢？')
  expect(JSON.stringify(f.model.prepare.mock.calls[0][0].messages)).not.toContain('无关的偏好数据')
  f.studio.access.mockResolvedValueOnce({ text: '创作区不可用' })
  await f.say('你好')
  const draft = f.model.prepare.mock.calls.at(-1)![0]
  expect(draft.tools?.map(t => t.function.name)).toEqual(nativeTools([], true).map(t => t.function.name))
  expect(draft.messages[0].content).not.toMatch(/ink_tools|ink_studio/u)
})

it.each(['看书', '喝水'])('does not report two reminders when the second instant failed for %s', async text => {
  const f = fixture()
  await f.adopt()
  const first = { text: '看书', due: '2026-12-19T02:00:00Z', zone: 'UTC' }
  // Deliberately over-specific reviewer to exercise partial failure below the semantic boundary.
  directReview(f, { name: 'reminder_create', args: { text: '看书', due: '2026-12-19T02:00:00Z', zone: 'UTC' } })
  f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['reminder_create'] })))
    .mockResolvedValueOnce(request(call('reminder_create', first),
      call('reminder_create', { ...first, text, due: '2025-12-19T02:00:00Z' })))
    .mockResolvedValueOnce(receipt('两个提醒都已经创建好了。'))
  const reply = await f.say('提醒我看书和喝水')
  expect(f.store.read().account.agreements).toHaveLength(1)
  expect(reply.text).not.toContain('都已经创建')
  expect(reply.text).toContain('未完成')
})

it('does not verify a name change with a look receipt', async () => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_look: 'fish' })
  f.post.mockResolvedValueOnce(request(call('assistant_look_update', { look: 'fish' })))
    .mockResolvedValueOnce(receipt('我已经把我的名字改成了Nova。'))
  const reply = await f.say('换成小鱼。')
  expect(f.store.read().account.profile).toEqual({ name: '小墨', look: 'fish' })
  expect(reply.text).not.toMatch(/Nova|名字/)
})

it('reconciles A B A against the final persisted identity and does not repeat on replay', async () => {
  const f = fixture()
  await f.adopt()
  f.identity({ assistant_name: 'Nova' })
  f.post.mockResolvedValueOnce(request(...['Nova', 'Leo', 'Nova'].map(name => call('assistant_profile_update', { name }))))
    .mockResolvedValueOnce(receipt('我已经把我的名字改成了Leo。'))
  const input = command({ kind: 'chat', text: '先叫Nova，改成Leo，再改回Nova。' })
  const result = await f.service.execute('a', input)
  expect((await f.boot().view('a')).profile?.name).toBe('Nova')
  expect(result.text).not.toContain('Leo')
  await f.boot().execute('a', input)
  expect(f.post).toHaveBeenCalledTimes(2)
})

it.each(['submit', 'approval', 'done'])('rechecks delegated read permission on first %s receipt', async mode => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['studio_delegate'] })))
    .mockResolvedValueOnce(request(call('studio_delegate', { session: target.title })))
  const offer = command({ kind: 'chat', text: '交给「灯塔下的信」核对第一章线索。' })
  expect((await f.service.execute('a', offer)).component?.kind).toBe('action')
  const approval = command({ kind: 'actionConfirm', offerId: offer.id })
  f.studio.result.mockResolvedValue({ summary: '受限的任务总结' })
  const revoke = () => f.studio.accountAllowed.mockImplementation(async (_, tools) => !tools.includes('task_context_list'))
  if (mode === 'submit') f.studio.send.mockImplementationOnce(async () => { revoke(); return 'running' })
  const sent = await f.service.execute('a', approval)
  expect(f.studio.send).toHaveBeenCalledOnce()
  expect(f.store.read().entries.get(approval.id)?.readTools).toContain('task_context_list')
  if (mode !== 'submit') {
    await f.say('聊会天。')
    revoke()
    f.state.status = mode === 'approval' ? 'approval' : 'done'
  }
  const first = mode === 'submit' ? sent : await f.service.status('a', approval.id, 0)
  const second = await f.boot().status('a', approval.id, 0)
  expect(JSON.stringify([first, second, (await f.view()).turns.filter(r => r.resultOf === approval.id)])).not.toContain(target.title)
  expect(JSON.stringify([first, second, (await f.view()).turns])).not.toContain('受限的任务总结')
  expect(first.component).toBeUndefined()
  expect(f.studio.send).toHaveBeenCalledOnce()
})

it.each(['current', 'stale'])('binds only the newly delivered avatar card and preserves the original upload (%s)', async mode => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '换头像' })
  const avatar = vi.fn(async () => ({ reply: { text: '已确认' } }))
  Object.assign(f.studio, { profileAvatar: avatar })
  const preview = toolRegistry.find(t => t.definition.function.name === 'account_avatar_preview')!
  const spy = vi.spyOn(preview, 'run').mockImplementationOnce(async ({ entry, now }) => {
    entry.profileAvatarOffer = { owner: 'a', turnId: input.id, deadline: now + 60000, stamp: 'a'.repeat(64),
      previous: null, source: { kind: 'upload', turnId: input.id } }
    return { private: true, status: 'pending', data: {}, reply: { text: '上传预览', component: {
      kind: 'profileAvatar', url: '/api/ink-assistant/avatar-previews/' + input.id } } }
  })
  try {
    f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['account_avatar_preview'] })))
      .mockResolvedValueOnce(request(call('account_avatar_preview', {})))
      .mockImplementationOnce(async () => { await f.say('顺便聊两句'); return receipt() })
    await f.service.execute('a', input)
    const tail = (await f.view()).turns.at(-1)!
    expect(tail.resultOf).toBe(input.id)
    expect(tail.reply.component).toEqual({ kind: 'profileAvatar', url: '/api/ink-assistant/avatar-previews/' + tail.id })
    if (mode === 'stale') {
      await f.say('接下来再聊。')
      expect((await f.view()).turns.find(row => row.id === tail.id)?.reply.text).toContain('过期')
      await f.act({ kind: 'profileAvatarConfirm', offerId: tail.id })
      expect(avatar).not.toHaveBeenCalled()
      return
    }
    await f.act({ kind: 'profileAvatarConfirm', offerId: tail.id })
    await f.act({ kind: 'profileAvatarConfirm', offerId: input.id })
    await f.act({ kind: 'profileAvatarConfirm', offerId: tail.id })
    expect(avatar).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ offer: expect.objectContaining({
      turnId: tail.id, source: { kind: 'upload', turnId: input.id },
    }) }), origin)
  } finally { spy.mockRestore() }
})

it.each(['live', 'inspection'])('projects a revoked picture on first %s receipt without a second purchase', async path => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '请画一棵树。' })
  f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['image_prepare'] })))
    .mockResolvedValueOnce(request(call('image_prepare', { source: 'new', shape: 'square' })))
  expect((await f.service.execute('a', input)).component?.kind).toBe('action')
  await f.store.locked('a', async tx => {
    const row = (await tx.entry(input.id))!
    row.readTools = ['account_novels']
    await tx.save(row)
  })
  const asset = { id: '6381117c-884d-4c7e-9871-e2fa78626cc6', url: '/api/ink-assistant/pictures/6381117c-884d-4c7e-9871-e2fa78626cc6' }
  f.pictures.draw.mockImplementationOnce(async () => {
    f.studio.accountAllowed.mockResolvedValue(false)
    return path === 'live' ? { state: 'ready', asset } : { state: 'pending' }
  })
  f.pictures.inspect.mockResolvedValue({ state: 'ready', asset })
  const confirmation = command({ kind: 'actionConfirm', offerId: input.id })
  const result = await f.service.execute('a', confirmation)
  const initial = await f.boot().status('a', confirmation.id, 0)
  const repeated = await f.boot().status('a', confirmation.id, 0)
  expect(f.store.read().entries.get(confirmation.id)?.picture?.asset?.id).toBe(asset.id)
  expect(JSON.stringify([result, initial, repeated, await f.view()])).not.toContain(asset.id)
  expect(f.pictures.draw).toHaveBeenCalledOnce()
})

it.each(['confirm', 'cancel', 'expired', 'superseded'])('moves a late community offer once and respects %s', async mode => {
  const f = fixture()
  await f.adopt()
  const input = command({ kind: 'chat', text: '发帖：春天来了。' })
  const send = vi.fn(async (_owner: string, action: { kind: string }) => action.kind === 'preview' ? {
    offer: { version: 1, owner: 'a', turnId: input.id, deadline: origin + 300000, stamp: 'stamp',
      draft: { kind: 'preview', content: '春天来了', destination: { kind: 'post' } } },
    reply: { text: '仅显示在预览里', component: { kind: 'communitySend', label: '确认发布' } },
  } : { reply: { text: '仅显示在确认回执里' } })
  Object.assign(f.studio, { communitySend: send })
  f.post.mockResolvedValueOnce(request(call('ink_tools', { names: ['community_send_preview'] })))
    .mockResolvedValueOnce(request(call('community_send_preview', { destination: 'post', content: '春天来了' })))
    .mockImplementationOnce(async () => {
      if (mode === 'superseded') await f.act({ kind: 'communitySendCancel', offerId: input.id })
      else await f.say('顺便聊两句')
      return receipt()
    })
  await f.service.execute('a', input)
  const tail = (await f.view()).turns.at(-1)!
  expect(tail.resultOf).toBe(input.id)
  if (mode === 'expired') f.state.now += 300001
  if (mode === 'superseded' || mode === 'expired') {
    expect((await f.view()).turns.at(-1)?.reply.text).toContain('过期')
  } else expect(tail.reply.component?.kind).toBe('communitySend')
  const accept = command({ kind: mode === 'cancel' ? 'communitySendCancel' : 'communitySendConfirm', offerId: tail.id })
  await f.service.execute('a', accept)
  await f.boot().execute('a', accept)
  await f.act({ kind: 'communitySendConfirm', offerId: input.id })
  await f.act({ kind: 'communitySendConfirm', offerId: tail.id })
  expect(send.mock.calls.map(([, action]) => action.kind)).toEqual(
    mode === 'expired' || mode === 'superseded' ? ['preview'] : ['preview', mode])
  await f.act({ kind: 'chat', text: '这条呢？', replyTo: { turnId: accept.id, side: 'ink' } })
  expect(JSON.stringify(f.model.prepare.mock.calls.map(([draft]) => draft.messages))).not.toContain('仅显示在')
})

it('rejects a stale preference receipt even if the external settings owner does not advance the assistant version', async () => {
  const f = fixture()
  await f.adopt()
  // Independent scripted ordering for the stale-receipt check, not evidence of natural-language accuracy.
  directReview(f, { name: 'writing_preferences_update', args: { detail: 'less' } },
    { name: 'writing_preferences_update', args: { detail: 'more' } })
  const name = 'writing_preferences_update'
  f.studio.account.mockResolvedValue({ facts: { 结果: '已保存' }, changed: 'preferences', readTools: ['account_preferences_update'] })
  f.post.mockResolvedValueOnce(request(call('ink_tools', { names: [name] })))
    .mockResolvedValueOnce(request(...['less', 'more', 'less'].map(detail => call(name, { detail }))))
  await f.say('先调整详略，再切换。')
  expect(f.studio.account).toHaveBeenCalledTimes(2)
  const final = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!
  expect(JSON.parse(final.content)).toMatchObject({ status: 'failed', data: { error: 'receipt_version_changed' } })
})
