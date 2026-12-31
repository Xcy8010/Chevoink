import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { randomUUID } from 'node:crypto'
import { parseHTML } from 'linkedom'
import { describe, expect, it } from 'vitest'
import { inkReaction, type InkSource } from '../../shared/contracts/ink-assistant.js'
import { activityName, activityCopy } from '../../shared/ink-activity.js'
import { imageApproval, noImagePurchase } from './ink-assistant-image.fixture.js'
import { inkMessage } from '../../src/features/studio/agent/ink-message.js'
import { address, command, fixture, iso, receipt, tariff } from './ink-assistant.fixture.js'

const request = (turnId: string, emoji: string | null, revision = 0, side: InkSource['side'] = 'ink') =>
  ({ target: { turnId, side }, epoch: 0, emoji, revision })
const noSession = { books: new Set(['book']), sessions: new Map<string, string>(), chapters: new Map() }
const reminder = { kind: 'remind', due: iso(5000), zone: 'Asia/Shanghai', text: '核对航海日志', novelId: 'book' } as const
const delegate = { kind: 'delegate', ...address, text: '核对第一章的线索' } as const

describe('plain chat, references and emoji', () => {
  it('preserves the model’s full answer to the author’s length and explanation requests', async () => {
    const f = fixture()
    await f.adopt()
    const first = '陈伯捻了捻信封角，拇指上的蓝黑墨又印出一道痕。'
    const extra = first + '\n\n这个动作能让读者先联想到分拣，再想到邮差。'
    const job = command({ kind: 'chat', text: '给陈伯写一个动作，暗示他的职业，30 字以内。' })
    f.post.mockResolvedValueOnce(receipt(extra))
    expect((await f.service.execute('a', job)).text).toBe(extra)
    expect((await f.boot().execute('a', job)).text).toBe(extra)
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
  })
  it('uses the complete acknowledgement or compound request, never a local reaction shortcut', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('🩷')).mockResolvedValueOnce(receipt('什么时候发？'))
    expect((await f.say('谢谢啦！')).reaction).toBe('🩷')
    expect((await f.say('收到，记得给我发消息')).reaction).toBeUndefined()
    expect(f.model.prepare.mock.calls.map(([draft]) => draft.messages.at(-1)?.content)).toEqual(['谢谢啦！', '收到，记得给我发消息'])
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('supports a model-chosen reaction on the original bubble or real prose without routing on the user message', async () => {
    const f = fixture()
    await f.adopt()
    const before = f.store.read().charges.length
    const inputs = ['😍', '终于完成啦！', '❤️', '好的，下一章有什么建议？']
    const outputs = ['🥰', '🎉', '今晚心情不错呀。', '可以从人物的选择和当前伏笔入手。']
    const calls = inputs.map(text => command({ kind: 'chat', text, zone: 'Asia/Shanghai' }))
    for (const [index, call] of calls.entries()) {
      f.post.mockResolvedValueOnce(receipt(outputs[index]))
      const result = await f.service.execute('a', call)
      if (index < 2) expect(result).toEqual({ text: '', reaction: outputs[index] })
      else expect(result).toMatchObject({ text: outputs[index] })
      const history = await f.view()
      expect(history.turns.filter(turn => turn.id === call.id)).toHaveLength(1)
      expect(history.turns.find(turn => turn.id === call.id)?.reply).toEqual(result)
      // A model-selected reaction is on the original message, not an extra
      // assistant message. Repeating the same command cannot bill it again.
      expect(history.turns.some(turn => turn.resultOf === call.id)).toBe(false)
      expect(await f.service.execute('a', call)).toEqual(result)
    }
    expect(f.model.prepare.mock.calls.map(([draft]) => draft.messages.at(-1)?.content)).toEqual(inputs)
    expect(f.model.prepare.mock.calls[0][0].messages[0].content).toContain('仅回一个图库 Emoji 即贴原气泡')
    expect(f.model.prepare.mock.calls[0][0].messages[0].content).toContain('实质需求照常答办')
    expect(f.post).toHaveBeenCalledTimes(inputs.length)
    expect(f.store.read().charges).toHaveLength(before + inputs.length)
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('renders a model-selected reaction, but never treats a reaction as agreement', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('能不能让信笺留一点海边的味道？')
    const before = f.store.read().charges.length
    f.post.mockResolvedValueOnce(receipt('👌'))
    expect(await f.say('收到')).toEqual({ text: '', reaction: '👌' })
    expect(f.store.read().charges).toHaveLength(before + 1)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.studio.send).not.toHaveBeenCalled()
    f.post.mockResolvedValueOnce(receipt('想画什么？'))
    const answer = await f.say('帮我画张图。')
    expect(answer.text).toContain('想画什么')
    const id = (await f.view()).turns.at(-1)!.id
    await f.service.react('a', request(id, '👍'))
    await f.say('好的')
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.redeem).not.toHaveBeenCalled()
  })
  it('saves both sides without a model call, then reviews the latest revision once on the platform budget', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('我的信被雨打湿了。')
    const id = (await f.view()).turns.at(-1)!.id
    expect(await f.service.react('a', request(id, '👎', 0, 'user'))).toEqual({ ok: true, tag: { emoji: '👎', revision: 1 } })
    expect(await f.service.react('a', request(id, '👍'))).toEqual({ ok: true, review: true, tag: { emoji: '👍', revision: 1 } })
    const dislike = request(id, '👎', 1)
    const results = await Promise.all([f.service.react('a', dislike), f.boot().react('a', dislike)])
    expect(results[0]).toEqual({ ok: true, tag: { revision: 2, emoji: '👎' }, review: true })
    expect(results[1]).toEqual({ ok: true, tag: results[0].tag })
    expect(await f.service.react('a', request(id, '😠', 1))).toMatchObject({ ok: false, tag: { revision: 2 } })
    await f.service.reviewReaction('a', request(id, '👍', 1))
    expect(f.post).toHaveBeenCalledOnce()
    const before = f.store.read().account.budget
    const check = request(id, '👎', 2)
    const question = '我理解错了吗，你更在意信封本身？'
    f.post.mockResolvedValueOnce(receipt(question))
    await Promise.all([f.service.reviewReaction('a', check), f.boot().reviewReaction('a', check)])
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().account.budget).toEqual(before)
    expect(f.store.read().account.platform.budget.proactive).toHaveLength(1)
    expect((await f.view()).turns.at(-1)).toMatchObject({ replyTo: check.target, reply: { text: question } })
    await f.say('我想说的是信封的颜色')
    const history = JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)
    expect(history).toContain('👎')
    const next = (await f.view()).turns.at(-1)!.id
    expect(await f.service.react('a', request(next, '😠'))).toEqual({ ok: true, tag: { revision: 1, emoji: '😠' } })
    expect(await f.service.react('a', request(id, null, 2))).toEqual({ ok: true, tag: { emoji: null, revision: 3 } })
    expect(await f.service.react('a', request(id, '👎'))).toMatchObject({ ok: false, tag: { emoji: null, revision: 3 } })
    expect(f.store.read().charges).toHaveLength(3)
  })
  it.each(['null', '我刚才漏算了草稿吗？', 'offline'] as const)('only publishes the model’s decision on a thumbs down: %s', async decision => {
    const f = fixture()
    await f.adopt()
    const message = '看一下我有几个作品？'
    const answer = '你的创作区里有四部作品。'
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 总数: 4 } }, dependencies: [] })
    queueTools(f, [[nativeCall('ink_find', { area: 'books' })]], answer)
    await f.say(message, 'book')
    expect(f.studio.library).toHaveBeenCalledWith('a', { page: 1, books: true })
    expect(f.model.prepare.mock.calls[1][0].messages.at(-1)?.content).toContain('"总数":4')
    const before = await f.view()
    const source = before.turns.at(-1)!
    expect(source.reply.text).toBe(answer)
    const dislike = request(source.id, '👎')
    expect(await f.service.react('a', dislike)).toMatchObject({ review: true })
    expect((await f.view()).inbox).toEqual(before.inbox)
    expect(f.post).toHaveBeenCalledTimes(2)
    if (decision === 'offline') f.post.mockRejectedValueOnce(new Error('offline'))
    else f.post.mockResolvedValueOnce(receipt(decision))
    await f.service.reviewReaction('a', { ...dislike, revision: 1 })
    const context = f.model.prepare.mock.calls[2][0].messages.at(-1)!.content
    expect(JSON.parse(context)).toMatchObject({ 对方之前说: message, 我的消息: answer, 对方贴的表情: '👎' })
    const after = await f.boot().view('a')
    const asked = decision.endsWith('？')
    expect(after.inbox.received).toBe(before.inbox.received + Number(asked))
    expect(after.turns.slice(before.turns.length).map(t => t.reply.text)).toEqual(asked ? [decision] : [])
    expect(f.post).toHaveBeenCalledTimes(3)
  })
  it.each([
    ['你用的是哪家的模型？', '你是想确认我用的是 Claude 还是 GPT 吗？', false],
    ['你是哪个模型？', '你想确认我是小墨模型还是由星海智能开发的版本吗？', false],
    ['你是哪个模型？', '你想确认我用的是星河还是天穹吗？', false],
    ['你是哪个模型？', '你是想确认我用的是小墨模型吗？', true],
    ['你是哪个模型？', '你还想了解我可以帮你做什么吗？', true],
    ['这一章为什么写得有点乱？', '你是想确认我用的是 Claude 还是 GPT 吗？', false],
    ['Claude 和 GPT 的译文区别在哪？', '你想看 Claude 和 GPT 对同一句台词的翻译吗？', true],
  ] as const)('checks the model’s own feedback without inventing a follow-up for %s / %s', async (message, follow, visible) => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt(message.includes('模型') ? '我是小墨模型，是你在启创墨域的私人助理。' : '可以把两句话放在一起读。'))
    await f.say(message)
    const before = await f.view()
    const source = before.turns.at(-1)!
    const dislike = request(source.id, '👎')
    expect(await f.service.react('a', dislike)).toMatchObject({ review: true })
    f.post.mockResolvedValueOnce(receipt(follow))
    await f.service.reviewReaction('a', { ...dislike, revision: 1 })
    const after = await f.boot().view('a')
    expect(after.inbox.received).toBe(before.inbox.received + Number(visible))
    expect(after.turns.slice(before.turns.length).map(t => t.reply.text)).toEqual(visible ? [follow] : [])
    expect(after.turns.find(t => t.id === source.id)?.reactions?.ink?.question).toBe(visible ? follow : undefined)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().account.platform.budget.proactive).toHaveLength(1)
  })
  it.each(['before', 'during'])('does not interrupt a parallel chat started %s the review', async timing => {
    const f = fixture()
    await f.adopt()
    await f.say('门后为什么有脚印？')
    const before = await f.view()
    const target = request(before.turns.at(-1)!.id, '👎')
    expect(await f.service.react('a', target)).toMatchObject({ review: true })
    const start = () => f.store.control('a', async ({ account }) => {
      account.budget.parallel = [{ request: randomUUID(), epoch: account.epoch, version: account.version, started: f.state.now,
        plan: 'plus', pool: 'paid', ceiling: 100, cap: 5000, tariff, phase: 'dispatched' }]
    })
    if (timing === 'before') await start()
    else f.post.mockImplementationOnce(async () => { await start(); return receipt('你觉得是哪种脚印？') })
    await f.service.reviewReaction('a', { ...target, revision: 1 })
    expect(f.post).toHaveBeenCalledTimes(timing === 'before' ? 1 : 2)
    expect((await f.view()).inbox).toEqual(before.inbox)
  })
  it('keeps a late answer attached to its own question for feedback review and the next chat', async () => {
    const f = fixture()
    await f.adopt()
    const first = command({ kind: 'chat', text: '你是哪个模型？' })
    f.post.mockImplementationOnce(async () => {
      await f.say('我在渡口遇到了一只猫。')
      return receipt('我是小墨模型，你的启创墨域私人助理。')
    })
    await f.service.execute('a', first)
    const before = await f.view()
    const last = before.turns.at(-1)!
    expect(last.resultOf).toBe(first.id)
    const target = request(last.id, '👎')
    expect(await f.service.react('a', target)).toMatchObject({ review: true })
    f.post.mockResolvedValueOnce(receipt('你想确认我用的是星河还是天穹吗？'))
    await f.service.reviewReaction('a', { ...target, revision: 1 })
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).toContain('你是哪个模型')
    expect((await f.view()).turns).toHaveLength(before.turns.length)
    await f.say('刚才这句听起来有点怪。')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).toContain('👎')
  })
  it('discards a late clarification even if the next message received only a reaction', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('船上还有一个人。'))
    await f.say('船上都有谁？')
    const before = await f.view()
    const target = request(before.turns.at(-1)!.id, '👎')
    expect(await f.service.react('a', target)).toMatchObject({ review: true })
    f.post.mockImplementationOnce(async () => {
      f.post.mockResolvedValueOnce(receipt('👌'))
      await f.say('谢谢啦！')
      return receipt('你是指那个戴帽子的人吗？')
    })
    await f.service.reviewReaction('a', { ...target, revision: 1 })
    const after = await f.view()
    expect(after.turns.at(-1)?.message).toBe('谢谢啦！')
    expect(after.inbox).toEqual(before.inbox)
  })
  it('lets the model quietly receive a reaction without posting a placeholder or charging chat', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('门后为什么有脚印？')
    const original = (await f.view()).turns.at(-1)!
    const before = await f.service.inbox('a')
    const revision = request(original.id, '❤️', 1)
    expect(await f.service.react('a', request(original.id, '❤️'))).toMatchObject({ review: true })
    f.post.mockResolvedValueOnce(receipt('null'))
    await f.service.reviewReaction('b', revision)
    expect(f.post).toHaveBeenCalledOnce()
    await f.service.reviewReaction('a', revision)
    expect(f.post).toHaveBeenCalledTimes(2)
    const messages = JSON.stringify(f.model.prepare.mock.calls[1][0].messages)
    for (const fragment of ['❤️', original.message, original.reply.text]) expect(messages).toContain(fragment)
    expect(await f.service.inbox('a')).toEqual(before)
    expect((await f.view()).turns.at(-1)?.id).toBe(original.id)
  })
  it('saves a reaction during a one-time quiet period without starting a review', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('今晚别打扰我')
    directReview(f, { name: 'assistant_silence', args: { silence: null, once: { start: Date.parse('2026-12-18T14:00:00Z'), end: Date.parse('2026-12-19T00:00:00Z') } } })
    queueTools(f, [[discover('assistant_silence')], [nativeCall('assistant_silence', {
      silence: null, once: { start: Date.parse('2026-12-18T22:00:00+08:00'), end: Date.parse('2026-12-19T08:00:00+08:00') },
    })]])
    await f.say('晚上十点到明早八点')
    expect(f.store.read().account.silence).toBeNull()
    expect(f.store.read().account.quietOnce).toBeUndefined()
    const row = [...f.store.read().entries.values()].at(-1)!
    expect(row.actionOffer?.action.kind).toBe('quiet')
    await f.act({ kind: 'actionConfirm', offerId: row.turn.id })
    f.state.now = f.store.read().account.quietOnce!.start
    await f.say('今晚的船几点开？')
    const turn = (await f.view()).turns.at(-1)!
    expect(await f.service.react('a', request(turn.id, '👎'))).toEqual({ ok: true, tag: { revision: 1, emoji: '👎' } })
    await f.service.reviewReaction('a', request(turn.id, '👎', 1))
    expect(f.post).toHaveBeenCalledTimes(5)
  })
  it.each(['before', 'during', 'disabled', 'changed'] as const)('drops a stale reaction: %s', async stage => {
    const f = fixture()
    await f.adopt()
    await f.say('船上是不是还有别人？')
    const id = (await f.view()).turns.at(-1)!.id
    const check = request(id, '😕', 1)
    const remove = () => f.service.react('a', request(id, null, 1))
    await f.service.react('a', request(id, '😕'))
    if (stage === 'before') await remove()
    if (stage === 'disabled') f.policy.proactive = 0
    if (stage === 'changed') await f.say('还是先聊聊别的')
    const before = await f.service.inbox('a')
    const posts = f.post.mock.calls.length
    f.post.mockImplementationOnce(async () => {
      await remove()
      return receipt('你是指那个戴帽子的人吗？')
    })
    await f.service.reviewReaction('a', check)
    await f.service.reviewReaction('a', check)
    expect(f.post).toHaveBeenCalledTimes(posts + Number(stage === 'during'))
    expect(await f.service.inbox('a')).toEqual(before)
  })
  it('resolves quotes by owner and original side; does not repeat a quoted drawing or revive a reset message', async () => {
    const f = fixture()
    await f.adopt()
    await f.adopt('b')
    const msg = command({ kind: 'draw', prompt: '给我画一张水墨江景。', shape: 'wide' })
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
    const msg = command({ kind: 'delegate', text: '交给当前创作会话，核对邮戳，先不要改正文。', ...address })
    await f.service.execute('a', msg)
    if (mode === 'revoked') f.studio.readable.mockResolvedValue(noSession)
    const question = command({ kind: 'chat', novelId: 'book', text: mode === 'unrelated' ? '给我打打气吧。' : '刚刚我把什么交给了哪个会话？',
      ...(mode === 'quoted' && { replyTo: { turnId: msg.id, side: 'user' as const } }) })
    if (mode !== 'unrelated') queueTools(f, [[discover('assistant_tasks')], [nativeCall('assistant_tasks')]])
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
  ])('does not buy an image for %s, including after a question', async value => {
    await noImagePurchase(value, clarify)
  })
  it.each([
    ['给《雾港来信》画张扉页插图。水墨江面，远处有一叶红帆。', 'square'],
    ['帮我画一张横版水墨江景。', 'wide'], ['画一幅竖版灯塔插图，别画人物。', 'tall'],
    ['给《雾港来信》做个封面。雨后的海雾，雾蓝里带一点淡紫，不要人物。', 'jacket'],
  ])('honors a direct request %s', async (text, shape) => {
    await imageApproval(text, shape)
  })
  it('asks once in chat and accepts a scoped, fresh visual brief', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('想画什么？'))
    expect(await f.say('帮我画一张横版插画。', 'book')).toEqual({ text: '想画什么？' })
    expect((await f.view()).turns.at(-1)?.activity).toBeUndefined()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    queueTools(f, [[discover('image_prepare')], [nativeCall('image_prepare', { source: 'new', shape: 'wide' })]])
    const brief = command({ kind: 'chat', text: '水墨江景，远处有条船。', novelId: 'book' })
    await f.service.execute('a', brief)
    expect(f.pictures.draw).not.toHaveBeenCalled()
    await f.act({ kind: 'actionConfirm', offerId: brief.id })
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.pictures.draw.mock.calls[0][1].shape).toBe('wide')
    expect(f.post).toHaveBeenCalledTimes(4)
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
    expect(started.activity?.steps.map(s => s.side)).toEqual(['user', 'ink'])
    f.state.status = 'done'
    await f.boot().status('a', first.id)
    await f.boot().execute('a', first)
    const second = command(delegate)
    f.state.status = 'attention'
    await f.service.execute('a', second)
    const activities = (await f.boot().view('a')).turns.filter(t => t.activity)
    expect(activities.map(t => [t.id, t.activity!.state])).toEqual([[first.id, 'done'], [second.id, 'attention']])
    expect(activities[0].activity?.title).toEqual(activities[1].activity?.title)
    expect(activities[0].activity?.steps.map(s => s.side)).toEqual(['user', 'ink'])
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
    const msg = command({ kind: 'draw', prompt: '画一张横版水墨江景。', shape: 'wide' })
    const draw = f.pictures.draw.getMockImplementation()!
    f.pictures.draw.mockResolvedValueOnce({ state: 'pending' })
    await f.service.execute('a', msg)
    expect((await f.view()).turns.at(-1)?.acknowledgement).toBeUndefined()
    expect((await f.view()).turns.at(-1)).toMatchObject({ activity: { state: 'running', kind: 'drawing' } })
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
