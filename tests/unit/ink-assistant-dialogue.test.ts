import { randomUUID } from 'node:crypto'
import { parseHTML } from 'linkedom'
import { describe, expect, it } from 'vitest'
import { inkReaction, type InkSource } from '../../shared/contracts/ink-assistant.js'
import { activityName, activityCopy } from '../../shared/ink-activity.js'
import { casualReaction, feedbackQuestion } from '../../shared/ink-dialogue.js'
import { imageRequest } from '../../shared/ink-image-request.js'
import { inkMessage } from '../../src/features/studio/agent/ink-message.js'
import { address, command, fixture, iso, receipt } from './ink-assistant.fixture.js'

const request = (turnId: string, emoji: string | null, revision = 0, side: InkSource['side'] = 'ink') =>
  ({ target: { turnId, side }, epoch: 0, emoji, revision })
const noSession = { books: new Set(['book']), sessions: new Map<string, string>(), chapters: new Map() }
const reminder = { kind: 'remind', due: iso(5000), zone: 'Asia/Shanghai', text: '核对航海日志', novelId: 'book' } as const
const delegate = { kind: 'delegate', ...address, text: '核对第一章的线索' } as const

describe('plain chat, references and emoji', () => {
  it('keeps the requested short line when the model appends commentary beyond the limit', async () => {
    const f = fixture()
    await f.adopt()
    const first = '陈伯捻了捻信封角，拇指上的蓝黑墨又印出一道痕。'
    const extra = first + '\n\n这个动作能让读者先联想到分拣，再想到邮差。'
    const job = command({ kind: 'chat', text: '给陈伯写一个动作，暗示他的职业，30 字以内。' })
    f.post.mockResolvedValueOnce(receipt(extra))
    expect((await f.service.execute('a', job)).text).toBe(first)
    expect((await f.boot().execute('a', job)).text).toBe(first)
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.store.read().charges).toHaveLength(1)
    f.post.mockResolvedValueOnce(receipt(extra))
    expect((await f.say('写出动作，再解释这么写的理由，30 字以内。')).text).toBe(extra)
    f.post.mockResolvedValueOnce(receipt(first + '\n\n他把手缩回了口袋。'))
    expect((await f.say('我想听句简单的。')).text).toContain('口袋')
    const scene = first + '\n\n读者摘下眼镜，朝他点了点头。'
    f.post.mockResolvedValueOnce(receipt(scene))
    expect((await f.say('写一个小场景，30 字以内。')).text).toBe(scene)
    f.post.mockResolvedValueOnce(receipt(extra))
    expect((await f.say('写一个动作再配两句旁白，30 字以内。')).text).toBe(extra)
    f.post.mockResolvedValueOnce(receipt(extra))
    expect((await f.say('请核对这个动作的表达，30 字以内。')).text).toBe(extra)
  })
  it('renders Chinese emphasis, tables and quoted passages without controls or untrusted media', () => {
    const { document } = parseHTML('<!doctype html><html><body></body></html>')
    const view = inkMessage(document, [
      '## 开场', '', '**邮件摘要： **最重要的是**这句话**。', '',
      '| 角色 | 日期 |', '|:--|--:|', '| 林汐 | **周五** |', '', '> 明天再来。', '',
      '- [x] 核对', '', '[原文](https://example.org/book) [危险](javascript:void) ![封面](https://example.org/a.png)',
      '', '<button>不要执行</button>', '<form></form>',
    ].join('\n'))
    expect(view.querySelector('h2')?.textContent).toBe('开场')
    expect(view.querySelector('strong')?.textContent).toBe('邮件摘要：')
    expect(Array.from(view.querySelectorAll('p strong'), el => el.textContent)).toEqual(['邮件摘要：', '这句话'])
    expect(view.querySelector('p')?.textContent).toBe('邮件摘要： 最重要的是这句话。')
    expect(view.querySelector('tbody td strong')?.textContent).toBe('周五')
    expect(view.querySelector('blockquote')?.textContent).toContain('明天再来')
    expect(view.querySelector('li')?.getAttribute('data-checked')).toBe('true')
    expect(view.querySelectorAll('a')).toHaveLength(1)
    expect(view.querySelector('a')?.rel).toContain('noopener')
    expect(view.querySelector('button,input,form,script,img')).toBeNull()
    expect(inkMessage(document, '`**不是重点**`').querySelector('code')?.textContent).toBe('**不是重点**')
  })
  it('accepts one emoji, never a line of text, markup or two reactions glued together', () => {
    for (const emoji of ['❤️', '👩🏽‍💻', '👨‍👩‍👧‍👦', '🇨🇳', '7️⃣', null]) expect(inkReaction.safeParse(request(randomUUID(), emoji)).success).toBe(true)
    for (const emoji of ['ok', '', '❤️❤️', '👍发给创作区', '<img>', '❓?']) expect(inkReaction.safeParse(request(randomUUID(), emoji)).success).toBe(false)
    expect(casualReaction('谢谢啦！')).toBe('🩷')
    expect(casualReaction('收到，记得给我发消息')).toBeNull()
    expect(feedbackQuestion('😂', '笑话')).toBeUndefined()
    expect(feedbackQuestion('👎🏼', '寄信人')).toContain('读者')
  })
  it('acknowledges without a model turn, but never treats a reaction as agreement', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('能不能让信笺留一点海边的味道？')
    const before = f.store.read().charges.length
    expect(await f.say('收到')).toEqual({ text: '', reaction: '👌' })
    expect(f.store.read().charges).toHaveLength(before)
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
    const answer = await f.say('帮我画张图。')
    expect(answer.text).toContain('想画什么')
    const id = (await f.view()).turns.at(-1)!.id
    await f.service.react('a', request(id, '👍'))
    await f.say('好的')
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.redeem).not.toHaveBeenCalled()
  })
  it('stores reactions on both sides, handles stale writers, respects cooldown and never buys a response', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('我的信被雨打湿了。')
    const id = (await f.view()).turns.at(-1)!.id
    expect(await f.service.react('a', request(id, '👎', 0, 'user'))).toEqual({ ok: true, tag: { emoji: '👎', revision: 1 } })
    expect(await f.service.react('a', request(id, '👍'))).toEqual({ ok: true, tag: { emoji: '👍', revision: 1 } })
    const dislike = request(id, '👎', 1)
    const results = await Promise.all([f.service.react('a', dislike), f.boot().react('a', dislike)])
    expect(results[0]).toMatchObject({ ok: true, tag: { revision: 2, question: expect.stringContaining('？') } })
    expect(results[1]).toEqual(results[0])
    expect(await f.service.react('a', request(id, '😠', 1))).toMatchObject({ ok: false, tag: { revision: 2 } })
    expect(f.post).toHaveBeenCalledOnce()
    await f.say('我想说的是信封的颜色')
    const history = JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)
    expect(history).toContain('👎')
    const next = (await f.view()).turns.at(-1)!.id
    expect(await f.service.react('a', request(next, '😠'))).toEqual({ ok: true, tag: { revision: 1, emoji: '😠' } })
    expect(await f.service.react('a', request(id, null, 2))).toEqual({ ok: true, tag: { emoji: null, revision: 3 } })
    expect(await f.service.react('a', request(id, '👎'))).toMatchObject({ ok: false, tag: { emoji: null, revision: 3 } })
    expect(f.store.read().charges).toHaveLength(2)
  })
  it('resolves quotes by owner and original side; does not repeat a quoted drawing or revive a reset message', async () => {
    const f = fixture()
    await f.adopt()
    await f.adopt('b')
    const msg = command({ kind: 'chat', text: '给我画一张水墨江景。' })
    await f.service.execute('a', msg)
    const quote = { kind: 'chat', text: '这句话有几种理解？', replyTo: { turnId: msg.id, side: 'user' } } as const
    await f.act(quote, 0, 'b')
    expect(await f.service.react('b', request(msg.id, '🩷'))).toEqual({ ok: false })
    expect(f.post).not.toHaveBeenCalled()
    await f.act(quote)
    expect(JSON.stringify(f.model.prepare.mock.calls[0][0].messages)).toContain('给我画一张水墨江景')
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    await f.act({ kind: 'reset', confirm: '确认重置', version: 1, agreements: 'cancel' })
    await f.act(quote, 1)
    expect(await f.service.react('a', request(msg.id, '😠'))).toEqual({ ok: false })
    expect(f.post).toHaveBeenCalledOnce()
  })
  it.each(['quoted', 'recent', 'unrelated', 'revoked'] as const)('recalls a permitted handoff by its visible names only (%s)', async mode => {
    const f = fixture()
    await f.adopt()
    const msg = command({ kind: 'chat', text: '交给当前创作会话，核对邮戳，先不要改正文。', ...address })
    await f.service.execute('a', msg)
    if (mode === 'revoked') f.studio.readable.mockResolvedValue(noSession)
    const question = command({ kind: 'chat', novelId: 'book', text: mode === 'unrelated' ? '给我打打气吧。' : '刚刚我把什么交给了哪个会话？',
      ...(mode === 'quoted' && { replyTo: { turnId: msg.id, side: 'user' as const } }) })
    await f.boot().execute('a', question)
    const payload = JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)
    expect(payload).not.toContain(msg.id)
    expect(payload).not.toContain('sessionId')
    if (mode === 'quoted' || mode === 'recent') {
      expect(payload).toContain('雾港来信')
      expect(payload).toContain('灯塔下的信')
      expect(payload).toContain('核对邮戳')
      f.studio.readable.mockResolvedValue(noSession)
      expect((await f.view()).turns.find(t => t.id === question.id)?.reply.text).toContain('暂时无法查看')
    } else expect(payload).not.toMatch(/雾港来信|灯塔下的信|核对邮戳/u)
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
  it.each(['while answering', 'after settlement'])('rechecks a quoted session %s and fences follow-up context', async timing => {
    const f = fixture()
    await f.adopt()
    f.state.status = 'done'
    const msg = command(delegate)
    await f.service.execute('a', msg)
    const revoke = () => f.studio.readable.mockResolvedValue(noSession)
    f.post.mockImplementationOnce(async () => {
      if (timing === 'while answering') revoke()
      return receipt('历史回信里那枚铜铃。')
    })
    const quote = command({ kind: 'chat', text: '提到的细节指什么？', replyTo: { turnId: msg.id, side: 'ink' } })
    const answer = await f.service.execute('a', quote)
    if (timing === 'after settlement') {
      expect(answer.text).toContain('铜铃')
      await f.say('再解释一句', 'book')
      revoke()
    } else expect(answer.text).not.toContain('铜铃')
    const view = await f.boot().view('a')
    expect(JSON.stringify(view)).not.toContain('铜铃')
    expect(view.turns.some(t => t.activity)).toBe(false)
    expect(await f.service.react('a', request(quote.id, '👎'))).toEqual({ ok: false })
    expect((await f.boot().execute('a', quote)).text).not.toContain('铜铃')
    expect(f.store.read().charges).toHaveLength(timing === 'while answering' ? 1 : 2)
    await f.say('换个话题吧。', 'book')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toContain('铜铃')
  })
})

