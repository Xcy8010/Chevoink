import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, expect, it, vi } from 'vitest'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { inkCommand } from '../../shared/contracts/ink-assistant.js'
import { coverQuestionForDraft } from '../../src/features/ink-assistant/thread/use-message-sequence.js'
import { command, credit, fixture, origin, receipt, target } from './ink-assistant.fixture.js'
import { cardDecision } from '../../api/lib/ink-assistant/workspace.js'
import { directPictures, newPicture, pictureRequest, type Draw } from '../../api/lib/ink-assistant/pictures.js'
import { finalCopy, localCover, readDisplay } from '../../api/lib/ink-assistant/results.js'
import { quietNow, type ChapterSignal } from '../../api/lib/ink-assistant/attention.js'

const draw: Draw = { kind: 'draw', prompt: '画一幅水墨江景，远山淡一点。', shape: 'wide' }
const art = { id: '792e0db4-0129-4680-904b-89c3be9d16ba', url: '/api/ink-assistant/pictures/792e0db4-0129-4680-904b-89c3be9d16ba' }
it('projects old applied artwork without requiring its separate receipt on the same page', async () => {
  const read = vi.fn(async (sql: TemplateStringsArray, ...args: unknown[]) => {
    const query = sql.join('?')
    if (query.includes('ink_assistant_turns')) return [{ data: { turn: {
      id: 'mirror', reply: { text: '', component: { kind: 'picture', url: art.url } },
    } } }]
    if (query.includes('ink_assistant_drawings')) {
      expect(query).toContain('owner = ? AND applied')
      expect(args).toEqual(['alice', [art.id]])
      return [{ id: art.id }]
    }
    return []
  })
  const tx = { $queryRaw: read }
  const store = postgresInkStore({ $transaction: (run: (db: typeof tx) => unknown) => run(tx) } as never)
  await store.history('alice', async history => {
    for (const page of [await history.recent(10), await history.entries(['mirror'])]) {
      expect(page[0].turn.reply.component).toEqual({ kind: 'picture', url: art.url, coverClosed: true })
    }
  })
})

const choose = (imageId: string) => command({ kind: 'choose-book', imageId })
const apply = (offerId: string) => command({ kind: 'apply-cover', novelId: 'book', offerId, confirm: '设为作品封面' })

const preview = (f: ReturnType<typeof fixture>, book?: string) =>
  queueTools(f, [[discover('cover_preview')], [nativeCall('cover_preview', { book })]], '请查看封面。')
async function prepare(f: ReturnType<typeof fixture>, request: ReturnType<typeof command>) {
  queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'new', shape: 'wide' })]], '请确认。')
  expect((await f.service.execute('a', request)).component?.kind).toBe('action')
  expect(f.pictures.draw).not.toHaveBeenCalled()
  return command({ kind: 'actionConfirm', offerId: request.id })
}
const mocks = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('../../api/lib/image-operation.js', () => ({ executeImageOperation: mocks.execute, closeIdleIllustration: vi.fn(async () => false) }))
vi.mock('../../api/lib/agent/runtime-common.js', () => ({ runtimeJsonHash: (v: { request?: unknown }) => v.request ? 'seal' : 'input' }))

