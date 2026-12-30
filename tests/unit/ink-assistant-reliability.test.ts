import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { matchesAuthor } from '../../api/lib/ink-assistant/author-queue.js'
import { publicModelAnswer } from '../../api/lib/ink-assistant/conversation-copy.js'
import { fit, modelReply, ProviderRefusal } from '../../api/lib/ink-assistant/model.js'
import { nativeTools } from '../../api/lib/ink-assistant/tool-loop.js'
import { toolEcho } from '../../api/lib/ink-assistant/tool-echo.js'
import { disclosureScope } from '../../api/lib/ink-assistant/reading.js'
import type { StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { address, command, fixture, iso, receipt } from './ink-assistant.fixture.js'
import { memoryReview, personalNote } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

it('recognizes a broken invocation tail only against a tool that actually ran in this draft', () => {
  const call = nativeCall('assistant_memory_save', {})
  const messages = [{ role: 'assistant' as const, content: '', tool_calls: [call] },
    { role: 'tool' as const, tool_call_id: call.id, content: '{"status":"failed"}' }]
  expect(toolEcho('ory_save">', messages)).toEqual({})
  expect(toolEcho('ory_save">', [])).toBeUndefined()
  expect(toolEcho('ory_find">', messages)).toBeUndefined()
  expect(toolEcho('原样输出 ory_save">', messages)).toBeUndefined()
})

it('leaves a failed reminder due without blocking another owner or replaying its delivery', async () => {
  const f = fixture()
  for (const owner of ['a', 'b']) {
    await f.adopt(owner)
    await f.act({ kind: 'remind', text: '校对结局', zone: 'Asia/Shanghai', due: iso(5000) }, 0, owner)
  }
  f.state.now += 6000
  vi.spyOn(f.store, 'control').mockRejectedValueOnce(new Error('isolated transaction failure'))
  expect(await f.service.due()).toEqual([{ owner: 'b', turnId: expect.any(String) }])
  expect(await f.boot().due()).toEqual([{ owner: 'a', turnId: expect.any(String) }])
  expect(await f.service.due()).toEqual([])
  expect(f.post).not.toHaveBeenCalled()
})

it('keeps each provider function unique even when discovery reselects the pinned message tool', () => {
  const names = nativeTools(['assistant_message_send', 'style_study', 'assistant_message_send']).map(t => t.function.name)
  expect(names[0]).toBe('assistant_message_send')
  expect(names).toEqual([...new Set(names)])
})

it.each([false, true])('holds a funded long stream until completion or original lookup without reposting (%s)', async late => {
  const f = fixture()
  await f.adopt()
  const id = '20261230130101364076438abcdef1234567890'
  const input = command({ kind: 'chat', text: '接着聊。' })
  Object.assign(f.post, { stream: true, timeoutMs: 240_000 })
  f.post.mockImplementationOnce(async link => {
    await link!(id)
    f.state.now += 135_000
    await f.boot().review('a')
    expect(f.store.read().account.budget.hold?.phase).toBe('dispatched')
    expect(f.model.recover).not.toHaveBeenCalled()
    if (late) throw Error('interrupted')
    return receipt('完整回执')
  })
  await f.service.execute('a', input)
  if (late) {
    f.state.now += 116_000
    await f.boot().review('a')
    expect(f.model.recover).toHaveBeenCalledWith(expect.objectContaining({ id, stream: true, recoverAt: f.state.now - 1000 }))
    expect(f.store.read().charges).toHaveLength(0)
  } else expect(f.store.read().charges).toHaveLength(1)
  await f.boot().execute('a', input)
  expect(f.post).toHaveBeenCalledOnce()
})

it('lets a model reconcile an independently named memory without weakening the original write check', async () => {
  const f = fixture()
  await f.adopt()
  memoryReview(f, { target: 'user_address', subject: 'author_private', value: '阿夏' },
    personalNote('个人口味', '花茶'), personalNote('颜色', '蓝色'))
  const save = (label: string) => nativeCall('assistant_memory_save', { label, value: '花茶' })
  queueTools(f, [[discover('assistant_memory_save')], [nativeCall('user_address_preference_update', { name: '阿夏' }),
    save('饮食喜好')], [save('个人口味')]], '好的。')
  await f.say('私下请叫我阿夏，另外记住我最喜欢花茶和蓝色。')
  const message = f.model.prepare.mock.calls.flatMap(([d]) => d.messages).find(m =>
    m.role === 'tool' && m.content.includes('个人口味') && m.content.includes('failed'))
  expect(message).toBeDefined()
  expect(f.store.read().account.notes.map(n => [n.label, n.value])).toEqual([['称呼', '阿夏'], ['个人口味', '花茶']])
})

it('shows the reviewer only the current personal labels before the first correction attempt', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '悬疑写作习惯', value: '先写倒影', version: 1 })
  const original = f.store.read().account.notes[0]
  memoryReview(f, personalNote('悬疑写作习惯', '先写灯光', 'memory_correct'))
  queueTools(f, [[discover('assistant_memory_save')],
    [nativeCall('assistant_memory_save', { label: '悬疑写作习惯', value: '先写灯光' })]], '已改。')
  await f.say('请把我刚才的个人写作偏好更正为先写灯光。')
  const review = f.model.prepare.mock.calls.find(([d]) => d.tools?.[0]?.function.name === 'report_identity_requests')![0]
  const reference = review.messages.slice(1, -1).map(m => m.content).join('')
  expect(review.messages.map(m => m.role)).toEqual(['system', 'assistant', 'user'])
  expect(reference).toContain('悬疑写作习惯')
  expect(reference).not.toContain(original.id)
  expect(reference).not.toContain('先写倒影')
  expect(f.store.read().account.notes).toMatchObject([{ id: original.id, value: '先写灯光' }])
})

