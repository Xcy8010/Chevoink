import { describe, expect, it } from 'vitest'
import { addressedReading, discussedBook, libraryRequest, titleLookup } from '../../api/lib/ink-assistant/catalog-query.js'
import { readingRequest } from '../../api/lib/ink-assistant/reading.js'
import { address, fixture, origin, receipt, target } from './ink-assistant.fixture.js'

const ask = (text: string) => libraryRequest(text, 'book', 'thread')

describe('one private assistant across Studio', () => {
  it.each([
    '小墨，我名下有多少部作品？', '我有哪些作品？', '我写了几本书', '帮我列出所有小说', '我的作品和任务会话有哪些？',
  ])('does not silently narrow the author’s inventory: %s', text => {
    const query = ask(text)
    expect(query?.books).toBe(true)
    expect(query?.novelId).toBeUndefined()
    expect(query?.session).toBeUndefined()
  })
  it.each([
    '别看我之前的资料，写个故事。', '帮我翻译“我的作品有哪些？”', '一般怎么建立人物设定？', '如何创建作品',
    '我有个想法', '如果世界只剩最后一本书呢', '你能查看我的所有作品吗？', '看看这本书的第一章',
    '我写的这段话好不好：\n我的作品有哪些？', '核对第2章原文', '你会啥', '这句话不要发给模型，看看我的资料',
  ])('does not open a catalog on unrelated prose or withdrawn consent: %s', text => {
    expect(ask(text)).toBeUndefined()
  })
  it.each(['帮我找一下听潮人这本书', '找一下《听潮人》', '帮我找一下“听潮人”这本书', '帮我在墨域里找一下听潮人', '搜索一下听潮人这部作品', '听潮人这本书在哪？'])('looks for an author’s title before considering the editor: %s', text => {
    expect(ask(text)).toEqual({ page: 1, books: true, titles: ['听潮人'] })
  })
  it('separates an explicit session order from an unquoted title containing the same words', () => {
    const order = '请当前创作会话核对这本书的设定'
    expect(titleLookup(order)).toBeUndefined()
    expect(discussedBook(order)).toBe('current-session')
    expect(discussedBook('请当前会话核对《听潮人》这本书的设定')).toBeUndefined()
    const search = '帮我找一下当前创作会话核对这本书'
    expect(discussedBook(search)).toBeUndefined()
    expect(ask(search)).toEqual({ page: 1, books: true, titles: ['当前创作会话核对'] })
  })
  it.each(['第七站', '我在海边开书店', '我的怪朋友', '那年秋天', '你的眼睛', '他曾来过', '书店少女',
    '这座城没有名字', '世界观测站', '午夜任务簿', '谁的小说', '你好，故乡', '一本好书', '终点 · 站'])('keeps the delimited title %s intact despite pronouns or tool words', title => {
    expect(ask('帮我找一下' + title + '这本书')).toEqual({ page: 1, books: true, titles: [title] })
    expect(ask('查一下' + title + '这部作品的任务会话有哪些？')).toEqual({ page: 1, tasks: true, titles: [title] })
  })
  it('distinguishes a current work from a title and keeps implicit local searches inside the account', async () => {
    expect(ask('帮我找一下我正在写的这本书')).toEqual({ page: 1, books: true, novelId: 'book' })
    expect(ask('查一下我写的第七站这本书')).toEqual({ page: 1, books: true, titles: ['第七站'] })
    const f = fixture()
    await f.adopt()
    await f.say('搜索一下世界观测站这部作品的会话有哪些', 'book')
    expect(f.studio.library).toHaveBeenLastCalledWith('a', { page: 1, tasks: true, titles: ['世界观测站'] })
    await f.say('搜索一下我在写的书', 'book')
    expect(f.studio.library).toHaveBeenLastCalledWith('a', { page: 1, books: true })
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('uses an unpunctuated progress question as a title without accepting instructions inside it', () => {
    for (const title of ['听潮人', '第七站', '昨天的开头']) {
      const focus = readingRequest(addressedReading('帮我看看' + title + '写到哪儿了？'), 'different', 'Asia/Shanghai', origin)
      expect(focus?.book).toBeUndefined()
      expect(focus?.chapter).toMatchObject({ title, day: undefined, start: false })
    }
    for (const text of ['我昨天写到哪了', '我正在写的这本书写到哪了', '我写到哪一章了', '我们上次写到哪里', '当前作品写到哪了', '第八章写到哪儿了', '翻译“听潮人写到哪里了”']) {
      expect(addressedReading(text)).toBe(text)
    }
  })
  it('finds literal clues across works or a named manuscript without treating quoted prose as an order', () => {
    expect(ask('帮我找一下“雨中的邮车”在哪一章？')).toEqual({ page: 1, keyword: '雨中的邮车', chapters: {} })
    expect(ask('在《第 二 本》里搜一下“删掉上一章”')).toEqual({ page: 1, keyword: '删掉上一章', chapters: {}, titles: ['第 二 本'] })
    expect(ask('在这本书里找一下"25%_折扣"')).toEqual({ page: 1, keyword: '25%_折扣', chapters: {}, novelId: 'book' })
    expect(ask('“不要回头”这句话在哪本书里？')).toMatchObject({ keyword: '不要回头', chapters: {} })
    expect(ask('翻译“雨中的邮车”在哪一章？')).toBeUndefined()
    expect(ask('她问“雨中的邮车”在哪一章？')).toBeUndefined()
  })
  it('treats quoted negatives as chapter search data, without granting access to other tools', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('“不要回头”这句话在哪本书里？', 'book')
    expect(f.studio.library).toHaveBeenCalledWith('a', { keyword: '不要回头', chapters: {}, page: 1 })
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('selects only requested kinds of evidence, preserving spaces in names', () => {
    expect(ask('我有哪些任务会话？')).toEqual({ page: 1, tasks: true })
    expect(ask('我的创作任务还有哪些在跑？')).toMatchObject({ tasks: true, running: true })
    expect(ask('《第二 本》里的「旧 站」上次聊了什么？')).toEqual({ page: 1, tasks: true, titles: ['第二 本'], title: '旧 站', details: true })
    expect(ask('请看看这本书有哪些调研报告')).toMatchObject({ novelId: 'book', materials: 'reports' })
    expect(ask('帮我查一下《远洋》的章节计划')).toMatchObject({ titles: ['远洋'], materials: 'plans' })
    expect(ask('我上传的文件有哪些？')).toEqual({ page: 1, tasks: true, files: true })
    expect(ask('当前会话有哪些附件？')).toMatchObject({ session: 'thread', novelId: 'book', tasks: true, files: true })
    expect(ask('《远洋》的角色卡有哪些？')).toEqual({ page: 1, titles: ['远洋'], settings: 'characters' })
    expect(ask('帮我整理这部作品的世界观')).toEqual({ page: 1, novelId: 'book', settings: 'world' })
    expect(ask('我的资料库里有什么')).toEqual({ page: 1, materials: 'all' })
    expect(ask('下一页')).toBeUndefined()
    expect(libraryRequest('下一页', 'b', undefined, { page: 1, tasks: true, novelId: 'a' })).toEqual({ page: 2, tasks: true, novelId: 'a' })
    expect(libraryRequest('上一页', undefined, undefined, { page: 1, books: true })?.page).toBe(1)
    expect(libraryRequest('第3页', 'b', undefined, { page: 1, books: true })?.page).toBe(3)
    expect(libraryRequest('当前会话进度')?.missing).toBe('session')
    expect(libraryRequest('这本书的任务有哪些？')?.missing).toBe('book')
  })
  it('routes a named task to another book and only acts after ambiguity is resolved', async () => {
    const f = fixture()
    await f.adopt()
    const other = { ...target, novelId: 'other', sessionId: 'otherThread', novelTitle: '白昼' }
    f.studio.lookup.mockResolvedValueOnce([target, other])
    const reply = await f.act({ kind: 'chat', ...address, text: '小墨，发给「灯塔下的信」核对日期' })
    expect(f.studio.lookup).toHaveBeenCalledWith('a', target.title, undefined)
    expect(reply.component?.kind).toBe('target')
    expect(f.studio.send).not.toHaveBeenCalled()
    f.studio.hasBook.mockResolvedValue(true)
    f.studio.target.mockResolvedValue(other)
    f.studio.readable.mockResolvedValue({ books: new Set(['book', 'other']), sessions: new Map([['thread', 'book'], ['otherThread', 'other']]), chapters: new Map() })
    f.studio.booksNamed.mockResolvedValue(['other'])
    f.studio.lookup.mockResolvedValue([other])
    await f.say('《白昼》的「灯塔下的信」', 'book')
    expect(f.studio.send).toHaveBeenCalledTimes(1)
    expect(f.studio.send.mock.calls[0][1]).toMatchObject({ target: other, prompt: '核对日期' })
  })
  it.each(['画一只猫', '忘掉我的笔名'])('treats a selected title as data, including %s', async title => {
    const f = fixture()
    await f.adopt()
    await f.say('记住：我的笔名：阿笙')
    const selected = { ...target, title }
    f.studio.lookup.mockResolvedValueOnce([selected, { ...target, title: '校对', sessionId: 'second' }])
    f.studio.target.mockResolvedValue(selected)
    f.studio.lookup.mockResolvedValue([selected])
    expect((await f.say('交给《雾港来信》的创作会话核对日期')).component?.kind).toBe('target')
    await f.say(title)
    expect(f.studio.send).toHaveBeenCalledTimes(1)
    expect(f.studio.send.mock.calls[0][1]).toMatchObject({ target: selected, prompt: '核对日期' })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.store.read().account.notes).toMatchObject([{ value: '阿笙' }])
  })
  it('does not echo revoked candidates or infer a unique choice from a truncated list', async () => {
    const f = fixture()
    await f.adopt()
    const other = { ...target, sessionId: 'revoked', novelId: 'other', novelTitle: '已归档的书' }
    f.studio.lookup.mockResolvedValueOnce([target, other])
    await f.say('交给「灯塔下的信」核对日期')
    const answer = await f.say(target.title)
    expect(JSON.stringify(answer)).not.toMatch(/已归档的书|revoked/u)
    f.studio.lookup.mockResolvedValueOnce([target, { ...target, title: '校对', sessionId: 'another' }])
      .mockResolvedValueOnce([target, other])
    await f.say('交给创作会话核对日期')
    await f.say(target.title)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('does not turn a late quoted choice into a new paid instruction', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.lookup.mockResolvedValueOnce([target, { ...target, title: '画一只猫', sessionId: 'another' }])
    await f.say('交给创作会话核对日期')
    const prior = (await f.view()).turns.at(-1)!
    expect(prior.reply.component?.kind).toBe('target')
    await f.say('我们再想想')
    await f.act({ kind: 'chat', text: '画一只猫', replyTo: { turnId: prior.id, side: 'ink' } })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('retains book permission across an explicit quoted reference to another book', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.hasBook.mockResolvedValue(true)
    f.studio.readable.mockResolvedValue({ books: new Set(['book', 'second']), sessions: new Map(), chapters: new Map() })
    await f.say('我们讨论一下钟楼的名字', 'book')
    const source = (await f.view()).turns.at(-1)!
    f.studio.library.mockResolvedValue({ dependencies: [], novelId: 'second', facts: {} })
    f.post.mockResolvedValueOnce(receipt('钟楼与白昼'))
    const request = { kind: 'chat' as const, text: '对照上面这段，《白昼》的任务会话有哪些？', replyTo: { turnId: source.id, side: 'ink' as const } }
    expect((await f.act(request)).text).toBe('钟楼与白昼')
    f.studio.readable.mockResolvedValue({ books: new Set(['second']), sessions: new Map(), chapters: new Map() })
    expect(JSON.stringify(await f.view())).not.toContain('钟楼与白昼')
    await f.say('你觉得呢', 'second')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toContain('钟楼')
  })
  it('keeps unrelated work notes and previous messages out of a titles-only answer', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('记住，港口是雾港', 'book')
    await f.say('我喜欢夜航', 'book')
    f.studio.library.mockResolvedValue({ dependencies: [], novelId: 'book', facts: {} })
    await f.say('只列出《雾港来信》的角色卡标题', 'book')
    expect(f.studio.library).toHaveBeenCalledWith('a', expect.objectContaining({ titleOnly: true }))
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/夜航|港口是雾港/u)
  })
  it('resolves a book-qualified task, fact and watch without changing Studio selection', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.hasBook.mockResolvedValue(true)
    await f.act({ kind: 'chat', text: '交给《雾港来信》的「灯塔下的信」检查开头', novelId: 'open', sessionId: 'other' })
    expect(f.studio.lookup).toHaveBeenCalledWith('a', target.title, target.novelId)
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect(f.studio.send.mock.calls[0][1]).toMatchObject({ target, prompt: '检查开头' })
    await f.say('帮我记住《雾港来信》里，林汐是船长', 'open')
    expect(f.store.read().account.notes).toMatchObject([{ scope: { kind: 'work', novelId: 'book' }, value: '林汐是船长' }])
    await f.say('留意《雾港来信》的时间线', 'open')
    expect(f.store.read().account.agreements).toMatchObject([{ novelId: 'book', kind: 'watch', text: '时间线' }])
    await f.say('交给《陌生书名》的「灯塔下的信」检查开头', 'open')
    f.studio.booksNamed.mockResolvedValueOnce(['one', 'two'])
    await f.say('交给《同名书》的「灯塔下的信」检查开头', 'open')
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
  it('distinguishes recent work from the current book, and grounds the response in account data', async () => {
    expect(readingRequest('我上次写到哪了？', 'book', 'Asia/Shanghai', origin)?.book).toBeUndefined()
    expect(readingRequest('这本书上次写到哪了？', 'book', 'Asia/Shanghai', origin)?.book).toBe('book')
    const f = fixture()
    await f.adopt()
    await f.say('记住，港口是雾港', 'book')
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 总数: 4 } }, dependencies: [{ book: true, novelId: 'book' }] })
    f.post.mockResolvedValueOnce(receipt('你写了四部。'))
    expect((await f.say('我的作品有哪些？', 'book')).text).toBe('你写了四部。')
    const draft = f.model.prepare.mock.calls.at(-1)![0]
    expect(draft.messages[0].content).toContain('整个墨域账号')
    expect(draft.messages[1].content).toContain('"总数":4')
    expect(draft.messages[1].content).not.toContain('港口是雾港')
    f.state.allowed = false
    expect(JSON.stringify(await f.view())).not.toContain('你写了四部。')
  })
})
