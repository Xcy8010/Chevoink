import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { reminderInstant } from '../../api/lib/ink-assistant/requests.js'
import { inkCommand } from '../../shared/contracts/ink-assistant.js'
import { matchesAuthor } from '../../api/lib/ink-assistant/author-queue.js'
import { pictureRequest } from '../../api/lib/ink-assistant/pictures.js'
import { origin, fixture, iso, address, command, target } from './ink-assistant.fixture.js'

describe('private assistant expressed requests', () => {
  it.each([
    ['十分钟后', 10], ['半小时后', 30], ['两小时后', 120],
    ['明天上午八点半', 1320], ['今晚八点', 570], ['今天下午3:05', 275],
    ['下周一早上九点', 4230], ['12月19日15点整', 1710],
  ] as const)('localizes %s against a server clock', (time, minutes) => {
    expect(reminderInstant(time, origin, 'Asia/Shanghai')).toBe(origin + minutes * 60000)
  })
  it.each(['今天十点', '明天二十七点', '明天三点六十分', '2月30日八点', '明天晚上十二点', '今晚', '下次', '99:20'])('does not guess %s', time => {
    expect(reminderInstant(time, origin, 'Asia/Shanghai')).toBeUndefined()
  })
  it('does not guess an ambiguous clock time or a spring gap', () => {
    const t = Date.UTC(2026, 0, 1)
    for (const input of ['2026年11月1日01:30', '2026年3月8日02:30']) {
      expect(reminderInstant(input, t, 'America/New_York')).toBeUndefined()
    }
    expect(reminderInstant('明天8点', t, 'not/a/zone')).toBeUndefined()
  })
  it('keeps the two names distinct and carries only work decisions to another writing session', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'profile', name: '阿蓝', look: 'fish', version: 1 })
    await f.say('小墨，以后叫我阿夏吧')
    await f.say('阿蓝，以后先说结论，细节等我问。')
    await f.say('小墨，记住，陈伯是外公的老同事。', 'book')
    const notes = f.store.read().account.notes
    expect(notes.map(n => n.value)).toEqual(['阿夏', '先说结论，细节等我问', '陈伯是外公的老同事'])
    expect((await f.service.workMemory('a', 'book', 'thread'))?.facts).toEqual([{ label: '陈伯', value: notes[2].value }])
    await f.say('忘掉陈伯', 'book')
    expect(f.store.read().account.notes).toHaveLength(2)
    expect(f.post).not.toHaveBeenCalled()
  })
  it('creates one reminder, moves it, then cancels without sending or spending', async () => {
    const f = fixture()
    await f.adopt()
    const ask = command({ kind: 'chat', text: '明天上午八点提醒我核对邮戳。', zone: 'Asia/Shanghai' })
    const a = await f.service.execute('a', ask)
    expect(a.component).toMatchObject({ kind: 'reminder', due: iso(1290 * 60000), text: '核对邮戳' })
    expect(await f.service.execute('a', ask)).toEqual(a)
    expect(f.store.read().account.agreements).toHaveLength(1)
    expect((await f.say('我有哪些提醒事项？')).text).toMatch(/08:00.*核对邮戳/u)
    const b = await f.say('把提醒改到后天下午三点')
    expect(b.component).toMatchObject({ kind: 'reminder', due: iso(3150 * 60000) })
    await f.say('取消提醒')
    expect(f.store.read().account.agreements).toHaveLength(0)
    expect(f.post).not.toHaveBeenCalled()
  })
  it('keeps watches scoped and ignores fictional, negated and uncertain instructions', async () => {
    const f = fixture()
    await f.adopt()
    for (const text of ['别帮我交给「灯塔下的信」去写', '他说“今天下午三点提醒我看书”。', '不要记住陈伯是外公的老同事', '你觉得我该让「灯塔下的信」改吗？']) {
      await f.say(text, 'book')
    }
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.read().account.notes).toHaveLength(0)
    expect(f.store.read().account.agreements).toHaveLength(0)
    await f.say('帮我盯着前三章的日期', 'book')
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'watch', novelId: 'book' }])
    await f.say('停止关注', 'book')
    expect(f.store.read().account.agreements).toHaveLength(0)
  })
  it.each([
    ['小墨，帮我联网查一下，潮汐与月相有什么关系？', 'search', false],
    ['小墨帮我联网查一下，潮汐与月相有什么关系？', 'search', false],
    ['联网查一下博物馆的门票怎么收费？', 'search', false],
    ['帮我联网查一下过去五年的潮位', 'search', false],
    ['交给当前创作会话整理大纲', 'delegate', false],
    ['小墨，交给「灯塔下的信」核对这一章', 'delegate', false],
    ['帮我联网搜索明代邮驿制度', 'search', true],
    ['交给创作会话整理大纲', 'delegate', true],
  ])('admits a persisted, explicitly addressed request exactly as parsed %s', async (text, mode, clarify) => {
    const f = fixture()
    await f.adopt()
    if (clarify) f.studio.lookup.mockResolvedValueOnce([target, { ...target, sessionId: 'thread-2', title: '新会话' }])
    const msg = command({ kind: 'chat', text, novelId: 'book', sessionId: clarify ? undefined : address.sessionId })
    await f.service.execute('a', msg)
    if (clarify) await f.say('灯塔下的信', 'book')
    expect(f.studio.send).toHaveBeenCalledOnce()
    const [, delivery, id] = f.studio.send.mock.calls[0]
    expect(delivery.mode).toBe(mode)
    const row = { ...f.store.read().entries.get(id)!, phase: 'pending' as const }
    expect(row.turn.message).toBe(clarify ? '灯塔下的信' : text)
    expect(matchesAuthor(row, delivery)).toBe(true)
    expect(matchesAuthor({ ...row, turn: { ...row.turn, id: randomUUID() } }, delivery)).toBe(false)
    for (const other of [
      { ...delivery, target: { ...delivery.target, sessionId: 'thread-2' } },
      { ...delivery, prompt: '改为发布并发给读者' }, { ...delivery, query: '未授权的私稿' },
    ]) expect(matchesAuthor({ ...row, delivery: other }, other)).toBe(false)
  })

  it('recognizes 小墨 without an extra comma after a rename, without rewriting quoted authors', async () => {
    const f = fixture()
    await f.act({ kind: 'adopt', name: '小岚', look: 'fish' })
    await f.say('小墨记住，陈伯是外公的老同事。', 'book')
    await f.say('小墨明天八点提醒我看信')
    expect(f.store.read().account.notes).toMatchObject([{ label: '陈伯', value: '陈伯是外公的老同事' }])
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'remind', text: '看信' }])
    expect(f.post).not.toHaveBeenCalled()
    await f.say('小墨水瓶里有一张纸，这句怎么样？')
    await f.say('“小墨帮我画一张猫图”，这句话是台词。')
    await f.say('小墨帮我画了一张猫图，想给它取个名字。')
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.store.read().account.agreements).toHaveLength(1)
  })

  it.each([
    '小墨帮我画过一张猫图，给我看看原图。', '帮我生成过的插图在哪里', '小墨，帮我设计的封面呢？',
    '小墨帮我联网搜索过潮汐吗？', '帮我上网查过的潮汐给我看一下。', '小墨帮我联网搜了哪些资料？',
  ])('does not repeat work when the author refers to a previous action (%s)', async text => {
    const f = fixture()
    await f.adopt()
    await f.say(text, 'book')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.check).not.toHaveBeenCalled()
  })
  it.each(['不要', '先别', '假如', '例如', '如果', '我不想', '先讨论', '仅供参考', '等我确认', '不要扣费'])('does not strip a veto if it also happens to be the nickname (%s)', async name => {
    const f = fixture()
    await f.act({ kind: 'adopt', name, look: 'ink' })
    await f.say(name + '，帮我画一张小猫插画。')
    await f.say(name + '，联网搜一下潮汐。')
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each([
    '联网搜索怎么收费？', '小墨，联网查资料会扣费吗？', '画一张插图要用多少创作区额度',
    '联网搜索一次要花多少钱？', '上网查一下资料要付费吗？', '联网搜索的收费标准是什么？',
    '让当前创作会话画封面会扣费吗', '帮我联网查一下潮汐会扣钱吗？', '画一张猫图会扣钱吗？',
  ])('answers a question about tool costs without sending a work order or charging either pool (%s)', async text => {
    const f = fixture()
    await f.adopt()
    const answer = await f.say(text, 'book')
    expect(answer.text).toContain('创作区')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.check).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.post).not.toHaveBeenCalled()
  })

  it('does not forward attachments or a structured work request while asking about costs', async () => {
    const f = fixture()
    await f.adopt()
    for (const result of [
      await f.act({ kind: 'draw', prompt: '画一张猫图会扣钱吗？', shape: 'square' }),
      await f.act({ kind: 'delegate', ...address, text: '帮我画图要钱吗？' }),
      await f.act({ kind: 'chat', text: '改图怎么收费？', document: { name: '附件.txt', text: '私稿内容' } }),
    ]) expect(result.text).toContain('创作区')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.check).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.post).not.toHaveBeenCalled()
    expect(JSON.stringify(await f.view())).not.toContain('私稿内容')
  })

  it('submits only a scoped public question, once, through the Studio ledger', async () => {
    const f = fixture()
    await f.adopt()
    const ask = command({ kind: 'chat', ...address, text: '小墨，帮我联网查一下，潮汐与月相有什么关系？' })
    await f.service.execute('a', ask)
    await f.service.execute('a', ask)
    expect(f.studio.send).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ target, mode: 'search', query: '潮汐与月相有什么关系？' }), ask.id)
    await f.say('联网查一下我的这段原文')
    expect(f.studio.send).toHaveBeenCalledTimes(1)
    expect(f.post).not.toHaveBeenCalled()
  })
  it('asks which session, then rechecks the chosen destination on explicit clarification', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.lookup.mockResolvedValueOnce([target, { ...target, sessionId: 'thread-2', title: '新会话' }])
    await f.say('帮我联网搜索明代邮驿制度', 'book')
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.say('灯塔下的信', 'book')
    expect(f.studio.send).toHaveBeenCalledOnce()
    expect(f.studio.send.mock.calls[0][1].query).toBe('明代邮驿制度')
  })
  it('shows a typing message during work and records only the finished response as a result', async () => {
    const f = fixture()
    await f.adopt()
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    f.post.mockImplementationOnce(async () => {
      await wait
      return { answer: '核对过了。', receipt: randomUUID(), usage: { input: 10, output: 5, read: 0, shortWrite: 0, hourWrite: 0 } }
    })
    const pending = f.say('核对一下原文', 'book')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect((await f.view()).turns.at(-1)).toMatchObject({ pending: true, activity: { state: 'running' } })
    release()
    await pending
    expect((await f.view()).turns.at(-1)).not.toHaveProperty('pending')
    const before = await f.service.inbox('a')
    const turns = (await f.view()).turns.length
    await f.act({ kind: 'profile', name: 'Nova', look: 'fish', version: 1 })
    expect((await f.view()).turns).toHaveLength(turns)
    expect(await f.service.inbox('a')).toEqual(before)
  })
  it('rejects browser URLs, oversized and invalid image data before any invocation', async () => {
    const f = fixture()
    await f.adopt()
    for (const data of ['https://example.test/x', 'file:///secret', 'data:image/webp;base64,' + 'x'.repeat(2400001)]) {
      expect(inkCommand.safeParse(command({ kind: 'chat', text: '看图', image: { data, revise: false } })).success).toBe(false)
    }
    await f.act({ kind: 'chat', text: '改图', image: { data: 'data:image/webp;base64,YWJj', revise: true } })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.post).not.toHaveBeenCalled()
  })
  it.each([
    '交给「灯塔下的信」核对日期，先别发，等我确认。',
    '交给「灯塔下的信」核对日期，算了，取消这条指令。', '联网查一下潮汐，撤销刚才的请求。',
    '请交给当前创作会话写后记。不发了。', '交给当前创作会话 读第一章，等我确认再发。', '联网搜索青岛海潮，先别查，等我确认',
    '交给当前创作会话 写一段开头，等我同意再做', '发给「灯塔下的信」看稿子，暂时不要执行',
    '画一张猫图，不要扣积分', '联网查一下潮汐，不能消耗创作区额度', '/画图 猫，别花钱',
  ])('treats an explicit refusal anywhere in an order as binding (%s)', async text => {
    const f = fixture()
    await f.adopt()
    const answer = await f.say(text, 'book')
    expect(answer.text).toMatch(/没|先不/u)
    expect(f.post).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.check).not.toHaveBeenCalled()
    expect(f.store.read().charges).toHaveLength(0)
  })
  it('does not pass a forbidden upload to either model or retain its bytes, but accepts an explicit file-only request', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('记住：笔名：风铃')
    const document = { name: '文件.txt', text: '绝密手稿四月七日' }
    const { default: sharp } = await import('sharp')
    const bytes = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#858585' } }).webp().toBuffer()
    const data = 'data:image/webp;base64,' + bytes.toString('base64')
    await f.act({ kind: 'chat', text: '这份附件不要发给模型，只回答你好', document })
    await f.act({ kind: 'chat', text: '这张图不要外传', image: { data, revise: false } })
    await f.act({ kind: 'chat', text: '别把原图发给模型', image: { data, reference: data, revise: true } })
    expect(f.post).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.store.read().assets.size).toBe(0)
    await f.act({ kind: 'chat', text: '仅根据本次附件回答，日期是哪天？', document })
    const context = JSON.stringify(f.model.prepare.mock.calls[0][0].messages)
    expect(context).toContain('绝密手稿四月七日')
    expect(context).not.toMatch(/风铃|不要外传/u)
  })
  it.each([
    '这份附件先别发，等我确认。', '不要上传这份文件', '附件不发了。', '这张图片先不发', '这份附件先等等',
    '算了，撤销发送。', '别传这份附件', '先别发，等一等', '这份材料先别给别人看',
  ])('withholds every attachment when delivery is refused or postponed (%s)', async text => {
    const f = fixture()
    await f.adopt()
    const { default: sharp } = await import('sharp')
    const bytes = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#588' } }).webp().toBuffer()
    const data = 'data:image/webp;base64,' + bytes.toString('base64')
    for (const upload of [{ document: { name: '秘密.txt', text: '四月十三日' } },
      { image: { data, revise: false } }, { image: { data, revise: true, reference: data } }]) {
      await f.act({ kind: 'chat', text, ...upload })
    }
    expect(f.model.prepare).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.store.read().assets.size).toBe(0)
    expect(f.store.read().charges).toHaveLength(0)
    expect(JSON.stringify(await f.view())).not.toContain('四月十三日')
  })
  it.each(['不要改图', '别修改这张图', '这张图不改了。', '先别动原图', '不用改了', '这张图先不要编辑',
    '先别改，等一下', '算了', '取消修改', '别修改图片，我再想想。'])('never sends cancelled image edits anywhere (%s)', async text => {
    const f = fixture()
    await f.adopt()
    const { default: sharp } = await import('sharp')
    const bytes = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#588' } }).webp().toBuffer()
    await f.act({ kind: 'chat', text, image: { data: 'data:image/webp;base64,' + bytes.toString('base64'), revise: true } })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.model.prepare).not.toHaveBeenCalled()
    expect(f.store.read().assets.size).toBe(0)
  })
  it('lets an author discuss changes in the image viewer and keeps negative visual constraints for a real edit', async () => {
    const f = fixture()
    await f.adopt()
    const { default: sharp } = await import('sharp')
    const bytes = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#858585' } }).webp().toBuffer()
    const image = { data: 'data:image/webp;base64,' + bytes.toString('base64'), revise: true }
    await f.act({ kind: 'chat', text: '先别画，先告诉我怎么改', image })
    await f.act({ kind: 'chat', text: '改一张图需要多少钱？', image })
    expect(f.pictures.draw).not.toHaveBeenCalled()
    await f.act({ kind: 'chat', text: '别画人物，把船画得再小些', image })
    await f.act({ kind: 'chat', text: '别改人物，远山再淡些。', image })
    expect(f.pictures.draw).toHaveBeenCalledTimes(2)
  })
  it('sends only normalized image input to the model, charges edits to Studio, and erases uploads on reset', async () => {
    const f = fixture()
    const { default: sharp } = await import('sharp')
    const bytes = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#858585' } }).webp().toBuffer()
    const data = 'data:image/webp;base64,' + bytes.toString('base64')
    await f.adopt()
    await f.act({ kind: 'chat', text: '看看这张图', image: { data, revise: false } })
    expect(f.model.prepare.mock.calls[0][0].image?.length).toBeGreaterThan(20)
    expect(f.store.read().assets.size).toBe(1)
    const ask = command({ kind: 'chat', text: '把船画得再小些', image: { data, reference: data, revise: true } })
    await f.service.execute('a', ask)
    await f.service.execute('a', ask)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledOnce()
    const request = pictureRequest(f.pictures.draw.mock.calls[0][1])
    expect(request.editOriginal).toBe(true)
    expect(request.referenceImageUrl).toBe('/api/ink-assistant/uploads/' + ask.id)
    expect(request.additionalReferenceImageUrls).toEqual([request.referenceImageUrl + '-aux'])
    expect(JSON.stringify(await f.view())).not.toContain('base64')
    await f.act({ kind: 'reset', confirm: '确认重置', agreements: 'cancel', version: 1 })
    expect(f.store.read().assets.size).toBe(0)
  })
})
