import { directReview } from './ink-assistant-direct.fixture.js'
import { queue } from './ink-assistant-personal.fixture.js'
import { describe, expect, it } from 'vitest'
import { quietNow } from '../../api/lib/ink-assistant/attention.js'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { command, fixture, origin, receipt, iso, target } from './ink-assistant.fixture.js'

const saved = { reason: 'watched', novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0 } as const

it('keeps a suspended private observation out of foreground chat and does not repurchase it', async () => {
  const f = fixture()
  await f.adopt()
  await f.act({ kind: 'watch', novelId: 'book', text: '灯塔' })
  const started = Promise.withResolvers<void>()
  const suspended = Promise.withResolvers<ReturnType<typeof receipt>>()
  f.post.mockClear()
  f.post.mockImplementationOnce(async () => { started.resolve(); return suspended.promise })
  const background = f.service.observe('a', saved)
  await started.promise
  try {
    const before = f.store.read().account
    expect(before.platform.budget.hold?.phase).toBe('dispatched')
    expect(before.budget.hold).toBeFalsy()
    f.post.mockResolvedValueOnce(receipt('先聊人物。'))
    expect(await f.boot().execute('a', command({ kind: 'chat', text: '先聊人物吧' }))).toMatchObject({ text: '先聊人物。' })
    expect(f.store.read().account.platform.budget.hold?.request).toBe(before.platform.budget.hold?.request)
  } finally {
    suspended.resolve(receipt('null'))
    await background
  }
  await f.boot().observe('a', saved)
  expect(f.post).toHaveBeenCalledTimes(2)
})

async function confirmQuiet(f: ReturnType<typeof fixture>, message: string) {
  const { silence, quietOnce, version } = f.store.read().account
  await f.say(message)
  const pending = f.store.read()
  expect(pending.account.silence).toEqual(silence)
  expect(pending.account.quietOnce).toEqual(quietOnce)
  expect(pending.account.version).toBe(version)
  const row = [...pending.entries.values()].at(-1)!
  expect(row.actionOffer?.action.kind).toBe('quiet')
  const calls = f.post.mock.calls.length
  await f.act({ kind: 'actionConfirm', offerId: row.turn.id })
  expect(f.post).toHaveBeenCalledTimes(calls)
}