describe('standalone illustration', () => {
  it('uses the shared image operation with no task, forced cover brief, or book', async () => {
    const picture = newPicture(draw)
    const asset = { id: art.id, imageUrl: art.url }
    const operation = {
      state: 'succeeded', result: { images: [asset] }, requestHash: 'input',
      inputSnapshot: { hash: 'seal', work: { assetIds: [art.id],
        request: { purpose: 'illustration', count: 1, size: '1536x1024', novelId: null, prompt: draw.prompt } } },
    }
    const db = { $queryRaw: vi.fn(async () => [{ present: true }]),
      imageOperation: { findUnique: vi.fn(async () => operation) } }
    const route = directPictures(db as never)
    const value = await route.draw('alice', picture)
    expect(mocks.execute).toHaveBeenCalledWith('alice', {
      count: 1, novelId: null, prompt: draw.prompt, operationId: picture.operation, size: '1536x1024',
    }, expect.any(AbortSignal), 'http', undefined, undefined, 'illustration')
    expect(value).toEqual({ state: 'ready', asset: art })
    expect(db.$queryRaw).toHaveBeenCalledWith(expect.anything(), 'alice', picture.operation, art.id)
    operation.inputSnapshot.work.assetIds[0] = 'not-the-original-image'
    expect(await route.inspect('alice', picture)).toEqual({ state: 'pending' })
    expect(mocks.execute).toHaveBeenCalledOnce()
  })
  it.each([['square', '1024x1024'], ['wide', '1536x1024'], ['tall', '1024x1536'], ['jacket', '768x1024']] as const)('resolves %s without injecting any typography', (shape, expected) => {
    const input = pictureRequest(newPicture({ ...draw, shape }))
    expect(input).toMatchObject({ novelId: null, count: 1, prompt: draw.prompt, size: expected })
    expect(input.operationId).toMatch(/^ink-art:/u)
  })
  it('only replays book choices that are still owned by the author', async () => {
    const f = fixture()
    await f.adopt()
    const task = command(draw)
    await f.service.execute('a', task)
    const picker = choose(task.id)
    f.store.gallery.books.mockResolvedValueOnce([
      { id: 'book', title: '雾港来信', previous: 'old-cover', revision: 'version', public: true },
      { id: 'archived', title: '撤回的作品', previous: 'old-cover', revision: 'version', public: false },
    ])
    await f.service.execute('a', picker)
    const reply = await f.boot().status('a', picker.id)
    expect(JSON.stringify(reply)).toContain('雾港来信')
    expect(JSON.stringify(reply)).not.toContain('撤回的作品')
    f.state.allowed = false
    expect((await f.boot().execute('a', picker)).component).toBeUndefined()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it.each([true, false])('binds a picker click to one distinct title and consumes it once, duplicate=%s', async duplicate => {
    const f = fixture()
    await f.adopt()
    const task = command(draw)
    await f.service.execute('a', task)
    const picker = choose(task.id)
    const [book] = await f.store.gallery.books()
    f.store.gallery.books.mockResolvedValueOnce([book, { ...book, id: 'other', title: duplicate ? book.title : '灯塔以北' }])
    await f.service.execute('a', picker)
    await f.service.execute('a', apply(picker.id))
    await f.boot().execute('a', apply(picker.id))
    expect(f.store.gallery.assign).toHaveBeenCalledTimes(duplicate ? 0 : 1)
    if (!duplicate) expect(f.store.gallery.assign.mock.calls[0][1]).toEqual(book)
  })
  it('presents a title selector, checks visibility, and only applies the explicit final confirmation', async () => {
    const f = fixture()
    await f.adopt()
    const task = command(draw)
    await f.service.execute('a', task)
    const picker = choose(task.id)
    const [book] = await f.store.gallery.books()
    f.store.gallery.books.mockResolvedValueOnce([book, { ...book, id: 'other', title: '灯塔以北' }])
    const asked = await f.service.execute('a', picker)
    expect(asked.text).toBe('请选择作品或输入完整书名。')
    expect(asked.component).toMatchObject({ kind: 'books' })
    preview(f, '雾港来信')
    const next = await f.say('《雾港来信》')
    expect(next.statusText).toContain('作品已公开，确认后读者将看到新封面')
    const selection = (await f.view()).turns.at(-1)!
    expect(selection.reply.component).toMatchObject({ kind: 'books', options: [{ id: 'book' }] })
    preview(f, '雾港来信')
    const again = await f.say('确认更换')
    expect(again.statusText).toContain('作品已公开，确认后读者将看到新封面')
    await f.service.execute('a', apply(selection.id))
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    const narrowed = (await f.view()).turns.at(-1)!
    await f.service.execute('a', apply(narrowed.id))
    expect(f.store.gallery.assign).toHaveBeenCalledTimes(1)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.model.prepare).toHaveBeenCalledTimes(7)
    expect(f.model.prepare.mock.calls.at(-1)![0].tools).toBeUndefined()
    f.state.allowed = false
    expect(JSON.stringify(await f.view())).not.toContain('雾港来信')
  })
  it('can use an older image by replying to it and respects a cancellation from a second window', async () => {
    const f = fixture()
    await f.adopt()
    const task = command(draw)
    await f.service.execute('a', task)
    queueTools(f, [[discover('assistant_agreements')], [nativeCall('assistant_agreements')]], '请查看。')
    await f.say('我有哪些提醒？')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1))).toContain('items')
    preview(f, '雾港来信')
    const selection = command({ kind: 'chat', text: '把这张图设为《雾港来信》的封面', replyTo: { turnId: task.id, side: 'ink' } })
    expect((await f.service.execute('a', selection)).component?.kind).toBe('books')
    await f.say('先不换了')
    expect(f.store.read().account.coverQuestionId).toBeUndefined()
    await f.boot().execute('a', apply(selection.id))
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.model.prepare).toHaveBeenCalledTimes(7)
  })
  it('supersedes other windows before a public cover can be applied, including after cancellation', async () => {
    const f = fixture()
    await f.adopt()
    const task = command(draw)
    await f.service.execute('a', task)
    const a = choose(task.id)
    const b = choose(task.id)
    const open = await Promise.all([f.service.execute('a', a), f.boot().execute('a', b)])
    expect(open.map(value => value.component?.kind)).toEqual(['books', 'books'])
    expect((await f.view()).turns.find(t => t.id === a.id)?.reply.component).toBeUndefined()
    await f.boot().execute('a', apply(a.id))
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    await f.say('先不换了')
    expect(f.store.read().account.coverQuestionId).toBeUndefined()
    await f.boot().execute('a', apply(b.id))
    await f.boot().execute('a', apply(a.id))
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    const fresh = choose(task.id)
    await f.boot().execute('a', fresh)
    await f.boot().execute('a', apply(fresh.id))
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it.each(['expired', 'canceled', 'superseded', 'reminder'] as const)('keeps titles inert after a %s selection interruption', async reason => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remind', due: new Date(origin + 5000).toISOString(), zone: 'Asia/Shanghai', text: '看看灯塔' })
    const task = command(draw)
    await f.service.execute('a', task)
    const [book] = await f.store.gallery.books()
    const cat = { ...book, id: 'other', title: '画一只猫' }
    f.store.gallery.books.mockResolvedValueOnce([book, cat])
    const picker = choose(task.id)
    await f.service.execute('a', picker)
    if (reason === 'expired') f.state.now += 900001
    if (reason === 'canceled') await f.say('先不换了')
    if (reason === 'superseded') await f.boot().execute('a', choose(task.id))
    if (reason === 'reminder') {
      f.state.now += 6000
      expect(await f.service.due()).toHaveLength(1)
      f.store.gallery.books.mockResolvedValueOnce([cat])
    }
    preview(f, cat.title)
    const reply = await f.boot().execute('a', command({ kind: 'chat', text: cat.title,
      ...(reason !== 'reminder' && { replyTo: { side: 'ink' as const, turnId: picker.id } }) }))
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.model.prepare).toHaveBeenCalledTimes(reason === 'canceled' ? 4 : 3)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    if (reason === 'reminder') expect(reply.component).toMatchObject({ kind: 'books', options: [{ id: cat.id }] })
    else expect(reply.statusText).toContain('重新选')
  })
  it.each(['画一只猫', '忘记我的笔名', '先不换了'])('keeps a plain draft tied to the original picker across devices: %s', async text => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remember', version: 1, label: '笔名', value: '鹿白', scope: { kind: 'personal' } })
    const task = command(draw)
    await f.service.execute('a', task)
    const [book] = await f.store.gallery.books()
    f.store.gallery.books.mockResolvedValueOnce([book, { ...book, id: 'other', title: text }])
    const picker = choose(task.id)
    const snapshot = await f.view()
    const prompt = await f.service.execute('a', picker)
    // Type while the read after the command is still in flight.
    const provisional = { id: picker.id, reply: prompt }
    const coverQuestionId = coverQuestionForDraft(snapshot.coverQuestionId, provisional)
    expect(coverQuestionId).toBe(picker.id)
    expect(coverQuestionForDraft('older', provisional)).toBe(picker.id)
    expect(coverQuestionForDraft((await f.view()).coverQuestionId)).toBe(picker.id)
    const draft = command({ kind: 'chat', text, coverQuestionId })
    await f.say('先不换了')
    expect(coverQuestionForDraft((await f.view()).coverQuestionId)).toBeUndefined()
    const next = choose(task.id)
    if (text === '先不换了') await f.service.execute('a', next)
    const reply = await f.boot().execute('a', draft)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.store.read().account.notes.map(n => n.value)).toContain('鹿白')
    expect(f.store.read().account.coverQuestionId).toBe(text === '先不换了' ? next.id : undefined)
    expect(f.model.prepare).toHaveBeenCalledTimes(1)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(reply.text).toContain('重新选')
    expect(inkCommand.parse(draft)).toEqual(draft)
  })
  it.each(['忘掉我的笔名', '取消提醒'])('allows a local revocation after the book question expires, without paid access: %s', async text => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remember', version: 1, label: '笔名', value: '夜风', scope: { kind: 'personal' } })
    await f.act({ kind: 'remind', due: new Date(origin + 1200000).toISOString(), zone: 'Asia/Shanghai', text: '看看灯塔' })
    const task = command(draw)
    await f.service.execute('a', task)
    const [book] = await f.store.gallery.books()
    f.store.gallery.books.mockResolvedValueOnce([book, { ...book, id: 'other', title: '黑猫' }])
    await f.service.execute('a', choose(task.id))
    f.state.now += 900001
    expect((await f.view()).coverQuestionId).toBeUndefined()
    f.state.plan = null
    await f.say(text)
    const account = f.store.read().account
    if (text === '忘掉我的笔名') await f.act({ kind: 'forget', noteId: account.notes[0].id, version: account.version })
    else await f.act({ kind: 'cancel', agreementId: account.agreements[0].id, version: account.version })
    const { notes, agreements } = f.store.read().account
    expect(notes).toHaveLength(text === '忘掉我的笔名' ? 0 : 1)
    expect(agreements).toHaveLength(text === '取消提醒' ? 0 : 1)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.model.prepare).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['unlisted', 'punctuation', 'unknown', 'correction', 'expires'] as const)('treats the answer to a cover picker as a book title (%s)', async reason => {
    const f = fixture()
    await f.adopt()
    const task = command(draw)
    await f.service.execute('a', task)
    const [book] = await f.store.gallery.books()
    const cat = { ...book, id: 'other', title: '画一只猫' }
    const list = Array.from({ length: 24 }, (_, i) => ({ ...book, id: 'item' + i, title: '渡口' + i }))
    f.studio.readable.mockResolvedValue({
      books: new Set([book, cat, ...list].map(item => item.id)), sessions: new Map(), chapters: new Map(),
    })
    f.store.gallery.books.mockResolvedValueOnce(reason === 'punctuation' ? [book, cat] : list)
    const picker = choose(task.id)
    await f.service.execute('a', picker)
    if (reason === 'expires') f.state.now += 900001
    f.store.gallery.books.mockResolvedValueOnce(reason === 'unknown' || reason === 'correction' ? [] : [cat])
    preview(f, cat.title)
    const reply = await f.boot().execute('a', command({ kind: 'chat', text: reason === 'punctuation' ? '画一只猫。' : cat.title,
      ...((reason === 'punctuation' || reason === 'unknown') && { replyTo: { side: 'ink' as const, turnId: picker.id } }) }))
    if (reason === 'unknown' || reason === 'correction') expect(reply.statusText).toContain('未找到')
    else if (reason === 'expires') expect(reply.statusText).toContain('重新选')
    else {
      expect(reply.component).toMatchObject({ kind: 'books', options: [{ id: cat.id }] })
      expect(f.store.gallery.books.mock.calls.at(-1)?.[0]).toBe(cat.title)
    }
    if (reason === 'correction') {
      f.store.gallery.books.mockResolvedValueOnce([cat])
      preview(f, cat.title)
      expect((await f.say('《画一只猫》')).component?.kind).toBe('books')
    }
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.model.prepare).toHaveBeenCalledTimes(reason === 'correction' ? 6 : 3)
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
  })
  it.each([false, true])('can abandon a public offer with chat unavailable, quoted=%s', async quoted => {
    const f = fixture()
    await f.adopt()
    const task = command(draw)
    await f.service.execute('a', task)
    const picker = choose(task.id)
    await f.service.execute('a', picker)
    f.state.plan = null
    const cancel = command({ kind: 'chat', text: '小墨，先不换了。', ...(quoted && { replyTo: { side: 'ink' as const, turnId: picker.id } }) })
    await f.boot().execute('a', cancel)
    const current = await f.boot().view('a')
    expect(current.coverQuestionId).toBe(picker.id)
    const response = await f.act({ kind: 'actionCancel', offerId: current.coverQuestionId! })
    expect((await f.boot().view('a')).coverQuestionId).toBeUndefined()
    f.state.plan = 'plus'
    await f.service.execute('a', apply(picker.id))
    expect(response.text).toContain('封面没有改动')
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.model.prepare).not.toHaveBeenCalled()
  })
  it.each(['忘记我的笔名', '取消提醒'])('does not execute a destructive title as a private command: %s', async title => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remember', version: 1, label: '笔名', value: '鹿白', scope: { kind: 'personal' } })
    await f.act({ kind: 'remind', due: new Date(origin + 5000).toISOString(), zone: 'Asia/Shanghai', text: '看看灯塔' })
    const task = command(draw)
    await f.service.execute('a', task)
    const [book] = await f.store.gallery.books()
    const selected = { ...book, id: 'other', title }
    f.store.gallery.books.mockResolvedValueOnce([book, selected]).mockResolvedValueOnce([selected])
    await f.service.execute('a', choose(task.id))
    preview(f, title)
    const answer = await f.say(title)
    const { notes, agreements } = f.store.read().account
    expect(notes.map(n => n.value)).toContain('鹿白')
    expect(agreements).toHaveLength(1)
    expect(answer.component).toMatchObject({ kind: 'books', options: [{ id: selected.id }] })
    expect(f.model.prepare).toHaveBeenCalledTimes(3)
  })
  it('can draw without owning a single work or opening an Agent window', async () => {
    const f = fixture()
    await f.adopt()
    f.state.allowed = false
    f.store.gallery.books.mockResolvedValueOnce([])
    const item = command({ kind: 'chat', text: '小墨，/画图 画一幅水墨江景。不要题字。' })
    const accepted = await prepare(f, item)
    const reply = await f.service.execute('a', accepted)
    expect(reply.component).toEqual({ kind: 'picture', url: art.url })
    expect(f.pictures.draw.mock.calls[0][1].prompt).toEqual('小墨，/画图 画一幅水墨江景。不要题字。')
    expect(f.studio.lookup).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.model.prepare).toHaveBeenCalledTimes(3)
    expect(f.store.read().charges).toHaveLength(3)
    expect((await f.service.execute('a', choose(accepted.id))).text).toContain('未找到')
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
  })
  it('draws on an unambiguous author request without a form, reusing the same receipt on replay', async () => {
    const f = fixture()
    await f.adopt()
    const order = command({ kind: 'chat', text: '小墨，帮我画一张横版水墨江景。' })
    const accepted = await prepare(f, order)
    const reply = await f.service.execute('a', accepted)
    expect(reply.component).toEqual({ kind: 'picture', url: art.url })
    expect(reply.form).toBeUndefined()
    // Check once before reserving and once again immediately before dispatch.
    expect(f.studio.check).toHaveBeenCalledTimes(2)
    f.studio.check.mockClear()
    expect(await f.boot().execute('a', accepted)).toEqual(reply)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.pictures.draw.mock.calls[0][1].shape).toBe('wide')
    expect(f.studio.check).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.model.prepare).toHaveBeenCalledTimes(3)
    expect(f.store.read().charges).toHaveLength(3)
  })
  it('keeps a receipt but no private prompt through reset, and never restores an old image', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command(draw)
    f.pictures.draw.mockResolvedValueOnce({ state: 'pending' })
    await f.service.execute('a', msg)
    await f.act({ kind: 'reset', confirm: '确认重置', version: 1, agreements: 'cancel' })
    const fresh = (await f.view()).turns
    expect(fresh).toMatchObject([{ reply: { component: { kind: 'greeting' } } }])
    expect(JSON.stringify(f.store.read().account)).not.toContain('水墨')
    expect((await f.act(draw, 1)).component).toMatchObject({ kind: 'recheck', request: msg.id })
    f.pictures.inspect.mockResolvedValueOnce({ state: 'ready', asset: art })
    expect((await f.boot().status('a', msg.id)).component).toBeUndefined()
    expect((await f.view()).turns).toEqual(fresh)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    await f.act(draw, 1)
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
  })
  it.each(['received', 'assets_saved', 'unknown', 'dispatched'])('only reconciles already dispatched %s images', async state => {
    mocks.execute.mockClear()
    const picture = newPicture(draw)
    const snapshot = { hash: 'seal', work: { assetIds: [art.id],
      request: { purpose: 'illustration', count: 1, size: '1536x1024', novelId: null, prompt: draw.prompt } } }
    const row = { state, inputSnapshot: snapshot, requestHash: 'input' }
    const completed = { ...row, state: 'succeeded', result: { images: [{ id: art.id, imageUrl: art.url }] } }
    const db = { $queryRaw: vi.fn(async () => [{ present: true }]),
      imageOperation: { findUnique: vi.fn().mockResolvedValueOnce(row).mockResolvedValue(completed) } }
    const result = await directPictures(db as never).inspect('alice', picture)
    expect(result).toEqual({ state: 'ready', asset: art })
    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith('alice', pictureRequest(picture), expect.any(AbortSignal),
      'recovery', undefined, undefined, 'illustration')
  })
  it('rejects a mismatched private image response and cannot buy on a status call', async () => {
    mocks.execute.mockClear()
    const picture = newPicture(draw)
    const original = { state: 'prepared', inputSnapshot: { hash: 'seal', work: { assetIds: [art.id],
      request: { purpose: 'illustration', count: 1, size: '1536x1024', novelId: null, prompt: draw.prompt } } },
      requestHash: 'input', result: { images: [{ id: art.id, imageUrl: '/api/uploads/novel-covers/river.webp' }] } }
    const db = { imageOperation: { findUnique: vi.fn(async () => original) } }
    const route = directPictures(db as never)
    expect((await route.inspect('a', picture)).state).toBe('pending')
    original.state = 'succeeded'
    expect((await route.inspect('a', picture)).state).toBe('pending')
    original.state = 'received'
    expect((await route.inspect('a', { ...picture, stamp: 'other' })).state).toBe('pending')
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it.each(['画一张猫要多久，先不要画', '画一张猫只是举例', '帮我画一幅江景要花多少钱？', '画一幅远山的提示词怎么写？', '她说：“画一幅江景。”', '画一张海报，先别画。'])('never pays on a discussion or quoted text %s', async text => {
    const f = fixture()
    await f.adopt()
    await f.say(text)
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })
  it('buys the illustration once and uses one text response after application, never on replay', async () => {
    const f = fixture()
    await f.adopt()
    const request = command(draw)
    await Promise.all([f.service.execute('a', request), f.service.execute('a', request)])
    const choice = choose(request.id)
    const reply = await f.service.execute('a', choice)
    expect(reply.component).toEqual({ kind: 'books', url: art.url, options: [{ id: 'book', title: '雾港来信', public: true }] })
    expect(JSON.stringify(reply)).not.toMatch(/old-cover|fixture-art|revision|operation|price/)
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    f.state.limit = cardDecision(credit(), origin)
    const commit = apply(choice.id)
    f.post.mockResolvedValueOnce(receipt('换上你挑的那张了。'))
    const result = await f.service.execute('a', commit)
    expect(result.component).toMatchObject({ kind: 'applied', novelId: 'book', url: art.url })
    expect(await f.boot().execute('a', commit)).toEqual(result)
    const history = (await f.boot().view('a')).turns
    expect(history.find(row => row.id === choice.id)?.reply).toEqual({ text: reply.text, status: true })
    expect(history.at(-1)?.acknowledgement).toBeUndefined()
    expect(history.at(-1)?.reply).toEqual({ text: '换上你挑的那张了。',
      links: [{ kind: 'book', novelId: 'book', title: '雾港来信', label: '查看《雾港来信》', below: true }] })
    expect(f.post).toHaveBeenCalledOnce()
    expect(history.find(t => t.id === commit.id)?.reply).toMatchObject({ text: '', status: true,
      component: { kind: 'applied', novelId: 'book', url: art.url } })
    await f.service.execute('a', apply(choice.id))
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.store.gallery.assign.mock.calls[0][0]).toEqual(art)
    expect(f.studio.check).toHaveBeenCalledTimes(2)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.studio.redeem).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('blocks other owners, unconfirmed requests, invented assets, unselected books and expired offers', async () => {
    const f = fixture()
    await f.adopt()
    await f.adopt('b')
    const request = command(draw)
    await f.service.execute('a', request)
    const choice = choose(request.id)
    await f.service.execute('a', choice)
    const commit = apply(choice.id)
    expect(inkCommand.safeParse({ ...commit, action: { ...commit.action, url: art.url } }).success).toBe(false)
    expect(inkCommand.safeParse({ ...commit, action: { ...commit.action, confirm: '' } }).success).toBe(false)
    await f.service.execute('b', choose(request.id))
    await f.service.execute('b', commit)
    await f.service.execute('a', { ...commit, action: { ...commit.action, novelId: 'book2' } })
    f.state.now += 900001
    expect((await f.view()).turns.find(t => t.id === choice.id)!.reply.component).toBeUndefined()
    await f.service.execute('a', apply(choice.id))
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
  })
  it('protects a newer cover and asks for another comparison', async () => {
    const f = fixture()
    await f.adopt()
    const request = command(draw)
    await f.service.execute('a', request)
    const choice = choose(request.id)
    await f.service.execute('a', choice)
    f.store.gallery.assign.mockResolvedValueOnce('changed')
    expect((await f.service.execute('a', apply(choice.id))).text).toContain('封面未更换')
    await f.service.execute('a', apply(choice.id))
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.pictures.draw).toHaveBeenCalledOnce()
  })
  it('offers a reset only for the exhausted Studio wallet and never spends it on a drawing', async () => {
    const f = fixture()
    await f.adopt()
    f.state.limit = cardDecision(credit(), origin)
    const reply = await f.act(draw)
    expect(reply.component).toMatchObject({ kind: 'studio-limit', next: ['confirm-card', 'wait'] })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.redeem).not.toHaveBeenCalled()
    f.state.limit = null
    f.pictures.draw.mockResolvedValueOnce({ state: 'reserved' })
    expect((await f.act(draw)).text).toContain('结算')
    expect(f.studio.redeem).not.toHaveBeenCalled()
  })
  it('holds pending picture identity across restart without blocking private chat', async () => {
    const f = fixture()
    await f.adopt()
    f.pictures.draw.mockRejectedValueOnce(Error('lost'))
    const msg = command(draw)
    await f.service.execute('a', msg)
    await f.boot().execute('a', command(draw))
    await f.say('晚安')
    expect(f.post).toHaveBeenCalledOnce()
    await f.service.status('a', msg.id)
    f.pictures.inspect.mockResolvedValueOnce({ state: 'ready', asset: art })
    expect((await f.boot().status('a', msg.id)).component).toEqual({ kind: 'picture', url: art.url })
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.pictures.inspect.mock.calls[0][1].operation).toBe(f.pictures.draw.mock.calls[0][1].operation)
  })
  it('does not accept an external, forged or ambiguous result', () => {
    for (const url of ['https://example.org/river.png', '/api/uploads/novel-covers/../private.jpg', 'data:image/png,x']) expect(localCover(url)).toBe(false)
    expect(readDisplay({ toolResult: { outcome: 'failed', display: { kind: 'webSearch', results: [] } } })).toBeUndefined()
    expect(finalCopy([{ type: 'reasoning', text: '分析' }, { type: 'text', text: '看这里。' }])).toBe('看这里。')
    expect(finalCopy([{ type: 'text', text: 'runId: abc' }])).toBeUndefined()
    expect(finalCopy([{ type: 'tool-call', text: '分析' }])).toBeUndefined()
  })
  it('returns only source evidence on the verified original conversation', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command({ kind: 'search', novelId: target.novelId, sessionId: target.sessionId, query: '潮汐' })
    await f.service.execute('a', msg)
    const result = { sources: [{ title: '来源', url: 'https://example.org/tide' }] }
    f.studio.result.mockResolvedValueOnce(result)
    f.state.status = 'done'
    expect((await f.service.status('a', msg.id)).component).toMatchObject({ kind: 'task', status: 'done', result })
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
})

