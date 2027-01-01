import { expect, it } from 'vitest'
import { privateMemory } from '../../api/lib/ink-assistant/decisions.js'
import { fit, fitRevision, type Message, modelReply, requestMessages } from '../../api/lib/ink-assistant/model.js'
import { command, fixture, receipt, tariff } from './ink-assistant.fixture.js'
import { nativeCall } from './ink-assistant-native.fixture.js'

const full = '巷子还没亮。' + '师傅把螺丝一颗颗放进搪瓷碟。'.repeat(75) +
  '钟已由阿敏拆下带回了家。' + '小徒弟接着收拾地上的碎玻璃。'.repeat(85) + '最后一天结束了。'
const shorter = '阿敏拆下挂钟带回了家，墙上只剩一圈浅印。'
const replacement = '店主临时改了主意，挂钟留在墙上，谁也没取。'
const facts = (content: string) => JSON.parse(content.slice('参考资料\n'.length))

it.each([false, true])('indexes only the active draft after the opening (explicit selection %s)', async selected => {
  const f = fixture()
  await f.adopt()
  const before = '下午四点开始交接。'
  const after = '晚上七点才开始交接。'
  const earlier = command({ kind: 'chat', text: '写篇故事。' })
  f.post.mockResolvedValueOnce(receipt(before + full))
  await f.service.execute('a', earlier)
  f.post.mockResolvedValueOnce(receipt(after + full))
  await f.say('把交接改到晚上。')
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
    nativeCall('begin_long_answer', { format: 'text', opening: '我来写这一版。' }),
  ] }).mockResolvedValueOnce(receipt('他下午五点赶到。'))
  const prompt = '这回改到下午五点，换第一人称。'
  await f.act({ kind: 'chat', text: prompt, ...(selected && { replyTo: { turnId: earlier.id, side: 'ink' as const } }) })
  const [first, body] = f.model.prepare.mock.calls.slice(-2).map(([packet]) => packet)
  const incoming = requestMessages(first)
  expect(facts(incoming[1].content).上版时间原句).toBeUndefined()
  expect(incoming[0].content).toContain('普通回复即结束')
  expect(facts(body.messages[1].content).上版时间原句).toEqual([selected ? before : after])
  expect(body.messages[0].content).not.toContain('开始交接')
  expect(body.messages[0].content).toContain('不能新编转述')
  expect(body.messages.at(-1)?.content).toBe(prompt)
  expect(body.maxOutput).toBe(8192)
  expect(first.tools).toHaveLength(15)
})

it('keeps history and the full output budget before adding a bounded time index', () => {
  const source = '绕一点路。一时没想起来。下午一点出门。' + Array.from({ length: 40 }, (_, i) => '下午三点，他锁好第' + i + '间屋子。').join('')
  const messages: Message[] = [
    { role: 'system', content: '按原题写。' },
    { role: 'user', content: '参考资料\n' + JSON.stringify({ 改写参照: '最近完整回复' }) },
    { role: 'assistant', content: source },
    { role: 'user', content: '换叙述顺序。' },
  ]
  const base = fit(messages, tariff, 7_500_000, undefined, undefined, 'compose')!
  expect(fitRevision(messages, tariff, base.ceiling)).toEqual(base)
  const draft = fitRevision(messages, tariff, 7_500_000)!
  const index = facts(draft.messages[1].content).上版时间原句
  expect(index).toHaveLength(12)
  expect(index[0]).toBe('下午一点出门。')
  expect(Buffer.byteLength(JSON.stringify(index))).toBeLessThanOrEqual(2048)
  expect(draft.maxOutput).toBe(base.maxOutput)
  expect(draft.messages[2].content).toBe(source)
  expect(facts(messages[1].content).上版时间原句).toBeUndefined()
})