describe('quiet periods from a direct, time-aware conversation', () => {
  const custom = { start: 1320, end: 480, zone: 'Asia/Shanghai' }
  it('sets a recurring overnight interval and restores the device preference', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'assistant_silence', args: { silence: { start: 1320, end: 480, zone: 'Asia/Shanghai' } } })
    queue(f, 'assistant_silence', { silence: custom })
    await confirmQuiet(f, '每天晚上十点到第二天早上八点，别打扰我')
    expect((await f.view()).silence).toEqual(custom)
    directReview(f, { name: 'assistant_silence', args: { silence: null } })
    queue(f, 'assistant_silence', { silence: null })
    await confirmQuiet(f, '恢复跟随设备')
    expect((await f.view()).silence).toBeNull()
    expect(f.post).toHaveBeenCalledTimes(6)
  })
  it.each(['晚上十点以后', '每天晚上十点以后别打扰我'])('asks for the missing end only once (%s)', async text => {
    const f = fixture()
    await f.adopt()
    f.post.mockResolvedValueOnce(receipt('到几点？'))
    const ask = await f.say(text)
    expect(ask.text).toContain('几点')
    expect((await f.view()).silence).toBeNull()
    directReview(f, { name: 'assistant_silence', args: { silence: { start: 1320, end: 480, zone: 'Asia/Shanghai' } } })
    queue(f, 'assistant_silence', { silence: custom })
    await confirmQuiet(f, '到第二天早上八点吧')
    expect((await f.view()).silence).toEqual(custom)
    expect(f.post).toHaveBeenCalledTimes(4)
  })
  it('does not replace a saved daily schedule with just tonight, even over a restart', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'assistant_silence', args: { silence: { start: 720, end: 780, zone: 'Asia/Shanghai' } } })
    queue(f, 'assistant_silence', { silence: { start: 720, end: 780, zone: 'Asia/Shanghai' } })
    await confirmQuiet(f, '每天中午十二点到下午一点，别打扰我')
    const regular = { start: 720, end: 780, zone: 'Asia/Shanghai' }
    expect((await f.view()).silence).toEqual(regular)
    f.post.mockResolvedValueOnce(receipt('从几点到几点？'))
    expect((await f.say('今晚别打扰我')).text).toContain('几点')
    expect(f.store.read().account.quietOnce).toBeUndefined()
    directReview(f, { name: 'assistant_silence', args: { silence: null, once: { start: origin + 690 * 60000, end: origin + 1290 * 60000 } } })
    queue(f, 'assistant_silence', { silence: null, once: { start: origin + 690 * 60000, end: origin + 1290 * 60000 } })
    await confirmQuiet(f, '晚上十点到明早八点')
    const once = f.store.read().account.quietOnce
    const start = Date.parse('2026-12-18T22:00:00+08:00')
    const end = Date.parse('2026-12-19T08:00:00+08:00')
    expect(once).toEqual({ start, end })
    expect((await f.boot().view('a')).silence).toEqual(regular)
    expect(quietNow(regular, start - 1, false, once)).toBe(false)
    expect(quietNow(regular, start, false, once)).toBe(true)
    expect(quietNow(regular, end, false, once)).toBe(false)
    expect(quietNow(regular, start + 86400000, false, once)).toBe(false)
    expect(quietNow(regular, end + 4 * 3600000, false, once)).toBe(true)
    expect(quietNow(regular, end, true, once)).toBe(true)
    directReview(f, { name: 'assistant_silence', args: { target: 'all', silence: null } })
    queue(f, 'assistant_silence', { target: 'all', silence: null })
    await confirmQuiet(f, '恢复跟随设备')
    expect(f.store.read().account.quietOnce).toBeUndefined()
    expect((await f.view()).silence).toBeNull()
    expect(f.post).toHaveBeenCalledTimes(10)
  })
  it.each(['如果每天晚上十点到第二天早上八点，别打扰我', '“恢复跟随设备”', '今晚别打扰我，可以吗？',
    '每天22:00到22:00别打扰我', '每天25:00到08:00别打扰我', '不要恢复跟随设备'])('never writes on a quote, question, condition or invalid interval (%s)', async text => {
    const f = fixture()
    await f.adopt()
    await f.say(text)
    expect(f.store.read().account.quietOnce).toBeUndefined()
    expect((await f.view()).silence).toBeNull()
  })
})

