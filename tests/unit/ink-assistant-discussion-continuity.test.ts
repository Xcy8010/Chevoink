import { expect, it, vi } from 'vitest'
import { liveDiscussion, recentDiscussion } from '../../api/lib/ink-assistant/context-facts.js'
import { ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const work = { novelId: 'new-private-id', title: '问道山河' }
const hour = 3600000

async function created(oldPage = false) {
  const f = fixture()
  await f.adopt()
  f.state.now = Date.parse('2026-12-18T23:40:00+08:00')
  f.studio.hasBook.mockImplementation(async (owner, id) => owner === 'a' && [work.novelId, 'book'].includes(id))
  f.studio.readable.mockImplementation(async owner => ({
    books: new Set(owner === 'a' ? ['book', work.novelId] : []), sessions: new Map(), chapters: new Map(),
  }))
  f.studio.booksNamed.mockImplementation(async (owner, title) => owner === 'a' && title === work.title ? [work.novelId] : [])
  if (oldPage) {
    const book = { novelId: 'book', title: '早先那本' }
    f.studio.library.mockResolvedValueOnce({ book, novelId: 'book', facts: { 作品: [book.title] },
      dependencies: [{ book: true, novelId: 'book' }], readTools: ['account_novels'] })
    queueTools(f, [[nativeCall('ink_find', { area: 'books', keyword: book.title })]], '之前查询的作品。')
    await f.say('查查早先那本', 'book')
    f.state.now += 2000
  }
  const create = vi.fn(async () => ({ kind: 'created', book: work }))
  Object.assign(f.studio, { createBlankBook: create })
  const args = { title: work.title }
  directReview(f, { name: 'novel_blank_create', args })
  queueTools(f, [[discover('novel_blank_create')], [nativeCall('novel_blank_create', args)]], '首轮私有回执。')
  const input = command({ kind: 'chat', text: '新建玄幻小说《问道山河》' })
  await f.service.execute('a', input)
  const source = f.store.read().entries.get(input.id)!
  expect(source.createdBook).toBe(true)
  const facts = () => JSON.parse(f.model.prepare.mock.calls.at(-1)![0].messages[1].content.slice('参考资料\n'.length)).墨域资料
  return { ...f, create, source, facts }
}

it('retains the book as a candidate through setup, a notice, midnight and another device with a different book open', async () => {
  const f = await created()
  f.post.mockResolvedValueOnce(receipt('初始化前先检查已有资料。'))
  await f.say('帮我初始化一下这本小说')
  f.state.now += 5 * hour
  await f.store.locked('a', async tx => tx.save({
    phase: 'done', notification: 'agreed', context: true, scope: 'book', fingerprint: 'notice',
    version: tx.account.version, epoch: tx.account.epoch,
    turn: { id: 'notice', at: new Date(f.state.now).toISOString(), reply: { text: '中途提醒' } },
  }))
  const text = '先帮我设计一版封面'
  const next = command({ kind: 'chat', text, novelId: 'book' })
  await f.boot().execute('a', next)
  expect(f.facts().最近明确讨论).toMatchObject({ 作品名: work.title, 时间: f.source.turn.at, 建书回执: true })
  expect(f.facts().可查当前作品).toBe(true)
  const messages = f.model.prepare.mock.calls.at(-1)![0].messages
  expect(messages.at(-1)?.content).toBe(text)
  expect(JSON.stringify(messages)).not.toMatch(/new-private-id|首轮私有回执|初始化前先检查已有资料/)
  expect(f.store.read().entries.get(next.id)).toMatchObject({
    scope: 'book', dependencies: expect.arrayContaining([{ book: true, novelId: work.novelId }]),
    discussionSource: { id: f.source.turn.id, proof: expect.any(String) },
  })
  expect(f.create).toHaveBeenCalledOnce()
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(f.pictures.draw).not.toHaveBeenCalled()
})

it('keeps the actual original ID only on the server and revalidates it before further tool use', async () => {
  const f = await created()
  f.state.now += 4 * hour
  const { account } = f.store.read()
  const { binding } = (await recentDiscussion(account, f.studio, 'a', f.source, f.state.now, 'book'))!
  expect(binding).toMatchObject({ id: f.source.turn.id, scope: 'book', book: work })
  await f.store.locked('a', async tx => {
    const check = (candidate = binding) => liveDiscussion(tx, f.studio, 'a', candidate, f.state.now)
    expect(await check()).toBe(true)
    expect(await check({ ...binding, book: { ...work, novelId: 'book' } })).toBe(false)
    expect(await check({ ...binding, book: { ...work, title: '旧书' } })).toBe(false)
    f.studio.booksNamed.mockResolvedValueOnce(['book'])
    expect(await check()).toBe(false)
    f.studio.booksNamed.mockResolvedValueOnce([work.novelId, 'duplicate'])
    expect(await check()).toBe(false)
    f.studio.booksNamed.mockResolvedValueOnce([])
    expect(await check()).toBe(false)
    f.studio.accountAllowed.mockResolvedValueOnce(false)
    expect(await check()).toBe(false)
    await tx.save({ ...f.source, fingerprint: 'replaced' })
    expect(await check()).toBe(false)
  })
  expect(await recentDiscussion(account, f.studio, 'b', f.source, f.state.now)).toBeUndefined()
  for (const patch of [
    { version: account.version + 1 }, { epoch: account.epoch + 1 }, { assistantMemoryDisabled: true },
    { recallFloor: { personal: 0, works: [{ novelId: work.novelId, since: account.version + 1 }] } },
  ]) expect(await recentDiscussion({ ...account, ...patch }, f.studio, 'a', f.source, f.state.now)).toBeUndefined()
})

it('does not reset the source clock or use an older book when the linked receipt is no longer valid', async () => {
  const f = await created()
  f.state.now += 23 * hour
  await f.say('先把简介留空')
  expect(f.facts().最近明确讨论).toMatchObject({ 作品名: work.title, 时间: f.source.turn.at })
  f.state.now += 2 * hour
  await f.say('配图继续')
  expect(f.facts().最近明确讨论).toBeUndefined()
})

it('does not relabel an earlier work as the last reference after a title collision, including on retry', async () => {
  const f = await created(true)
  const next = command({ kind: 'chat', text: '之后画张封面', novelId: 'book' })
  f.state.now += 6 * hour
  f.studio.booksNamed.mockResolvedValue([work.novelId, 'duplicate'])
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  await f.service.execute('a', next)
  const retry = f.store.read().entries.get(next.id)!.chatRetry!
  expect(retry.discussionUnresolved).toBe(true)
  expect(retry.discussion).toBeUndefined()
  expect(retry.history).toHaveLength(1)
  expect(f.facts().最近引用).toBeUndefined()
  expect(f.facts().最近明确讨论).toBeUndefined()
  const before = f.model.prepare.mock.calls.at(-1)![0].messages
  f.studio.booksNamed.mockResolvedValue([work.novelId])
  const count = f.post.mock.calls.length
  await f.boot().retry('a', { request: next.id, epoch: 0, attempt: retry.attempt })
  expect(f.post).toHaveBeenCalledTimes(count + 1)
  expect(f.model.prepare.mock.calls.at(-1)![0].messages).toEqual(before)
})

it('honors a new explicit page query while a conflicting candidate is still visible', async () => {
  const f = await created()
  f.state.now += 6 * hour
  f.studio.library.mockResolvedValueOnce({ novelId: 'book', dependencies: [], facts: { 作品: ['早先那本'] } })
  queueTools(f, [[nativeCall('ink_find', { area: 'books', current: 'book' })]], '已查看当前页。')
  await f.say('先不管新书，看看现在打开的作品', 'book')
  expect(f.studio.library.mock.calls.at(-1)?.[1]).toMatchObject({ novelId: 'book', books: true })
  expect(f.pictures.draw).not.toHaveBeenCalled()
})

it.each(['legacy', 'full', 'window', 'quote'] as const)('confirms the discussed book after midnight and draws once after reopening (%s)', async mode => {
  const f = await created(true)
  const identity = { id: work.novelId, title: work.title, revision: 'version', byline: '山风 著' }
  Object.assign(f.store.gallery, { coverIdentity: async () => identity })
  await f.say('帮我初始化一下这本小说', 'book')
  f.state.now += 5 * hour
  const design = '云海环山'
  queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', {
    shape: 'jacket', source: 'new', cover: { book: work.title, design },
  })]], '请查看确认卡。')
  const text = '先帮我设计一版封面'
  const input = command({ kind: 'chat', text, novelId: 'book',
    situation: mode === 'legacy' ? undefined : mode === 'window' ? { mode, page: 'studio', entry: 'pet' } :
      { mode: 'full', page: 'assistant', entry: 'studio' },
    replyTo: mode === 'quote' ? { side: 'ink', turnId: f.source.turn.id } : undefined })
  const reply = await f.boot().execute('a', input)
  expect(reply.component).toMatchObject({ kind: 'action', label: expect.stringContaining(work.title), detail: expect.stringContaining(design) })
  expect(f.store.read().entries.get(input.id)).toMatchObject({
    scope: work.novelId, ...(mode !== 'quote' && { discussionSource: { id: f.source.turn.id } }), actionOffer: { action: { kind: 'draw', cover: identity } },
  })
  expect(f.pictures.draw).not.toHaveBeenCalled()
  const accept = () => f.boot().execute('a', command({ kind: 'actionConfirm', offerId: input.id }))
  await accept()
  await accept()
  expect(f.pictures.draw).toHaveBeenCalledOnce()
  const [owner, picture] = f.pictures.draw.mock.calls[0]
  expect(owner).toBe('a')
  expect(picture.shape).toBe('jacket')
  for (const part of [work.title, identity.byline, design, text]) expect(picture.prompt).toContain(part)
  expect(picture.prompt).not.toContain('早先那本')
  expect(f.store.gallery.assign).not.toHaveBeenCalled()
})