it('delivers a rewritten ending once, in reading order and without another purchase', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(full))
  await f.say('写个故事。')
  const opening = ['我来换个视角。', '跟着学徒走。']
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
    nativeCall('begin_long_answer', { format: 'text', opening }),
  ] }).mockResolvedValueOnce({ ...receipt(''), calls: [
    nativeCall('use_story_premise', { finale: '墙上空了。', leadIn: opening.join('') + '\n\n---\n\n我从巷口走进来。' }),
  ] })
  const start = f.model.prepare.mock.calls.length
  const cmd = command({ kind: 'chat', text: '上一版换成学徒自己讲。' })
  await f.boot().execute('a', cmd)
  await f.boot().execute('a', cmd)
  const [first, last] = f.model.prepare.mock.calls.slice(start).map(([d]) => d)
  expect(f.model.prepare.mock.calls.length - start).toBe(2)
  expect(first.tools).toHaveLength(15)
  expect(last.tools?.map(t => t.function.name)).toEqual(['use_story_premise'])
  expect(last.maxOutput).toBe(8192)
  const rows = (await f.boot().view('a')).turns.map(t => t.reply.text)
  expect(rows.at(-1)).toBe('我从巷口走进来。\n\n墙上空了。')
  for (const line of opening) expect(rows.filter(t => t.includes(line))).toHaveLength(1)
})

it.each(['changed', 'duplicate', 'mixed', 'partial'] as const)('does not deliver a %s revision or dispatch more work', async reason => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(full))
  await f.say('写个故事。')
  const first = nativeCall('begin_long_answer', { format: 'text', opening: '改用旁观者来讲。' })
  const last = nativeCall('use_story_premise', { finale: '写完关门的那天。',
    ...(reason !== 'partial' && { leadIn: '隔壁在修表。' }), ...(reason === 'mixed' && { premise: '再写一篇' }) })
  if (reason === 'duplicate') last.id = first.id
  const start = f.model.prepare.mock.calls.length
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [first] }).mockImplementationOnce(async () => {
    if (reason === 'changed') await f.store.control('a', async tx => { tx.account.latestAuthorTurn = 'changed' })
    return { ...receipt(''), calls: [last] }
  })
  await f.say('换视角再来一稿。')
  expect(f.model.prepare.mock.calls.length - start).toBe(2)
  expect(JSON.stringify(await f.boot().view('a'))).not.toContain('写完关门的那天')
})

it('drops only an exact replay of the complete delivered opening before separate plain prose', () => {
  const opening = ['我来改。', '只换视角。']
  const body: Message[] = [{ role: 'system', content: '' },
    { role: 'user', content: '参考资料\n' + JSON.stringify({ 已送达开头: opening }) }]
  const story = { format: 'revision' as const, body, owner: 'a', turn: 'id', epoch: 1, previous: [] }
  const plain = (content: string) => modelReply({ id: 'response', usage: { prompt_tokens: 10, completion_tokens: 30 },
    choices: [{ finish_reason: 'stop', message: { content } }] }, false, undefined, { runtime: { story, action: { kind: 'chat', text: '换视角。' }, version: 1 } }).answer
  const text = '我在巷口等到天黑。'
  expect(plain(opening.join('') + '\n\n---\n\n' + text)).toBe(text)
  for (const kept of [opening[0] + '\n\n' + text, opening.join('') + text, text + '\n\n' + opening.join('')])
    expect(plain(kept)).toBe(kept)
})

it.each([
  ['打给剧场的电话是上午十一点十分。', true],
  ['那通电话改到下午两点半。', true],
  ['打给车站的电话是上午十点四十。', true],
  ['这通电话改到晚上七点二十五，其他不变。', true],
  ['这通电话改到晚上七点六十。', false],
  ['那通电话是下午两点四十。我的电话号码呢？', false],
  ['那通电话改到下午两点半。别查历史。', false],
  ['打给剧场的电话是上午十一点十分。不要记录。', false],
  ['打给剧场的电话是上午十一点十分。还有住址。', false],
  ['这通电话是晚上八点。我的电话是多少？', false],
  ['把我的电话号码抄到稿子上。', false],
  ['她的电话是上午十一点十分。', false],
] as const)('distinguishes time from contact data without relaxing memory privacy in %s', async (detail, visible) => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(full))
  await f.say('写个故事。')
  await f.say('重写上一稿。' + detail)
  const messages = f.model.prepare.mock.calls.at(-1)![0].messages
  expect(messages.some(m => m.content.includes(full))).toBe(visible)
  expect(privateMemory(detail)).toBe(true)
})