describe('watch coverage for a single authorized chapter', () => {
  it.each(['another', undefined])('binds a titled condition without following the open editor (%s)', async open => {
    const f = fixture()
    await f.adopt()
    f.studio.hasBook.mockResolvedValue(true)
    directReview(f, { name: 'book_watch', args: { book: '雾港来信', text: '人物年龄前后矛盾' } })
    queue(f, 'book_watch', { book: target.novelTitle, text: '人物年龄前后矛盾' })
    await f.say('如果发现《雾港来信》里人物年龄前后矛盾，就提醒我。', open)
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'watch', novelId: 'book', text: '人物年龄前后矛盾' }])
  })
  it('never starts a watch for a negative request, an unknown title or an ambiguous title', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('如果发现人名不一致，不要提醒我。', 'book')
    await f.say('看到伏笔重复也别再通知我。', 'book')
    directReview(f, { name: 'book_watch', args: { book: '别的书', text: '人物前后矛盾' } })
    queue(f, 'book_watch', { book: '别的书', text: '人物前后矛盾' })
    await f.say('如果发现《别的书》里人物前后矛盾，就提醒我。', 'book')
    f.studio.booksNamed.mockResolvedValue(['first', 'second'])
    directReview(f, { name: 'book_watch', args: { book: '别的书', text: '人物前后矛盾' } })
    queue(f, 'book_watch', { book: '别的书', text: '人物前后矛盾' })
    await f.say('如果发现《别的书》里人物前后矛盾，就告诉我。', 'book')
    expect(f.store.read().account.agreements).toEqual([])
    directReview(f, { name: 'book_watch', args: { book: '雾港来信', text: '人名不一致' } })
    queue(f, 'book_watch', { book: target.novelTitle, text: '人名不一致' })
    f.studio.booksNamed.mockResolvedValue(['book'])
    await f.say('如果发现人名不一致，就提醒我。', 'book')
    expect(f.store.read().account.agreements).toMatchObject([{ text: '人名不一致' }])
  })
  it('lets an author pause only one book and resume without replaying stale saves', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'book_watch', args: { book: '雾港来信', text: '停航日期对不上' } })
    queue(f, 'book_watch', { book: target.novelTitle, text: '停航日期对不上' })
    await f.say('再发现停航日期对不上，就提醒我。', 'book')
    directReview(f, { name: 'reminder_create', args: { text: '核对标题', due: iso(570 * 60000), zone: 'Asia/Shanghai', book: '雾港来信' } })
    queue(f, 'reminder_create', { text: '核对标题', due: iso(570 * 60000), zone: 'Asia/Shanghai', book: target.novelTitle })
    await f.say('今晚八点提醒我核对标题', 'book')
    expect(f.store.read().account.agreements).toEqual([
      expect.objectContaining({ kind: 'watch', text: '停航日期对不上' }),
      expect.objectContaining({ kind: 'remind', text: '核对标题' }),
    ])
    directReview(f, { name: 'book_attention_set', args: { current: true, muted: true } })
    queue(f, 'book_attention_set', { current: true, muted: true })
    await f.say('这本书先别提醒了', 'book')
    expect(f.store.read().account.bookAttention).toEqual([{ novelId: 'book', muted: true, since: origin }])
    expect(f.store.read().account.agreements).toHaveLength(2)
    f.state.now += 10000
    const signal = { ...saved, savedAt: f.state.now }
    f.post.mockClear()
    await f.boot().observe('a', signal)
    expect(f.post).not.toHaveBeenCalled()
    f.state.now += 200
    directReview(f, { name: 'book_attention_set', args: { book: '雾港来信', muted: false } })
    queue(f, 'book_attention_set', { book: target.novelTitle, muted: false })
    await f.say('《雾港来信》恢复提醒')
    f.post.mockClear()
    await f.service.observe('a', signal)
    expect(f.post).not.toHaveBeenCalled()
    f.state.now++
    await f.service.observe('a', { ...saved, savedAt: f.state.now })
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('does not mistake dialogue or ambiguous titles for permission to mute a work', async () => {
    const f = fixture()
    await f.adopt()
    f.studio.booksNamed.mockResolvedValue(['book', 'duplicate'])
    directReview(f, { name: 'book_attention_set', args: { book: '雾港来信', muted: true } })
    queue(f, 'book_attention_set', { book: target.novelTitle, muted: true })
    await f.say('《雾港来信》关闭提醒', 'book')
    await f.say('她说：“这本书先别提醒了。”', 'book')
    expect(f.store.read().account.bookAttention).toBeUndefined()
  })
  it('includes every current watch that fits, even if more than four are newer', async () => {
    const f = fixture()
    await f.adopt()
    const interests = ['灯塔', '信封', '苍鹭', '手帕', '相机', '电池', '足迹', '电报']
    for (const text of interests) await f.act({ kind: 'watch', novelId: 'book', text })
    directReview(f, { name: 'agreement_cancel', args: { kind: 'watch', text: '手帕' } })
    queue(f, 'agreement_cancel', { agreementId: f.store.read().account.agreements.find(a => a.text === '手帕')!.id })
    await f.say('停止关注手帕', 'book')
    await f.store.locked('a', async tx => {
      tx.account.agreements.push({ kind: 'watch', text: '无关的书', id: 'elsewhere', novelId: 'other' })
    })
    f.post.mockClear()
    f.model.prepare.mockClear()
    f.post.mockResolvedValueOnce(receipt('null'))
    await f.service.observe('a', saved)
    const [draft] = f.model.prepare.mock.calls[0]
    expect(JSON.parse(draft.messages[1].content).interests.sort()).toEqual(interests.filter(i => i !== '手帕').sort())
    expect(draft.ceiling).toBeLessThanOrEqual(f.policy.proactive)
    expect(f.post).toHaveBeenCalledOnce()
  })
  it('preserves a relevant early watch when the platform budget cannot fit the whole list', async () => {
    const f = fixture()
    await f.adopt()
    f.policy.proactive = 85_000
    await f.act({ kind: 'watch', novelId: 'book', text: '灯塔' })
    for (let n = 0; n < 18; n++) await f.act({ kind: 'watch', novelId: 'book', text: n + '北'.repeat(140) })
    f.post.mockResolvedValueOnce(receipt('null'))
    await f.service.observe('a', saved)
    const [draft] = f.model.prepare.mock.calls[0]
    expect(JSON.parse(draft.messages[1].content).interests).toContain('灯塔')
    expect(draft.ceiling).toBeLessThanOrEqual(f.policy.proactive)
    expect(f.post).toHaveBeenCalledOnce()
  })
})

