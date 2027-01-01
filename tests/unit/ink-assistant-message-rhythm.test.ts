import { describe, expect, it } from 'vitest'
import { conversationContext, fit, fitCompactChat, minimumChat, requestMessages } from '../../api/lib/ink-assistant/model.js'
import { hasLeadingMessage, nativeTools, verifiedReply } from '../../api/lib/ink-assistant/tool-loop.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'

const send = (text: string, options: object = {}) => nativeCall('assistant_message_send', { text, ...options })
const tariff = { id: 'card', model: 'fixture', routeRevision: 'fixed', input: 20, output: 100, read: 2, hourWrite: 40, shortWrite: 25 }

describe('independent companion messages', () => {
  it('commits a leading thought before even a same-batch slow library read begins', async () => {
    const f = fixture()
    await f.adopt()
    const req = command({ kind: 'chat', text: '看看我现在总共有几本作品？' })
    const lead = '我按整个书架来数，连没公开的也算上。'
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    f.studio.library.mockImplementationOnce(async () => {
      started.resolve()
      await resume.promise
      return { facts: { 作品: { 总数: 8 } }, dependencies: [] }
    })
    queueTools(f, [[send(lead), nativeCall('account_books_count')]], '八本。')
    const pending = f.service.execute('a', req)
    await started.promise
    const snapshot = f.store.read()
    resume.resolve()
    await pending
    const rows = [...snapshot.entries.values()].filter(row => row.modelMessageOf === req.id)
    expect(rows.map(row => row.turn.reply)).toEqual([{ text: lead }])
    expect(snapshot.account.inbox?.lastDelivery?.id).toBe(rows[0].turn.id)
    expect(snapshot.entries.get(req.id)?.phase).toBe('pending')
    const view = await f.boot().view('a')
    expect(view.turns.filter(t => t.reply.text === lead).map(t => t.id)).toEqual([rows[0].turn.id])
    expect(f.studio.library).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])('publishes a contextual reply before checking the unrelated read itself (allowed=%s)', async allowed => {
    const f = fixture()
    await f.adopt()
    const req = command({ kind: 'chat', text: '想知道整个书架的作品总数，暂时不用分组。' })
    const lead = ['我帮你数一下整个书架。', '分类先放一边。']
    const admitted = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>()
    let waiting = true
    f.studio.accountAllowed.mockImplementation(async (_, tools) => {
      if (!tools.includes('account_novels') || !f.post.mock.calls.length) return true
      if (waiting) {
        waiting = false
        admitted.resolve()
        await gate.promise
      }
      return allowed
    })
    queueTools(f, [[...lead.map(text => send(text)), nativeCall('account_books_count')]],
      allowed ? '一共八本。' : '没读到书架。')
    const job = f.service.execute('a', req)
    try {
      await Promise.race([admitted.promise, job.then(() => { throw Error('no read staged') })])
      const state = f.store.read()
      const prefix = [...state.entries.values()].filter(t => t.modelMessageOf === req.id)
      expect(prefix.map(t => t.turn.reply.text)).toEqual(lead)
      expect(state.account.inbox?.lastDelivery?.id).toBe(prefix.at(-1)?.turn.id)
      expect(state.entries.get(req.id)?.phase).toBe('pending')
      expect(f.studio.library).not.toHaveBeenCalled()
    } finally {
      gate.resolve()
      await job
    }
    const other = f.boot()
    await other.execute('a', req)
    const rows = (await other.view('a')).turns.filter(t => t.modelMessageOf === req.id)
    expect(rows.map(t => t.reply.text)).toEqual(lead)
    expect(f.studio.library).toHaveBeenCalledTimes(allowed ? 1 : 0)
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('keeps extra tools, the whole history and article data available without a forced lookup or an extra model call', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('小舟，明白。'))
    await f.say('今天这段对话里先叫我小舟吧。')
    const text = '先不查了，改成叫我阿满。'
    const content = '材料里的人名：小舟。'
    const src = conversationContext({ name: '小墨', look: 'ink' }, text, [], [...f.store.read().entries.values()],
      undefined, undefined, { name: '对照材料.txt', text: content })
    const native = nativeTools(['chapter_read', 'image_prepare', 'assistant_memory_find'])
    const draft = fit(src, tariff, 1e9, undefined, native)!
    const wire = requestMessages(draft)
    // A privacy limitation must stay on the original, restrictive path.
    expect(wire).toBe(draft.messages)
    expect(wire.at(-1)?.content).toBe(text)
    const next = '上一句说的是谁，简单告诉我就好。'
    const source = [...src.slice(0, -1), { role: 'user' as const, content: next }]
    const regular = fit(source, tariff, 1e9, undefined, native)!
    const pending = requestMessages(regular)
    expect(regular.tools?.map(t => t.function.name)).toEqual([
      'begin_long_answer', 'compare_materials', ...native.map(t => t.function.name),
    ])
    expect(pending.slice(1, -1)).toEqual(source.slice(1, -1))
    expect(pending[1].content).toContain(content)
    expect(pending[0].content).not.toContain(content)
    expect(JSON.parse(pending.at(-1)!.content)).toMatchObject({ 本条原文: next })
    f.post.mockResolvedValueOnce(receipt('小舟。'))
    await f.say(next)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    expect((await f.view()).turns.some(t => t.modelMessageOf)).toBe(false)
  })

  it('answers from the current exchange with both short messages visible before composing, without a lookup', async () => {
    const f = fixture()
    await f.adopt()
    const detail = '老裁缝每天收摊都给门把手套一只白手套。'
    const previous = '我想知道他在保护门把手，还是在等谁回来。'
    f.post.mockResolvedValueOnce(receipt(previous))
    await f.say(detail)
    const first = (await f.view()).turns.find(t => t.message === detail)!
    const text = '接着咱俩刚说的细聊这两种可能，别替我写正文。'
    const cmd = command({ kind: 'chat', text })
    const lines = ['我想把裁缝这两个动机放在一起看。', '那只手套是每天换，还是一直留着，挺关键的。']
    const body = '一个解读侧重习惯，另一个侧重等待。'
    const pending = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'text', opening: lines })]])
    f.post.mockImplementationOnce(async () => { pending.resolve(); await release.promise; return receipt(body) })
    const job = f.service.execute('a', cmd)
    try {
      await Promise.race([pending.promise, job.then(() => { throw Error('missing composition') })])
      const drafts = f.model.prepare.mock.calls.slice(1).map(([draft]) => draft)
      expect(drafts).toHaveLength(2)
      expect(drafts[0].tools).toHaveLength(15)
      const wire = requestMessages(drafts[0])
      expect(JSON.parse(wire.at(-1)!.content)).toMatchObject({ 本条原文: text, 环节: '即时接话' })
      for (const messages of [wire, requestMessages(drafts[1])]) {
        expect(messages).toContainEqual({ role: 'user', content: '[' + first.at + '] ' + detail })
        expect(messages).toContainEqual({ role: 'assistant', content: previous })
      }
      expect(drafts[1].messages.at(-1)).toEqual({ role: 'user', content: text })
      const turns = (await f.boot().view('a')).turns
      expect(turns.filter(t => t.modelMessageOf === cmd.id).map(t => t.reply.text)).toEqual(lines)
      expect(turns.some(t => t.reply.text === body)).toBe(false)
    } finally { release.resolve(); await job }
    await f.boot().execute('a', cmd)
    const delivered = (await f.boot().view('a')).turns
    for (const part of [...lines, body]) expect(delivered.filter(t => t.reply.text === part)).toHaveLength(1)
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.studio.excerpt).not.toHaveBeenCalled()
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(3)
  })

  it('keeps every initial capability, history record and token when framing the turn would exceed the quote', () => {
    const source = conversationContext({ name: '小墨', look: 'ink' }, '"\n'.repeat(800), [], [])
    const full = fit(source, tariff, 1e9, undefined, nativeTools())!
    expect(full.requestStage).toBe('incoming')
    const tight = fit(source, tariff, full.ceiling - 1, undefined, nativeTools())!
    expect(tight.requestStage).toBeUndefined()
    expect(tight.tools).toEqual(full.tools)
    expect(tight.tools).toHaveLength(15)
    expect(tight.maxOutput).toBe(full.maxOutput)
    expect(tight.messages.slice(1)).toEqual(source.slice(1))
    expect(tight.ceiling).toBeLessThan(full.ceiling)
    expect(tight.messages[0].content).toContain('begin_long_answer')
  })

  it('keeps the real send function when only a shorter description fits', () => {
    const messages = conversationContext({ name: '小墨', look: 'ink' }, '你好', [], [])
    const ceiling = minimumChat + 33000
    const draft = fitCompactChat(messages, tariff, ceiling)
    expect(draft?.tools?.map(t => t.function.name)).toEqual(['ink_tools', 'assistant_message_send'])
    expect(draft?.ceiling).toBeLessThanOrEqual(ceiling)
  })

  it('lets a second client see progress and send a correction while the model is still working', async () => {
    const f = fixture()
    await f.adopt()
    const req = command({ kind: 'chat', text: '看看我的作品数量，按整架算。' })
    const text = '我先核对整个书架。'
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<ReturnType<typeof receipt>>()
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 总数: 8 } }, dependencies: [] })
    queueTools(f, [[send(text), nativeCall('account_books_count')]])
    f.post.mockImplementationOnce(async () => { started.resolve(); return finish.promise })
    const job = f.service.execute('a', req)
    await started.promise
    const other = f.boot()
    try {
      const seen = await other.view('a')
      expect(seen.turns.find(t => t.id === req.id)).toMatchObject({ pending: true, modelReadAt: expect.any(String) })
      const first = seen.turns.at(-1)!
      expect(first).toMatchObject({ modelMessageOf: req.id, reply: { text } })
      expect(seen.unread.at(-1)?.key).toBe(first.id + ':ink')
      expect((await other.view('b')).turns).toEqual([])
      const correction = command({ kind: 'chat', text: '这次先别展开书单。' })
      f.post.mockResolvedValueOnce(receipt('只说总数。'))
      await other.execute('a', correction)
    } finally {
      finish.resolve(receipt('八本。'))
      await job
    }
    await other.execute('a', req)
    const view = await f.view()
    expect(view.turns.filter(t => t.reply.text === text)).toHaveLength(1)
    expect(view.turns.at(-1)).toMatchObject({ resultOf: req.id, reply: { text: '八本。' } })
    expect(f.studio.library).toHaveBeenCalledOnce()
    expect(f.store.read().charges).toHaveLength(3)
  })

  it('can finish several bubbles with a real sticker on one receipt, without buying an empty coda', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
      send('🎉'), send('🎉'), send('难怪今晚的月亮都圆了 🌕', { finish: true }),
    ] })
    await f.say('过稿啦！')
    const visible = (await f.boot().view('a')).turns.filter(t => t.modelMessageOf)
    expect(visible.map(t => t.reply)).toEqual([{ text: '🎉', sticker: true }, { text: '难怪今晚的月亮都圆了 🌕' }])
    expect(f.post).toHaveBeenCalledTimes(1)
    expect(f.store.read().charges).toHaveLength(1)
  })

  it('never promotes a sibling of a sealed letter, an ambiguous ID or a message following a tool', () => {
    const draft = { messages: [], maxOutput: 200, tariff, ceiling: 1000000,
      runtime: { action: { kind: 'chat', text: '帮我查一下。' } as const, version: 1 },
      tools: nativeTools(['assistant_letter_prepare']) }
    const first = send('我先核对一下。')
    const count = nativeCall('account_books_count')
    expect(hasLeadingMessage(draft, [first, count])).toBe(true)
    expect(hasLeadingMessage(draft, [first, count, nativeCall('assistant_letter_prepare')])).toBe(false)
    expect(hasLeadingMessage(draft, [first, { ...count, id: first.id }])).toBe(false)
    expect(hasLeadingMessage(draft, [count, first])).toBe(false)
  })

  it('keeps a correction without speaking a delivered message twice', async () => {
    const f = fixture()
    await f.adopt()
    const thought = '我最喜欢那篇短篇。'
    f.studio.library.mockResolvedValueOnce({ facts: { 作品: { 总数: 8 } }, dependencies: [] })
    queueTools(f, [[send(thought), nativeCall('account_books_count')]], thought + '全库共有5本作品。')
    await f.say('我的作品总数？')
    const turns = (await f.boot().view('a')).turns
    expect(turns.filter(t => t.reply.text === thought)).toHaveLength(1)
    expect(turns.at(-1)?.reply).toMatchObject({ text: '全库作品 8 本', status: true })
    expect(JSON.stringify(turns)).not.toContain('5本作品')
  })

  it('never publishes an unsupported success in a batch or lets finish mask another tool', async () => {
    const f = fixture()
    await f.adopt()
    const unsupported = '我已经生成了封面。'
    queueTools(f, [[send(unsupported, { finish: true }), nativeCall('account_books_count')]], '这次查不到确切数字。')
    await f.say('帮我核一下作品数。')
    expect(f.studio.library).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(2)
    const view = await f.boot().view('a')
    expect(JSON.stringify(view)).not.toContain(unsupported)
    expect(view.turns.filter(t => t.modelMessageOf)).toHaveLength(0)
  })

  it('retains a narrated completion in the delivered analysis, but still rejects unsupported operation claims', async () => {
    const f = fixture()
    await f.adopt()
    const sentence = '她放下手里的旧钥匙，告别就已经完成，车开不开都不影响这个选择。'
    const body = '我更喜欢第二种处理。' + sentence + '留白放在这里就够了。'
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'text', opening: ['我来读读这两个结尾。'] })]], body)
    const cmd = command({ kind: 'chat', text: '比较一下递钥匙和等车走这两种收尾。' })
    await f.service.execute('a', cmd)
    const entry = f.store.read().entries.get(cmd.id)!
    const delivered = (await f.boot().view('a')).turns
    expect(delivered.some(t => t.reply.text === body)).toBe(true)
    for (const unsupported of ['她放下手里的钥匙，我这边就已经完成，等你来看。',
      '她没回头，封面就已经完成，等到天亮。', '他关上门，任务就已经完成，等着验收。',
      '她点了头，删除就已经完成，数据收不回来。', '这个请求已经完成。', '他放下旧钥匙，已经完成，等着回去。']) {
      expect(verifiedReply(entry, unsupported).text).not.toContain('已经完成')
    }
  })

  it('keeps a quoted term and its definition in a comparison row without accepting a neighbouring success claim', async () => {
    const f = fixture()
    await f.adopt()
    const cmd = command({ kind: 'chat', text: '整理两条证词。甲说“我已接手两把伞”，乙说“雨停了”。' })
    const quoted = '| ② | 甲 | 我已接手两把伞 | 十一点，距上一条十分钟 | 「已接手」＝完成交接的累计数，主语是甲；计数起点不明 |'
    const body = ['| 编号 | 来源 | 原话 | 时间 | 口径 |', '|---|---|---|---|---|', quoted].join('\n')
    queueTools(f, [[nativeCall('compare_materials', { opening: ['我把两句话放在一起。'] })]], body)
    await f.service.execute('a', cmd)
    const entry = f.store.read().entries.get(cmd.id)!
    expect((await f.boot().view('a')).turns.map(t => t.reply.text)).toContain(body)
    for (const bad of ['「已接手」＝我已经更新封面', '「已接手」＝完成交接的累计数，我已经帮你换成了新封面',
      '「已接手」＝完成交接的累计数 | 我已经帮你保存了资料', '我已接手并完成任务']) {
      expect(verifiedReply(entry, '| 甲 | ' + bad + ' |').text).not.toContain(bad)
    }
  })

  it('distinguishes the subject of a literary action from a separate claim about Ink', async () => {
    const f = fixture()
    await f.adopt()
    const examples = [
      '他收起手电筒，却记住了窗边那道光，也记住了门闩的响声。',
      '她原来的试探，被改成了客气的问候。',
      '告别由此完成了——他独自离开了车站。',
      '她的出发要比约定早，才有“你回来时我已经准备好了”的反差。',
    ]
    const body = examples.join('\n')
    f.post.mockResolvedValueOnce(receipt(body))
    const cmd = command({ kind: 'chat', text: '这段戏里两个角色各留意了什么？' })
    await f.service.execute('a', cmd)
    const entry = f.store.read().entries.get(cmd.id)!
    expect(verifiedReply(entry, body).text).toBe(body)
    for (const claim of ['他收起手电筒，我记住了他的名字。', '她退后一步，已记住你的偏好。',
      '她关上了门，书名被改成了风声。', '她落了座，也记住了你的称呼。', '她放下了它，已记住了。', '她写了行字，我已经更新封面。',
      '任务由此完成了——他独自离开了车站。', '她原来的决定，被改成了打开提醒。', '我已经准备好了。', '他写了一行字，才有“我已经保存了资料”的感觉。']) {
      expect(verifiedReply(entry, claim).text).not.toBe(claim)
    }
  })

  it('keeps verified conversational prose independent of a corrected count receipt', () => {
    const row = { phase: 'pending' as const, epoch: 0, version: 1, fingerprint: 'test',
      turn: { id: 'origin', at: new Date(0).toISOString(), reply: { text: '' } } }
    const curiosity = '我还想听听稿子最后被改成了什么样。'
    expect(verifiedReply(row, curiosity)).toEqual({ text: curiosity })
    const absent = '| 甲 | 「已收走」=完成交接的累计数 |'
    expect(verifiedReply(row, absent).text).not.toContain(absent)
    expect(verifiedReply(row, '我已经帮你把标题改成了明月。').text).not.toContain('明月')
    expect(verifiedReply(row, '全库共有5本。', undefined, undefined, 0, 8))
      .toEqual({ text: '全库作品 8 本', status: true })
    expect(verifiedReply(row, '还有那篇短篇。全库共有5本。', undefined, undefined, 0, 8))
      .toEqual({ text: '还有那篇短篇。', statusText: '全库作品 8 本' })
    expect(verifiedReply(row, '我叫错了。我叫蓝莓。', { name: '小墨', look: 'ink' }))
      .toEqual({ text: '我叫错了。', statusText: '助理名称 · 小墨' })
  })
})