it('leaves the original quick turn alone and defers framing a revision to its own writing pass', async () => {
  const f = fixture()
  await f.adopt()
  const story = '他从码头进了城。\n\n' + full + '\n\n天黑时，他把票还给她。'
  f.post.mockResolvedValueOnce(receipt(story))
  await f.say('写一篇。')
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
    nativeCall('begin_long_answer', { opening: ['我把它换成倒叙。', '从还票那一幕往回走。'] }),
  ] }).mockResolvedValueOnce(receipt('他把票还了。'))
  await f.say('把它改成倒叙。')
  const [first, incoming, body] = f.model.prepare.mock.calls.slice(-3).map(([d]) => d)
  const opening = (d: typeof first) => d.tools?.find(t => t.function.name === 'begin_long_answer')?.function.parameters
  expect(opening(first)).toMatchObject({ required: ['format', 'opening'] })
  expect(opening(incoming)).toMatchObject({ required: ['opening'] })
  expect(requestMessages(incoming)[0].content).toContain('只需 opening')
  expect(JSON.parse(requestMessages(first).at(-1)!.content).留给成稿轮).toBe('需要花时间的分析、判断和创作')
  expect(body.messages[0].content).toContain('单次不能扩成惯例')
  expect(incoming.tools?.map(t => t.function.name)).toEqual(first.tools?.map(t => t.function.name))
  expect(incoming.maxOutput).toBe(first.maxOutput)
  expect(facts(incoming.messages[1].content).上版段落定位).toBeUndefined()
  expect(facts(body.messages[1].content).上版段落定位).toMatchObject([
    [1, '他从码头进了城。'], [2, expect.any(String)], [3, '天黑时，他把票还给她。'],
  ])
  expect(body.messages[0].content).not.toContain('虚构创作可在给定条件内发挥')
  expect(body.messages[0].content).not.toContain('把票还给她')
  expect(body.messages.filter(m => m.content.includes(story))).toHaveLength(1)
  expect(body.maxOutput).toBe(8192)
  expect((await f.view()).turns.map(row => row.reply.text)).toContain('他把票还了。')
})

it('keeps the requested action next to its time, separate from a nearby time or quoted material', async () => {
  const f = fixture()
  await f.adopt()
  const arrival = '下午三点排练团进场。'
  const change = '把开演时间改为下午四点一刻。'
  f.post.mockResolvedValueOnce(receipt(arrival + '\n\n' + full + '\n\n观众依次入场。'))
  await f.say('写剧团的故事。')
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
    nativeCall('begin_long_answer', { opening: '从散场往回写。' }),
  ] }).mockResolvedValueOnce(receipt('剧团如期进场。'))
  await f.say('改成倒叙。' + change + '“五点整改地点”只是台词。')
  const [head, body] = f.model.prepare.mock.calls.slice(-2).map(([d]) => d)
  expect(facts(head.messages[1].content).本条时间原句).toBeUndefined()
  const data = facts(body.messages[1].content)
  expect(data.本条时间原句).toEqual([change])
  expect(data.上版时间原句).toEqual([arrival])
  expect(body.messages.at(-1)?.content).toContain('五点整改地点')
  expect(body.messages[0].content).not.toContain('开演时间')
})

it('keeps structured delivery before optional indexes when headroom is tight', () => {
  const messages: Message[] = [
    { role: 'system', content: '按原题写。' },
    { role: 'user', content: '参考资料\n' + JSON.stringify({ 改写参照: '最近完整回复' }) },
    { role: 'assistant', content: '中午十二点。\n\n' + full + '\n\n钟停了。' },
    { role: 'user', content: '改成下午一点。' },
  ]
  const rich = fitRevision(messages, tariff, 7_500_000, true)!
  expect(facts(rich.messages[1].content).上版段落定位).toHaveLength(3)
  const lean = fitRevision(messages, tariff, rich.ceiling - 1, true)!
  expect(lean.tools).toEqual(rich.tools)
  expect(lean.tools).toHaveLength(1)
  expect(lean.maxOutput).toBe(rich.maxOutput)
  expect(facts(lean.messages[1].content).上版段落定位).toBeUndefined()
})