it('keeps editorial mutes per book and leaves subscriptions and pending user decisions independent', async () => {
  const f = fixture()
  await f.adopt()
  f.studio.readable.mockResolvedValue({ books: new Set(['book','another']), names: new Map([['book', target.novelTitle],
    ['another', '夜航']]), sessions: new Map([['thread','book']]), chapters: new Map() })
  f.studio.hasBook.mockResolvedValue(true)
  await f.store.locked('a', async tx => {
    tx.account.agreements.push({ kind: 'watch', id: 'result', text: '任务回执', novelId: 'book',
      follow: { sessionId: 'thread', runId: 'run', waitingKey: 'approval', next: origin + 1000, interval: 60000 } })
    tx.account.bookAttention = [{ novelId: 'another', muted: false, since: origin - 1 }]
  })
  const subscriptions = f.store.read().account.agreements
  directReview(f, { name: 'book_attention_set', args: { current: true, muted: true } })
  queue(f, 'book_attention_set', { current: true, muted: true })
  await f.say('请不要主动打扰', 'book')
  const muted = f.store.read().account.bookAttention
  expect(muted).toEqual([{ novelId: 'another', muted: false, since: origin - 1 }, { novelId: 'book', muted: true, since: origin }])
  queue(f, 'assistant_agreements')
  await f.say('现在哪本书静音了？')
  const projection = JSON.parse(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)!.content)
  expect(projection.data.mutedBooks).toEqual([{ title: target.novelTitle, since: origin }])
  f.studio.accountAllowed.mockResolvedValue(false)
  directReview(f, { name: 'book_attention_set', args: { current: true, muted: false } })
  queue(f, 'book_attention_set', { current: true, muted: false })
  await f.say('恢复提醒', 'book')
  expect(f.store.read().account.bookAttention).toEqual(muted)
  expect(f.store.read().account.agreements).toEqual(subscriptions)
})

