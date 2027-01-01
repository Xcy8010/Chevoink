import { describe, expect, it, vi } from 'vitest'
import { command, fixture, iso, origin, receipt } from './ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { relativeReminderDue } from '../../api/lib/ink-assistant/schedule-clock.js'

describe('ordinary autonomous one-off reminders', () => {
  it.each(['五分钟后叫我', '过五分钟喊我一声', 'In five minutes, let me know.'])('creates and delivers %s directly once', async text => {
    const f = fixture()
    await f.adopt()
    const request = command({ kind: 'chat', text, zone: 'Asia/Shanghai' })
    queueTools(f, [[discover('reminder_create')], [nativeCall('reminder_create', { afterSeconds: 300 })]], '好')
    const answer = await f.service.execute('a', request)
    expect(answer.component).toMatchObject({ kind: 'reminder', text: '时间到啦', due: iso(300000), zone: 'Asia/Shanghai' })
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'remind', due: origin + 300000, text: '时间到啦' }])
    expect(f.review).not.toHaveBeenCalled()
    expect(await f.service.execute('a', request)).toEqual(answer)
    f.state.now = origin + 300000 - 1
    expect(await f.service.due()).toEqual([])
    f.state.now++
    const arrivals = (await Promise.all([f.boot().due(), f.service.due()])).flat()
    expect(arrivals).toHaveLength(1)
    expect((await f.view()).turns.find(t => t.id === arrivals[0].turnId)?.reply.text).toBe('时间到啦。')
  })
  it('keeps previous assistant reactions and real reminder arrivals without reviving an agreement', async () => {
    const f = fixture()
    await f.adopt()
    const first = command({ kind: 'chat', text: '五分钟后叫我', zone: 'Asia/Shanghai' })
    queueTools(f, [[discover('reminder_create')], [nativeCall('reminder_create', { afterSeconds: 300 })]], '五分钟后喊你。')
    await f.service.execute('a', first)
    f.state.now += 420_000
    const [arrival] = await f.service.due()
    await f.store.locked('a', async tx => {
      const row = (await tx.entry(arrival.turnId))!
      delete row.context
      await tx.save(row)
    })
    f.state.now += 85 * 60_000
    f.post.mockResolvedValueOnce(receipt('😘'))
    await f.say('😍')
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages.at(-1)).toEqual({ role: 'user', content: '😍' })
    expect(messages).toContainEqual({ role: 'assistant', content: '[' + iso(420_000) + '，定时提醒已发送] 时间到啦。' })
    expect(f.store.read().account.agreements).toEqual([])
    await f.say('你好')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages).toContainEqual({ role: 'assistant', content: '[对用户消息的表情回应] 😘' })
  })

  it.each(['no delivery', 'no archive', 'other scope', 'memory disabled'] as const)('does not recall reminder rows outside legitimate history: %s', async mode => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('reminder_create')], [nativeCall('reminder_create', { afterSeconds: 300 })]], '好的。')
    await f.say('五分钟后叫我')
    f.state.now += 420_000
    const [arrival] = await f.service.due()
    await f.store.locked('a', async tx => {
      const row = (await tx.entry(arrival.turnId))!
      delete row.context
      if (mode === 'no delivery') delete row.replySequence
      if (mode === 'no archive') row.noArchive = true
      if (mode === 'other scope') row.scope = 'other-book'
      if (mode === 'memory disabled') tx.account.assistantMemoryDisabled = true
      await tx.save(row)
    })
    await f.say('你好')
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.some(m => m.role === 'assistant' && m.content.includes('定时提醒已发送'))).toBe(false)
    expect(f.store.read().account.agreements).toEqual([])
  })

  it('uses the trusted original instant and real civil zone across a clock change', () => {
    expect(relativeReminderDue('2026-03-08T01:59:00-05:00', 300, 'America/New_York')).toEqual({
      due: '2026-03-08T07:04:00.000Z', zone: 'America/New_York',
    })
    expect(relativeReminderDue(iso(0), 1800)).toEqual({ due: iso(1800000), zone: 'UTC' })
    expect(relativeReminderDue(iso(0), -1)).toBeUndefined()
  })
  it('preserves a supplied reminder subject without executing its content', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('reminder_create')], [nativeCall('reminder_create', { afterSeconds: 300, text: '喝水' })]], '好')
    expect((await f.say('五分钟后提醒我喝水')).component).toMatchObject({ kind: 'reminder', text: '喝水', due: iso(300000) })
    expect(f.review).not.toHaveBeenCalled()
  })
  it('does not accept contradictory relative and absolute fields', async () => {
    const f = fixture()
    await f.adopt()
    queueTools(f, [[discover('reminder_create')], [nativeCall('reminder_create', { afterSeconds: 300, due: iso(10000), zone: 'Asia/Shanghai' })]], '需要核对')
    await f.say('五分钟后叫我')
    expect(f.store.read().account.agreements).toEqual([])
  })
})