describe('explicit illustration requests', () => {
  const clarify = { request: '画一幅插画', shape: 'wide' } as const
  it.each([
    '画一张猫图，等我确认后再画', '我不喜欢猫', '我不想画猫', '不要生成，先聊聊灯塔', '如果我让你画一只海鸟呢',
    '帮我画一个时间表', '画风真好', '这张封面太贵了', '画一幅海景要多少钱', '画一张猫的插图，晚点再动手',
    '你会画灯塔吗？', '画一幅插图的提示词怎么写', '“给我画一只猫”', '提醒我明天去看小船', '先别画',
    '我不确定要不要画猫。', '画一只猫，先听我说完再画', '查一下灯塔', '把这句写成“画一幅水墨画”', '我更喜欢狗',
  ])('does not buy an image for %s, including after a question', value => {
    expect(imageRequest(value)?.kind).not.toBe('draw')
    expect(imageRequest(value, clarify)?.kind).not.toBe('draw')
  })
  it.each([
    ['给《雾港来信》画张扉页插图。水墨江面，远处有一叶红帆。', 'square'],
    ['帮我画一张横版水墨江景。', 'wide'], ['画一幅竖版灯塔插图，别画人物。', 'tall'],
    ['给《雾港来信》做个封面。雨后的海雾，雾蓝里带一点淡紫，不要人物。', 'jacket'],
  ])('honors a direct request %s', (text, shape) => {
    expect(imageRequest(text)).toMatchObject({ kind: 'draw', shape })
  })
  it('asks once in chat and accepts a scoped, fresh visual brief', async () => {
    const f = fixture()
    await f.adopt()
    expect(await f.say('帮我画一张横版插画。', 'book')).toEqual({ text: '想画什么？' })
    expect((await f.view()).turns.at(-1)?.activity).toBeUndefined()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    await f.say('水墨江景，远处有条船。', 'book')
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.pictures.draw.mock.calls[0][1].shape).toBe('wide')
    expect(f.post).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['age', 'scope', 'decline'])('does not carry over a drawing decision after %s changes', async which => {
    const f = fixture()
    await f.adopt()
    await f.say('画张图。', 'book')
    if (which === 'age') f.state.now += 600001
    const value = which === 'decline' ? '我不喜欢猫' : '一只在海边玩耍的猫'
    await f.say(value, which === 'scope' ? undefined : 'book')
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.check).not.toHaveBeenCalled()
  })
})