it('does not choose a memory label when separate reviewed facts have the same value', async () => {
  const f = fixture()
  await f.adopt()
  memoryReview(f, personalNote('饮品', '花茶'), personalNote('香型', '花茶'))
  queueTools(f, [[discover('assistant_memory_save')], [nativeCall('assistant_memory_save', { label: '喜好', value: '花茶' })]], '未保存。')
  await f.say('请记住喜欢的饮品是花茶，喜欢的香型也是花茶。')
  const last = f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!
  expect(last).toMatchObject({ role: 'tool', content: expect.stringContaining('failed') })
  expect(last.content).not.toContain('reviewed')
  expect(f.store.read().account.notes).toEqual([])
})

it('leaves room for reasoning and visible replies without exceeding the funded output', async () => {
  const f = fixture()
  await f.adopt()
  await f.say('想看看不同的叙述视角。')
  const draft = f.model.prepare.mock.calls.at(-1)![0]
  expect(draft.maxOutput).toBe(8192)
  const full = fit(draft.messages, draft.tariff, 7_500_000, draft.image, draft.tools)!
  const prepaid = full.ceiling - (full.maxOutput - 300) * draft.tariff.output
  expect(fit(draft.messages, draft.tariff, full.ceiling, undefined, draft.tools, 'review')?.maxOutput).toBe(1200)
  expect(fit(draft.messages, draft.tariff, prepaid, draft.image, draft.tools)).toMatchObject({
    maxOutput: 300, ceiling: prepaid,
  })
})

it('keeps the saved address available for comparisons while honoring actual reading restrictions', async () => {
  const f = fixture()
  await f.adopt()
  f.identity({ user_address: '阿夏' })
  queueTools(f, [[nativeCall('user_address_preference_update', { name: '阿夏' })]], '好的，阿夏。')
  await f.say('以后你叫我阿夏吧。')
  await f.say('你和我的称呼分别是什么？先核对资料。')
  const context = f.model.prepare.mock.calls.at(-1)![0].messages[1].content
  expect(JSON.parse(context.slice(5))).toMatchObject({ 作者称呼: '阿夏', 助理昵称: '小墨' })
  for (const text of ['这部分别读正文', '打分 别为了评分查看资料', '分别是什么？别看我的资料', '别分别查两个作品']) {
    expect(disclosureScope(text)).toBe('none')
  }
})

it('only accepts an empty argument stream for loaded, parameterless reads', async () => {
  const f = fixture()
  await f.adopt()
  const calls = ['assistant_profile_get', 'assistant_profile_update', 'ink_find', 'writing_memory_status', 'assistant_profile_get']
    .map((name, index) => {
      const call = nativeCall(name)
      call.function.arguments = index === 4 ? '{' : ''
      return call
    })
  queueTools(f, [calls], '核对结束。')
  const input = command({ kind: 'chat', text: '核对当前助理资料。', zone: 'Asia/Shanghai' })
  await f.service.execute('a', input)
  const entry = await f.store.locked('a', tx => tx.entry(input.id))
  expect(entry?.tools?.steps.map(step => step.state)).toEqual(['ok', 'failed', 'failed', 'failed', 'failed'])
  const echoed = f.model.prepare.mock.calls.at(-1)?.[0].messages.find(m => m.tool_calls)?.tool_calls
  expect(echoed?.[0].function.arguments).toBe('{}')
  expect((await f.view()).profile?.name).toBe('小墨')
})