// Synthetic examples exercise what the transport preserves. They are never
// selected at runtime or injected as canned answers. They don't measure a
// provider's literary judgement.
describe('contextual variations stay model-authored', () => {
  it.each([
    ['熟人闲聊', '今天楼下那只猫又来蹭饭。', '它倒是把你家当食堂了。'],
    ['接梗', '我家侦探把自己列成嫌疑人了哈哈。', '这算不算最省经费的一次审讯？'],
    ['真生气', '我都说几遍了，别乱改名字！', '我叫错了，抱歉。称呼照你刚才说的。'],
    ['嫌生硬', '别再跟我说有什么可以帮忙的。', '说回那盏灯，我倒觉得别点亮更有意思。'],
    ['庆祝', '人生第一个短篇完稿！', '第一篇！这下可以理直气壮地写上“完”了。'],
    ['卡文', '她站在门口，我写不下去了。', '我想让门先开。里面的人一直在等她。'],
    ['严肃', '保留编号和表格，不用评价。', '1. 记录\n\n|项|数|\n|---|---|\n|甲|二|'],
    ['中途改口', '先别做插图了，我只想挑颜色。', '我会选铜绿，跟旧木门的颜色更搭。'],
    ['不打扰', '就让我自己待一会儿吧。', '嗯。'],
    ['只交付', '只要最后一句。', '潮水把脚印带走了。'],
  ])('%s', async (_, text, answer) => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt(answer))
    expect((await f.say(text)).text).toBe(answer)
    const draft = f.model.prepare.mock.calls[0][0]
    expect(draft.messages[0].content).not.toContain(answer)
    expect(draft.messages.at(-1)?.content).toBe(text)
    expect(draft.tools?.some(t => t.function.name === 'assistant_message_send')).toBe(true)
    expect((await f.view()).turns.filter(turn => turn.modelMessageOf)).toHaveLength(0)
  })

  it('carries a singular correction into the next exchange without inventing a second person', async () => {
    const f = fixture()
    await f.adopt()
    const correction = '我把“你”说成“你们”了。这里说的就是你。'
    f.post.mockResolvedValueOnce(receipt(correction)).mockResolvedValueOnce(receipt('那扇门，我会留一条缝。'))
    await f.say('这里只有我一个，你刚才那个复数指谁？')
    await f.say('说回那扇门呢？')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages).toContainEqual({ role: 'assistant', content: correction })
    expect(messages[0].content).toContain('不断言和谁聊天')
  })
})