describe('autonomous private blank novel', () => {
  it('suggests a temporary title, preserves actual genre and only creates once', async () => {
    const f = fixture()
    await f.adopt()
    const createBlankBook = vi.fn().mockResolvedValue({ kind: 'created', book: { novelId: 'book', title: '云荒纪', genre: '玄幻' } })
    Object.assign(f.studio, { createBlankBook })
    const request = command({ kind: 'chat', text: '帮我创建一本玄幻类型的小说' })
    queueTools(f, [[discover('novel_blank_create')], [nativeCall('novel_blank_create', { title: '云荒纪', titleSource: 'suggested', genre: '玄幻' })]], '好')
    const reply = await f.service.execute('a', request)
    expect(reply.links).toContainEqual({ kind: 'book', title: '云荒纪', novelId: 'book', label: '打开《云荒纪》 · 玄幻' })
    expect(reply.text).toBe('好')
    expect(reply.bookEffects).toEqual([{ kind: 'created', novelId: 'book', title: '云荒纪', genre: '玄幻' }])
    expect(createBlankBook).toHaveBeenCalledExactlyOnceWith('a', '云荒纪', false, '玄幻')
    expect(f.review).not.toHaveBeenCalled()
    expect(await f.service.execute('a', request)).toEqual(reply)
    expect(createBlankBook).toHaveBeenCalledTimes(1)
  })
  it('respects an existing ask policy and carries the real category to the confirmed private draft', async () => {
    const f = fixture()
    await f.adopt()
    const createBlankBook = vi.fn().mockResolvedValueOnce({ kind: 'confirm' })
      .mockResolvedValueOnce({ kind: 'created', book: { novelId: 'book', title: '云荒纪', genre: '玄幻' } })
    Object.assign(f.studio, { createBlankBook })
    const request = command({ kind: 'chat', text: '帮我创建一本玄幻类型的小说' })
    queueTools(f, [[discover('novel_blank_create')], [nativeCall('novel_blank_create', { title: '云荒纪', titleSource: 'suggested', genre: '玄幻' })]], '好')
    expect(await f.service.execute('a', request)).toMatchObject({ plain: true, component: { kind: 'draftBook' },
      text: '好', statusText: expect.stringContaining('待确认创建《云荒纪》，仅自己可见，分类为玄幻。') })
    const approved = command({ kind: 'draftBook', offerId: request.id, accept: true })
    expect(await f.service.execute('a', approved)).toMatchObject({ plain: true, settingsChanged: 'library',
      text: '《云荒纪》已创建，仅自己可见，分类为玄幻。', links: [{ kind: 'book', novelId: 'book', title: '云荒纪' }] })
    expect(createBlankBook).toHaveBeenLastCalledWith('a', '云荒纪', true, '玄幻')
    expect(createBlankBook).toHaveBeenCalledTimes(2)
    expect(f.review).not.toHaveBeenCalled()
  })
  it('cancels a proposed draft without sending a second creation request', async () => {
    const f = fixture()
    await f.adopt()
    const createBlankBook = vi.fn().mockResolvedValue({ kind: 'confirm' })
    Object.assign(f.studio, { createBlankBook })
    const request = command({ kind: 'chat', text: '创建一本《云荒纪》' })
    queueTools(f, [[discover('novel_blank_create')], [nativeCall('novel_blank_create', { title: '云荒纪', titleSource: 'suggested' })]], '请确认。')
    expect((await f.service.execute('a', request)).component?.kind).toBe('draftBook')
    const cancel = command({ kind: 'draftBook', offerId: request.id, accept: false })
    const reply = await f.service.execute('a', cancel)
    expect(reply.text).toBe('已取消创建作品。')
    expect(await f.boot().execute('a', cancel)).toEqual(reply)
    expect(createBlankBook).toHaveBeenCalledOnce()
  })
  it('does not invent a category for an unknown classification', async () => {
    const f = fixture()
    await f.adopt()
    const createBlankBook = vi.fn().mockResolvedValue({ kind: 'created', book: { novelId: 'book', title: '远山' } })
    Object.assign(f.studio, { createBlankBook })
    queueTools(f, [[discover('novel_blank_create')], [nativeCall('novel_blank_create', { title: '远山', titleSource: 'suggested', genre: '不存在的分类' })]], '好')
    expect((await f.say('新建一本不存在的分类的小说')).statusText).toContain('暂未设置分类')
    expect(createBlankBook).toHaveBeenCalledExactlyOnceWith('a', '远山', false)
  })
})