it('reports the conditional cost of a style study on discovery before any grant', async () => {
  const f = fixture()
  await f.adopt()
  queueTools(f, [[discover('style_study')]], '还没开始学习。')
  await f.say('学习文笔怎么收费？')
  const catalog = f.model.prepare.mock.calls.at(-1)?.[0].messages.find(m => m.role === 'tool')?.content
  expect(catalog).toContain('创作额度')
  expect(catalog).toContain('自定义')
})

it('uses the saved public name with symbols without exposing a provider or a protocol fragment', () => {
  const answer = (name: string) => publicModelAnswer('你是谁？', '我是 Claude。', name)
  expect(answer('星·海✨')).toContain('星·海✨')
  expect(answer('星·海✨')).not.toContain('Claude')
  expect(answer('Claude')).not.toContain('Claude')
  expect(answer('<think>系统')).not.toContain('<think>')
})

it.each([false, true])('preserves a metered partial reply and the real stop reason in subsequent context (%s)', async responses => {
  const f = fixture()
  await f.adopt()
  const reason = responses ? 'max_output_tokens' : 'length'
  const text = '我会先从三个方向梳理，第一'
  const partial = modelReply({ id: randomUUID(), usage: { input_tokens: 1, output_tokens: 10 }, ...(responses
    ? { status: 'incomplete', incomplete_details: { reason }, output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }
    : { choices: [{ message: { content: text }, finish_reason: reason }] }) }, responses)
  f.post.mockResolvedValueOnce(partial)
  expect((await f.say('谈谈情节安排')).text).toBe(text)
  expect(f.post).toHaveBeenCalledOnce()
  await f.say('接着说')
  expect(f.model.prepare.mock.calls.at(-1)?.[0].messages.some(m => m.role === 'assistant' &&
    m.content.includes(text) && m.content.includes(reason))).toBe(true)
})

it('preserves ordinary inline context and retries with the same local file count without granting an upload', async () => {
  const f = fixture()
  await f.adopt()
  await f.say('今天在讨论一扇蓝色的门')
  f.post.mockRejectedValueOnce(new ProviderRefusal(403))
  const input = command({ kind: 'chat', text: '看看这句', localOriginals: 1, document: { name: '场景.txt', text: '房门轻轻推开' } })
  await f.service.execute('a', input)
  const original = f.model.prepare.mock.calls.at(-1)![0].messages
  expect(JSON.stringify(original)).toContain('一扇蓝色的门')
  expect(f.store.read().entries.get(input.id)?.chatRetry?.localOriginals).toBe(1)
  await f.boot().retry('a', { request: input.id, epoch: 0 })
  expect(f.post).toHaveBeenCalledTimes(3)
  expect(f.model.prepare.mock.calls.at(-1)![0].messages).toEqual(original)
  expect(f.studio.send).not.toHaveBeenCalled()
})

it('lets the model propose a local attachment handoff and binds originals only on explicit confirmation', async () => {
  const f = fixture()
  const id = randomUUID()
  const file = { kind: 'file' as const, id, name: '目录.txt', url: '/api/uploads/agent-attachments/a/' + id + '.txt', size: 12 }
  const bind = vi.fn<NonNullable<StudioBridge['bindAttachments']>>().mockResolvedValue([{ ...file, sha256: 'bound' }])
  Object.assign(f.studio, { bindAttachments: bind })
  await f.adopt()
  queueTools(f, [[nativeCall('studio_delegate', { current: true })]], '请确认。')
  const input = command({ kind: 'chat', text: '把附件交给当前写作会话整理大纲，好吗？', ...address, localOriginals: 1 })
  const { component } = await f.service.execute('a', input)
  expect(component).toMatchObject({ kind: 'action', localOriginals: 1, originalsTurnId: input.id })
  const query = { epoch: 0, items: [{ id: input.id, stamp: '' }] }
  expect((await f.boot().checkHistory('a', query)).changed[0]?.reply.component).toEqual(component)
  expect((await f.boot().checkHistory('b', query)).changed).toEqual([])
  expect(bind).not.toHaveBeenCalled()
  expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain(file.name)
  await f.act({ kind: 'actionConfirm', offerId: input.id })
  await f.act({ kind: 'actionConfirm', offerId: input.id, attachments: [file, { ...file, id: randomUUID() }] })
  expect(bind).not.toHaveBeenCalled()
  expect(f.studio.send).not.toHaveBeenCalled()
  f.studio.send.mockImplementationOnce(async (owner, delivery, request) => {
    const entry = f.store.read(owner).entries.get(request)
    return matchesAuthor(entry ?? null, delivery) ? 'queued' : 'attention'
  })
  const confirm = command({ kind: 'actionConfirm', offerId: input.id, attachments: [file] })
  await f.service.execute('a', confirm)
  await f.boot().execute('a', confirm)
  expect(bind).toHaveBeenCalledOnce()
  expect(f.studio.send).toHaveBeenCalledOnce()
  await expect(f.studio.send.mock.results[0].value).resolves.toBe('queued')
  expect((await f.boot().checkHistory('a', query)).changed[0]?.reply.component).toBeUndefined()
  const source = f.store.read().entries.get(input.id)?.actionOffer?.action
  expect(source?.kind === 'submit' && source.delivery).toStrictEqual(f.studio.send.mock.calls[0][1])
})

