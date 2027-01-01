import { directReview } from './ink-assistant-direct.fixture.js'
import { memoryReview, eraseItem, workNote } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, expect, it } from 'vitest'
import { address, command, fixture, origin, receipt, target } from './ink-assistant.fixture.js'
import { noLongTermMemory } from '../../api/lib/ink-assistant/decisions.js'

function tool(f: ReturnType<typeof fixture>, name: string, args: object, answer?: string) {
  queueTools(f, [[discover(name)], [nativeCall(name, args)]], answer)
}

async function confirm(f: ReturnType<typeof fixture>) {
  expect(f.studio.send).not.toHaveBeenCalled()
  const offer = (await f.view()).turns.at(-1)!
  expect(offer.reply.component?.kind).toBe('action')
  await f.act({ kind: 'actionConfirm', offerId: offer.id })
}

function twoBooks() {
  const f = fixture()
  f.studio.readable.mockResolvedValue({
    books: new Set(['book', 'sound']), sessions: new Map([['thread', 'book'], ['other', 'sound']]),
    chapters: new Map([
      ['chapter-2', { novelId: 'book', savedAt: origin }],
      ['ch3', { novelId: 'book', savedAt: origin }],
      ['s1', { novelId: 'sound', savedAt: origin }],
    ]),
  })
  f.studio.hasBook.mockImplementation(async (_, id) => id === 'sound' || id === 'book')
  f.studio.booksNamed.mockImplementation(async (_, title) => title === '听潮人' ? ['sound'] :
    title === '同名' ? ['sound', 'book'] : title === '雾港来信' ? ['book'] : [])
  f.studio.library.mockImplementation(async (_, q) => q.titles?.[0] === '听潮人' ? {
    novelId: 'sound', titleIds: ['sound'], facts: { 作品: '听潮人' },
    dependencies: [{ book: true, novelId: 'sound' }],
  } : { facts: {}, dependencies: [] })
  return f
}