it.each(['她指着木牌，叫我得空去看一眼。', '经理收好表格，叫我有空把文件送去。', '他没带尺子，叫我抽空来量。'])(
  'retains an instruction to the narrator without accepting a name change in %s', async sentence => {
    const f = fixture()
    await f.adopt()
    const text = sentence + '\n\n雨一直下。'
    f.post.mockResolvedValueOnce(receipt(text))
    expect((await f.say('写两句。')).text).toBe(text)
    for (const line of ['以后叫我有空吧。', '我的名字是得空。', '你可以叫我轻舟。']) {
      f.post.mockResolvedValueOnce(receipt(line + '\n\n雨一直下。'))
      expect((await f.say('再试一次。')).text).not.toContain(line)
    }
    expect(f.store.read().account.profile?.name).toBe('小墨')
  })

it('keeps uncertain statements intact in the selected draft, outside the opening and system instructions', async () => {
  const f = fixture()
  await f.adopt()
  const unknown = '他朝我摆了摆手。隔着雨幕，我没听清他答应了没有。'
  const agreed = '他当时明确答应会来。'
  f.post.mockResolvedValueOnce(receipt(full + '\n\n' + agreed))
  await f.say('写一篇文章。')
  f.post.mockResolvedValueOnce(receipt(full + '\n\n' + unknown))
  await f.say('改掉约定。')
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
    nativeCall('begin_long_answer', { opening: ['这次从结尾往前讲。'] }),
  ] }).mockResolvedValueOnce(receipt('雨太大，他说的话我没听清。'))
  await f.say('用最新一篇，倒叙。')
  const [first, body] = f.model.prepare.mock.calls.slice(-2).map(([d]) => d)
  expect(facts(first.messages[1].content).上版待核原段).toBeUndefined()
  const evidence = facts(body.messages[1].content).上版待核原段
  expect(evidence).toContain(unknown)
  expect(evidence).not.toContain(agreed)
  expect(Buffer.byteLength(JSON.stringify(evidence))).toBeLessThanOrEqual(1536)
  expect(body.messages[0].content).not.toContain(unknown)
  expect(body.maxOutput).toBe(8192)
})

it('keeps a revised state distinct from earlier drafts after shortening and a restart', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(full))
  await f.say('写篇修表铺的故事。')
  f.post.mockResolvedValueOnce(receipt(shorter))
  await f.say('压成一句。')
  f.post.mockResolvedValueOnce(receipt(replacement))
  await f.say('只改钟的去向，让它留在墙上。')
  const count = f.model.prepare.mock.calls.length
  f.post.mockResolvedValueOnce({ ...receipt(''), calls: [
    nativeCall('begin_long_answer', { format: 'text', opening: ['我来换个视角。', '从学徒收工那刻写起。'] }),
  ] }).mockResolvedValueOnce(receipt('学徒抬头看见墙上的钟。'))
  const cmd = command({ kind: 'chat', text: '从学徒的视角展开最新一稿。' })
  await f.boot().execute('a', cmd)
  await f.boot().execute('a', cmd)
  const calls = f.model.prepare.mock.calls.slice(count)
  expect(calls).toHaveLength(2)
  for (const [packet] of calls) {
    const messages = requestMessages(packet)
    expect(facts(messages[1].content).改写参照).toBe('最近完整回复')
    expect(messages.filter(m => m.role === 'assistant' && m.content === replacement)).toHaveLength(1)
    expect(messages.some(m => m.content.includes(full))).toBe(false)
    expect(messages[0].content).not.toContain('挂钟')
    expect(packet.maxOutput).toBe(8192)
  }
  expect(calls[0][0].tools).toHaveLength(15)
  expect(calls[1][0].messages.at(-1)?.content).toBe('从学徒的视角展开最新一稿。')
  const delivered = (await f.view()).turns.map(t => t.reply.text)
  for (const text of ['我来换个视角。', '从学徒收工那刻写起。', '学徒抬头看见墙上的钟。'])
    expect(delivered.filter(t => t === text)).toHaveLength(1)
})

it('uses a selected full draft instead of a conflicting later version', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(full))
  const old = command({ kind: 'chat', text: '写篇修表铺的故事。' })
  await f.service.execute('a', old)
  f.post.mockResolvedValueOnce(receipt(replacement))
  await f.say('换个结尾。')
  await f.act({ kind: 'chat', text: '改选中的版本。', replyTo: { turnId: old.id, side: 'ink' } })
  const packet = f.model.prepare.mock.calls.at(-1)![0]
  const data = facts(requestMessages(packet)[1].content)
  expect(data.改写参照).toBe('本条引用')
  expect(data.quote.text).toBe(full)
})