describe('server-only quiet review', () => {
  async function pending(watch: number | undefined = 1) {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'watch', novelId: 'book', text: '灯塔' })
    await f.store.locked('a', async tx => {
      tx.account.quietOnce = { start: origin, end: origin + 30000 }
    })
    const before = await f.view()
    f.post.mockClear()
    f.post.mockResolvedValueOnce(receipt(JSON.stringify({ quote: '圆窗却亮着一束灯光。', note: '还有人留在塔里吗？', ...(watch && { watch }) })))
    expect(await f.service.observe('a', saved)).toBeNull()
    const after = await f.view()
    expect(after.inbox).toEqual(before.inbox)
    expect(after.turns).toEqual(before.turns)
    expect(f.post).toHaveBeenCalledOnce()
    return f
  }

  it('survives a service restart and delivers once without repurchasing the observation', async () => {
    const f = await pending()
    expect(await f.boot().due()).toEqual([])
    f.state.now += 61000
    const arrivals = (await Promise.all([f.boot().due(), f.boot().due()])).flat()
    expect(arrivals).toHaveLength(1)
    expect((await f.view()).turns.at(-1)?.reply.text).toBe('还有人留在塔里吗？')
    expect(await f.boot().due()).toEqual([])
    expect(f.post).toHaveBeenCalledOnce()
  })

  it('revokes every supplied watch even for an unattributed suggestion', async () => {
    const f = await pending(0)
    f.state.now += 61000
    const agreementId = f.store.read().account.agreements[0].id
    await f.act({ kind: 'cancel', agreementId, version: f.store.read().account.version })
    expect(await f.boot().due()).toEqual([])
    expect(f.store.read().account.pendingInsight).toBeUndefined()
  })

  it('backs off a failed source without losing an independently due reminder', async () => {
    const f = await pending()
    f.state.now += 61000
    f.studio.chapter.mockRejectedValueOnce(new Error('temporarily unavailable'))
    expect(await f.boot().due()).toEqual([])
    expect(await f.store.due(f.state.now, 50)).toEqual([])
    await f.store.locked('a', async tx => {
      tx.account.agreements.push({ kind: 'remind', id: 'agreed', text: '核对人物表', due: f.state.now, zone: 'Asia/Shanghai' })
    })
    expect(await f.boot().due()).toHaveLength(1)
    expect((await f.view()).turns.at(-1)?.reply.text).toContain('核对人物表')
    f.state.now += 61000
    expect(await f.boot().due()).toHaveLength(1)
    expect(f.post).toHaveBeenCalledOnce()
  })

  it.each(['还有人，留在塔里吗?', '你写的「圆窗却亮着一束灯光」值得再看一遍。'])('does not separately push already discussed evidence: %s', async reply => {
    const f = await pending()
    f.state.now += 61000
    f.post.mockResolvedValueOnce(receipt(reply))
    await f.say('谈谈这里的疑点', 'book')
    expect(await f.boot().due()).toEqual([])
    expect(f.store.read().account.pendingInsight).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(2)
  })

  it('stays silent when intervening deliveries fall outside the bounded history', async () => {
    const f = await pending()
    await f.store.locked('a', async tx => {
      tx.account.inbox = { received: 30, seen: 30 }
    })
    f.state.now += 61000
    expect(await f.boot().due()).toEqual([])
    expect(f.store.read().account.pendingInsight).toBeUndefined()
    expect(f.post).toHaveBeenCalledOnce()
  })

  it('pauses review only, preserving chat and already accepted reminders', async () => {
    const f = await pending()
    const paused = createInkService({ ...f, now: () => f.state.now, backgroundReviewEnabled: () => false })
    f.state.now += 61000
    expect(await paused.due()).toEqual([])
    expect(f.store.read().account.pendingInsight).toBeUndefined()
    f.state.now += 7 * 3600000
    expect(await paused.observe('a', { ...saved, savedAt: f.state.now })).toBeNull()
    await f.store.locked('a', async tx => {
      tx.account.agreements.push({ kind: 'remind', id: 'preserved', text: '旧提醒', due: f.state.now, zone: 'Asia/Shanghai' })
    })
    expect(await paused.due()).toHaveLength(1)
    expect(f.post).toHaveBeenCalledOnce()
    f.post.mockResolvedValueOnce(receipt('我在。'))
    expect(await paused.execute('a', command({ kind: 'chat', text: '你好' }))).toMatchObject({ text: '我在。' })
  })

  it.each(['revision', 'access', 'expiry', 'watch', 'memory', 'used'])('discards a delayed finding on %s', async reason => {
    const f = await pending()
    f.state.now += reason === 'expiry' ? 86400001 : 61000
    if (reason === 'revision') f.studio.chapter.mockResolvedValue(null)
    if (reason === 'access') f.studio.accountAllowed.mockResolvedValue(false)
    if (reason === 'used') {
      f.post.mockResolvedValueOnce(receipt('还有人留在塔里吗？'))
      await f.say('谈谈这里的疑点', 'book')
    }
    await f.store.locked('a', async tx => {
      if (reason === 'watch') tx.account.agreements = []
      if (reason === 'memory') tx.account.assistantMemoryDisabled = true
    })
    expect(await f.boot().due()).toEqual([])
    expect(f.store.read().account.pendingInsight).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(reason === 'used' ? 2 : 1)
  })
})
