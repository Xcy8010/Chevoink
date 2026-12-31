import { memoryReview, workNote } from './ink-assistant-memory.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { describe, it, expect } from 'vitest'
import { fixture, origin, address, receipt, target } from './ink-assistant.fixture.js'
import { paidCaps, day, cost } from '../../api/lib/ink-assistant/allowance.js'
import { finalCopy } from '../../api/lib/ink-assistant/results.js'
import { minimumChat, modelReply, readMeter } from '../../api/lib/ink-assistant/model.js'

describe('real Studio and companion boundaries', () => {
  it('reports real task states without speaking on behalf of the companion', async () => {
    const f = fixture()
    await f.adopt()
    const runId = 'watched-run'
    await f.store.locked('a', async ({ account }) => {
      account.agreements.push({ kind: 'watch', id: 'task-watch', novelId: target.novelId, text: target.title,
        follow: { runId, sessionId: target.sessionId, next: origin, interval: 30000 } })
    })
    const title = '第 **三** 章'
    const current = { runId, target: { ...target, title } }
    for (const [kind, expected] of [['approval', '待确认'], ['question', '有问题待回答'], ['done', '已完成']] as const) {
      f.studio.taskState.mockResolvedValueOnce(kind === 'done' ? { ...current, state: 'done' }
        : { ...current, state: 'live', waiting: { key: kind, kind } })
      expect(await f.boot().due()).toHaveLength(1)
      expect((await f.view()).turns.at(-1)?.reply).toMatchObject({ text: '「' + title + '」' + expected + '。', plain: true,
        component: { kind: 'session', sessionId: target.sessionId, novelId: target.novelId } })
      f.state.now += 180000
    }
    expect(await f.boot().due()).toEqual([])
    expect(f.post).not.toHaveBeenCalled()
  })

  it('keeps literal reminder data and emits a single settings receipt for each direct operation', async () => {
    const f = fixture()
    await f.adopt()
    const text = '检查 **第 1 章**'
    const due = new Date(origin + 3600000).toISOString()
    const reminder = await f.act({ kind: 'remind', due, zone: 'UTC', text })
    expect(reminder).toMatchObject({ plain: true, component: { kind: 'reminder', text, due, zone: 'UTC' } })
    expect(reminder.text).toContain('提醒已设置')
    expect(reminder.text).toContain(text)
    const { agreements, version } = f.store.read().account
    expect((await f.act({ kind: 'cancel', agreementId: agreements[0].id, version })).text).toBe('提醒已取消。')
    expect(f.post).not.toHaveBeenCalled()
  })
  it('checks the Studio identity before both typed and direct effects, allowing private chat', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.access.mockResolvedValue({ text: '请验证手机号' })
    for (const text of ['画一只可爱的小狗', '联网搜索青岛海潮', '交给当前创作会话 查一下天气']) {
      expect((await f.say(text, 'book')).text).toContain('验证')
    }
    expect((await f.act({ kind: 'delegate', ...address, text: '改一下标题' })).text).toContain('验证')
    expect(f.studio.send).not.toHaveBeenCalled()
    expect(f.pictures.draw).not.toHaveBeenCalled()
    expect(f.studio.check).not.toHaveBeenCalled()
    await f.say('最近还好吗')
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('does not submit to the paid queue when access changed before admission', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.access.mockResolvedValueOnce(null).mockResolvedValueOnce({ text: '请先验证手机号' })
    expect((await f.act({ kind: 'search', ...address, query: '青岛潮汐' })).text).toContain('验证')
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it.each(['记住：本书设定：陈伯是凶手', '记一下：人物关系：陈伯是凶手', '记住：作品设定：陈伯：陈伯是凶手'])(
    'cannot turn an explicit work decision into a personal memory %s', async text => {
      const f = fixture()
      await f.adopt()
      memoryReview(f, workNote('人物关系', '陈伯是凶手'))
      queueTools(f, [[discover('assistant_memory_save')], [nativeCall('assistant_memory_save', {
        book: '雾港来信', label: '人物关系', value: '陈伯是凶手',
      })]])
      await f.say(text, 'book')
      expect(f.store.read().account.notes).toMatchObject([{ scope: { kind: 'work', novelId: 'book' } }])
      await f.say('一起聊聊吧')
      expect(JSON.stringify(f.model.prepare.mock.calls.at(-1))).not.toContain('凶手')
      const g = fixture()
      await g.adopt()
      queueTools(g, [[discover('assistant_memory_save')], [nativeCall('assistant_memory_save', {
        book: '未指定', label: '人物关系', value: '陈伯是凶手',
      })]], '是哪本书？')
      expect((await g.say(text)).text).toContain('哪本')
      expect(g.store.read().account.notes).toHaveLength(0)
    })
  it('reserves only spendable budgets and locks a non-spendable remainder for 24 hours', async () => {
    const f = fixture()
    await f.adopt()
    await f.store.locked('a', async ({ account }) => {
      account.budget.paid = [{ value: paidCaps.plus - minimumChat - 16_000, until: origin + 100_000 }]
    })
    f.post.mockResolvedValueOnce({ ...receipt(), usage: { input: 950, output: 110, read: 0, hourWrite: 0, shortWrite: 0 } })
    await f.say('你好')
    expect(f.store.read().charges).toMatchObject([{ price: 30_000 }])
    f.state.now += 100_001
    expect((await f.say('你好')).component).toMatchObject({ kind: 'limit', availableAt: new Date(origin + day).toISOString() })
    expect(f.post).toHaveBeenCalledOnce()
    f.state.plan = 'pro69'
    await f.say('看一下这个')
    expect(f.post).toHaveBeenCalledTimes(2)
  })
  it('does not purchase proactive analysis or start Studio work when only a remainder is left', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'watch', novelId: 'book', text: '灯塔的变化' })
    f.state.plan = 'free'
    f.policy.trial = 20
    await f.service.observe('a', { chapterId: 'chapter-2', novelId: 'book', savedAt: origin, reason: 'watched', epoch: 0 })
    expect(f.post).not.toHaveBeenCalled()
    expect((await f.say('联网搜索青岛海潮', 'book')).component?.kind).toBe('limit')
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('does not switch a lost explicit session to an unrelated search target', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('web_search')], [nativeCall('web_search', { current: true, query: '潮汐' })]], '这个会话已经失效。')
    const reply = await f.act({ kind: 'chat', text: '联网查一下潮汐', novelId: 'book', sessionId: 'gone' })
    expect(reply.text).toContain('会话')
    expect(reply.component).toBeUndefined()
    expect(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1)?.content).toContain('failed')
    expect(f.studio.send).not.toHaveBeenCalled()
  })
  it('keeps waiting for approval until the original run produces a result, with a single nudge', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'search', ...address, query: '潮汐' })
    const id = (await f.view()).turns.at(-1)!.id
    const before = (await f.view()).inbox.received
    f.state.status = 'approval'
    await Promise.all([f.boot().status('a', id), f.service.status('a', id)])
    const waiting = await f.view()
    expect(waiting.inbox.received).toBe(before + 1)
    expect(waiting.turns.filter(t => t.activity)).toHaveLength(1)
    expect(waiting.turns.at(-1)?.reply.text).toContain('确认')
    expect(await f.service.notification('a', waiting.turns.at(-1)!.id, false, false)).toBeTruthy()
    f.state.status = 'running'
    await f.service.status('a', id)
    expect(await f.service.notification('a', waiting.turns.at(-1)!.id, false, false)).toBeNull()
    f.state.status = 'done'
    f.studio.result.mockResolvedValue({ sources: [{ title: '海洋', url: 'https://example.com' }] })
    await f.service.status('a', id)
    const final = await f.view()
    expect(final.inbox.received).toBe(before + 2)
    expect(final.turns.at(-1)?.reply.component).toMatchObject({ kind: 'task', status: 'done', result: { sources: [{ title: '海洋' }] } })
    expect(final.turns.filter(t => t.activity)).toHaveLength(1)
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
  it('rechecks the exact request before alerting and handles consecutive questions', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'delegate', ...address, text: '核对前文' })
    const id = (await f.view()).turns.at(-1)!.id
    f.studio.inspect.mockResolvedValue({ kind: 'approval', key: 'q1' })
    await f.service.status('a', id)
    const first = (await f.view()).turns.at(-1)!.id
    expect(first).not.toBe(id)
    expect(await f.service.notification('a', first, false, false)).toBeTruthy()
    f.studio.inspect.mockResolvedValue({ kind: 'question', key: 'q2' })
    expect(await f.service.notification('a', first, false, false)).toBeNull()
    await f.service.status('a', id)
    const next = await f.view()
    const second = next.turns.at(-1)!
    expect(second.id).not.toBe(first)
    expect(second.reply.text).toContain('问题')
    await f.service.status('a', id)
    expect((await f.view()).inbox).toEqual(next.inbox)
    f.studio.inspect.mockResolvedValue('running')
    expect(await f.service.notification('a', second.id, false, false)).toBeNull()
    expect(f.studio.send).toHaveBeenCalledOnce()
  })
  it.each(['剩余 42 Credits', 'runId 为 abc123，web_search running', '剩余 18 条消息', 'web_search running', 'runId=abc123，web_search: running，剩余额度 42 Credits', '剩余用量约 **30** 次', '工具调用：绘制封面',
    '剩余额度还有一百点', '回复里出现了 modelConfigId: x'])('does not expose private mechanics in prose %#', text => {
    const answer = modelReply({ id: 'accepted', usage: { input_tokens: 100, output_tokens: 80 },
      choices: [{ finish_reason: 'stop', message: { content: text } }] }, false)
    expect(answer).toMatchObject({ receipt: 'accepted', answer: '', usage: { input: 100, output: 80 } })
    expect(finalCopy([{ type: 'text', text }])).toBeUndefined()
  })
  it('separates an oversized request from complete exhaustion', async () => {
    const f = fixture()
    await f.adopt()
    f.state.plan = 'free'
    f.policy.trial = 220_000
    expect((await f.say('甲'.repeat(1700))).component?.kind).not.toBe('limit')
    await f.say('好')
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('prices a consistent pair of hit and miss token counts, even without nested details', () => {
    const u = readMeter({ prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 90, prompt_cache_miss_tokens: 10 })
    expect(cost(fixture().state.tariff!, u)).toBe(480)
  })
  it.each([{ input_tokens: 101 }, { output_tokens: 5 }, { prompt_cache_hit_tokens: 70, prompt_cache_miss_tokens: 29 },
    { prompt_cache_hit_tokens: 23, prompt_tokens_details: { cached_tokens: 20 } }])('keeps inconsistent billing evidence pending %#', bad => {
    expect(() => readMeter({ prompt_tokens: 100, completion_tokens: 1, ...bad })).toThrow()
  })
})