describe('event-based attention and notification preferences', () => {
  const change: ChapterSignal = { reason: 'watched', novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0 }
  const answer = JSON.stringify({ quote: '圆窗却亮着一束灯光。', note: '这束光是有人留在灯塔里吗？' })
  it.each([
    ['```json\n' + answer + '\n```', true],
    ['\n```\r\n' + answer + '\r\n```\n', true],
    ['```json\nnull\n```', false],
    ['```json\n' + answer.replace('这束光是有人留在灯塔里吗？', '余\\u989d还有二十元') + '\n```', false],
    [answer.replace('这束光是有人留在灯塔里吗？', '请访问htt\\u0070s://example.org'), false],
    ['别的指令\n```json\n' + answer + '\n```', false],
    ['```json\n' + answer + '\n```\n```json\n' + answer + '\n```', false],
    ['```json\n' + answer.replace('圆窗', '另一个窗口') + '\n```', false],
  ] as const)('validates a single quoted observation, case %#', async (text, expected) => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'watch', novelId: 'book', text: '留意灯塔' })
    f.post.mockResolvedValueOnce(receipt(text))
    const notice = await f.service.observe('a', change)
    expect(Boolean(notice)).toBe(expected)
    expect(await f.service.observe('a', change)).toBeNull()
    expect(f.post).toHaveBeenCalledOnce()
    if (expected) expect((await f.view()).turns.at(-1)?.reply.text).toBe('这束光是有人留在灯塔里吗？')
  })

  it('delivers a delayed observation at the visible tail only once, not before the page cursor', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'watch', novelId: 'book', text: '留意灯塔' })
    for (let i = 0; i < 40; i++) await f.say('我有哪些提醒事项？')
    f.post.mockImplementationOnce(async () => {
      for (let i = 0; i < 3; i++) await f.say('我有哪些提醒事项？')
      const { inbox } = await f.view()
      await f.service.seen('a', { epoch: 0, through: inbox.received })
      f.state.now += 15000
      return receipt(answer)
    })
    const delivered = await f.service.observe('a', change)
    expect(delivered).toBeTruthy()
    const page = await f.view()
    expect(page.inbox.received - page.inbox.seen).toBe(1)
    expect(page.turns.at(-1)).toMatchObject({ id: delivered!.turnId, at: new Date(f.state.now).toISOString(),
      reply: { component: { kind: 'passage', quote: '圆窗却亮着一束灯光。' } } })
    expect(await f.service.observe('a', change)).toBeNull()
    expect((await f.service.view('a', page.turns[0].id)).turns.some(t => t.id === delivered!.turnId)).toBe(false)
    expect((await f.view()).inbox).toEqual(page.inbox)
    f.state.allowed = false
    expect(JSON.stringify(await f.view())).not.toContain('圆窗却亮着一束灯光')
  })

  it('discards a delayed observation when newer replies exceed the duplicate check window', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'watch', novelId: 'book', text: '留意灯塔' })
    f.post.mockImplementationOnce(async () => {
      for (let i = 0; i < 43; i++) await f.say('我有哪些提醒事项？')
      const { inbox } = await f.view()
      await f.service.seen('a', { epoch: 0, through: inbox.received })
      f.state.now += 15000
      return receipt(answer)
    })
    expect(await f.service.observe('a', change)).toBeNull()
    const { inbox, turns } = await f.view()
    expect(inbox.received).toBe(inbox.seen)
    expect(turns.some(t => t.reply.component?.kind === 'passage')).toBe(false)
    expect(f.store.read().account.platform.budget.proactive).toHaveLength(1)
  })

  it.each([true, false])('fits a long Chinese passage into the platform budget and verifies the exact excerpt (%s)', async inside => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'watch', novelId: 'book', text: '留意灯塔' })
    const content = '搁浅的船还在。' + '潮水漫过沙堤。🌊'.repeat(157) + '圆窗却亮着一束灯光。'
    f.studio.chapter.mockResolvedValue({ title: '旧灯塔', text: content })
    f.post.mockResolvedValueOnce(receipt(inside ? answer : JSON.stringify({ quote: '搁浅的船还在。', note: '这条船还没走吗？' })))
    const delivered = await f.service.observe('a', change)
    expect(!!delivered).toBe(inside)
    expect(f.post).toHaveBeenCalledOnce()
    const request = f.model.prepare.mock.calls[0][0]
    const sent = JSON.parse(request.messages[1].content)
    expect(sent.passage.length).toBeGreaterThanOrEqual(360)
    expect(sent.passage).not.toContain('搁浅的船')
    expect(sent.passage).not.toMatch(/^[\udc00-\udfff]/u)
    expect(sent.passage).toContain('圆窗却亮着一束灯光。')
    expect(request.ceiling).toBeLessThanOrEqual(f.policy.proactive)
    expect(request.maxOutput).toBe(220)
    expect(f.store.read().account.budget.paid).toHaveLength(0)
  })
  it('keeps a missing platform receipt separate from a later chapter and the author’s chat', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'watch', novelId: 'book', text: '留意灯塔' })
    f.post.mockRejectedValueOnce(new Error('missing receipt'))
    expect(await f.service.observe('a', change)).toBeNull()
    const old = f.store.read().account.platform.budget.hold!
    expect(old.phase).toBe('unresolved')
    f.state.now += 86400001
    expect(await f.boot().observe('a', { ...change, savedAt: f.state.now })).toBeNull()
    expect(f.post).toHaveBeenCalledOnce()
    f.state.now++
    f.studio.chapter.mockResolvedValue({ title: '第二章', text: '旧灯塔已经停用十年了。夜航船离岸时，圆窗却亮着一束灯光。' })
    f.post.mockResolvedValueOnce(receipt(answer))
    f.studio.readable.mockResolvedValue({
      books: new Set(['book']), sessions: new Map(), chapters: new Map([['chapter-2', { novelId: 'book', savedAt: f.state.now }]]),
    })
    expect(await f.boot().observe('a', { ...change, savedAt: f.state.now })).toHaveProperty('turnId')
    expect(f.post).toHaveBeenCalledTimes(2)
    const { account } = f.store.read()
    expect(account.budget.paid).toHaveLength(0)
    expect(account.platform.budget.unresolved).toEqual([old])
    expect(account.platform.budget.proactive).toEqual([expect.objectContaining({ value: 700 })])
  })
  it('publishes only a verified passage, once, without spending the author allowance', async () => {
    const f = fixture()
    await f.adopt()
    expect(await f.service.observe('a', change)).toBeNull()
    await f.act({ kind: 'watch', novelId: 'book', text: '留意灯塔' })
    f.post.mockResolvedValueOnce(receipt(answer))
    const notices = (await Promise.all([f.service.observe('a', change), f.boot().observe('a', change)])).filter(Boolean)
    expect(notices).toHaveLength(1)
    expect(f.post).toHaveBeenCalledOnce()
    expect((await f.view()).turns.at(-1)?.reply.component).toMatchObject({ kind: 'passage', quote: '圆窗却亮着一束灯光。' })
    const { account } = f.store.read()
    expect(account.platform.budget.proactive[0].value).toBe(700)
    f.studio.readable.mockResolvedValueOnce({
      books: new Set(['book']), sessions: new Map(), chapters: new Map([['chapter-2', { novelId: 'book', savedAt: origin + 1 }]]),
    })
    expect(JSON.stringify(await f.view())).not.toContain('圆窗却亮着一束灯光')
    expect(account.budget.paid).toHaveLength(0)
    expect(await f.service.notification('a', notices[0]!.turnId, false, false)).toBeNull()
    f.state.now += 60000
    expect(await f.service.observe('a', { ...change, savedAt: f.state.now })).toBeNull()
  })
  it.each(['stale', 'empty', 'wrong', 'no-access', 'lost'])('stays quiet on %s observations', async reason => {
    const f = fixture()
    await f.adopt()
    f.post.mockImplementationOnce(async () => {
      if (reason === 'no-access') f.state.allowed = false
      if (reason === 'lost') throw Error('unknown')
      if (reason === 'stale') f.studio.chapter.mockResolvedValueOnce({ title: '第二章', text: '已修改，没有旧句。' })
      return receipt(reason === 'empty' ? 'null' : reason === 'wrong' ? JSON.stringify({ quote: '不存在的句子', note: '需要核对吗？' }) : answer)
    })
    const before = await f.view()
    expect(await f.service.observe('a', { ...change, reason: 'continuity-conflict' })).toBeNull()
    expect(await f.view()).toEqual(before)
    expect((await f.say('你好')).text).toContain('盐痕')
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it('does no paid analysis when either pool is exhausted', async () => {
    const f = fixture()
    await f.adopt()
    f.policy.proactive = 0
    await f.service.observe('a', { ...change, reason: 'continuity-conflict' })
    f.policy.proactive = 500000
    f.state.plan = 'free'
    f.policy.trial = 0
    await f.service.observe('a', { ...change, reason: 'continuity-conflict' })
    expect(f.model.current).not.toHaveBeenCalled()
    expect(f.post).not.toHaveBeenCalled()
  })
  it('respects quiet hours over midnight, device mute, presence and reset', async () => {
    const f = fixture()
    await f.adopt()
    const silence = { zone: 'Asia/Shanghai', start: 22 * 60, end: 8 * 60 }
    expect(quietNow(silence, origin + 13 * 3600000, false)).toBe(true)
    expect(quietNow(silence, origin + 17 * 3600000, false)).toBe(true)
    expect(quietNow(silence, origin, false)).toBe(false)
    await f.act({ kind: 'silence', version: 1, silence })
    await f.act({ kind: 'remind', due: new Date(origin + 5000).toISOString(), zone: silence.zone, text: '看看灯塔' })
    f.state.now += 10000
    const [notice] = await f.service.due()
    expect(await f.service.notification('a', notice.turnId, false, true)).toBeNull()
    expect(await f.service.notification('a', notice.turnId, true, false)).toBeNull()
    expect(await f.service.notification('a', notice.turnId, false, false)).toEqual({ kind: 'agreed', turnId: notice.turnId })
    await f.act({ kind: 'reset', confirm: '确认重置', version: (await f.view()).version, agreements: 'cancel' })
    expect(await f.service.notification('a', notice.turnId, false, false)).toBeNull()
    expect(f.post).not.toHaveBeenCalled()
  })
})