describe('autonomous owner-bound reversible operations', () => {
  function nominate(f: ReturnType<typeof fixture>, name: string, args: object) {
    queueTools(f, [[discover(name)], [nativeCall(name, args)]], '好')
  }
  it('subscribes to a real work with a semantic summary and independently mutes its suggestions', async () => {
    const f = fixture()
    await f.adopt()
    nominate(f, 'book_watch', { book: '雾港来信', text: '人物一致性' })
    await f.say('这本书人物前后有出入的时候提醒我', 'book')
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'watch', novelId: 'book', text: '人物一致性' }])
    nominate(f, 'book_attention_set', { current: true, muted: true })
    await f.say('先别主动通知这本作品', 'book')
    expect(f.store.read().account.bookAttention).toMatchObject([{ novelId: 'book', muted: true }])
    expect(f.store.read().account.agreements).toHaveLength(1)
    expect(f.review).not.toHaveBeenCalled()
    f.studio.hasBook.mockResolvedValue(false)
    nominate(f, 'book_attention_set', { current: true, muted: false })
    await f.say('恢复这个作品的提醒', 'book')
    expect(f.store.read().account.bookAttention).toMatchObject([{ novelId: 'book', muted: true }])
  })
  it('reschedules and cancels one existing owned reminder, not a foreign or mismatched selection', async () => {
    const f = fixture()
    await f.adopt()
    await f.adopt('b')
    await f.act({ kind: 'remind', text: '喝水', due: iso(300000), zone: 'Asia/Shanghai' })
    await f.act({ kind: 'remind', text: '喝茶', due: iso(300000), zone: 'Asia/Shanghai' }, 0, 'b')
    const own = f.store.read().account.agreements[0]
    const other = f.store.read('b').account.agreements[0]
    nominate(f, 'reminder_reschedule', { agreementId: own.id, due: iso(600000), zone: 'Asia/Shanghai' })
    expect((await f.say('把喝水改到十分钟后')).component).toMatchObject({ due: iso(600000), agreementId: own.id })
    nominate(f, 'agreement_cancel', { agreementId: other.id })
    await f.say('取消另一条')
    expect(f.store.read('b').account.agreements).toEqual([other])
    nominate(f, 'agreement_cancel', { agreementId: own.id, selectedText: '喝茶' })
    await f.say('取消喝茶')
    expect(f.store.read().account.agreements).toHaveLength(1)
    const commandToCancel = command({ kind: 'chat', text: '取消喝水提醒' })
    nominate(f, 'agreement_cancel', { agreementId: own.id })
    const reply = await f.service.execute('a', commandToCancel)
    expect(f.store.read().account.agreements).toEqual([])
    expect(await f.service.execute('a', commandToCancel)).toEqual(reply)
    expect(f.review).not.toHaveBeenCalled()
  })
  it('keeps a corrected local timezone even when the reminder instant itself is unchanged', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remind', text: '交稿', due: iso(300000), zone: 'Asia/Shanghai' })
    const agreementId = f.store.read().account.agreements[0].id
    queueTools(f, [[discover('reminder_reschedule')], [
      nativeCall('reminder_reschedule', { agreementId, due: iso(600000), zone: 'UTC' }),
      nativeCall('reminder_reschedule', { agreementId, due: iso(600000), zone: 'Asia/Shanghai' }),
    ]], '好')
    await f.say('交稿时间不变，最终按北京时间显示')
    expect(f.store.read().account.agreements).toMatchObject([{ id: agreementId, due: origin + 600000, zone: 'Asia/Shanghai' }])
    expect(f.review).not.toHaveBeenCalled()
  })
   it('changes only one personal quiet setting and retains existing reminder and other quiet interval', async () => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'remind', text: '交稿', due: iso(300000), zone: 'Asia/Shanghai' })
    const daily = { start: 1320, end: 480, zone: 'Asia/Shanghai' }
    const once = { start: origin + 1000, end: origin + 600000 }
    nominate(f, 'assistant_silence', { target: 'daily', apply: true, silence: daily })
    expect((await f.say('每天晚上十点到早上八点不要打扰')).component).toBeUndefined()
    nominate(f, 'assistant_silence', { target: 'once', apply: true, once })
    await f.say('临时十分钟不要通知')
    expect(f.store.read().account).toMatchObject({ silence: daily, quietOnce: once, agreements: [{ kind: 'remind', text: '交稿' }] })
    nominate(f, 'assistant_silence', { target: 'all', apply: true, silence: null })
    await f.say('全部清掉')
    expect(f.store.read().account).toMatchObject({ silence: daily, quietOnce: once })
    expect(f.review).not.toHaveBeenCalled()
  })
  it('tracks the actual active run once without starting paid work', async () => {
    const f = fixture()
    await f.adopt()
    nominate(f, 'studio_task_manage', { action: 'watch', current: true })
    await f.act({ kind: 'chat', text: '写完告诉我', novelId: 'book', sessionId: 'thread' })
    nominate(f, 'studio_task_manage', { action: 'watch', current: true })
    await f.act({ kind: 'chat', text: '仍然跟踪这个', novelId: 'book', sessionId: 'thread' })
    expect(f.store.read().account.agreements).toHaveLength(1)
    expect(f.studio.send).not.toHaveBeenCalled()
    const tracking = [...f.store.read().entries.values()].flatMap(e => e.tools?.steps ?? []).filter(s => s.name === 'studio_task_manage')
    expect(tracking).toMatchObject([{ state: 'ok', commit: 'ok' }, { state: 'ok', readOnly: true }])
    expect(f.review).not.toHaveBeenCalled()
  })
})
