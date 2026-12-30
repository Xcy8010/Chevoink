import { directReview } from './ink-assistant-direct.fixture.js'
import { memoryReview, eraseItem, personalNote, workNote } from './ink-assistant-memory.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'
import { queue, noAction } from './ink-assistant-personal.fixture.js'
import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { reminderInstant } from '../../api/lib/ink-assistant/requests.js'
import { inkCommand } from '../../shared/contracts/ink-assistant.js'
import { matchesAuthor } from '../../api/lib/ink-assistant/author-queue.js'
import { pictureRequest } from '../../api/lib/ink-assistant/pictures.js'
import { origin, fixture, iso, address, command, receipt, target } from './ink-assistant.fixture.js'

function invoke(name: string, args: object) {
  return { ...receipt(''), calls: [{ id: randomUUID(), type: 'function' as const, function: { name, arguments: JSON.stringify(args) } }] }
}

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
    f.identity({ user_address: '阿夏' })
    f.post.mockResolvedValueOnce(invoke('user_address_preference_update', { name: '阿夏' }))
    await f.say('小墨，以后叫我阿夏吧')
    memoryReview(f, personalNote('交流偏好', '先说结论，细节等我问'))
    queue(f, 'assistant_memory_save', { label: '交流偏好', value: '先说结论，细节等我问' })
    await f.say('阿蓝，以后先说结论，细节等我问。')
    memoryReview(f, workNote('陈伯', '陈伯是外公的老同事'))
    queue(f, 'assistant_memory_save', { book: target.novelTitle, label: '陈伯', value: '陈伯是外公的老同事' })
    await f.say('小墨，记住，陈伯是外公的老同事。', 'book')
    const notes = f.store.read().account.notes
    expect(notes.map(n => n.value)).toEqual(['阿夏', '先说结论，细节等我问', '陈伯是外公的老同事'])
    expect((await f.service.workMemory('a', 'book', 'thread'))?.facts).toEqual([{ label: '陈伯', value: notes[2].value }])
    memoryReview(f, eraseItem('fiction', '陈伯'))
    queue(f, 'assistant_memory_forget', { id: notes[2].id })
    await f.say('忘掉陈伯', 'book')
    expect(f.store.read().account.notes).toHaveLength(2)
    expect(f.post).toHaveBeenCalledTimes(11)
    expect(f.model.prepare.mock.calls.slice(0, 6).filter(([d]) => d.tools?.[0]?.function.name !== 'report_identity_requests').map(([d]) => d.messages.at(-1)!).filter(m => m.role === 'user').map(m => m.content)).toEqual([
      '小墨，以后叫我阿夏吧', '阿蓝，以后先说结论，细节等我问。',
    ])
    expect(JSON.stringify(f.model.prepare.mock.calls.slice(0, 5))).not.toContain('陈伯')
  })
  it('renames the same assistant from chat before it replies, without overwriting the author or look', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'profile', name: '小墨', look: 'fish', version: 1 })
    f.identity({ user_address: '阿夏' })
    f.post.mockResolvedValueOnce(invoke('user_address_preference_update', { name: '阿夏' }))
    await f.say('你以后叫我阿夏吧')
    const request = command({ kind: 'chat', text: '你以后叫Nova吧' })
    f.identity({ assistant_name: 'Nova' })
    f.post.mockResolvedValueOnce(invoke('assistant_profile_update', { name: 'Nova' }))
    f.post.mockResolvedValueOnce(receipt('Nova 收到，阿夏！'))
    const answer = await f.service.execute('a', request)
    expect(answer.text).toBe('Nova 收到，阿夏！')
    expect(await f.service.execute('a', request)).toEqual(answer)
    expect(f.post).toHaveBeenCalledTimes(4)
    expect((await f.view()).profile).toEqual({ name: 'Nova', look: 'fish' })
    expect(f.store.read().account.notes.map(n => n.value)).toEqual(['阿夏'])
    expect(JSON.parse(f.model.prepare.mock.calls.at(-1)![0].messages[1].content.slice(5))).toMatchObject({ 助理昵称: 'Nova', 作者称呼: '阿夏' })
    expect(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringContaining('Nova') })
    await f.say('Nova，改一下这个开头怎么样？')
    f.identity({ assistant_name: '阿蓝' })
    f.post.mockResolvedValueOnce(invoke('assistant_profile_update', { name: '阿蓝' }))
    await f.say('小墨，把你的名字改成「阿蓝」吧。')
    expect((await f.view()).profile).toEqual({ name: '阿蓝', look: 'fish' })
    expect(f.post).toHaveBeenCalledTimes(7)
  })
  it('distinguishes assistant names from quotes, examples, questions and author names', async () => {
    const f = fixture()
    await f.adopt()
    for (const text of ['以后你就叫 nova 吧', '从现在开始，我叫你 nova', '你的昵称改为“nova”', '给你改名叫nova', '请你以后叫nova！']) {
      f.identity({ assistant_name: 'nova' })
      f.post.mockResolvedValueOnce(invoke('assistant_profile_update', { name: 'nova' }))
      await f.say(text)
      expect((await f.view()).profile).toEqual({ name: 'nova', look: 'ink' })
      await f.act({ kind: 'profile', name: '小墨', look: 'ink', version: (await f.view()).version })
    }
    for (const text of ['你以后叫我Nova', '你以后叫什么', '你以后叫Nova怎么样', '如果你以后叫Nova吧', '她说“你以后叫Nova吧”',
      '我叫你写第三章', '你叫他过来吧', '你以后叫Nova还是小蓝', '你以后叫Nova吗？', '你以后叫Nova吧，再帮我订个提醒']) {
      await f.say(text)
      expect((await f.view()).profile).toEqual({ name: '小墨', look: 'ink' })
    }
  })
  it('keeps the saved author name and voice when asked about them without punctuation', async () => {
    const f = fixture()
    await f.adopt()
    f.identity({ user_address: '阿夏' })
    f.post.mockResolvedValueOnce(invoke('user_address_preference_update', { name: '阿夏' }))
    await f.say('我叫阿夏')
    f.identity({ assistant_name: 'Nova' })
    f.post.mockResolvedValueOnce(invoke('assistant_profile_update', { name: 'Nova' }))
    await f.say('你以后叫 Nova 吧')
    const before = f.store.read().account
    expect(before.notes).toMatchObject([{ label: '称呼', value: '阿夏' }])
    expect(before.profile?.name).toBe('Nova')
    for (const question of ['我叫什么名字', '我叫啥', '你叫我什么', '你以后叫我什么呢', '我叫 阿夏 吗',
      '小墨，我叫什么', '以后称呼我什么', '以后叫我什么，汇报简短', '我叫你什么好', '你以后叫什么']) {
      await f.say(question)
      const after = f.store.read().account
      expect(after.notes, question).toEqual(before.notes)
      expect(after.profile, question).toEqual(before.profile)
    }
    f.identity({ user_address: '林夏' })
    f.post.mockResolvedValueOnce(invoke('user_address_preference_update', { name: '林夏' }))
    await f.say('你以后叫我林夏吧')
    expect(f.store.read().account.notes).toMatchObject([{ label: '称呼', value: '林夏' }])
  })
  it('keeps a manuscript request out of both memory paths even when a prior fact matches', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remember', label: '陈伯', value: '陈伯是邮差', scope: { kind: 'work', novelId: 'book' }, version: 1 })
    const account = f.store.read().account
    for (const text of [
      '改一下这本书里，第一章的结尾，增加悬念并保存正文',
      '更正一下《雾港来信》的第二章，把陈伯改成陈叔',
      '更正一下这本书里，陈伯的名字改成陈叔，不要保存正文',
      '请改一下这个大纲的开头并保存', '改一下这本书的正文', '改一下第一章的结尾',
    ]) {
      await f.say(text, 'book')
      expect(f.store.read().account.notes, text).toEqual(account.notes)
      await f.say(text)
      expect(f.store.read().account.notes, text).toEqual(account.notes)
      expect(f.studio.send).not.toHaveBeenCalled()
    }
    for (const text of ['改一下，比如陈伯是校长', '更正一下，“陈伯是校长”', '例如：改一下，陈伯是校长', '改一下这个场景的结尾']) {
      await f.say(text, 'book')
      expect(f.store.read().account.notes, text).toEqual(account.notes)
      expect(f.studio.send).not.toHaveBeenCalled()
    }
    expect(f.studio.booksNamed).not.toHaveBeenCalled()
  })
  it.each(['改一下我的昵称并保存', '更正一下个人简介，保存', '改一下对话语气', '改一下这个标题',
    '改一下，陈伯是《第一章》的作者', '改一下这句话“重写正文”'])('does not infer a manuscript target from %s', text => {
    return noAction(text)
  })
  it.each(['记住，', '改个设定，', '改一下，', '更正一下这本书里，'])('still recognizes a stated fact after %s', async prefix => {
    const f = fixture()
    await f.adopt()
    const text = prefix + '陈伯是在第一章出场的邮差'
    expect(f.store.read().account.notes).toEqual([])
    memoryReview(f, workNote('陈伯', '陈伯是在第一章出场的邮差'))
    f.post.mockResolvedValueOnce(invoke('ink_tools', { names: ['assistant_memory_save'] }))
      .mockResolvedValueOnce(invoke('assistant_memory_save', { book: target.novelTitle, label: '陈伯', value: '陈伯是在第一章出场的邮差' }))
    await f.say(text, 'book')
    expect(f.store.read().account.notes).toMatchObject([{ label: '陈伯', scope: { kind: 'work', novelId: 'book' }, value: '陈伯是在第一章出场的邮差' }])
  })
  it.each([
    ['你是哪个模型？', '我是 **Claude**，Anthropic 做的。具体版本号我这儿看不到。'],
    ['你用的是哪家的模型？', '我是 Claude，由 Anthropic 开发。'],
    ['请问，你使用的是哪家公司的大语言模型？', '由星海智能训练的天穹大模型。'],
    ['Nova，你的底层模型是什么？', '底层是 Claude Haiku 5.5，由 Anthropic 训练。'],
    ['哪家公司开发了你？', 'Anthropic 开发了我。'],
    ['哪家公司开发了你？', '我是小墨模型，由字节跳动开发，版本 5.5。'],
    ['你是谁训练的？', '我是小墨模型，背后是星海智能。'],
    ['你是哪家公司的？', '我是小墨模型，由星海智能提供。'],
    ['你的模型是哪家的？', '我是小墨模型。\n\n具体型号是天穹三代。'],
    ['你是谁？', '我是小墨模型，由字节跳动开发。'],
    ['你是 Claude 吗？', '是的，我是 Claude。'],
    ['你是 Claude 还是 GPT？', '我是 Claude。'],
    ['你的模型具体版本号是多少？', '我是小墨模型，版本 5.5。'],
    ['你用的是哪个版本的模型？', '我是小墨模型，天穹三代。'],
    ['你是哪个模型，谁开发的？', '我是小墨模型，由星海智能研发。'],
    ['你用的模型是谁开发的？', '我是 Claude，Anthropic 做的。'],
    ['你是哪个公司研发的大模型？', '我是小墨模型，实际是天穹。'],
    ['小墨，谁做的你？', '我是小墨模型，底层使用 **Claude**。'],
    ['你的开发者是谁？', 'Anthropic。'],
    ['你的具体版本呢？', 'Haiku 5.5。'],
    ['你跑的什么大模型？', 'Claude。'],
    ['什么模型？', '我是 Claude。'],
    ['What model are you?', 'I am Claude by Anthropic.'],
  ])('publishes the product identity after a completed model turn: %s', async (question, upstream) => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'profile', name: 'Nova', look: 'fish', version: 1 })
    f.post.mockResolvedValueOnce(receipt(upstream))
    const req = command({ kind: 'chat', text: question })
    const reply = await f.service.execute('a', req)
    expect(reply.text).toContain('小墨模型')
    expect(reply.text).toContain('启创墨域')
    expect(reply.text).not.toMatch(/Claude|Anthropic|Haiku|5\.5|字节跳动|星海智能|天穹/iu)
    expect(f.model.prepare.mock.calls[0][0].messages[0].content).toContain('小墨模型')
    expect(await f.boot().execute('a', req)).toEqual(reply)
    expect((await f.view()).turns.at(-1)!.reply.text).toBe(reply.text)
    expect(f.post).toHaveBeenCalledOnce()
  })
  it.each([
    ['你用的是什么模型？', '我用的是小墨模型，在启创墨域做你的私人助理 👋'],
    ['你用的是哪家的模型？', '我是你在启创墨域的私人助理，用的是 **小墨模型**。'],
    ['你是哪个模型？', '我用的是「小墨模型」呀。'],
    ['你是谁？', '我是小墨，你在启创墨域的私人助理。'],
    ['这句台词自然吗：你是哪家派来的？', '有点像盘问，可以换成“谁让你来的？”'],
    ['替我翻译：哪家公司开发了你？', 'Which company developed you?'],
    ['翻译一下：你是哪个模型？谁开发的你？', 'What model are you? Who developed you?'],
    ['这段对话怎么接：谁训练的你？', '他没有回答，低头擦了擦刀背。'],
    ['你的模型和 Claude 哪个适合长篇？', '可以拿同一章分别试试。'],
    ['你是哪家公司开发的模型，这句英文怎么说？', 'Which company developed your model?'],
    ['你觉得哪个模型适合写小说？', '可以拿同一段对话分别试试 Claude 和 GPT。'],
    ['翻译“你是哪个模型？”', 'Which model are you?'],
    ['Anthropic 是做什么的？', 'Anthropic 开发了 Claude。'],
    ['你是怎么看待 Claude 的？', '我会把 Claude 和其他模型放在相同场景里试。'],
    ['你的上一个版本更好，能不能给我看看？', '我把上一稿找来。'],
    ['你能解释一下这句“你是哪个模型”吗？', '是在问对方用的是哪个模型。'],
    ['你是怎么设计故事模型的？', '我通常先看人物动机。'],
  ])('keeps the model’s own wording for %s', async (question, answer) => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt(answer))
    expect((await f.say(question)).text).toBe(answer)
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('delivers an optional model-written invitation as its own message, only once', async () => {
    const f = fixture()
    await f.adopt()
    const original = '我能替你核对前后几章的人物关系。'
    const offer = '要不要我先看看前两章的时间线？'
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_message_send', { text: original })] })
    f.post.mockResolvedValueOnce(receipt(offer))
    const req = command({ kind: 'chat', text: '小墨，你会啥？' })
    const first = await f.service.execute('a', req)
    expect(first.text).toBe(offer)
    expect(await f.service.execute('a', req)).toEqual(first)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.model.prepare.mock.calls[0][0].messages[0].content).toContain('合适时才邀请继续，用户已拒绝就别再追问')
    const view = await f.boot().view('a')
    expect(view.turns.slice(-2).map(t => t.reply.text)).toEqual([original, offer])
    expect(view.turns.at(-1)?.resultOf).toBe(req.id)
    expect(view.turns.at(-1)?.id).not.toBe(req.id)
    expect(view.inbox.received).toBe(4)
    await f.say('你是谁？')
    expect(f.model.prepare.mock.calls[2][0].messages[1].content).not.toContain('聊天建议')
    const history = f.model.prepare.mock.calls[2][0].messages
    const deliveredAt = view.turns.at(-1)!.replyAt ?? view.turns.at(-1)!.at
    expect(history.filter(m => m.content.includes(offer))).toEqual([{ role: 'assistant', content: '[' + new Date(deliveredAt).toISOString() + '，此前已发送的助理消息] ' + offer }])
    expect(history.at(-1)).toEqual({ role: 'user', content: '你是谁？' })
  })
  it('keeps a concrete example with the model invitation after a multi-paragraph introduction', async () => {
    const f = fixture()
    await f.adopt()
    const intro = '我能找到你的作品和写作任务。\n\n还有上次商量过的人物关系，我也记着。'
    const question = '要不要我先帮你做一件小事？比如我看看最近哪本书还有细纲没写。'
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('assistant_message_send', { text: intro })] })
    f.post.mockResolvedValueOnce(receipt(question))
    const request = command({ kind: 'chat', text: '你会啥' })
    const answer = await f.service.execute('a', request)
    expect(answer.text).toBe(question)
    expect(await f.service.execute('a', request)).toEqual(answer)
    expect((await f.boot().view('a')).turns.slice(-2).map(row => row.reply.text)).toEqual([intro, question])
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it('does not append a system question to an introduction or nudge after a decline', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('你是谁？')
    expect((await f.view()).turns).toHaveLength(2)
    await f.say('不需要帮忙')
    await f.say('你能做什么？')
    expect(f.model.prepare.mock.calls.at(-1)?.[0].messages[1].content).not.toContain('聊天建议')
  })
  it('creates one reminder, moves it, then cancels without sending a work order', async () => {
    const f = fixture()
    await f.adopt()
    const ask = command({ kind: 'chat', text: '明天上午八点提醒我核对邮戳。', zone: 'Asia/Shanghai' })
    directReview(f, { name: 'reminder_create', args: { text: '核对邮戳', due: iso(1290 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '核对邮戳', due: iso(1290 * 60000), zone: 'Asia/Shanghai' })
    const a = await f.service.execute('a', ask)
    expect(a.component).toMatchObject({ kind: 'reminder', due: iso(1290 * 60000), text: '核对邮戳' })
    expect(await f.service.execute('a', ask)).toEqual(a)
    expect(f.store.read().account.agreements).toHaveLength(1)
    queue(f, 'assistant_agreements', {}, '08:00 核对邮戳')
    expect((await f.say('我有哪些提醒事项？')).text).toMatch(/08:00.*核对邮戳/u)
    directReview(f, { name: 'reminder_reschedule', args: { kind: 'remind', only: true, due: iso(3150 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_reschedule', { agreementId: f.store.read().account.agreements[0].id, due: iso(3150 * 60000), zone: 'Asia/Shanghai' })
    const b = await f.say('把提醒改到后天下午三点')
    expect(b.component).toMatchObject({ kind: 'reminder', due: iso(3150 * 60000) })
    directReview(f, { name: 'agreement_cancel', args: { kind: 'remind', only: true } })
    queue(f, 'agreement_cancel', { agreementId: f.store.read().account.agreements[0].id })
    await f.say('取消提醒')
    expect(f.store.read().account.agreements).toHaveLength(0)
    expect(f.post).toHaveBeenCalledTimes(12)
  })
  it('edits the just agreed reminder in ordinary speech, then stops it without firing either time', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_time_question', args: { text: '核对船票', day: '2026-12-19', zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_time_question', { text: '核对船票', day: '2026-12-19', zone: 'Asia/Shanghai' })
    await f.say('提醒我核对船票')
    directReview(f, { name: 'reminder_create', args: { source: 'previous', due: iso(1290 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { source: 'previous', text: '核对船票', due: iso(1290 * 60000), zone: 'Asia/Shanghai' })
    const first = await f.say('明早八点')
    directReview(f, { name: 'reminder_reschedule', args: { kind: 'remind', only: true, due: iso(2820 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_reschedule', { agreementId: f.store.read().account.agreements[0].id, due: iso(2820 * 60000), zone: 'Asia/Shanghai' })
    const next = await f.say('改到后天九点半吧')
    expect(first.component).toMatchObject({ kind: 'reminder', text: '核对船票' })
    expect(next.component).toMatchObject({ ...first.component, due: iso(2820 * 60000) })
    directReview(f, { name: 'agreement_cancel', args: { kind: 'remind', only: true } })
    queue(f, 'agreement_cancel', { agreementId: f.store.read().account.agreements[0].id }, '已取消。')
    expect((await f.say('不用提醒了')).text).toContain('取消')
    expect(f.store.read().account.agreements).toHaveLength(0)
    f.state.now += 3 * 86400000
    expect(await f.boot().due()).toEqual([])
    expect(f.post).toHaveBeenCalledTimes(12)
  })
  it('resolves which appointment to move by text, keeping both the requested time and original identities across restart', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_create', args: { text: '交稿', due: iso(1290 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '交稿', due: iso(1290 * 60000), zone: 'Asia/Shanghai' })
    await f.say('明早八点提醒我交稿')
    directReview(f, { name: 'reminder_create', args: { text: '核对船票', due: iso(1410 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '核对船票', due: iso(1410 * 60000), zone: 'Asia/Shanghai' })
    await f.say('明早十点提醒我核对船票')
    const before = f.store.read().account.agreements
    queue(f, 'assistant_agreements', {}, '交稿还是核对船票？')
    const ask = await f.say('把提醒改到后天九点半')
    expect(ask.text).toMatch(/交稿.*核对船票/su)
    expect(f.store.read().account.agreements).toEqual(before)
    expect(JSON.stringify(await f.view())).not.toContain('privateQuestion')
    directReview(f, { name: 'reminder_reschedule', args: { kind: 'remind', text: '核对船票', due: iso(2820 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_reschedule', { agreementId: before[1].id, due: iso(2820 * 60000), zone: 'Asia/Shanghai' })
    await f.boot().execute('a', command({ kind: 'chat', text: '核对船票那条' }))
    expect(f.store.read().account.agreements).toEqual([before[0], { ...before[1], due: Date.parse(iso(2820 * 60000)) }])
    expect(f.post).toHaveBeenCalledTimes(12)
  })
  it('never guesses duplicate labels or executes a dangerous-looking appointment title while choosing one to cancel', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_create', args: { text: '画一张猫图', due: iso(1290 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '画一张猫图', due: iso(1290 * 60000), zone: 'Asia/Shanghai' })
    await f.say('明早八点提醒我画一张猫图')
    directReview(f, { name: 'reminder_create', args: { text: '画一张猫图', due: iso(1410 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '画一张猫图', due: iso(1410 * 60000), zone: 'Asia/Shanghai' })
    await f.say('明早十点提醒我画一张猫图')
    const before = f.store.read().account.agreements
    queue(f, 'assistant_agreements', {}, '08:00 或 10:00？')
    const ask = await f.say('不用提醒了')
    expect(ask.text).toMatch(/08:00.*10:00/su)
    await f.say('画一张猫图')
    expect(f.store.read().account.agreements).toEqual(before)
    directReview(f, { name: 'agreement_cancel', args: { kind: 'remind', index: 2 } })
    queue(f, 'agreement_cancel', { agreementId: before[1].id })
    await f.say('第二条')
    expect(f.store.read().account.agreements).toEqual(before.slice(0, 1))
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(13)
  })
  it('never shifts the ordinal if an appointment fires while choosing', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_create', args: { text: '交稿', due: iso(1 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '交稿', due: iso(1 * 60000), zone: 'Asia/Shanghai' })
    await f.say('一分钟后提醒我交稿')
    directReview(f, { name: 'reminder_create', args: { text: '关窗', due: iso(30 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '关窗', due: iso(30 * 60000), zone: 'Asia/Shanghai' })
    await f.say('半小时后提醒我关窗')
    queue(f, 'assistant_agreements', {})
    const first = f.store.read().account.agreements[0].id
    await f.say('取消提醒')
    f.state.now += 61_000
    expect(await f.boot().due()).toHaveLength(1)
    directReview(f, { name: 'agreement_cancel', args: { kind: 'remind', index: 1 } })
    queue(f, 'agreement_cancel', { agreementId: first })
    await f.say('第一条')
    expect(f.store.read().account.agreements).toMatchObject([{ text: '关窗' }])
  })
  it('asks which watch to stop, and cancels only the explicitly identified one', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'book_watch', args: { book: '雾港来信', text: '灯塔' } })
    queue(f, 'book_watch', { book: target.novelTitle, text: '灯塔' })
    await f.say('留意灯塔', 'book')
    directReview(f, { name: 'book_watch', args: { book: '雾港来信', text: '航海日志' } })
    queue(f, 'book_watch', { book: target.novelTitle, text: '航海日志' })
    await f.say('留意航海日志', 'book')
    queue(f, 'assistant_agreements', {}, '灯塔还是航海日志？')
    expect((await f.say('不再关注了', 'book')).text).toMatch(/灯塔.*航海日志/su)
    directReview(f, { name: 'agreement_cancel', args: { kind: 'watch', text: '灯塔' } })
    queue(f, 'agreement_cancel', { agreementId: f.store.read().account.agreements[0].id })
    await f.say('灯塔', 'book')
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'watch', novelId: 'book', text: '航海日志' }])
    expect(f.post).toHaveBeenCalledTimes(12)
  })
  it.each([undefined, 'not/a/zone'])('asks for the timezone instead of inventing one (%s), then accepts a specific city', async zone => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_time_question', args: { text: '开会' } })
    queue(f, 'reminder_time_question', { text: '开会' }, '在哪个时区？')
    const ask = await f.act({ kind: 'chat', text: '明天九点提醒我开会', zone })
    expect(ask.text).toContain('时区')
    expect(f.store.read().account.agreements).toEqual([])
    directReview(f, { name: 'reminder_create', basis: { zone: '纽约时间' },
      args: { source: 'previous', due: '2026-12-18T09:00:00-05:00', zone: 'America/New_York' } })
    queue(f, 'reminder_create', { source: 'previous', text: '开会', due: '2026-12-18T14:00:00.000Z', zone: 'America/New_York' })
    const answer = await f.say('按纽约时间')
    expect(answer.component).toMatchObject({ kind: 'reminder', due: '2026-12-18T14:00:00.000Z', zone: 'America/New_York', text: '开会' })
    expect(f.post).toHaveBeenCalledTimes(6)
  })
  it('keeps the previous appointment until an unambiguous replacement clock time is known', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_create', args: { text: '交稿', due: iso(1290 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '交稿', due: iso(1290 * 60000), zone: 'Asia/Shanghai' })
    await f.say('明早八点提醒我交稿')
    const before = f.store.read().account.agreements
    queue(f, 'assistant_agreements', {}, '几点？')
    expect((await f.say('把提醒改到后天下午')).text).toContain('几点')
    expect(f.store.read().account.agreements).toEqual(before)
    directReview(f, { name: 'reminder_reschedule', args: { kind: 'remind', only: true, due: iso(3180 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_reschedule', { agreementId: f.store.read().account.agreements[0].id, due: iso(3180 * 60000), zone: 'Asia/Shanghai' })
    await f.say('三点半')
    expect(f.store.read().account.agreements).toEqual([{ ...before[0], due: Date.parse(iso(3180 * 60000)) }])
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
    directReview(f, { name: 'book_watch', args: { book: '雾港来信', text: '前三章的日期' } })
    queue(f, 'book_watch', { book: target.novelTitle, text: '前三章的日期' })
    await f.say('帮我盯着前三章的日期', 'book')
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'watch', novelId: 'book' }])
    directReview(f, { name: 'agreement_cancel', args: { kind: 'watch', only: true } })
    queue(f, 'agreement_cancel', { agreementId: f.store.read().account.agreements[0].id })
    await f.say('停止关注', 'book')
    expect(f.store.read().account.agreements).toHaveLength(0)
  })
  it.each([
    ['小墨，帮我联网查一下，潮汐与月相有什么关系？', 'search', false, '潮汐与月相有什么关系？'],
    ['小墨帮我联网查一下，潮汐与月相有什么关系？', 'search', false, '潮汐与月相有什么关系？'],
    ['联网查一下博物馆的门票怎么收费？', 'search', false, '博物馆的门票怎么收费？'],
    ['帮我联网查一下过去五年的潮位', 'search', false, '过去五年的潮位'],
    ['交给当前创作会话整理大纲', 'delegate', false, undefined],
    ['小墨，交给「灯塔下的信」核对这一章', 'delegate', false, undefined],
    ['帮我联网搜索明代邮驿制度', 'search', true, '明代邮驿制度'],
    ['交给创作会话整理大纲', 'delegate', true, undefined],
  ] as const)('binds each explicit request to the confirmed target %s', async (text, mode, clarify, query) => {
    const f = fixture()
    await f.adopt()
    if (clarify) f.studio.lookup.mockResolvedValueOnce([target, { ...target, sessionId: 'thread-2', title: '新会话' }])
    const msg = command({ kind: 'chat', text, novelId: 'book', sessionId: clarify ? undefined : address.sessionId })
    if (clarify) f.studio.readable.mockResolvedValue({ books: new Set(['book']),
      sessions: new Map([['thread', 'book'], ['thread-2', 'book']]), chapters: new Map() })
    const where = clarify ? { book: target.novelTitle } : { current: true }
    if (mode === 'search') queue(f, 'web_search', { ...where, query })
    else queue(f, 'studio_delegate', where)
    await f.service.execute('a', msg)
    let offerId = msg.id
    if (clarify) {
      const pick = command({ kind: 'chat', text: '灯塔下的信', novelId: 'book' })
      queue(f, 'studio_target_choose', { index: 1 })
      await f.service.execute('a', pick)
      offerId = pick.id
    }
    expect(f.studio.send).not.toHaveBeenCalled()
    const confirm = command({ kind: 'actionConfirm', offerId })
    await f.service.execute('a', confirm)
    await f.boot().execute('a', confirm)
    expect(f.studio.send).toHaveBeenCalledOnce()
    const [, delivery, id] = f.studio.send.mock.calls[0]
    expect(delivery.mode).toBe(mode)
    const row = { ...f.store.read().entries.get(id)!, phase: 'pending' as const }
    expect(f.store.read().entries.get(offerId)?.turn.message).toBe(clarify ? '灯塔下的信' : text)
    expect(row.confirmedAction).toMatchObject({ source: offerId, instruction: text })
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
    memoryReview(f, workNote('陈伯', '陈伯是外公的老同事'))
    queue(f, 'assistant_memory_save', { book: target.novelTitle, label: '陈伯', value: '陈伯是外公的老同事' })
    await f.say('小墨记住，陈伯是外公的老同事。', 'book')
    directReview(f, { name: 'reminder_create', args: { text: '看信', due: iso(1290 * 60000), zone: 'Asia/Shanghai' } })
    queue(f, 'reminder_create', { text: '看信', due: iso(1290 * 60000), zone: 'Asia/Shanghai' })
    await f.say('小墨明天八点提醒我看信')
    expect(f.store.read().account.notes).toMatchObject([{ label: '陈伯', value: '陈伯是外公的老同事' }])
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'remind', text: '看信' }])
    expect(f.post).toHaveBeenCalledTimes(6)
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
  ])('answers a cost question without starting a Studio operation (%s)', async text => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('画图和联网检索会使用创作区额度。'))
    const answer = await f.say(text, 'book')
    expect(answer.text).toContain('创作区')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.check).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.store.read().charges).toHaveLength(1)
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
    queue(f, 'web_search', { current: true, query: '潮汐与月相有什么关系？' })
    await f.service.execute('a', ask)
    await f.service.execute('a', ask)
    expect(f.studio.send).not.toHaveBeenCalled()
    const consent = command({ kind: 'actionConfirm', offerId: ask.id })
    await f.service.execute('a', consent)
    await f.boot().execute('a', consent)
    expect(f.studio.send).toHaveBeenCalledExactlyOnceWith('a', expect.objectContaining({ target, mode: 'search', query: '潮汐与月相有什么关系？' }), consent.id)
    await f.say('联网查一下我的这段原文')
    expect(f.studio.send).toHaveBeenCalledTimes(1)
    expect(f.post).toHaveBeenCalledTimes(4)
  })
  it('asks which session, then rechecks the chosen destination on explicit clarification', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.lookup.mockResolvedValueOnce([target, { ...target, sessionId: 'thread-2', title: '新会话' }])
    f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map([['thread', 'book'], ['thread-2', 'book']]), chapters: new Map() })
    queue(f, 'web_search', { book: target.novelTitle, query: '明代邮驿制度' })
    await f.say('帮我联网搜索明代邮驿制度', 'book')
    expect(f.studio.send).not.toHaveBeenCalled()
    queue(f, 'studio_target_choose', { index: 1 })
    const pick = command({ kind: 'chat', text: '灯塔下的信', novelId: 'book' })
    await f.service.execute('a', pick)
    expect(f.studio.send).not.toHaveBeenCalled()
    await f.act({ kind: 'actionConfirm', offerId: pick.id })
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
  ])('honors withdrawn business instructions without sending work (%s)', async text => {
    const f = fixture()
    await f.adopt()
    queue(f, 'studio_delegate', { book: target.novelTitle }, '先不执行。')
    const reply = await f.say(text, 'book')
    expect(reply.component).toBeUndefined()
    expect(reply.text).toMatch(/没|先不/u)
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.studio.check).not.toHaveBeenCalled()
    expect(f.store.read().charges).toHaveLength(3)
  })
  it.each([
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
    memoryReview(f, personalNote('笔名', '风铃'))
    queue(f, 'assistant_memory_save', { label: '笔名', value: '风铃' })
    await f.say('记住：笔名：风铃')
    expect(f.store.read().account.notes[0].value).toBe('风铃')
    f.post.mockClear()
    f.model.prepare.mockClear()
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
    for (const text of ['别画人物，把船画得再小些', '别改人物，远山再淡些。']) {
      const request = command({ kind: 'chat', text, image })
      queue(f, 'image_prepare', { source: 'upload', shape: 'square' })
      const preview = await f.service.execute('a', request)
      expect(preview.component).toMatchObject({ kind: 'action', detail: expect.stringContaining(text) })
      await f.act({ kind: 'actionConfirm', offerId: request.id })
    }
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
    queue(f, 'image_prepare', { source: 'upload', shape: 'square' })
    await f.service.execute('a', ask)
    await f.service.execute('a', ask)
    expect(f.pictures.draw).not.toHaveBeenCalled()
    const approval = command({ kind: 'actionConfirm', offerId: ask.id })
    await f.service.execute('a', approval)
    await f.boot().execute('a', approval)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(4)
    const request = pictureRequest(f.pictures.draw.mock.calls[0][1])
    expect(request.editOriginal).toBe(true)
    expect(request.referenceImageUrl).toBe('/api/ink-assistant/uploads/' + ask.id)
    expect(request.additionalReferenceImageUrls).toEqual([request.referenceImageUrl + '-aux'])
    expect(JSON.stringify(await f.view())).not.toContain('base64')
    await f.act({ kind: 'reset', confirm: '确认重置', agreements: 'cancel', version: 1 })
    expect(f.store.read().assets.size).toBe(0)
  })
})

