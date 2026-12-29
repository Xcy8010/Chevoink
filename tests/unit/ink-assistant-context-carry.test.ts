import { describe, expect, it } from 'vitest'
import type { Prisma } from '@prisma/client'
import { readLibrary } from '../../api/lib/ink-assistant/library.js'
import { finishBookCandidates, recentDiscussion } from '../../api/lib/ink-assistant/context-facts.js'
import { noteContext, recentPairs } from '../../api/lib/ink-assistant/memory-context.js'
import { minimumChat, ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { referredWork } from '../../api/lib/ink-assistant/lookup-tools.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { memoryReview, workNote } from './ink-assistant-memory.fixture.js'

const book = { novelId: 'other-secret-id', title: '收声人' }
const port = { novelId: 'book', title: '雾港来信' }
const follow = () => command({ kind: 'chat', text: '刚才这本书第一章写的什么？', novelId: 'book' })

async function firstTurn() {
  const f = fixture()
  await f.adopt()
  f.studio.hasBook.mockImplementation(async (owner, id) => owner === 'a' && ['book', book.novelId].includes(id))
  f.studio.readable.mockImplementation(async owner => ({
    books: new Set(owner === 'a' ? ['book', book.novelId] : []), sessions: new Map(), chapters: new Map(),
  }))
  f.studio.booksNamed.mockImplementation(async (owner, title) => owner === 'a' && title === book.title ? [book.novelId] : [])
  f.studio.library.mockResolvedValue({
    book, novelId: book.novelId, facts: { 作品: [book.title], 摘要: '仅首轮可见' },
    dependencies: [{ book: true, novelId: book.novelId }], readTools: ['account_novels'],
  })
  queueTools(f, [[nativeCall('ink_find', { area: 'books', keyword: book.title })]], '找到了，首轮私有答复。')
  const request = command({ kind: 'chat', text: '找一下收声人这本书。', novelId: 'book' })
  await f.service.execute('a', request)
  const source = f.store.read().entries.get(request.id)!
  expect(source.bookReference).toEqual(book)
  f.state.now += 1000
  return { ...f, source }
}

// Deliberately return the two works in the opposite order from the answer.
// The page happens to be the last separately queried book.
async function listed(answer = '1. 《雾港来信》\n2. 《收声人》', singlePage = false) {
  const f = fixture()
  await f.adopt()
  const works = [book, port]
  f.studio.hasBook.mockImplementation(async (owner, id) => owner === 'a' && works.some(w => w.novelId === id))
  f.studio.readable.mockImplementation(async owner => ({
    books: new Set(owner === 'a' ? works.map(w => w.novelId) : []), sessions: new Map(), chapters: new Map(),
  }))
  f.studio.booksNamed.mockImplementation(async (owner, title) =>
    works.filter(w => owner === 'a' && w.title === title).map(w => w.novelId))
  f.studio.library.mockImplementation(async (_, query) => {
    const rows = works.filter(w => !query.titles || query.titles.includes(w.title))
    const only = rows.length === 1 ? rows[0] : undefined
    return { book: only, novelId: only?.novelId, titleIds: only && [only.novelId],
      facts: { 作品: { 总数: rows.length, 页码: 1, 本页: rows.map(w => ({ 书名: w.title, 详情: '不可跨轮拷贝' })) } },
      dependencies: rows.map(w => ({ book: true as const, novelId: w.novelId })), readTools: ['account_novels'] }
  })
  const calls = singlePage ? [nativeCall('ink_find', { area: 'books' })] :
    works.map(w => nativeCall('ink_find', { area: 'books', book: w.title }))
  queueTools(f, [calls], answer)
  const input = command({ kind: 'chat', text: '先列雾港来信再列收声人，首轮备注。', novelId: port.novelId })
  await f.service.execute('a', input)
  const source = f.store.read().entries.get(input.id)!
  f.state.now += 1000
  return { ...f, source }
}

describe('verified ordered book references (scripted native calls, isolated journal)', () => {
  it('separates a same-scope author message from a catalog lookup with no matched works', async () => {
    const f = fixture()
    await f.adopt()
    const db = {
      $queryRaw: async () => [{ tool_rules: [] }],
      novel: { count: async () => 0, findMany: async () => [] },
    } as unknown as Prisma.TransactionClient
    f.studio.library.mockImplementation((owner, q) => readLibrary(db, owner, q, async () => []))
    queueTools(f, [[nativeCall('ink_find', { area: 'books' })]], '这次没有找到匹配项。')
    const initial = command({ kind: 'chat', text: '我想找《春湖纪》和《早班车》。', novelId: port.novelId })
    await f.service.execute('a', initial)
    const row = f.store.read().entries.get(initial.id)!
    expect(referredWork(row).ambiguous).toBe(true)
    await f.say('我的书就在这里。', port.novelId)
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages.some(m => m.role === 'user' && m.content.includes('我想找《春湖纪》和《早班车》'))).toBe(true)
    expect(JSON.stringify(messages)).not.toContain('上轮答复顺序')
    expect(f.studio.booksNamed).not.toHaveBeenCalled()
    await f.say('你好')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toContain('早班车')
  })

  it('retains an exact title binding without a card, but never resolves a changed or missing dependency to the editor', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.hasBook.mockResolvedValue(true)
    f.studio.readable.mockResolvedValue({ books: new Set([port.novelId, book.novelId]), sessions: new Map(), chapters: new Map() })
    f.studio.library.mockResolvedValue({ novelId: book.novelId, titleIds: [book.novelId],
      dependencies: [{ book: true, novelId: book.novelId }], facts: { 作品: book.title } })
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: book.title })]], '找到了。')
    const first = command({ kind: 'chat', text: '找一下收声人。', novelId: port.novelId })
    await f.service.execute('a', first)
    const row = f.store.read().entries.get(first.id)!
    expect(referredWork(row)).toMatchObject({ id: book.novelId, ambiguous: false })
    expect(referredWork({ ...row, outcome: 'cancelled' }).ambiguous).toBe(true)
    expect(await recentDiscussion(f.store.read().account, f.studio, 'a', row, f.state.now, port.novelId)).toBeUndefined()
    for (const dependencies of [[], [{ book: true as const, novelId: port.novelId }]]) {
      const missing = { ...row, dependencies, bookCandidates: { lookups: 1, books: [] } }
      finishBookCandidates(missing)
      expect(referredWork(missing).ambiguous).toBe(true)
    }
  })

  it.each(['expired', 'cancelled', 'edited', 'dependencies'])('withdraws a stale source before the next discovery response (%s)', async mode => {
    const f = await listed()
    const before = f.store.read().charges.length
    f.model.prepare.mockClear()
    f.post.mockImplementationOnce(async () => {
      if (mode === 'expired') f.state.now += 1800001
      else await f.store.locked('a', async tx => {
        const source = (await tx.entry(f.source.turn.id))!
        if (mode === 'cancelled') source.outcome = 'cancelled'
        if (mode === 'edited') source.turn.reply.text += '\n改过的内容'
        if (mode === 'dependencies') source.dependencies = source.dependencies?.slice(1)
        await tx.save(source)
      })
      return { ...receipt(''), calls: [nativeCall('ink_tools', { names: ['assistant_tasks'] })] }
    })
    await f.service.execute('a', follow())
    expect(f.model.prepare.mock.calls.map(([d]) => JSON.stringify(d.messages).includes(book.title))).toEqual([true, false])
    expect(f.store.read().charges.length).toBe(before + 2)
    expect(f.studio.library).toHaveBeenCalledTimes(2)
  })

  it.each(['current', 'before review', 'in review'])('does not restore withdrawn titles from a nested identity review (%s)', async mode => {
    const f = await listed()
    const before = f.store.read().charges.length
    f.model.prepare.mockClear()
    f.identity({ assistant_name: '晓月' })
    f.post.mockImplementationOnce(async () => {
      if (mode === 'before review') f.state.now += 1800001
      return { ...receipt(''), calls: [nativeCall('assistant_profile_update', { name: '晓月' })] }
    })
    if (mode === 'in review') {
      f.model.prepare.mockResolvedValueOnce(f.post).mockResolvedValueOnce(async link => {
        const result = await f.review(link)
        await f.store.locked('a', async tx => {
          const source = (await tx.entry(f.source.turn.id))!
          await tx.save({ ...source, outcome: 'cancelled' })
        })
        return result
      })
    }
    await f.say('你以后叫晓月吧。', port.novelId)
    expect(f.model.prepare.mock.calls.map(([d]) => JSON.stringify(d.messages).includes(book.title))).toEqual([true, false, false])
    expect(f.review).toHaveBeenCalledOnce()
    expect(f.store.read().account.profile?.name).toBe('晓月')
    expect(f.store.read().charges.length).toBe(before + 3)
  })

  it('settles the received calls but never writes through a withdrawn reference or falls back to the open editor', async () => {
    const f = await listed()
    f.model.prepare.mockClear()
    const before = f.store.read().charges.length
    memoryReview(f, workNote('渡口', '渡口在北岸。', book.title))
    queueTools(f, [[nativeCall('ink_tools', { names: ['assistant_memory_save'] })]])
    f.post.mockImplementationOnce(async () => {
      await f.store.locked('a', async tx => {
        const source = (await tx.entry(f.source.turn.id))!
        await tx.save({ ...source, outcome: 'cancelled' })
      })
      return { ...receipt(''), calls: [nativeCall('assistant_memory_save', { book: book.title, label: '渡口', value: '渡口在北岸。' })] }
    })
    await f.say('记住后一本里的设定，渡口在北岸。', port.novelId)
    expect(f.store.read().account.notes).toHaveLength(0)
    expect(f.review).not.toHaveBeenCalled()
    expect(f.store.read().charges.length).toBe(before + 2)
    expect(f.model.prepare).toHaveBeenCalledTimes(2)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it('binds two independent keyword results with visible chapter titles to their own work and saved version', async () => {
    const f = fixture()
    await f.adopt()
    const works = [
      { novelId: 'work-lake', title: '春湖纪', chapterId: 'lake-4', chapter: '渡船' },
      { novelId: 'work-city', title: '白城', chapterId: 'city-8', chapter: '落雪' },
    ]
    const savedAt = f.state.now
    f.studio.hasBook.mockImplementation(async (owner, id) => owner === 'a' && works.some(w => w.novelId === id))
    f.studio.readable.mockImplementation(async () => ({
      books: new Set(works.map(w => w.novelId)), sessions: new Map(),
      chapters: new Map(works.map(w => [w.chapterId, { novelId: w.novelId, savedAt }])),
    }))
    f.studio.booksNamed.mockImplementation(async (_, title) => works.filter(w => w.title === title).map(w => w.novelId))
    f.studio.library.mockImplementation(async (_, query) => {
      const { novelId, title, chapterId, chapter } = works.find(w => w.title === query.keyword)!
      return { novelId, book: { novelId, title }, readTools: ['account_novels', 'chapter_list_summaries', 'task_context_list'],
        dependencies: [{ novelId, book: true }, { novelId, chapterId, savedAt }],
        facts: { 作品: { 总数: 1, 页码: 1, 总页数: 1, 本页: [{ 书名: title, 创作会话数: 2, 章节数: 8,
          最近修改: { 卷: 1, 章: 4, 标题: chapter, 时间: new Date(savedAt) } }] } } }
    })
    const answer = '两本都找到了。\n\n' + works.map(w =>
      '**《' + w.title + '》** — 创作会话 2 个，共 8 章，最近一次改在第 1 卷第 4 章《' + w.chapter + '》，时间是 12 月 18 日。').join('\n')
    queueTools(f, [works.map(w => nativeCall('ink_find', { area: 'books', keyword: w.title }))], answer)
    const first = command({ kind: 'chat', text: '春湖纪和白城按这个次序列一下。' })
    await f.service.execute('a', first)
    const source = f.store.read().entries.get(first.id)!
    expect(source.bookCandidates?.books.map(b => b.title)).toEqual(works.map(w => w.title))
    expect(JSON.stringify(source.bookCandidates)).not.toMatch(/渡船|落雪/)
    const { account } = f.store.read()
    const altered = { ...source, turn: { ...source.turn, reply: { text: answer.replace('渡船', '落雪') } } }
    expect(await recentDiscussion(account, f.studio, 'a', altered, f.state.now)).toBeUndefined()
    f.studio.readable.mockResolvedValueOnce({ books: new Set(works.map(w => w.novelId)), sessions: new Map(),
      chapters: new Map(works.map(w => [w.chapterId, { novelId: w.novelId, savedAt: savedAt + 1 }])) })
    expect(await recentDiscussion(account, f.studio, 'a', source, f.state.now)).toBeUndefined()
    expect(f.studio.booksNamed).not.toHaveBeenCalled()
    await f.say('后一本目录有什么？')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    const facts = JSON.parse(messages[1].content.slice('参考资料\n'.length)).墨域资料
    expect(facts.最近明确讨论.上轮答复顺序).toEqual(['春湖纪', '白城'])
    expect(JSON.stringify(messages)).not.toMatch(/渡船|落雪|work-city|lake-4|chapterDigest/)
    expect(f.studio.library).toHaveBeenCalledTimes(2)
  })

  it('distinguishes whole short titles from prose, links, quotes, code, file names and unverified list items', async () => {
    const { source } = await listed()
    const short = [{ ...port, title: '海' }, { ...book, title: '灯' }]
    const extract = (text: string) => {
      const row = { ...source, bookCandidates: { lookups: 2, books: short }, turn: { ...source.turn, reply: { text } } }
      finishBookCandidates(row)
      return row.bookCandidates.books
    }
    for (const text of ['海面有灯光', '《海》、灯光', '> 《海》\n> 《灯》', '[《海》](https://x/《灯》)',
      '海.txt、灯.md', '《海》.txt、灯.md', '《海》.txt、《灯》.md', '`《海》《灯》`', '~~~\n《海》《灯》\n~~~',
      '2. 《海》\n1. 《灯》', '1. 《海》\n2. 未核实\n3. 《灯》', '《海》《河》《灯》', '《海》《灯》《海》',
    ]) expect(extract(text)).toEqual([])
    for (const text of ['《海》、 《灯》', '1. 海\n2. 灯', '- 海\n- 灯', '海、灯', '1、**《海》**\n2、**《灯》**']) {
      expect(extract(text)).toEqual(short)
    }
  })

  it.each([false, true])('carries the displayed order once, without the last read becoming a selection (one page %s)', async singlePage => {
    const f = await listed(undefined, singlePage)
    expect(f.source.bookCandidates?.books).toEqual([port, book])
    expect(f.source.bookReference).toBeUndefined()
    expect(referredWork(f.source)).toMatchObject({ ambiguous: true, id: undefined })
    const next = command({ kind: 'chat', text: '后一本的目录呢？', novelId: port.novelId })
    await f.boot().execute('a', next)
    const draft = f.model.prepare.mock.calls.at(-1)![0]
    const facts = JSON.parse(draft.messages[1].content.slice('参考资料\n'.length)).墨域资料
    expect(facts.最近明确讨论).toMatchObject({ 上轮答复顺序: [port.title, book.title], 时间: f.source.turn.at })
    expect(facts.最近引用).toBeUndefined()
    expect(JSON.stringify(draft.messages)).not.toMatch(/首轮备注|不可跨轮拷贝|other-secret-id|《雾港来信》/)
    expect(f.studio.library).toHaveBeenCalledTimes(singlePage ? 1 : 2)
    expect(f.store.read().entries.get(next.id)).toMatchObject({ scope: port.novelId,
      dependencies: expect.arrayContaining([book, port].map(w => ({ book: true, novelId: w.novelId }))) })
    await f.say('继续聊聊吧。', port.novelId)
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/上轮答复顺序|首轮备注|收声人/)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each(['《雾港来信》', '雾港来信、收声人、收声人', '《未查到的作品》《雾港来信》《收声人》'])(
    'drops an incomplete or ambiguous display without falling back to the open book: %s', async answer => {
      const f = await listed(answer)
      await f.say('那第二个呢？', port.novelId)
      expect(f.studio.booksNamed).not.toHaveBeenCalled()
      expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/首轮备注|雾港来信|收声人/)
    })

  it('requires a complete live receipt, all source guards, exact versions and an unchanged display order', async () => {
    const f = await listed()
    const row = f.source
    const { account } = f.store.read()
    const check = (patch = {}, state = {}, owner = 'a') =>
      recentDiscussion({ ...account, ...state }, f.studio, owner, { ...row, ...patch }, f.state.now, port.novelId)
    for (const patch of [
      { phase: 'unknown' }, { phase: 'pending' }, { outcome: 'cancelled' }, { hidden: true }, { noArchive: true },
      { privateReceipt: true }, { version: -1 }, { epoch: -1 }, { readTools: [] }, { dependencies: [{ book: true, novelId: port.novelId }] },
      { turn: { ...row.turn, reply: { text: '收声人、雾港来信' } } },
      { tools: { steps: row.tools!.steps.slice(1) } },
      { tools: { steps: row.tools!.steps.map(s => ({ ...s, state: 'failed' })) } },
    ]) expect(await check(patch)).toBeUndefined()
    expect(await check({}, { assistantMemoryDisabled: true })).toBeUndefined()
    expect(await check({}, { recallFloor: { personal: 0, works: [{ novelId: book.novelId, since: account.version + 1 }] } })).toBeUndefined()
    expect(await check({}, {}, 'b')).toBeUndefined()
    f.studio.accountAllowed.mockResolvedValueOnce(false)
    expect(await check()).toBeUndefined()
    expect(f.studio.booksNamed).not.toHaveBeenCalled()
    f.studio.booksNamed.mockResolvedValueOnce([port.novelId]).mockResolvedValueOnce([book.novelId, 'another'])
    expect(await check()).toBeUndefined()
  })

  it.each(['不要参考以前的作品。', '只列书名。'])('does not read or carry a list under a restricted request: %s', async text => {
    const f = await listed()
    await f.say(text, port.novelId)
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/上轮答复顺序|雾港来信|收声人/)
    expect(f.studio.booksNamed).not.toHaveBeenCalled()
  })

  it('never truncates the list into a different target at the budget floor', async () => {
    const f = await listed()
    f.state.plan = 'free'
    f.policy.trial = minimumChat
    await f.say('后一本呢？', port.novelId)
    // The compact-directory floor includes its schema. A text-only reply can
    // instead use the spare bytes for the complete, still-authorized order.
    expect(f.post).toHaveBeenCalledTimes(3)
    const draft = f.model.prepare.mock.calls.at(-1)![0]
    const facts = JSON.parse(draft.messages[1].content.slice('参考资料\n'.length)).墨域资料
    expect(facts.最近明确讨论.上轮答复顺序).toEqual([port.title, book.title])
    expect(facts.最近引用).toBeUndefined()
    expect(draft.tools).toBeUndefined()
    expect(draft.ceiling).toBeLessThanOrEqual(minimumChat)
    expect(f.studio.library).toHaveBeenCalledTimes(2)
    const exhausted = await listed()
    exhausted.state.plan = 'free'
    exhausted.policy.trial = minimumChat - 1
    await exhausted.say('后一本呢？', port.novelId)
    expect(exhausted.post).toHaveBeenCalledTimes(2)
    expect(exhausted.studio.library).toHaveBeenCalledTimes(2)
  })

  it('rechecks even the non-current title before a later provider request', async () => {
    const f = await listed()
    f.model.prepare.mockResolvedValueOnce(f.post).mockImplementationOnce(async () => {
      f.studio.booksNamed.mockImplementation(async (_, title) => title === port.title ? [port.novelId] : [])
      return f.post
    })
    queueTools(f, [[nativeCall('ink_find', { area: 'books', book: port.title })]])
    const result = await f.say('再核实一下第一本。', port.novelId)
    expect(result.delivery).toBe('not-sent')
    expect(f.post).toHaveBeenCalledTimes(3)
  })

  it('revalidates the list on retry after an independently refused send', async () => {
    const f = await listed()
    const request = follow()
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    await f.service.execute('a', request)
    const original = f.model.prepare.mock.calls.at(-1)![0].messages
    const retry = f.store.read().entries.get(request.id)!.chatRetry!
    expect(retry.discussion).toBe(f.source.turn.id)
    expect(JSON.stringify(retry)).not.toMatch(/雾港来信|收声人/)
    const input = { request: request.id, epoch: 0, attempt: retry.attempt }
    f.studio.readable.mockResolvedValueOnce({ books: new Set([port.novelId]), chapters: new Map(), sessions: new Map() })
    expect((await f.service.retry('a', input)).failure).toBe('stale')
    expect(f.post).toHaveBeenCalledTimes(3)
    await f.boot().retry('a', input)
    expect(f.post).toHaveBeenCalledTimes(4)
    expect(f.model.prepare.mock.calls.at(-1)![0].messages).toEqual(original)
  })
})