it.each(['wrong work', 'duplicate title', 'hidden source', 'reused title', 'explicit switch'] as const)(
  'does not infer permission from an old open page (%s)', async reason => {
    const f = await created(true)
    await f.say('先看看新书的初始化情况')
    f.state.now += 5 * hour
    if (reason === 'duplicate title') f.studio.booksNamed.mockResolvedValue([work.novelId, 'duplicate'])
    if (reason === 'reused title') f.studio.booksNamed.mockResolvedValue(['book'])
    if (reason === 'hidden source') await f.store.locked('a', async tx => tx.save({ ...f.source, hidden: true }))
    const identity = { id: 'book', title: '早先那本', revision: 'old', byline: '山风 著' }
    Object.assign(f.store.gallery, { coverIdentity: async () => identity })
    queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', {
      shape: 'jacket', source: 'new', cover: { book: identity.title, design: '星夜' },
    })]], '需要核对作品。')
    const explicit = reason === 'explicit switch'
    const input = command({ kind: 'chat', text: explicit ? '改为给《早先那本》设计一版封面' : '画个封面', novelId: 'book' })
    const reply = await f.boot().execute('a', input)
    if (explicit) expect(reply.component).toMatchObject({ kind: 'action', label: expect.stringContaining(identity.title) })
    else {
      expect(reply.component?.kind).not.toBe('action')
      expect(f.store.read().entries.get(input.id)?.actionOffer).toBeUndefined()
    }
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })

