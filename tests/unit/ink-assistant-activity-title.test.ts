import { describe, expect, it } from 'vitest'
import { modelReply, type ToolCall } from '../../api/lib/ink-assistant/model.js'
import { describeActivity } from '../../api/lib/ink-assistant/activity.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { command, fixture, receipt } from './ink-assistant.fixture.js'
import { expectedFirstTools, nativeCall, queueTools, discover } from './ink-assistant-native.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'

const usage = { prompt_tokens: 12, completion_tokens: 8 }
function toolReply(title: string, ...calls: ToolCall[]) {
  return modelReply({ id: crypto.randomUUID(), usage, choices: [{ finish_reason: 'tool_calls',
    message: { content: '<activity-title>' + title + '</activity-title>', tool_calls: calls } }] }, false)
}

describe('foreground activity titles belong to one accepted operation', () => {
  it('reads only the public title of a metered call on either protocol, without turning it into speech', () => {
    const call = nativeCall('account_books_count')
    const chat = toolReply('统计作品数量', call)
    const output = [
      { type: 'reasoning', content: [{ type: 'output_text', text: '<activity-title>拆解隐藏内容</activity-title>' }] },
      { type: 'message', content: [{ type: 'output_text', text: '[活动标题] 统计作品数量\n其他内容' }] },
      { type: 'function_call', ...call.function, call_id: call.id },
    ]
    const native = modelReply({ id: 'native', usage, status: 'completed', output }, true)
    for (const result of [chat, native]) {
      expect(result).toMatchObject({ activityTitle: '统计作品数量', answer: '', calls: [call], usage: { input: 12, output: 8 } })
    }
    expect(modelReply({ id: 'rejected', usage, status: 'completed', output: [...output, { type: 'refusal' }] }, true))
      .not.toHaveProperty('activityTitle')
    expect(modelReply({ id: 'no-title', usage, status: 'completed', output: [output[0], output[2]] }, true))
      .not.toHaveProperty('activityTitle')
  })

  it('keeps a direct reply a single ordinary answer with the complete first packet', async () => {
    const f = fixture()
    await f.adopt()
    const content = '<activity-title>查找作品</activity-title>\n这句我更喜欢短的。'
    f.post.mockResolvedValueOnce(modelReply({ id: 'chat', usage, choices: [{ finish_reason: 'stop', message: { content } }] }, false))
    expect((await f.say('这两种表达你选哪句？')).text).toBe('这句我更喜欢短的。')
    const first = f.model.prepare.mock.calls[0][0]
    expect(first.tools).toEqual(expectedFirstTools())
    expect(first.maxOutput).toBe(8192)
    expect(first.messages[0].content).toContain('<activity-title>')
    expect(f.post).toHaveBeenCalledOnce()
    expect((await f.view()).turns.at(-1)?.activity).toBeUndefined()
    const literal = '正文示例\n<activity-title>字面标记</activity-title>'
    expect(modelReply({ id: 'literal', usage, choices: [{ finish_reason: 'stop', message: { content: literal } }] }, false).answer).toBe(literal)
  })

  it('allows the other client to see the first bubble and current action during an outstanding read', async () => {
    const f = fixture()
    await f.adopt()
    const question = command({ kind: 'chat', text: '帮我数一数书架上有几部作品。' })
    const lead = '我帮你数一下书架上的作品。'
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    f.post.mockResolvedValueOnce(toolReply('正在统计作品数量', nativeCall('assistant_message_send', { text: lead }), nativeCall('account_books_count')))
      .mockResolvedValueOnce(receipt('一共有三部。'))
    f.studio.library.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return { facts: { 作品: { 总数: 3 } }, dependencies: [] }
    })
    const running = f.service.execute('a', question)
    try {
      await Promise.race([started.promise, running])
      const view = await f.boot().view('a')
      const root = view.turns.find(t => t.id === question.id)
      expect(root?.activity).toMatchObject({ kind: 'books', workTitle: '正在统计作品数量', summary: '正在统计作品数量' })
      expect(root?.activity?.steps.at(-1)).toMatchObject({ state: 'running', title: '正在统计作品数量' })
      expect(view.turns.filter(t => t.modelMessageOf === question.id).map(t => t.reply.text)).toEqual([lead])
      expect(f.post).toHaveBeenCalledOnce()
    } finally { release.resolve(); await running }
    expect(JSON.stringify(await f.boot().view('a'))).not.toMatch(/activity-title|统计作品数量/u)
    expect(f.studio.library).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.store.read().charges).toHaveLength(2)
  })

  it('preserves both independent opening bubbles and shows the action only during the body', async () => {
    const f = fixture()
    await f.adopt()
    const request = command({ kind: 'chat', text: '甲记的是送信，乙记的是取件。帮我对一下两份笔录，给张表。' })
    const opening = ['我来对一下这两份笔录。', '寄和取先分开列。']
    f.post.mockResolvedValueOnce(toolReply('核对收寄时间', nativeCall('begin_long_answer', { format: 'table', opening })))
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    f.post.mockImplementationOnce(async () => { started.resolve(); await release.promise; return receipt('寄信和取件可能不在同一天。') })
    const run = f.service.execute('a', request)
    try {
      await Promise.race([run, started.promise])
      for (const view of [await f.view(), await f.boot().view('a')]) {
        expect(view.turns.filter(t => t.modelMessageOf === request.id).map(t => t.reply.text)).toEqual(opening)
        expect(view.turns.find(t => t.id === request.id)?.activity?.workTitle).toBe('正在核对收寄时间')
      }
      const body = f.model.prepare.mock.calls[1][0]
      expect(body.maxOutput).toBe(8192)
      expect(JSON.stringify(body.messages)).not.toContain('核对收寄时间')
    } finally { release.resolve(); await run }
    expect((await f.view()).turns.some(t => t.activity || t.pending)).toBe(false)
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it.each(['studio', 'delegate'] as const)('links %s confirmation to the readable request, uses the given title only while running', async path => {
    const f = fixture()
    await f.adopt()
    const studio = path === 'studio'
    Object.assign(f.studio, { catalog: async () => [{ name: 'chapter_merge', title: '合并章节', read: false, approval: true }] })
    const text = studio ? '有件事想请写作助手处理，把重复的两个小节合并起来。' : '交给当前会话复查本章的称呼，不要改字。'
    const title = studio ? '整理重复章节' : '复查人物称呼'
    const order = studio ? nativeCall('ink_studio', { action: 'prepare', keyword: 'chapter_merge', current: true })
      : nativeCall('studio_delegate', { current: true, mode: 'review' })
    const request = command({ kind: 'chat', novelId: 'book', sessionId: 'thread', text })
    f.post.mockResolvedValueOnce(toolReply(title, order)).mockResolvedValueOnce(receipt('请核对这次要交办的内容。'))
    const first = await f.service.execute('a', request)
    expect(first.component?.kind).toBe(studio ? 'studio' : 'action')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(JSON.stringify(await f.view())).not.toContain('正在' + title)
    const click = command({ kind: studio ? 'studioConfirm' : 'actionConfirm', offerId: request.id })
    await f.service.execute('a', click)
    const item = async () => (await f.boot().view('a')).turns.find(t => t.id === click.id)?.activity
    expect(await item()).toMatchObject({ requestId: request.id, state: 'running', summary: '已排队，尚未开始' })
    expect((await item())?.workTitle).toBeUndefined()
    f.state.status = 'running'
    await f.boot().status('a', click.id)
    expect(await item()).toMatchObject({ requestId: request.id, workTitle: '正在' + title })
    const responseId = (await item())?.responseId
    expect(responseId).toBeTruthy()
    const speech = (await f.boot().view('a')).turns.find(t => t.id === responseId)
    expect(speech?.reply.links).toContainEqual(expect.objectContaining({ kind: 'session', below: true, sessionId: 'thread' }))
    f.state.status = studio ? 'approval' : 'question'
    await f.boot().status('a', click.id)
    const waiting = await item()
    expect(waiting).toMatchObject({ state: 'attention', needsInput: f.state.status, responseId })
    expect(waiting?.workTitle).toBeUndefined()
    expect(waiting?.steps.map(s => s.title)).toEqual(['已确认委托', '已交给创作会话', studio ? '等待你确认' : '等待你回答'])
    f.state.status = 'done'
    await f.boot().status('a', click.id)
    await f.boot().execute('a', click)
    expect(await item()).toMatchObject({ requestId: request.id, responseId, state: 'done' })
    expect((await item())?.needsInput).toBeUndefined()
    expect((await item())?.workTitle).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(2)
    expect(f.studio.send).toHaveBeenCalledOnce()
    f.state.allowed = false
    expect(await item()).toBeUndefined()
  })

  it('drops a misplaced metadata line without leaking it or treating it as the action', async () => {
    const f = fixture()
    await f.adopt()
    const text = '我帮你点一下书架上的作品。'
    const call = nativeCall('assistant_message_send', { text: '<activity-title>统计作品</activity-title>\n' + text })
    queueTools(f, [[call, nativeCall('account_books_count')]], '三部。')
    await f.say('帮我点一下书架上的作品。')
    const view = await f.view()
    expect(view.turns.filter(t => t.modelMessageOf).map(t => t.reply.text)).toEqual([text])
    expect(JSON.stringify(view)).not.toContain('activity-title')
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('rejects a stale or private label and never uses an unverified answer as a receipt', () => {
    const row: RecordEntry = { epoch: 0, version: 1, phase: 'pending', fingerprint: 'x', work: 'reading',
      workTitle: '核对章节标题', turn: { id: 'id', message: '这是原文', at: '2026-01-01', reply: { text: '写好了' } } }
    const view = () => describeActivity(row, new Set())
    expect(view()?.workTitle).toBe('正在核对章节标题')
    for (const field of ['privateReceipt', 'accountContext', 'communityPrivate', 'hidden', 'followUp'] as const) {
      expect(describeActivity({ ...row, [field]: true }, new Set())?.workTitle).toBeUndefined()
    }
    row.tools = { steps: [], private: true }
    expect(view()?.workTitle).toBeUndefined()
    delete row.tools
    row.work = 'confirming'
    expect(view()?.workTitle).toBeUndefined()
    row.phase = 'unknown'
    expect(view()).toBeUndefined()
  })

  it.each(['统计私有书名', '已完成核对', '核对作品已经完成', '正在思考', '绘制新封面', '核对123', '统计账号密码', '统计书架上所有作品和章节的数量', '统计\u202e作品', '查找用户@example', '<script>'])(
    'drops an unsuitable, unsafe or mismatched title without losing the real state (%s)', workTitle => {
      const row: RecordEntry = { epoch: 0, version: 1, phase: 'pending', fingerprint: 'x', work: 'books', workTitle,
        turn: { id: 'id', message: '查书架', at: '2026-01-01', reply: { text: '' } } }
      expect(describeActivity(row, new Set())).toMatchObject({ summary: '正在查找作品' })
      expect(describeActivity(row, new Set())).not.toHaveProperty('workTitle')
    })
})

describe('progress follows committed cover evidence', () => {
  it.each([false, true])('keeps the verified request through confirmation and later application (direct=%s)', async direct => {
    const f = fixture()
    await f.adopt()
    const book = '海边旧报亭'
    const identity = { id: 'book', title: book, revision: 'fresh', byline: '南隅 著' }
    Object.assign(f.store.gallery, { coverIdentity: async () => identity, permissions: async () => ({ generate: direct ? 'allow' : undefined }) })
    f.store.gallery.books.mockResolvedValue([{ ...identity, public: false, previous: null }])
    const request = command({ kind: 'chat', text: '现在给《海边旧报亭》画一张封面' })
    queueTools(f, [[discover('image_prepare')]])
    f.post.mockResolvedValueOnce(toolReply('绘制海岸封面', nativeCall('image_prepare', {
      shape: 'jacket', source: 'new', intent: 'generate', cover: { book, design: '海岸上留一间旧报亭' },
    })))
    directReview(f, { name: 'image_prepare', args: { book, intent: 'generate' } })
    if (!direct) {
      expect((await f.service.execute('a', request)).component?.kind).toBe('action')
      expect(JSON.stringify(await f.view())).not.toContain('绘制海岸封面')
      expect(f.pictures.draw).not.toHaveBeenCalled()
    }
    const id = direct ? request : command({ kind: 'actionConfirm', offerId: request.id })
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const draw = f.pictures.draw.getMockImplementation()!
    f.pictures.draw.mockImplementationOnce(async (...args) => { started.resolve(); await release.promise; return draw(...args) })
    const run = f.service.execute('a', id)
    const progress = async () => (await f.boot().view('a')).turns.find(t => t.id === id.id)?.activity
    try {
      await Promise.race([started.promise, run])
      const live = await progress()
      expect(live).toMatchObject({ kind: 'cover', workTitle: '正在绘制海岸封面', state: 'running' })
      expect(live?.steps.at(-1)).toMatchObject({ title: '正在绘制海岸封面', state: 'running' })
      expect(live?.steps.map(s => s.title)).toContain('已核对目标作品')
      expect(JSON.stringify(live)).not.toMatch(/已生成|已设为|确认执行|旧报亭|fresh|南隅/u)
      if (!direct) expect(live?.requestId).toBe(request.id)
    } finally { release.resolve(); await run }
    const result = await progress()
    expect(result?.workTitle).toBeUndefined()
    expect(result?.steps.map(s => s.title).slice(-2)).toEqual(['已生成候选封面', '封面已发到对话'])
    expect(f.store.gallery.assign).not.toHaveBeenCalled()
    await f.boot().execute('a', id)
    expect(await progress()).toEqual(result)
    const before = f.post.mock.calls.length
    await f.act({ kind: 'choose-book', applyBound: true, imageId: id.id })
    const applied = await progress()
    expect(applied?.summary).toBe('已设为作品封面')
    expect(applied?.steps.filter(s => s.title === '已设为作品封面')).toHaveLength(1)
    expect(f.pictures.draw).toHaveBeenCalledOnce()
    expect(f.store.gallery.assign).toHaveBeenCalledOnce()
    expect(f.post).toHaveBeenCalledTimes(before + 1)
    f.state.allowed = false
    expect(await progress()).toBeUndefined()
  })
})