describe('cross-work discussion hints with an isolated journal and scripted provider protocol', () => {
  it('keeps the verified title and time separate from the page, without forwarding foreign history or selecting a tool', async () => {
    const f = await firstTurn()
    const request = follow()
    await f.service.execute('a', request)
    const draft = f.model.prepare.mock.calls.at(-1)![0]
    const facts = JSON.parse(draft.messages[1].content.slice('参考资料\n'.length)).墨域资料
    expect(facts.最近明确讨论).toEqual({ 作品名: book.title, 时间: f.source.turn.at })
    expect(JSON.stringify(draft.messages)).not.toMatch(/找一下收声人|首轮私有答复|仅首轮可见|other-secret-id/)
    expect(draft.runtime).toBeUndefined()
    expect(facts.可查当前作品).toBe(true)
    expect(f.store.read().entries.get(request.id)).toMatchObject({
      scope: 'book', dependencies: expect.arrayContaining([{ book: true, novelId: book.novelId }]), readTools: ['account_novels'],
    })
    expect(f.studio.library).toHaveBeenCalledTimes(1)
    expect(f.studio.send).not.toHaveBeenCalled()
    f.studio.accountAllowed.mockResolvedValue(false)
    expect((await f.view()).turns.find(turn => turn.id === request.id)?.message).toBeUndefined()
  })

  it('retains server event dates, scope and memory provenance without revealing source identifiers', async () => {
    const f = await firstTurn()
    const notes = noteContext([{ id: 'secret-note', scope: { kind: 'personal' }, label: '称呼', value: '阿夏',
      origin: f.source.turn.id, updated: f.state.now }], '你好')
    expect(notes).toEqual([['个人偏好', '称呼', '阿夏', '对话，更新于' + new Date(f.state.now).toISOString()]])
    expect(recentPairs([f.source])[0].message).toBe('[' + f.source.turn.at + '] ' + f.source.turn.message)
  })

  it.each(['renamed', 'revoked'])('blocks before the provider send if access changes during preparation (%s)', async change => {
    const f = await firstTurn()
    f.model.prepare.mockImplementationOnce(async () => {
      if (change === 'renamed') f.studio.booksNamed.mockResolvedValue([])
      else f.studio.accountAllowed.mockResolvedValue(false)
      return f.post
    })
    const result = await f.service.execute('a', follow())
    expect(result.delivery).toBe('not-sent')
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('keeps a model-selected current lookup on the open page even after discussing another book', async () => {
    const f = await firstTurn()
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: ['当前书'] }, dependencies: [], novelId: 'book' })
    queueTools(f, [[nativeCall('ink_find', { area: 'books', current: 'book' })]], '这是当前作品。')
    await f.say('说说现在打开的作品', 'book')
    expect(f.studio.library.mock.calls.at(-1)?.[1]).toMatchObject({ novelId: 'book', books: true })
  })

  it('never rescues a stale, muted, unrelated, ambiguous, pending or unverified source', async () => {
    const f = await firstTurn()
    const { account } = f.store.read()
    const row = f.source
    const check = (patch = {}, state = {}, time = f.state.now, owner = 'a') =>
      recentDiscussion({ ...account, ...state }, f.studio, owner, { ...row, ...patch }, time, 'book')
    for (const patch of [
      { phase: 'pending' }, { phase: 'unknown' }, { hidden: true }, { noArchive: true }, { scope: 'book' },
      { epoch: -1 }, { version: -1 }, { accountContext: true }, { privateReceipt: true },
      { library: { books: true } }, { library: { ...row.library, titleOnly: true } },
      { tools: { steps: [...row.tools!.steps, ...row.tools!.steps] } }, { readTools: [] },
    ]) expect(await check(patch)).toBeUndefined()
    expect(await check({}, { assistantMemoryDisabled: true })).toBeUndefined()
    expect(await check({}, { recallFloor: { personal: 0, works: [{ novelId: book.novelId, since: account.version + 1 }] } })).toBeUndefined()
    expect(await check({}, {}, f.state.now - 2000)).toBeUndefined()
    expect(await check({}, {}, f.state.now + 1800000)).toBeUndefined()
    expect(await check({}, {}, f.state.now, 'b')).toBeUndefined()
    f.studio.accountAllowed.mockResolvedValueOnce(false)
    expect(await check()).toBeUndefined()
    expect(f.studio.booksNamed).not.toHaveBeenCalled()
    for (const ids of [[], ['replacement'], [book.novelId, 'duplicate']]) {
      f.studio.booksNamed.mockResolvedValueOnce(ids)
      expect(await check()).toBeUndefined()
    }
  })

  it('revalidates the original discussion and digest before retrying, without copying its title into retry storage', async () => {
    const f = await firstTurn()
    const request = follow()
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    await f.service.execute('a', request)
    const original = f.model.prepare.mock.calls.at(-1)![0].messages
    const retry = f.store.read().entries.get(request.id)!.chatRetry!
    expect(retry.discussion).toBe(f.source.turn.id)
    expect(JSON.stringify(retry)).not.toContain(book.title)
    const input = { request: request.id, epoch: 0, attempt: retry.attempt }
    f.studio.booksNamed.mockResolvedValueOnce([])
    expect((await f.service.retry('a', input)).failure).toBe('stale')
    expect(f.post).toHaveBeenCalledTimes(3)
    f.post.mockResolvedValueOnce(receipt('还需要查阅第一章。'))
    await f.boot().retry('a', input)
    expect(f.post).toHaveBeenCalledTimes(4)
    expect(f.model.prepare.mock.calls.at(-1)![0].messages).toEqual(original)
  })
})