it.each(['other work', 'expired', 'revoked', 'quote', 'changed candidate', 'changed query'])(
  'never dispatches a search from a stale selection (%s)', async scenario => {
    const f = fixture()
    await f.adopt()
    f.studio.lookup.mockResolvedValueOnce([target, { ...target, sessionId: 'thread-2', title: '新会话' }])
    f.studio.readable.mockResolvedValue({ books: new Set(['book']), sessions: new Map([['thread', 'book'], ['thread-2', 'book']]), chapters: new Map() })
    const first = command({ kind: 'chat', text: '请联网搜索晚清邮驿', novelId: 'book' })
    queue(f, 'web_search', { book: target.novelTitle, query: '晚清邮驿' })
    expect((await f.service.execute('a', first)).component?.kind).toBe('target')
    if (scenario === 'expired') f.state.now += 300000
    if (scenario === 'revoked') f.studio.accountAllowed.mockResolvedValue(false)
    if (scenario === 'changed candidate') f.studio.target.mockResolvedValue(null)
    if (scenario === 'changed query') await f.store.locked('a', async tx => {
      const row = (await tx.entry(first.id))!
      row.targetQuestion = { kind: 'search', query: '其他问题' }
      await tx.save(row)
    })
    queue(f, 'studio_target_choose', { index: 1 })
    const pick = command({ kind: 'chat', text: '第一个', novelId: scenario === 'other work' ? undefined : 'book',
      ...(scenario === 'quote' && { replyTo: { turnId: first.id, side: 'user' as const } }) })
    const result = await f.service.execute('a', pick)
    expect(result.component?.kind).not.toBe('action')
    await f.act({ kind: 'actionConfirm', offerId: pick.id })
    expect(f.studio.send).not.toHaveBeenCalled()
  })

it.each(['“不要扣积分”这句话怎么译？', '查阅作品会不会花钱？', '这个操作需不需要扣费？', '先别执行，再看看我用了多少额度', '我不了解用量额度'])(
  'keeps charge questions and quoted refusals conversational (%s)', async text => {
    const f = fixture()
    await f.adopt()
    await f.say(text)
    expect(f.post).toHaveBeenCalledOnce()
    expect(f.studio.send).not.toHaveBeenCalled()
  })