it('keeps an exact catalog match across hours, but never elevates an unbound keyword hit', async () => {
  const f = fixture()
  await f.adopt()
  const book = { novelId: 'book', title: '雾港来信' }
  f.studio.library.mockResolvedValueOnce({ book, novelId: book.novelId, titleIds: [book.novelId],
    dependencies: [{ book: true, novelId: book.novelId }], readTools: ['account_novels'], facts: { 作品: [book.title] } })
  queueTools(f, [[nativeCall('ink_find', { area: 'books', book: book.title })]], '找到了。')
  const input = command({ kind: 'chat', text: '找下《雾港来信》' })
  await f.service.execute('a', input)
  const { account, entries } = f.store.read()
  const row = entries.get(input.id)!
  f.state.now += 6 * hour
  const result = await recentDiscussion(account, f.studio, 'a', row, f.state.now)
  expect(result?.binding.book).toEqual(book)
  expect(result?.hint).toMatchObject({ 作品名: book.title, 指代: expect.stringContaining('不授权操作') })
  for (const patch of [
    { dependencies: [] }, { library: { ...row.library!, titles: ['改名后'] } },
    { library: { ...row.library!, titleIds: ['changed'] } }, { library: { page: 1, books: true, keyword: book.title } },
  ]) expect(await recentDiscussion(account, f.studio, 'a', { ...row, ...patch }, f.state.now)).toBeUndefined()
})

it('checks an exact single lookup during setup and does not send private setup text back into chat', async () => {
  const f = await created()
  f.studio.library.mockResolvedValueOnce({ book: work, novelId: work.novelId, titleIds: [work.novelId],
    dependencies: [{ book: true, novelId: work.novelId }], readTools: ['account_novels'], facts: { 摘要: '私人简介' } })
  queueTools(f, [[nativeCall('ink_find', { area: 'books', book: work.title })]], '仅供初始化时查阅。')
  const setup = command({ kind: 'chat', text: '这本书已有的资料还需要完善吗？', novelId: 'book' })
  await f.service.execute('a', setup)
  expect(f.store.read().entries.get(setup.id)?.bookReference).toMatchObject(work)
  f.state.now += 6 * hour
  await f.say('做个配图', 'book')
  expect(f.facts().最近明确讨论).toMatchObject({ 作品名: work.title, 时间: f.source.turn.at })
  expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/仅供初始化时查阅|私人简介|new-private-id/)
})

it.each(['other work', 'unresolved', 'cancelled', 'changed receipt', 'older client'] as const)(
  'respects evidence boundaries through a setup conversation (%s)', async reason => {
    const f = await created()
    const setup = command({ kind: 'chat', text: '初始化这个作品吧' })
    await f.service.execute('a', setup)
    await f.store.locked('a', async tx => {
      const row = (await tx.entry(setup.id))!
      if (reason === 'cancelled') row.outcome = 'cancelled'
      if (reason === 'changed receipt') row.discussionSource!.proof = 'mismatch'
      if (reason === 'unresolved') row.bookCandidates = { lookups: 1, books: [] }
      if (reason === 'other work') row.bookReference = { title: '另一部', novelId: 'book' }
      if (reason === 'older client') delete row.discussionSource
      await tx.save(row)
    })
    f.state.now += 4 * hour
    await f.say('先来一版封面')
    if (reason === 'older client') expect(f.facts().最近明确讨论?.作品名).toBe(work.title)
    else expect(f.facts().最近明确讨论).toBeUndefined()
  })