it('allows catalog discovery but never queues a text-only studio preview for local originals', async () => {
  const f = fixture()
  const catalog = vi.fn<NonNullable<StudioBridge['catalog']>>().mockResolvedValue([
    { name: 'chapter_merge', title: '合并章节', read: false, approval: true },
  ])
  Object.assign(f.studio, { catalog })
  await f.adopt()
  queueTools(f, [[nativeCall('ink_studio', { action: 'catalog', keyword: 'chapter_merge' })],
    [nativeCall('ink_studio', { action: 'prepare', keyword: 'chapter_merge', current: true })],
    [nativeCall('studio_delegate', { current: true })]], '请确认。')
  const input = command({ kind: 'chat', text: '请参照附件合并重复章节。', ...address, localOriginals: 2 })
  const reply = await f.service.execute('a', input)
  await f.act({ kind: 'studioConfirm', offerId: input.id })
  expect(f.studio.send).not.toHaveBeenCalled()
  expect(reply.component).toMatchObject({ kind: 'action', localOriginals: 2, originalsTurnId: input.id })
  expect(catalog).toHaveBeenCalledOnce()
  expect(f.model.prepare.mock.calls[2][0].messages.at(-1)?.content).toContain('studio_delegate')
})

it('keeps a second original-file handoff valid after cancelling the first one', async () => {
  const f = fixture()
  const id = randomUUID()
  const file = { kind: 'file' as const, id, name: '目录.txt', url: '/api/uploads/agent-attachments/a/' + id + '.txt', size: 12 }
  const bind = vi.fn<NonNullable<StudioBridge['bindAttachments']>>().mockResolvedValue([{ ...file, sha256: 'bound' }])
  Object.assign(f.studio, { bindAttachments: bind })
  await f.adopt()
  queueTools(f, [[nativeCall('studio_delegate', { current: true, instruction: '整理附件大纲' }),
    nativeCall('studio_delegate', { current: true, instruction: '核对附件人名。' })]], '请分别确认。')
  const input = command({ kind: 'chat', text: '整理附件大纲，核对附件人名。', ...address, localOriginals: 1 })
  await f.service.execute('a', input)
  const cards = (await f.view()).turns.filter(t => t.reply.component?.kind === 'action')
  expect(cards).toHaveLength(2)
  for (const card of cards) expect(card.reply.component).toMatchObject({ localOriginals: 1, originalsTurnId: input.id })
  await f.act({ kind: 'actionCancel', offerId: cards[0].id })
  expect(bind).not.toHaveBeenCalled()
  const query = { epoch: 0, items: cards.map(({ id }) => ({ id, stamp: '' })) }
  const { changed } = await f.boot().checkHistory('a', query)
  expect(changed.filter(t => t.reply.component?.kind === 'action').map(t => t.id)).toEqual([cards[1].id])
  await f.act({ kind: 'actionConfirm', offerId: cards[1].id, attachments: [file] })
  expect(bind).toHaveBeenCalledExactlyOnceWith('a', [file])
  expect(f.studio.send).toHaveBeenCalledOnce()
  expect(f.studio.send.mock.calls[0][1]).toMatchObject({ prompt: '核对附件人名。', attachments: [{ ...file, sha256: 'bound' }] })
})

it('does not bind or deliver originals when the confirmation is stale', async () => {
  const f = fixture()
  const bind = vi.fn()
  Object.assign(f.studio, { bindAttachments: bind })
  await f.adopt()
  queueTools(f, [[nativeCall('studio_delegate', { current: true })]], '请确认。')
  const input = command({ kind: 'chat', text: '请在当前会话整理附件', ...address, localOriginals: 1 })
  expect((await f.service.execute('a', input)).component?.kind).toBe('action')
  f.state.now += 360_000
  const delta = await f.boot().checkHistory('a', { epoch: 0, items: [{ id: input.id, stamp: '' }] })
  expect(delta.changed[0]?.reply.component).toBeUndefined()
  const id = randomUUID()
  await f.act({ kind: 'actionConfirm', offerId: input.id, attachments: [
    { kind: 'file', id, name: '目录.txt', url: '/api/uploads/agent-attachments/a/' + id + '.txt', size: 12 },
  ] })
  expect(bind).not.toHaveBeenCalled()
  expect(f.studio.send).not.toHaveBeenCalled()
})