it('keeps a pasted article distinct from a clarification', async () => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt('想用谁的视角？'))
  await f.say(full)
  await f.say('学徒。')
  const [packet] = f.model.prepare.mock.calls.at(-1)!
  expect(facts(packet.messages[1].content).改写参照).toBe('上条用户长文及其回复')
  expect(packet.messages.filter(m => m.role === 'user' && m.content.includes(full))).toHaveLength(1)
})

it('adds no reference or model round to ordinary short chat or a restricted turn', async () => {
  const f = fixture()
  await f.adopt()
  for (const text of ['早哇。', '今天好冷。', '还在下雪呢。']) await f.say(text)
  expect(f.model.prepare.mock.calls).toHaveLength(3)
  for (const [packet] of f.model.prepare.mock.calls) {
    expect(facts(packet.messages[1].content).改写参照).toBeUndefined()
    expect(packet.tools).toHaveLength(15)
  }
  f.post.mockResolvedValueOnce(receipt(full))
  await f.say('写篇修表铺的故事。')
  await f.say('不要查历史，今天只想聊天。')
  const messages = f.model.prepare.mock.calls.at(-1)![0].messages
  expect(facts(messages[1].content).改写参照).toBeUndefined()
  expect(JSON.stringify(messages)).not.toContain('碎玻璃')
})

it('keeps an embedded narrator introduction without accepting a companion rename', async () => {
  const f = fixture()
  await f.adopt()
  const body = '我在山下等了一夜。\n\n我叫夏原，在观象台守夜。凌晨下起了雨。班长赶着回家，叫我找一辆车送他。\n\n值班的同事终于来了。'
  f.post.mockResolvedValueOnce(receipt(body))
  expect((await f.say('写段第一人称的短篇。')).text).toBe(body)
  for (const line of ['我叫夏原。', '我叫夏原，在这里当你的助理。', '我现在叫夏原，在山里守夜。', '我的名字是夏原。', '以后叫我夏原吧。']) {
    f.post.mockResolvedValueOnce(receipt('你好。\n\n' + line + '\n\n昨夜下雨了。'))
    expect((await f.say('接着说。')).text).not.toContain(line)
  }
  expect(f.store.read().account.profile?.name).toBe('小墨')
})

it.each([
  ['别把没亲眼见过的事写成定局。保留上一版的设定。', true],
  ['别把听说的写成亲历。保留上稿设定。', true],
  ['别把传闻写成事实，沿用之前的设定。', true],
  ['不要把旧稿写成日记，沿用之前的设定。', false],
  ['别把我的资料写成故事。保留上稿设定。', false],
  ['别把听说的写成亲历。别看旧稿。', false],
  ['别把历史记录写成故事。', false],
  ['别把听说的写成亲历，禁止读取旧稿。', false],
] as const)('separates a narrative constraint from a read restriction in %s', async (text, allowed) => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(full))
  await f.say('写一段。')
  await f.say(text)
  const messages = f.model.prepare.mock.calls.at(-1)![0].messages
  expect(messages.some(m => m.content.includes(full))).toBe(allowed)
})

it.each(['direct', 'bubble', 'read'])('keeps a narrator at the opening of a %s delivery', async mode => {
  const f = fixture()
  await f.adopt()
  const text = '我叫何夏，在车站值夜。第一趟车要到日出才来。'
  if (mode === 'read') {
    f.studio.library.mockResolvedValue({ facts: { 作品: { 总数: 4 } }, dependencies: [] })
    f.post.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('account_books_count')] })
  }
  f.post.mockResolvedValueOnce(mode === 'bubble' ? { ...receipt(''), calls: [
    nativeCall('assistant_message_send', { text, finish: true }),
  ] } : receipt(text))
  await f.say(mode === 'read' ? '先查作品数再写车站的片段。' : '车站的片段换成第一人称。')
  const rows = (await f.boot().view('a')).turns
  expect(rows.filter(t => t.reply.text === text)).toHaveLength(1)
  expect(f.model.prepare.mock.calls).toHaveLength(mode === 'read' ? 2 : 1)
})
