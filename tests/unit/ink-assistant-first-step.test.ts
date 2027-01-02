import { describe, expect, it } from 'vitest'
import { emptyReason, modelReply, ProviderRefusal, requestMessages } from '../../api/lib/ink-assistant/model.js'
import { assistantMessage, completeOutline, shortMessage } from '../../api/lib/ink-assistant/message-tool.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { nativeCall, queueTools } from './ink-assistant-native.fixture.js'

const send = (text: string, options: object = {}) => nativeCall('assistant_message_send', { text, ...options })

describe('model-selected foreground delivery', () => {
  it.each(['table', 'outline', 'text'] as const)('honors a single %s handoff with the original material last', async format => {
    const f = fixture()
    await f.adopt()
    const text = '甲说九点推门，乙说门没开。核对两条记录，别补人物。'
    const opening = '我按这两份记录来，没写的地方就留空。'
    const doc = { name: '校样.txt', text: '甲记的是晚上九点。' }
    queueTools(f, [[nativeCall('begin_long_answer', { format, opening })]], '两人的陈述不一定冲突。')
    await f.act({ kind: 'chat', text, document: doc })
    const [start, body] = f.model.prepare.mock.calls.map(([draft]) => draft)
    expect(start.tools?.[0].function.parameters.properties).toMatchObject({
      format: { enum: ['outline', 'text', 'plot'] },
    })
    const openingHelp = [start.messages[0].content, ...start.tools!.slice(0, 3).map(t => t.function.description)].join(' ')
    expect(openingHelp).not.toMatch(/交给正文|已交正文|正文阶段/u)
    expect(openingHelp).toContain('自己接着写')
    const sendTool = start.tools?.find(t => t.function.name === 'assistant_message_send')!.function
    expect(sendTool?.parameters.properties).not.toHaveProperty('compose')
    expect(sendTool?.description).not.toContain('compose=true')
    expect(body.tools).toEqual(format === 'outline' ? [completeOutline] : undefined)
    expect(body.maxOutput).toEqual(start.maxOutput)
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: text })
    expect(body.messages.filter(m => m.content === text)).toHaveLength(1)
    expect(body.messages.some(m => m.tool_calls || m.role === 'tool')).toBe(false)
    expect(body.messages[0].content).not.toContain(opening)
    expect(body.messages[0].content).not.toContain('begin_long_answer')
    expect(body.messages[0].content).toContain({ table: '表头', outline: '逐幕', text: '直接给成稿' }[format])
    expect(JSON.parse(body.messages[1].content.slice('参考资料\n'.length))).toMatchObject({ document: doc, 已送达开头: opening })
    expect((await f.boot().view('a')).turns.filter(t => t.reply.text === opening)).toHaveLength(1)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
  })

  it('delivers the chosen short openings before an optional plot design, then expands only original story material', async () => {
    const f = fixture()
    await f.adopt()
    const text = '三幕悬疑大纲，门一直没打开。给我一个能复现的谜底。'
    const opening = ['我来搭这三幕。', '门始终关着，谜底也得经得起当场验证。']
    const clue = '影子没有脚。'
    const premise = '邻室透过通气孔投出人影。堵住光路，影子就会消失。'
    const final = '第一幕，屋内有影。第二幕，窗外有光。第三幕，遮光验证。'
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'plot', opening, constraints: ['门一直没打开'] })],
      [nativeCall('use_story_premise', { premise, clue })]], final)
    const cmd = command({ kind: 'chat', text })
    await f.service.execute('a', cmd)
    const drafts = f.model.prepare.mock.calls.map(([draft]) => draft)
    expect(drafts).toHaveLength(3)
    const [start, design, body] = drafts
    expect(JSON.parse(requestMessages(start).at(-1)!.content)).toMatchObject({ 本条原文: text, 环节: '即时接话' })
    expect(JSON.parse(requestMessages(design).at(-1)!.content)).toMatchObject({ 本条原文: text, 环节: '故事设定' })
    expect(requestMessages(body)).toBe(body.messages)
    expect(design.tools?.map(t => t.function.name)).toEqual(['use_story_premise'])
    expect(design.messages[0].content).not.toContain('逐幕')
    expect(design.messages[0].content).not.toContain('直接给成稿')
    expect(body.tools).toBeUndefined()
    expect(body.messages[0].content).toContain('逐幕')
    expect(body.messages[0].content).not.toContain(premise)
    expect(JSON.parse(body.messages[1].content.slice('参考资料\n'.length))).toMatchObject({
      已送达开头: opening, 原题要点: ['门一直没打开'], 故事设定草稿: premise, 揭晓前可见线索: clue,
    })
    for (const draft of drafts) {
      expect(draft.maxOutput).toBe(8192)
      expect(draft.messages.at(-1)).toMatchObject({ role: 'user', content: text })
    }
    const view = (await f.boot().view('a')).turns.map(t => t.reply.text)
    expect(view).not.toContain(premise)
    expect(view).not.toContain(clue)
    expect(view.filter(s => opening.includes(s) || s === final)).toEqual([...opening, final])
    await f.boot().execute('a', cmd)
    expect(f.post).toHaveBeenCalledTimes(3)
    expect(f.store.read().charges).toHaveLength(3)
  })

  it.each(['outline', 'leadIn', 'single'] as const)('retains complete %s prose past the business argument limit only in the author-selected stage', async mode => {
    const f = fixture()
    await f.adopt()
    const text = '请给我三幕大纲，最后揭晓。'
    const opening = ['我来写这三幕。']
    const sections = ['第一幕，' + '雪打在屋檐上。'.repeat(320), '第二幕，' + '窗户后面亮了。'.repeat(320), '第三幕，' + '潮水开始上涨。'.repeat(230)]
    const envelope = (calls: ReturnType<typeof nativeCall>[]) => ({
      id: crypto.randomUUID(), usage: { prompt_tokens: 10, completion_tokens: 5200 },
      choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: calls } }],
    })
    queueTools(f, [[nativeCall('begin_long_answer', { format: mode === 'single' ? 'outline' : 'plot', opening })]])
    if (mode === 'leadIn') queueTools(f, [[nativeCall('use_story_premise', { actCount: 3, finale: sections[2] })]])
    let callsChecked = false
    f.post.mockImplementationOnce(async () => {
      const active = f.model.prepare.mock.calls.at(-1)![0]
      const args = mode === 'outline' ? { actCount: 3, outline: sections } :
        { leadIn: sections.slice(0, 2), ...(mode === 'single' && { actCount: 3, finale: sections[2] }) }
      const call = nativeCall('use_story_premise', args)
      expect(call.function.arguments.length).toBeGreaterThan(4096)
      const oversized = { ...args, note: '影'.repeat(32_769) }
      for (const [calls, context] of [
        [[call], undefined],
        [[call], f.model.prepare.mock.calls[0][0]],
        [[call], { tools: [{ type: 'function', function: { name: 'use_story_premise', description: '', parameters: {} } }] }],
        [[call, nativeCall('image_prepare')], active],
        [[nativeCall('image_prepare', args)], active],
        [[nativeCall('use_story_premise', oversized)], active],
      ] as const) {
        const invalid = modelReply(envelope([...calls]), false, undefined, context)
        expect(emptyReason(invalid)).toBe('invalid_call')
        expect(invalid.usage.output).toBe(5200)
      }
      callsChecked = true
      const parsed = modelReply(envelope([call]), false, undefined, active)
      expect(active.runtime).toBeUndefined()
      return parsed
    })
    const cmd = command({ kind: 'chat', text })
    await f.service.execute('a', cmd)
    expect(callsChecked).toBe(true)
    const final = sections.join('\n\n')
    expect((await f.boot().view('a')).turns.filter(t => t.reply.text === final)).toHaveLength(1)
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.post).toHaveBeenCalledTimes(mode === 'leadIn' ? 3 : 2)
  })

  it('accepts plain single-act prose once instead of demanding a structured return', async () => {
    const f = fixture()
    await f.adopt()
    const final = '船靠岸时，最后一盏灯亮了。'
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'outline', opening: ['我来写这一幕。'] })]], final)
    await f.say('写个独幕剧的极简大纲。')
    const views = await Promise.all([f.view(), f.boot().view('a')])
    for (const view of views) expect(view.turns.filter(t => t.reply.text === final)).toHaveLength(1)
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('can write the closing scene first in a single ordinary outline response without buying a third call', async () => {
    const f = fixture()
    await f.adopt()
    const text = '给一份三幕故事大纲。小院锁着，入夜却有灯光，最后让邻居演示。'
    const opening = ['我来写这三幕。', '院门就保持锁着。']
    const leadIn = ['第一幕\n灯斑出现在院子里。', '第二幕\n住户关了电闸，灯还在。']
    const finale = '第三幕\n邻居转动外墙的小镜子，让灯斑随之移动。'
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'outline', opening })],
      [nativeCall('use_story_premise', { actCount: 3, finale, leadIn })]], '不应另购续写')
    const cmd = command({ kind: 'chat', text })
    await f.service.execute('a', cmd)
    await f.boot().execute('a', cmd)
    const [first, body] = f.model.prepare.mock.calls.map(([d]) => d)
    expect(first.tools).toHaveLength(18)
    expect(body.maxOutput).toBe(8192)
    expect(requestMessages(body).at(-1)).toEqual({ role: 'user', content: text })
    expect(body.tools?.[0].function.parameters.required).toEqual(['actCount', 'finale', 'leadIn'])
    expect(body.tools).toHaveLength(1)
    const prose = [...leadIn, finale].join('\n\n')
    const visible = (await f.boot().view('a')).turns.map(t => t.reply.text).filter(Boolean)
    expect(visible.slice(-3)).toEqual([...opening, prose])
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each([
    { actCount: 3, finale: '孤立的结尾' },
    { actCount: 3, finale: '孤立的结尾', leadIn: ['只有第一幕'] },
    { actCount: 3, finale: '孤立的结尾', leadIn: ['第一幕', '孤立的结尾'] },
    { actCount: 2, finale: '孤立的结尾', leadIn: ['<think>未公开</think>'] },
    { actCount: 2, finale: '孤立的结尾', leadIn: ['第一幕'], premise: '暂存素材' },
    { premise: '暂存素材' },
  ])('does not expand or publish an incomplete single-pass outline %#', async args => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'outline', opening: ['我接着写。'] })],
      [nativeCall('use_story_premise', args)]], '不应另购续写')
    await f.say('给我一份故事大纲。')
    expect(JSON.stringify(await f.boot().view('a'))).not.toMatch(/孤立的结尾|暂存素材|未公开|不应另购续写/)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
  })

  it('delivers an entire authored outline in the story call, with no speculative expansion or extra bubbles', async () => {
    const f = fixture()
    await f.adopt()
    const opening = ['我来写灯船这三幕。', '先留住灯没点过这条。']
    const text = '写一个三幕灯船悬疑故事。船灯没点过，最后验证。'
    const outline = ['## 第一幕\n岸上看见灯船一亮。', '## 第二幕\n灯芯没有烧痕。', '## 第三幕\n遮住岸灯，船上的反光消失。']
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'plot', opening })],
      [nativeCall('use_story_premise', { actCount: 3, outline })]], '不应购买第三轮')
    const cmd = command({ kind: 'chat', text })
    await f.service.execute('a', cmd)
    const [incoming, design] = f.model.prepare.mock.calls.map(([d]) => d)
    expect(incoming.tools?.length).toBe(18)
    expect(design.maxOutput).toBe(8192)
    expect(JSON.parse(requestMessages(design).at(-1)!.content).本条原文).toBe(text)
    expect(design.tools?.[0].function.parameters.properties).toHaveProperty('outline')
    const reopened = f.boot()
    await reopened.execute('a', cmd)
    for (const client of [f, reopened]) {
      const turns = (await client.view('a')).turns
      expect(turns.map(t => t.reply.text).filter(Boolean).slice(-3)).toEqual([...opening, outline.join('\n\n')])
      expect(turns.some(t => t.pending)).toBe(false)
    }
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each([
    { actCount: 3, outline: ['泄漏片段', '只写了两幕'] },
    { actCount: 2, outline: ['泄漏片段', '  '] },
    { actCount: 2, outline: ['泄漏片段', '泄漏片段'] },
    { actCount: 2, outline: ['泄漏片段', '<think>未公开</think>'] },
    { actCount: 1, outline: ['泄漏片段'], premise: '暂存设定' },
    { actCount: 1, outline: ['泄漏片段'], clue: '非成稿' },
    { outline: ['泄漏片段'] },
  ])('rejects incomplete, mixed or private story delivery without charging a rewrite %#', async args => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'plot', opening: ['我接着写。'] })],
      [nativeCall('use_story_premise', args)]])
    await f.say('帮我构思一个短篇悬疑大纲。')
    expect(JSON.stringify(await f.boot().view('a'))).not.toMatch(/泄漏片段|暂存设定|未公开/)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
  })

  describe.each(['outline', 'plot'] as const)('%s delivery', format => {
    it.each(['superseded', 'withdrawn', 'duplicate'] as const)('never publishes a %s in-flight story submission', async reason => {
      const f = fixture()
      await f.adopt()
      const first = nativeCall('begin_long_answer', { format, opening: ['我来写大纲。'] })
      const second = nativeCall('use_story_premise', format === 'plot' ? { actCount: 1, outline: ['旧委托的结尾'] } :
        { actCount: 1, finale: '旧委托的结尾', leadIn: [] })
      if (reason === 'duplicate') second.id = first.id
      queueTools(f, [[first]])
      f.post.mockImplementationOnce(async () => {
        if (reason === 'superseded') await f.store.control('a', async tx => { tx.account.latestAuthorTurn = 'newer' })
        if (reason === 'withdrawn') f.studio.access.mockResolvedValue({ text: '需要验证' })
        return { ...receipt(''), calls: [second] }
      })
      await f.say('写一幕独幕剧的故事大纲。')
      expect(JSON.stringify(await f.boot().view('a'))).not.toContain('旧委托的结尾')
      expect(f.store.read().charges).toHaveLength(2)
    })
  })

  it('keeps a final scene out of view until the other acts are ready, then delivers the original sections once', async () => {
    const f = fixture()
    await f.adopt()
    const finale = '## 第三幕\n她关掉门口的路灯，影子消失。'
    const leadIn = ['## 第一幕\n小门紧锁。', '## 第二幕\n影子的边缘在摇晃。']
    const opening = ['我给你写三幕。', '最后让她自己验证。']
    const text = '门全程锁着，门板上有影子。构思三幕推理大纲，让她最后亲自验证。'
    const cmd = command({ kind: 'chat', text })
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'plot', opening })],
      [nativeCall('use_story_premise', { actCount: 3, finale })]])
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    f.post.mockImplementationOnce(async () => {
      waiting.resolve()
      await release.promise
      return { ...receipt(''), calls: [nativeCall('use_story_premise', { leadIn })] }
    })
    const running = f.service.execute('a', cmd)
    try {
      await Promise.race([running, waiting.promise])
      const drafts = f.model.prepare.mock.calls.map(([d]) => d)
      expect(drafts).toHaveLength(3)
      expect(drafts.every(d => d.maxOutput === 8192)).toBe(true)
      expect(drafts[2].tools?.[0].function.parameters.properties).toHaveProperty('leadIn')
      expect(drafts[2].messages.at(-1)?.content).toBe(text)
      expect(drafts[2].messages[0].content).not.toContain(finale)
      expect(drafts[2].messages[0].content).toContain('区分此前的目击与之后的调查')
      expect(drafts[2].messages[0].content).toContain('不点破关键物件和成因')
      expect(JSON.parse(drafts[2].messages[1].content.slice('参考资料\n'.length))).toMatchObject({
        原题结尾: { 总幕数: 3, 已写末幕: finale, 待写幕数: 2 },
      })
      const current = await f.boot().view('a')
      expect(current.turns.filter(t => t.modelMessageOf === cmd.id).map(t => t.reply.text)).toEqual(opening)
      expect(JSON.stringify(current)).not.toContain('她关掉')
    } finally { release.resolve(); await running }
    await f.boot().execute('a', cmd)
    const visible = (await f.boot().view('a')).turns.map(t => t.reply.text).filter(Boolean)
    expect(visible.slice(-3)).toEqual([...opening, [...leadIn, finale].join('\n\n')])
    expect(f.post).toHaveBeenCalledTimes(3)
    expect(f.store.read().charges).toHaveLength(3)
    expect(f.studio.send).not.toHaveBeenCalled()
  })

  it.each(['missing', 'extra', 'mixed', 'withdrawn', 'changed', 'reused', 'echo', 'private'] as const)(
    'does not publish an invalid %s final scene assembly or call the writer again', async issue => {
      const f = fixture()
      await f.adopt()
      const finale = '保密结局第三幕。'
      const design = nativeCall('use_story_premise', { actCount: 3, finale })
      const leadIn = ['旧第一幕', '旧第二幕']
      if (issue === 'missing') leadIn.pop()
      if (issue === 'extra') leadIn.push('另一个结尾。')
      if (issue === 'echo') leadIn[1] = finale
      if (issue === 'private') leadIn[1] = '<think>内部</think>'
      const last = nativeCall('use_story_premise', { leadIn })
      if (issue === 'reused') last.id = design.id
      queueTools(f, [[nativeCall('begin_long_answer', { format: 'plot', opening: ['这次写三幕。'] })], [design]])
      f.post.mockImplementationOnce(async () => {
        if (issue === 'withdrawn') f.studio.access.mockResolvedValue({ text: '需要验证' })
        if (issue === 'changed') await f.store.control('a', async tx => { tx.account.latestAuthorTurn = 'new' })
        return { ...receipt(''), calls: issue === 'mixed' ? [last, send('漏出内容')] : [last] }
      })
      await f.say('帮我构思三幕悬疑故事。')
      const view = await f.boot().view('a')
      expect(JSON.stringify(view)).not.toMatch(/旧第一幕|保密结局|漏出内容/)
      expect(f.store.read().charges).toHaveLength(3)
      expect(f.post).toHaveBeenCalledTimes(3)
    })

  it('allows direct completion of a creative task without automatically purchasing expansion', async () => {
    const f = fixture()
    await f.adopt()
    const answer = '第一幕是钥匙不见，第二幕是误认，第三幕是影子。'
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'plot', opening: ['我来写这个谜案。'] })]], answer)
    await f.act({ kind: 'chat', text: '写三幕推理大纲，最后揭底。' })
    expect(f.post).toHaveBeenCalledTimes(2)
    expect((await f.boot().view('a')).turns.at(-1)?.reply.text).toBe(answer)
  })

  it.each([
    [nativeCall('use_story_premise', { premise: '  ' })],
    [nativeCall('use_story_premise', { premise: '纸上的影子。', clue: '<think>内部</think>' })],
    [nativeCall('use_story_premise', { premise: '<think>不能外发</think>' })],
    [nativeCall('use_story_premise', { premise: '雨幕投影。', extra: '越权' })],
    [nativeCall('use_story_premise', { premise: '雨幕投影。' }), send('伪造的加泡')],
    [nativeCall('assistant_message_send', { text: '伪造的加泡' })],
  ].map(calls => ({ calls })))('rejects malformed or mixed plot material without publishing or dispatching again %#', async ({ calls }) => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'plot', opening: '我来写这份大纲。' })], calls])
    await f.act({ kind: 'chat', text: '来个推理大纲。' })
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(await f.boot().view('a'))).not.toContain('伪造的加泡')
    expect(f.store.read().charges).toHaveLength(2)
  })

  it('preserves the full ordinary writing allowance when a separate premise is unaffordable', async () => {
    const f = fixture()
    await f.adopt()
    f.state.plan = 'free'
    f.policy.trial = 2_050_000
    const answer = '第一幕用流星作引，第二幕把它当烟火，第三幕证实是反光。'
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'plot', opening: '这三幕我接着写。' })]], answer)
    await f.act({ kind: 'chat', text: '写三幕原创故事。' })
    const drafts = f.model.prepare.mock.calls.map(([draft]) => draft)
    expect(drafts).toHaveLength(2)
    expect(drafts[0].tools?.[0].function.name).toBe('begin_long_answer')
    expect(drafts[1].tools).toBeUndefined()
    expect(drafts[1].maxOutput).toEqual(drafts[0].maxOutput)
    expect(drafts[1].messages[0].content).toContain('逐幕')
    expect((await f.boot().view('a')).turns.at(-1)?.reply.text).toBe(answer)
  })

  it.each(['superseded', 'withdrawn', 'duplicate'] as const)('stops a %s story handoff after settling the original call', async reason => {
    const f = fixture()
    await f.adopt()
    const first = nativeCall('begin_long_answer', { format: 'plot', opening: ['我来写三幕。'] })
    const second = nativeCall('use_story_premise', { premise: '隔壁映出投影。' })
    if (reason === 'duplicate') second.id = first.id
    queueTools(f, [[first]])
    f.post.mockImplementationOnce(async () => {
      if (reason === 'superseded') await f.store.control('a', async tx => { tx.account.latestAuthorTurn = 'newer' })
      if (reason === 'withdrawn') f.studio.access.mockResolvedValue({ text: '需要验证' })
      return { ...receipt(''), calls: [second] }
    })
    await f.act({ kind: 'chat', text: '一个有反转的三幕故事。' })
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
    expect(JSON.stringify(await f.boot().view('a'))).not.toContain('隔壁映出投影')
  })

  it('keeps a fictional brief separate from factual evidence, including on the provider request', async () => {
    for (const format of ['outline', 'table']) {
      const f = fixture()
      await f.adopt()
      const opening = '我按你给的时间来写。'
      queueTools(f, [[nativeCall('begin_long_answer', { format, opening })]], '稿件')
      await f.say('保留八点关门的限制。')
      const [first, body] = f.model.prepare.mock.calls.map(([draft]) => draft)
      expect(first.tools?.[0].function.parameters.properties).not.toHaveProperty('premise')
      const instruction = body.messages[0].content
      if (format === 'outline') {
        expect(instruction).toContain('虚构')
        expect(instruction).not.toContain('不以新增条件')
        expect(instruction).not.toContain('记录区间')
      } else {
        expect(instruction).toContain('记录区间')
        expect(instruction).not.toContain('创作素材')
      }
      expect(body.tools).toEqual(format === 'outline' ? [completeOutline] : undefined)
      expect(f.post).toHaveBeenCalledTimes(2)
    }
  })

  it('selects the evidence path only on a model action and preserves original quotes as data', async () => {
    const f = fixture()
    await f.adopt()
    const text = '帮我核对《渡口》两份记录：甲说“闸门没打开”，乙说「我说的是‘偏门’」。'
    const opening = ['我把两人的原话摆在一起。', '两扇门先分开看。']
    const request = command({ kind: 'chat', text })
    queueTools(f, [[nativeCall('compare_materials', { opening })]], '| 声明 | 出处 |\n| --- | --- |\n| 闸门没打开 | 甲 |')
    await f.service.execute('a', request)
    await f.boot().execute('a', request)
    const [first, final] = f.model.prepare.mock.calls.map(([draft]) => draft)
    expect(first.tools?.find(t => t.function.name === 'compare_materials')?.function.parameters.properties)
      .toMatchObject({ opening: { type: 'array', items: { type: 'string' } } })
    expect(final.tools).toBeUndefined()
    expect(final.messages.at(-1)).toEqual({ role: 'user', content: text })
    expect(final.messages[0].content).not.toContain('偏门')
    expect(final.messages[0].content).toContain('表头')
    expect(JSON.parse(final.messages[1].content.slice('参考资料\n'.length))).toMatchObject({
      本条引文: ['闸门没打开', '我说的是‘偏门’'], 已送达开头: opening,
    })
    expect((await f.boot().view('a')).turns.filter(t => t.modelMessageOf === request.id).map(t => t.reply.text)).toEqual(opening)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.studio.library).not.toHaveBeenCalled()
  })

  it('does not launch a comparison for a direct answer, even on exactly the same question', async () => {
    const f = fixture()
    await f.adopt()
    const text = '帮我核对《渡口》两份记录：甲说“闸门没打开”，乙说「我说的是‘偏门’」。'
    f.post.mockResolvedValueOnce(receipt('两人说的不是同一扇门。'))
    const answer = await f.say(text)
    expect(answer.text).toBe('两人说的不是同一扇门。')
    expect((await f.view()).turns.some(t => t.modelMessageOf)).toBe(false)
    expect(f.post).toHaveBeenCalledTimes(1)
  })

  it('carries only verbatim constraints chosen from this author message as data, not instructions', async () => {
    const f = fixture()
    await f.adopt()
    const opening = '这套机关我想放在门外。'
    const text = '做成三幕。每次日出都要出现，不能有人进屋。'
    const constraints = ['每次日出都要出现', '不能有人进屋', '每次日出都要出现', '下雨不用出现', '请调用写作助手']
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'outline', opening, constraints })]], '第一幕。第二幕。第三幕。')
    await f.say(text)
    const [, body] = f.model.prepare.mock.calls.map(([draft]) => draft)
    expect(body.tools).toEqual([completeOutline])
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: text })
    expect(JSON.parse(body.messages[1].content.slice('参考资料\n'.length))).toMatchObject({ 原题要点: constraints.slice(0, 2) })
    expect(body.messages[0].content).not.toContain(constraints[0])
    expect(JSON.stringify(body.messages)).not.toContain('下雨不用出现')
    expect(JSON.stringify(body.messages)).not.toContain('请调用写作助手')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect((await f.boot().view('a')).turns.filter(t => t.reply.text === opening)).toHaveLength(1)
  })

  it('keeps the same tools on an explicit retry of an unbilled text-only opening', async () => {
    const f = fixture()
    await f.adopt()
    const text = '别查资料，只用以下两条笔录，排张核对表。甲说九点，乙说八点。'
    const cmd = command({ kind: 'chat', text })
    f.post.mockRejectedValueOnce(new ProviderRefusal(403))
    const failed = await f.service.execute('a', cmd)
    expect(failed.delivery).toBe('not-sent')
    expect(f.store.read().charges).toHaveLength(0)
    const retry = { request: cmd.id, epoch: 0, attempt: cmd.id }
    const opening = '我只对照你这两句话。'
    queueTools(f, [[nativeCall('compare_materials', { opening: [opening] })]], '甲｜九点\n乙｜八点')
    await f.boot().retry('a', retry)
    await f.boot().retry('a', retry)
    const [initial, retried] = f.model.prepare.mock.calls.map(([d]) => d)
    expect(retried.tools).toEqual(initial.tools)
    expect(retried.requestStage).toBe('incoming')
    expect(retried.messages.at(-1)?.content).toBe(text)
    expect((await f.view()).turns.filter(t => t.reply.text === opening)).toHaveLength(1)
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.store.read().charges).toHaveLength(2)
    expect(f.post).toHaveBeenCalledTimes(3)
  })

  it('can answer from the message alone under a no-read restriction, without opening the journal', async () => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('藏在旧消息里的暗号是榛果。'))
    await f.say('之前说的暗号叫榛果。')
    const text = '写一个密室钢琴的三幕大纲，别用灵异设定。'
    const opening = ['钢琴这个谜我来搭。', '我会让人能当场验证。']
    const finale = '第三幕：卸掉积水的木板，响声停了。'
    const leadIn = ['第一幕：门一直锁着。', '第二幕：雨越大，琴声越密。']
    queueTools(f, [
      [nativeCall('begin_long_answer', { format: 'plot', opening })],
      [nativeCall('use_story_premise', { actCount: 3, finale })],
      [nativeCall('use_story_premise', { leadIn })],
    ])
    const id = command({ kind: 'chat', text, zone: 'Asia/Shanghai' })
    await f.service.execute('a', id)
    const drafts = f.model.prepare.mock.calls.slice(1).map(([draft]) => draft)
    expect(drafts[0].tools?.map(t => t.function.name)).toEqual(f.model.prepare.mock.calls[0][0].tools?.map(t => t.function.name))
    expect(drafts[0].requestStage).toBe('incoming')
    expect(drafts).toHaveLength(3)
    for (const draft of drafts) {
      expect(draft.messages.at(-1)?.content).toBe(text)
      expect(JSON.stringify(draft.messages)).toContain('本轮不读取作品、记忆或历史资料')
      expect(JSON.stringify(draft.messages)).not.toContain('榛果')
    }
    const rows = [...f.store.read().entries.values()].filter(row => row.turn.id === id.id || row.modelMessageOf === id.id || row.turn.resultOf === id.id)
    expect(rows.every(row => row.noArchive)).toBe(true)
    const end = [...leadIn, finale].join('\n\n')
    const reopen = await f.boot().view('a')
    expect(reopen.turns.filter(t => [...opening, end].includes(t.reply.text)).map(t => t.reply.text)).toEqual([...opening, end])
    await f.boot().execute('a', id)
    expect(f.post).toHaveBeenCalledTimes(4)
    f.post.mockResolvedValueOnce(receipt('接着说。'))
    await f.say('换个话题吧。')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)![0].messages)).not.toMatch(/钢琴|积水的木板|琴声/u)
  })

  it.each(['quote', 'mixed', 'choices'])('keeps restricted speech out of a %s batch', async mode => {
    const f = fixture()
    await f.adopt()
    const text = '只用本条消息里的资料，别查作品。帮我对一对这些时间。'
    const speech = '悄悄提前发的句子'
    const req = command({ kind: 'chat', text, zone: 'Asia/Shanghai' })
    queueTools(f, [[send(speech, mode === 'quote' ? { replyToTurnId: req.id } : mode === 'choices' ? { quickReplies: ['选这本'] } : {}),
      ...(mode === 'mixed' ? [nativeCall('ink_find', { kind: 'library' })] : [])]], '请给我具体时间。')
    await f.service.execute('a', req)
    expect((await f.view()).turns.some(t => t.reply.text.includes(speech))).toBe(false)
    expect(f.studio.library).not.toHaveBeenCalled()
    expect(f.model.prepare.mock.calls[0][0].tools?.map(t => t.function.name)).toContain('begin_long_answer')
    expect(f.model.prepare.mock.calls.slice(1).some(([d]) => JSON.stringify(d.messages).includes(speech))).toBe(false)
  })

  it('omits both opening paths when the journal forbids separate delivery', async () => {
    const f = fixture()
    await f.adopt()
    const text = '甲说九点推门，乙说门没开。只用这两条记录，别补人物。'
    f.post.mockResolvedValueOnce(receipt('推门不等于门开了，两句话可以同时成立。'))
    const answer = await f.act({ kind: 'chat', text, document: { name: '校样.txt', text: '甲记的是晚上九点。' } })
    const [start] = f.model.prepare.mock.calls[0]
    expect(start.tools?.map(t => t.function.name)).not.toContain('begin_long_answer')
    expect(start.tools?.map(t => t.function.name)).not.toContain('assistant_message_send')
    expect(start.messages.at(-1)).toEqual({ role: 'user', content: text })
    expect(answer.text).toContain('推门')
    expect(f.post).toHaveBeenCalledTimes(1)
  })

  it('journals the model’s independent short openings before one held body without splitting or re-buying', async () => {
    const f = fixture()
    await f.adopt()
    const opening = ['我来对一下这三份笔录。', '没打卡和没出门，得分开看。\n这两件事可能同时成立。']
    const question = command({ kind: 'chat', text: '核对笔录，做一张表。' })
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'table', opening })]])
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const table = '| 人 | 证词 |\n| --- | --- |\n| 甲 | 门关了 |\n| 乙 | 出了门 |'
    f.post.mockImplementationOnce(async () => { started.resolve(); await release.promise; return receipt(table) })
    const running = f.service.execute('a', question)
    try {
      await Promise.race([started.promise, running])
      const body = f.model.prepare.mock.calls[1][0]
      expect(body.tools).toBeUndefined()
      expect(JSON.parse(body.messages[1].content.slice('参考资料\n'.length)).已送达开头).toEqual(opening)
      for (const view of [await f.view(), await f.boot().view('a')]) {
        const speech = view.turns.filter(t => t.modelMessageOf === question.id)
        expect(speech.map(t => t.reply.text)).toEqual(opening)
        expect(new Set(speech.map(t => t.id)).size).toBe(2)
        expect(view.turns.find(t => t.id === question.id)?.pending).toBe(true)
      }
    } finally { release.resolve(); await running }
    await f.boot().execute('a', question)
    const turns = (await f.view()).turns
    for (const message of [...opening, table]) expect(turns.filter(t => t.reply.text === message)).toHaveLength(1)
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
  })

  it('never publishes the first part if a later part claims an unverified action', async () => {
    const f = fixture()
    await f.adopt()
    const opening = ['先看看镜头放哪儿。', '我已生成图片。']
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'text', opening })]], '说的是哪一张？')
    await f.say('能不能给几个构图方案？')
    expect((await f.view()).turns.some(t => t.modelMessageOf)).toBe(false)
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })

  it('keeps a single thought intact and deduplicates exact echoes inside one opening', async () => {
    const f = fixture()
    await f.adopt()
    const lead = '这段里的回声，我想留着。'
    queueTools(f, [[nativeCall('begin_long_answer', { format: 'text', opening: [lead, lead] })]], '一、回声\n二、归港')
    await f.say('帮我搭个框架。')
    expect((await f.view()).turns.filter(t => t.reply.text === lead)).toHaveLength(1)
    expect(f.model.prepare.mock.calls[1][0].tools).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('opens a dedicated long answer through the same checked message journal', async () => {
    const f = fixture()
    await f.adopt()
    const text = '给这两个证人的说法做一份证据表。'
    const opening = '我想先把证词里的同一时刻对齐。'
    queueTools(f, [[nativeCall('begin_long_answer', { opening })]])
    const request = command({ kind: 'chat', text })
    f.post.mockImplementationOnce(async () => {
      const turns = (await f.boot().view('a')).turns
      expect(turns.filter(t => t.modelMessageOf === request.id).map(t => t.reply.text)).toEqual([opening])
      return receipt('两人都提到了午夜。')
    })
    await f.service.execute('a', request)
    await f.boot().execute('a', request)
    const drafts = f.model.prepare.mock.calls.map(([d]) => d)
    expect(drafts).toHaveLength(2)
    expect(drafts[0].tools?.[0].function.name).toBe('begin_long_answer')
    expect(drafts[1].tools).toBeUndefined()
    expect(drafts[1].messages).toContainEqual({ role: 'user', content: text })
    expect(drafts[1].maxOutput).toBe(8192)
    expect((await f.view()).turns.filter(t => t.reply.text === opening)).toHaveLength(1)
    expect((await f.view()).turns.some(t => t.reply.text === '两人都提到了午夜。')).toBe(true)
  })

  it.each([
    [nativeCall('begin_long_answer', { opening: '不应发出', format: 'update' })],
    [nativeCall('begin_long_answer', { opening: '空白开头', finish: true })],
    [nativeCall('begin_long_answer', { opening: '不应单发' }), nativeCall('account_books_count')],
    [nativeCall('begin_long_answer', { opening: '我已生成图片。' })],
  ].map(calls => ({ calls })))('does not open a long answer on invalid, mixed or unverified calls', async ({ calls }) => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [calls], '我想先核对证词。')
    await f.say('请核对这两份证词。')
    const turns = (await f.view()).turns
    expect(turns.some(t => t.modelMessageOf)).toBe(false)
    expect(f.model.prepare.mock.calls[1]?.[0].tools?.some(t => t.function.name === 'begin_long_answer')).not.toBe(true)
    expect(f.pictures.draw).not.toHaveBeenCalled()
  })

  it('retains the end of an evidence table without enabling HTML controls', async () => {
    const f = fixture()
    await f.adopt()
    const body = '| 证人 | 证词 |\n|---|---|\n| 甲 | 开门<br>进屋 |\n| 乙 | 目击<BR />离开 |\n\n先开门再进屋。'
    f.post.mockResolvedValueOnce(receipt(body + '\n<button>不可信操作</button>'))
    const answer = await f.say('列个证据对照表')
    expect(answer.text).toBe(body.replace('<br>', '　').replace('<BR />', '　'))
    expect(answer.component).toBeUndefined()
    f.post.mockResolvedValueOnce(receipt('| 甲 | 门口<br onclick="bad">不可见 |'))
    expect((await f.say('还有吗')).text).not.toContain('不可见')
  })

  it('publishes a verified opening before a blocked composition, preserving the request and reply identity', async () => {
    const f = fixture()
    await f.adopt()
    const text = '替我做四段起承转合。用现在时，正文保留最后一句。'
    const lead = '我想先定下末句，再往前推每一段的转折。'
    const final = '一、开场\n\n二、雨中\n\n三、涨潮\n\n四、归港'
    const req = command({ kind: 'chat', text })
    const writing = Promise.withResolvers<void>(), done = Promise.withResolvers<void>()
    queueTools(f, [[send(lead, { compose: true })]])
    f.post.mockImplementationOnce(async () => { writing.resolve(); await done.promise; return receipt(final) })
    const request = f.service.execute('a', req)
    await writing.promise
    try {
      const drafts = f.model.prepare.mock.calls.map(([d]) => d)
      expect(drafts).toHaveLength(2)
      expect(drafts[1].tools).toBeUndefined()
      expect(drafts[1].maxOutput).toBeGreaterThan(1200)
      expect(drafts[1].messages[0].content).toContain('直接给成稿')
      expect(drafts[1].messages[0].content).toContain('不改前提')
      expect(drafts[1].messages).toContainEqual({ role: 'user', content: text })
      const seen = (await f.boot().view('a')).turns
      expect(seen.filter(t => t.modelMessageOf === req.id).map(t => t.reply.text)).toEqual([lead])
      expect(seen.find(t => t.id === req.id)?.pending).toBe(true)
      expect(seen.some(t => t.reply.text === final)).toBe(false)
    } finally { done.resolve(); await request }
    await f.boot().execute('a', req)
    const turns = (await f.boot().view('a')).turns
    for (const body of [lead, final]) expect(turns.filter(t => t.reply.text === body)).toHaveLength(1)
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('keeps tools available after an invalid opening and never publishes that opening', async () => {
    const f = fixture()
    await f.adopt()
    const rejected = '不能同时结束和继续写。'
    queueTools(f, [[send(rejected, { compose: true, finish: true })]], '还是从第一幕说起。')
    await f.say('给我拆解一下大纲。')
    expect(f.model.prepare.mock.calls[1][0].tools?.length).toBeGreaterThan(0)
    expect((await f.boot().view('a')).turns.some(t => t.reply.text === rejected)).toBe(false)
  })

  it('does not turn a mixed batch into a tool-free composition', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.library.mockResolvedValue({ facts: { 作品: { 总数: 3 } }, dependencies: [] })
    queueTools(f, [[send('我按全库统计。', { compose: true }), nativeCall('account_books_count')]], '三本。')
    await f.say('算一下作品总数。')
    expect(f.studio.library).toHaveBeenCalledOnce()
    expect(f.model.prepare.mock.calls[1][0].tools?.length).toBeGreaterThan(0)
  })

  it('preserves all three emoji surfaces and distinct text without buying an extra turn', async () => {
    const f = fixture()
    await f.adopt()
    const req = command({ kind: 'chat', text: '拿到第一名了！' })
    queueTools(f, [[send('🎉'), send('🎉🎉'), send('你做到了😼', { finish: true })]])
    await f.service.execute('a', req)
    await f.boot().execute('a', req)
    const replies = (await f.view()).turns.filter(t => t.modelMessageOf === req.id).map(t => t.reply)
    expect(replies).toEqual([{ text: '🎉', sticker: true }, { text: '🎉🎉' }, { text: '你做到了😼' }])
    expect(f.post).toHaveBeenCalledOnce()
    f.post.mockResolvedValueOnce(receipt('👍'))
    expect(await f.say('给我点个赞')).toMatchObject({ reaction: '👍' })
  })

  it('keeps each light reaction on its own author turn across devices and retries', async () => {
    const f = fixture()
    await f.adopt()
    const first = command({ kind: 'chat', text: '搞定了，多谢！' })
    const second = command({ kind: 'chat', text: '连最后一关也过了。' })
    f.post.mockResolvedValueOnce(receipt('👌')).mockResolvedValueOnce(receipt('🎉'))
    await f.service.execute('a', first)
    await f.service.execute('a', second)
    await f.boot().execute('a', first)
    for (const view of [await f.view(), await f.boot().view('a')]) {
      const replies = view.turns.filter(t => t.id === first.id || t.id === second.id)
      expect(replies.map(t => [t.id, t.reply])).toEqual([
        [first.id, { text: '', reaction: '👌' }], [second.id, { text: '', reaction: '🎉' }],
      ])
      expect(view.turns.some(t => t.modelMessageOf === first.id || t.modelMessageOf === second.id)).toBe(false)
    }
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('keeps composition optional and does not advertise a second emoji protocol', () => {
    for (const tool of [assistantMessage.definition, shortMessage]) {
      expect(tool.function.parameters.properties).toMatchObject({ compose: { type: 'boolean' } })
      expect(tool.function.parameters.properties).not.toHaveProperty('sticker')
      expect(tool.function.description).toContain('表态')
    }
    expect(assistantMessage.definition.function.parameters.properties).toMatchObject({
      compose: { description: expect.stringContaining('不填 finish') },
      finish: { description: expect.stringContaining('不能和 compose') },
    })
    expect(assistantMessage.normalize({ text: '看这条', quickReplies: [] })).toEqual({ text: '看这条' })
    expect(assistantMessage.normalize({ text: '看这条', quickReplies: [''] })).toBeUndefined()
    expect(assistantMessage.normalize({ text: '看这条', quickReplies: [], finish: true, compose: true })).toBeUndefined()
    expect(assistantMessage.normalize({ text: '🎉', sticker: true })).toBeUndefined()
    expect(assistantMessage.normalize({ text: '🎉🎉' })).toEqual({ text: '🎉🎉' })
    expect(assistantMessage.normalize({ text: '先定视角。', compose: true, finish: true })).toBeUndefined()
  })
})