describe('activity follows the originating conversation', () => {
  it('uses the source turn, never the name, keeping a single row across status polls and retries', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('早上好')
    await f.say('记住：称呼：阿夏')
    expect((await f.view()).turns.some(t => t.activity)).toBe(false)
    const first = command(delegate)
    await f.service.execute('a', first)
    const started = (await f.view()).turns.at(-1)!
    expect(started).toMatchObject({ id: first.id, activity: { kind: 'assigning', state: 'running' } })
    expect(started.activity?.steps.map(s => s.side)).toEqual(['user', 'ack'])
    f.state.status = 'done'
    await f.boot().status('a', first.id)
    await f.boot().execute('a', first)
    const second = command(delegate)
    f.state.status = 'attention'
    await f.service.execute('a', second)
    const activities = (await f.boot().view('a')).turns.filter(t => t.activity)
    expect(activities.map(t => [t.id, t.activity!.state])).toEqual([[first.id, 'done'], [second.id, 'attention']])
    expect(activities[0].activity?.title).toEqual(activities[1].activity?.title)
    expect(activities[0].activity?.steps.map(s => s.side)).toEqual(['user', 'ack', 'ink'])
    expect(f.studio.send).toHaveBeenCalledTimes(2)
    expect(f.studio.inspect).toHaveBeenCalledOnce()
    expect((await f.boot().view('a', first.id)).turns.some(turn => turn.id === first.id)).toBe(false)
    f.state.allowed = false
    expect((await f.view()).turns.some(t => t.activity)).toBe(false)
  })
  it('does not create a second activity to withdraw the first', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command(delegate)
    await f.service.execute('a', msg)
    await f.act({ kind: 'withdraw', deliveryId: msg.id })
    const visible = (await f.view()).turns.filter(t => t.activity)
    expect(visible).toHaveLength(1)
    expect(visible[0]).toMatchObject({ id: msg.id, activity: { state: 'cancelled' } })
  })
  it('never treats an unknown result as completion and does not issue a second drawing', async () => {
    const f = fixture()
    await f.adopt()
    const msg = command({ kind: 'chat', text: '画一张横版水墨江景。' })
    const draw = f.pictures.draw.getMockImplementation()!
    f.pictures.draw.mockResolvedValueOnce({ state: 'pending' })
    await f.service.execute('a', msg)
    expect((await f.view()).turns.at(-1)).toMatchObject({ acknowledgement: '好，我来画。', activity: { state: 'running', kind: 'drawing' } })
    f.pictures.inspect.mockResolvedValueOnce(await draw(...f.pictures.draw.mock.calls[0]))
    await f.boot().status('a', msg.id)
    expect((await f.view()).turns.at(-1)?.activity?.state).toBe('done')
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.post).not.toHaveBeenCalled()
  })
  it('rechecks a reminder’s original work before allowing a time change', async () => {
    const f = fixture()
    await f.adopt()
    await f.act(reminder)
    const id = f.store.read().account.agreements[0].id
    f.state.allowed = false
    const response = await f.act({ kind: 'reschedule', version: 2, zone: reminder.zone, agreementId: id, due: iso(12000) })
    expect(JSON.stringify(response)).not.toContain(reminder.text)
    expect(JSON.stringify(await f.view())).not.toContain(reminder.text)
    expect(f.store.read().account.agreements[0]).toMatchObject({ due: Date.parse(reminder.due) })
    expect(f.post).not.toHaveBeenCalled()
  })
  it.each([true, false])('only reports a reminder sent after actual delivery, cancelled=%s', async cancel => {
    const f = fixture()
    await f.adopt()
    const msg = command(reminder)
    await f.service.execute('a', msg)
    const id = f.store.read().account.agreements[0].id
    await f.act({ kind: 'reschedule', version: 2, zone: reminder.zone, agreementId: id, due: iso(12000) })
    const list = async () => (await f.boot().view('a')).turns.filter(t => t.activity)
    f.state.now += 6000
    expect(await list()).toMatchObject([{ id: msg.id, activity: { state: 'running' } }])
    if (cancel) await f.act({ kind: 'cancel', version: 3, agreementId: id })
    f.state.now += 20000
    expect((await list())[0].activity!.state).toBe(cancel ? 'cancelled' : 'running')
    expect(await f.boot().due()).toHaveLength(cancel ? 0 : 1)
    expect(await list()).toMatchObject([{ id: msg.id, activity: { state: cancel ? 'cancelled' : 'done' } }])
  })
  it('keeps watch agreements unique and work summaries free of markdown symbols', async () => {
    const f = fixture()
    await f.adopt()
    const watch = { kind: 'watch', novelId: 'book', text: '留意渡船时间' } as const
    await f.act(watch)
    await f.act(watch)
    expect((await f.view()).turns.filter(t => t.activity)).toHaveLength(1)
    expect(activityName('checking', '查一下悬念')).toBe('核对开篇悬念')
    expect(activityCopy('**先留个悬念。**\n\n| 人物 | 线索 |')).toBe('先留个悬念。')
  })
})