describe('single conversation across works and temporal changes', () => {
  function setupSubject() {
    const f = twoBooks()
    const other = { ...target, novelId: 'sound', novelTitle: '听潮人', sessionId: 'other' }
    f.studio.lookup.mockImplementation(async (_owner, _title, id) => id === other.novelId ? [other] : [target])
    f.studio.target.mockImplementation(async (_owner, id, sid) =>
      [other, target].find(t => t.novelId === id && t.sessionId === sid) ?? null)
    return f
  }

  it('keeps a style shelf result as a book reference without recalling it as dialogue', async () => {
    const f = setupSubject()
    Object.assign(f.studio, { craft: async () => ({ novelId: 'sound', book: { novelId: 'sound', title: '听潮人' },
      reply: { text: '《听潮人》有一份文笔。' } }) })
    await f.adopt()
    tool(f, 'craft_list', { bookTitle: '听潮人', shelf: 'style' })
    const lookup = await f.act({ kind: 'chat', ...address, text: '查看《听潮人》的文笔库' })
    expect(lookup.statusText).toContain('文笔')
    tool(f, 'studio_delegate', { book: '听潮人' })
    const next = await f.act({ kind: 'chat', ...address, text: '给这本书写第一章正文' })
    await confirm(f)
    expect(f.studio.send.mock.calls[0]?.[1].target, next.text).toMatchObject({ novelId: 'sound', sessionId: 'other' })
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).not.toContain('《听潮人》有一份文笔。')
  })

  it.each(['write', 'read', 'revoked'])('binds a late book result to the next %s without borrowing the open editor', async action => {
    const f = setupSubject()
    await f.adopt()
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: '听潮人' })]])
    let release!: () => void
    const ready = new Promise<void>(resolve => {
      f.post.mockImplementationOnce(async () => {
        await new Promise<void>(finished => { release = finished; resolve() })
        return receipt('找到了《听潮人》。')
      })
    })
    const first = command({ kind: 'chat', text: '帮我找一下听潮人这本书', ...address })
    const pending = f.service.execute('a', first)
    await ready
    await f.say('雨天泡什么茶好？')
    release()
    await pending
    expect((await f.view()).turns.at(-1)?.resultOf).toBe(first.id)
    if (action === 'revoked') f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map(), chapters: new Map() })
    if (action === 'read') {
      f.studio.excerpt.mockResolvedValueOnce({ novelId: 'sound', novelTitle: '听潮人', chapterId: 's1', savedAt: origin, text: '第一章' })
      tool(f, 'chapter_read', { book: '听潮人', index: 1 })
      await f.act({ kind: 'chat', text: '这本书第一章写了什么？', ...address })
      expect(f.studio.excerpt).toHaveBeenLastCalledWith('a', undefined, expect.objectContaining({ title: '听潮人' }))
      expect((await f.view()).turns.at(-1)?.reply.component).toMatchObject({ novelId: 'sound' })
      return
    }
    tool(f, 'studio_delegate', { book: '听潮人' })
    const result = await f.act({ kind: 'chat', text: '给这本书写第一章正文', ...address })
    if (action === 'revoked') expect(f.studio.send).not.toHaveBeenCalled()
    else {
      await confirm(f)
      expect(f.studio.send.mock.calls[0]?.[1].target, result.text).toMatchObject({ novelId: 'sound', sessionId: 'other' })
    }
  })

  it('sends manuscript corrections to the named work without storing them as a personal or story note', async () => {
    const f = setupSubject()
    await f.adopt()
    const text = '改一下《听潮人》第一章的结尾，增加悬念并保存正文'
    tool(f, 'studio_delegate', { book: '听潮人' })
    const result = await f.act({ kind: 'chat', ...address, text })
    await confirm(f)
    expect(f.store.read().account.notes).toHaveLength(0)
    expect(f.studio.send.mock.calls[0]?.[1], result.text).toMatchObject({ prompt: text, target: { novelId: 'sound', sessionId: 'other' } })
  })

  it('does not redirect a request about an unspecified new book into the current editor', async () => {
    const f = setupSubject()
    await f.adopt()
    queueTools(f, [], '你指的是哪本书？')
    const result = await f.act({ kind: 'chat', text: '给刚建的书写第一章正文', ...address })
    expect(result.text).toMatch(/书名|哪本/)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.newTarget).not.toHaveBeenCalled()
  })

  it('resolves a title after a verb before writing or recalling any decision', async () => {
    const f = twoBooks()
    await f.adopt()
    memoryReview(f, workNote('结局', '主角离开', '听潮人'))
    tool(f, 'assistant_memory_save', { book: '听潮人', label: '结局', value: '主角离开' })
    await f.say('我决定《听潮人》的结局是主角离开。', 'book')
    expect(f.store.read().account.notes).toMatchObject([{ scope: { kind: 'work', novelId: 'sound' } }])
    memoryReview(f, workNote('结局', '主角离开', '同名'))
    tool(f, 'assistant_memory_save', { book: '同名', label: '结局', value: '主角离开' })
    await f.say('我决定《同名》的结局是主角离开。', 'book')
    memoryReview(f, workNote('结局', '主角离开', '不在库里'))
    tool(f, 'assistant_memory_save', { book: '不在库里', label: '结局', value: '主角离开' })
    await f.say('我决定《不在库里》的结局是主角离开。', 'book')
    await f.say('我决定《雾港来信》的结局是《听潮人》的开头。', 'book')
    expect(f.store.read().account.notes).toHaveLength(1)
    expect(await f.service.workMemory('a', 'book', 'thread')).toMatchObject({ facts: [] })
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each(['以后回复要简短，不要记住这句话', '叫我阿夏，汇报务必简短，别记下来',
    '记住：称呼：春雨，这句话不要保存', '以后回复带上我的手机号 12345678', '以后叫我海风，只在这次对话有效',
    '以后回复直接一点，不用把这句话写进长期记忆'])('keeps a temporary or sensitive preference out of recall: %s', async text => {
    const f = fixture()
    await f.adopt()
    await f.say(text)
    expect(f.store.read().account.notes).toHaveLength(0)
    await f.say('之前我怎么要求的？')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).not.toContain(text)
  })

  it('does not classify a reminder or a writing constraint as an opt-out', () => {
    expect(noLongTermMemory('记住周五停航，别动正文。')).toBe(false)
    expect(noLongTermMemory('不要忘记明天提醒我写作')).toBe(false)
  })

  it('reacting to a previous message does not recall a retracted statement', async () => {
    const f = fixture()
    await f.adopt()
    const first = command({ kind: 'chat', text: '印章的暗号是木芙蓉。', novelId: 'book' })
    await f.service.execute('a', first)
    memoryReview(f, workNote('印章', '印章是木芙蓉'))
    tool(f, 'assistant_memory_save', { book: target.novelTitle, label: '印章', value: '印章是木芙蓉' })
    await f.say('记住，印章是木芙蓉。', 'book')
    memoryReview(f, eraseItem('fiction', '印章'))
    tool(f, 'assistant_memory_forget', { id: f.store.read().account.notes[0].id })
    await f.say('忘掉印章', 'book')
    const event = { target: { turnId: first.id, side: 'ink' }, epoch: 0, emoji: '👎', revision: 0 }
    f.post.mockClear()
    expect(await f.service.react('a', event)).toMatchObject({ ok: true })
    await f.service.reviewReaction('a', { ...event, revision: 1 })
    expect(f.post).not.toHaveBeenCalled()
  })

  it('preserves the name without brackets, then uses the verified work for the next chapter', async () => {
    const f = twoBooks()
    await f.adopt()
    f.studio.excerpt.mockResolvedValue({ novelId: 'sound', novelTitle: '听潮人', chapterId: 's1', savedAt: origin, text: '录音棚的大门开着。' })
    tool(f, 'chapter_read', { book: '听潮人', index: 1 })
    await f.say('帮我看一下听潮人这本书的第一章', 'book')
    expect(f.studio.excerpt).toHaveBeenCalledWith('a', undefined, expect.objectContaining({ title: '听潮人', index: 1 }))
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: '听潮人' })]])
    await f.say('帮我找一下听潮人这本书', 'book')
    tool(f, 'chapter_read', { book: '听潮人', index: 1 })
    await f.say('这本书第一章写了什么？', 'book')
    expect(f.studio.excerpt).toHaveBeenLastCalledWith('a', undefined, expect.objectContaining({ index: 1, title: '听潮人' }))
  })

  it('keeps decisions and watches on the book just found in chat, preserving unrelated editor notes', async () => {
    const f = twoBooks()
    await f.adopt()
    memoryReview(f, workNote('灯塔', '灯塔是蓝色的。'))
    tool(f, 'assistant_memory_save', { book: target.novelTitle, label: '灯塔', value: '灯塔是蓝色的。' })
    await f.say('记住这本书里，灯塔是蓝色的。', 'book')
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: '听潮人' })]])
    await f.say('帮我找一下听潮人这本书', 'book')
    memoryReview(f, workNote('灯塔', '灯塔是父亲留下的。'))
    tool(f, 'assistant_memory_save', { book: '听潮人', label: '灯塔', value: '灯塔是父亲留下的。' })
    await f.say('记住这本书里，灯塔是父亲留下的。', 'book')
    expect(f.store.read().account.notes).toMatchObject([
      { scope: { novelId: 'book' }, value: '灯塔是蓝色的。' },
      { scope: { novelId: 'sound' }, value: '灯塔是父亲留下的。' },
    ])
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: '听潮人' })]])
    await f.say('帮我找一下听潮人这本书', 'book')
    directReview(f, { name: 'book_watch', args: { book: '听潮人', text: '人名是否前后一致' } })
    tool(f, 'book_watch', { book: '听潮人', text: '人名是否前后一致' })
    await f.say('关注这本书里人名是否前后一致', 'book')
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'watch', novelId: 'sound' }])
  })
  it.each(['记住这本书里，灯塔是父亲留下的。', '这本书暂停提醒', '帮我关注这本书的主线'])('asks before changing an ambiguous work: %s', async instruction => {
    const f = twoBooks()
    await f.adopt()
    f.studio.library.mockResolvedValueOnce({ facts: { 作品查询: '重名' }, dependencies: [] })
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: '听潮人' })]])
    await f.say('帮我找一下听潮人这本书', 'book')
    queueTools(f, [], '你指的是哪本书？')
    expect((await f.say(instruction, 'book')).text).toMatch(/哪本书/)
    expect(f.store.read().account.notes).toHaveLength(0)
    expect(f.store.read().account.agreements).toHaveLength(0)
    expect(f.store.read().account.bookAttention).toBeUndefined()
  })

  it.each(['重名', '未命中'])('keeps an unresolved named reference (%s) separate from the open editor', async reason => {
    const f = twoBooks()
    await f.adopt()
    f.studio.library.mockResolvedValueOnce({ facts: { 作品查询: reason }, dependencies: [] })
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: '听潮人' })]])
    await f.say('帮我找一下听潮人这本书', 'book')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).toContain(reason)
    f.model.prepare.mockClear()
    queueTools(f, [], '你指的是哪本书？')
    expect((await f.say('这本书第一章写了什么？', 'book')).text).toMatch(/哪本书/)
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    expect(f.studio.library).toHaveBeenCalledOnce()
  })

  it.each([false, true])('retains the work resolved by the latest concrete lookup (previous chapter %s)', async previous => {
    const f = twoBooks()
    await f.adopt()
    const request = command({ kind: 'chat', text: '我在写的故事里有没有一部跟声音有关？', novelId: 'book' })
    const lookup = (area: string, fields: object) => ({ id: area, type: 'function' as const, function: {
      name: 'ink_find', arguments: JSON.stringify({ area, ...fields }),
    } })
    const calls = [lookup('books', { keyword: '听潮' })]
    if (previous) {
      calls.unshift(lookup('chapters', { book: target.novelTitle, chapter: 1 }))
      f.studio.library.mockResolvedValueOnce({ facts: { 章节: '雨季密信' }, novelId: 'book', titleIds: ['book'],
        passage: { novelId: 'book', title: target.novelTitle, chapterTitle: '雨季密信', chapterId: 'chapter-2', savedAt: origin },
        dependencies: [{ novelId: 'book', chapterId: 'chapter-2', savedAt: origin }] })
    }
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: '听潮人' },
      book: { novelId: 'sound', title: '听潮人' }, dependencies: [{ book: true, novelId: 'sound' }] })
    f.post.mockResolvedValueOnce({ ...receipt(''), calls }).mockResolvedValueOnce(receipt('《听潮人》。'))
    const reply = await f.service.execute('a', request)
    expect(reply.component).toMatchObject({ kind: 'book', novelId: 'sound' })
    expect(f.store.read().entries.get(request.id)?.scope).toBe('sound')
    if (previous) {
      await f.act({ kind: 'chat', text: '这是伏笔，别提前揭开。', replyTo: { turnId: request.id, side: 'ink' } })
      expect(f.store.read().account.notes).toHaveLength(0)
    } else {
      tool(f, 'chapter_read', { book: '听潮人', index: 1 })
      await f.say('这本书第一章写了什么？', 'book')
      expect(f.studio.excerpt).toHaveBeenCalledWith('a', undefined, expect.objectContaining({ index: 1, title: '听潮人' }))
    }
  })

  it('does not use the displayed chapter or novel title as a memory key', async () => {
    const f = twoBooks()
    await f.adopt()
    for (const [i, title] of ['第一章', '第二章'].entries()) {
      const read = command({ kind: 'chat', text: '帮我看看' + title, novelId: 'book' })
      f.studio.excerpt.mockResolvedValueOnce({ novelId: 'book', novelTitle: target.novelTitle, chapterId: i ? 'ch3' : 'chapter-2',
        chapterTitle: '无题', savedAt: origin, text: '只读章节内容' + i })
      tool(f, 'chapter_read', { current: true, index: i + 1 })
      await f.service.execute('a', read)
      memoryReview(f, workNote(title + '伏笔', i ? '这是伏笔，留到终章' : '这是伏笔，别提前揭开'))
      tool(f, 'assistant_memory_save', { book: target.novelTitle, label: title + '伏笔', value: i ? '这是伏笔，留到终章' : '这是伏笔，别提前揭开' })
      await f.act({ kind: 'chat', text: i ? '这是伏笔，留到终章。' : '这是伏笔，别提前揭开。',
        replyTo: { turnId: read.id, side: 'ink' } })
    }
    const live = await f.service.memories('a')
    expect(live.items).toHaveLength(2)
    expect(live.items[0].id).not.toBe(live.items[1].id)
    expect(JSON.stringify(live)).not.toContain('只读章节内容')
    const note = live.items[0]
    await f.act({ kind: 'remember', noteId: note.id, scope: note.scope, label: note.label, value: '这是笔误', version: live.version })
    expect((await f.service.memories('a')).items.map(n => n.value)).toEqual(['这是笔误', '这是伏笔，别提前揭开'])
  })

  it.each([
    '让当前创作会话核对这本书的设定', '请当前创作会话核对这本书的设定',
    '请这个写作会话核对这部小说的角色', '请当前的任务会话检查这本小说里的日期',
    '让当前会话对照《雾港来信》检查这本书的设定',
  ])('asks about a conflicting current session and book instead of sending to either (%s)', async text => {
    const f = twoBooks()
    await f.adopt()
    f.studio.lookup.mockResolvedValue([{ ...target, novelId: 'sound', sessionId: 'other' }])
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: '听潮人' })]])
    await f.say('帮我找一下听潮人这本书', 'book')
    tool(f, 'studio_delegate', { current: true, book: '听潮人' }, '你指的是哪本书？')
    const response = await f.act({ kind: 'chat', text, ...address })
    expect(response.text).toContain('哪本书')
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('never substitutes the editor for a prior task when moving between books', async () => {
    const f = twoBooks()
    await f.adopt()
    f.state.status = 'done'
    await f.act({ kind: 'delegate', text: '核对来信', ...address })
    await f.act({ kind: 'chat', text: '让刚才的会话核对前三章', novelId: 'sound', sessionId: 'other' })
    expect(f.studio.send).toHaveBeenCalledOnce()
    await f.act({ kind: 'delegate', text: '核对旧信', ...address })
    f.studio.lookup.mockResolvedValue([])
    tool(f, 'studio_delegate', { book: '听潮人' })
    await f.act({ kind: 'chat', text: '再核对《听潮人》的时间线', ...address })
    expect(f.studio.lookup).toHaveBeenLastCalledWith('a', undefined, 'sound')
    expect(f.studio.send).toHaveBeenCalledTimes(2)
  })

  it.each(['before', 'after'])('rechecks account permission %s provider dispatch, never repeating a write', async stage => {
    const f = fixture()
    await f.adopt()
    f.studio.account.mockResolvedValue({ facts: { 昵称: '禾叶' }, readTools: ['account_profile'] })
    f.studio.accountAllowed.mockResolvedValue(false)
    if (stage === 'after') f.studio.accountAllowed.mockResolvedValueOnce(true)
    tool(f, 'account_profile_get', { fields: ['nickname'] }, '昵称叫禾叶。')
    const answer = await f.say('我的个人资料有哪些？')
    expect(f.studio.account).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(stage === 'before' ? 2 : 3)
    expect(JSON.stringify(answer)).not.toContain('禾叶')
  })

  it('inherits account access through a quote, without making it a general conversation memory', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.account.mockResolvedValue({ facts: { 昵称: '禾叶' }, readTools: ['account_profile'] })
    const source = command({ kind: 'chat', text: '我的个人资料有哪些？' })
    tool(f, 'account_profile_get', { fields: ['nickname'] }, '昵称叫禾叶。')
    await f.service.execute('a', source)
    const quote = (id: string) => command({ kind: 'chat', text: '这是什么意思？', replyTo: { turnId: id, side: 'ink' } })
    const explanation = quote(source.id)
    await f.service.execute('a', explanation)
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).toContain('禾叶')
    expect(f.store.read().entries.get(explanation.id)).toMatchObject({
      readTools: ['account_profile'], noArchive: true, accountContext: true, context: false,
    })
    f.studio.accountAllowed.mockResolvedValue(false)
    f.model.prepare.mockClear()
    for (const id of [source.id, explanation.id]) await f.service.execute('a', quote(id))
    expect(f.model.prepare).not.toHaveBeenCalled()
    await f.say('聊聊今天的安排')
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain('禾叶')
  })

  it('notifies a verified completion, never progress, quiet devices, stale receipts or invalid destinations', async () => {
    const f = fixture()
    await f.adopt()
    const c = command({ kind: 'delegate', text: '核对来信', ...address })
    await f.service.execute('a', c)
    expect(await f.service.notification('a', c.id, false, false)).toBeNull()
    f.state.status = 'done'
    await f.service.status('a', c.id)
    expect(await f.service.notification('a', c.id, false, false)).toMatchObject({ kind: 'result' })
    expect(await f.service.notification('a', c.id, false, true)).toBeNull()
    expect(await f.service.notification('a', c.id, true, false)).toBeNull()
    f.state.status = 'changed'
    expect(await f.service.notification('a', c.id, false, false)).toBeNull()
  })
})
