import { describe, expect, it } from 'vitest'
import { quietNow } from '../../api/lib/ink-assistant/attention.js'
import { fixture, origin, receipt } from './ink-assistant.fixture.js'

const saved = { reason: 'watched', novelId: 'book', chapterId: 'chapter-2', savedAt: origin, epoch: 0 } as const

describe('quiet periods from a direct, time-aware conversation', () => {
  const custom = { start: 1320, end: 480, zone: 'Asia/Shanghai' }
  it('sets a recurring overnight interval and restores the device preference', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('每天晚上十点到第二天早上八点，别打扰我')
    expect((await f.view()).silence).toEqual(custom)
    await f.say('恢复跟随设备')
    expect((await f.view()).silence).toBeNull()
    expect(f.post).not.toHaveBeenCalled()
  })
  it.each(['晚上十点以后', '每天晚上十点以后别打扰我'])('asks for the missing end only once (%s)', async text => {
    const f = fixture()
    await f.adopt()
    const ask = await f.say(text)
    expect(ask.text).toContain('几点')
    expect((await f.view()).silence).toBeNull()
    await f.say('到第二天早上八点吧')
    expect((await f.view()).silence).toEqual(custom)
    expect(f.post).not.toHaveBeenCalled()
  })
  it('does not replace a saved daily schedule with just tonight, even over a restart', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('每天中午十二点到下午一点，别打扰我')
    const regular = { start: 720, end: 780, zone: 'Asia/Shanghai' }
    expect((await f.view()).silence).toEqual(regular)
    expect((await f.say('今晚别打扰我')).text).toContain('几点')
    expect(f.store.read().account.quietOnce).toBeUndefined()
    await f.say('晚上十点到明早八点')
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
    await f.say('恢复跟随设备')
    expect(f.store.read().account.quietOnce).toBeUndefined()
    expect((await f.view()).silence).toBeNull()
    expect(f.post).not.toHaveBeenCalled()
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
    await f.say('如果发现《雾港来信》里人物年龄前后矛盾，就提醒我。', open)
    expect(f.store.read().account.agreements).toMatchObject([{ kind: 'watch', novelId: 'book', text: '人物年龄前后矛盾' }])
  })
  it('never starts a watch for a negative request, an unknown title or an ambiguous title', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('如果发现人名不一致，不要提醒我。', 'book')
    await f.say('看到伏笔重复也别再通知我。', 'book')
    await f.say('如果发现《别的书》里人物前后矛盾，就提醒我。', 'book')
    f.studio.booksNamed.mockResolvedValue(['first', 'second'])
    await f.say('如果发现《别的书》里人物前后矛盾，就告诉我。', 'book')
    expect(f.store.read().account.agreements).toEqual([])
    await f.say('如果发现人名不一致，就提醒我。', 'book')
    expect(f.store.read().account.agreements).toMatchObject([{ text: '人名不一致' }])
  })
  it('lets an author pause only one book and resume without replaying stale saves', async () => {
    const f = fixture()
    await f.adopt()
    await f.say('再发现停航日期对不上，就提醒我。', 'book')
    await f.say('今晚八点提醒我核对标题', 'book')
    expect(f.store.read().account.agreements).toEqual([
      expect.objectContaining({ kind: 'watch', text: '停航日期对不上' }),
      expect.objectContaining({ kind: 'remind', text: '核对标题' }),
    ])
    await f.say('这本书先别提醒了', 'book')
    expect(f.store.read().account.bookAttention).toEqual([{ novelId: 'book', muted: true, since: origin }])
    expect(f.store.read().account.agreements).toHaveLength(2)
    f.state.now += 10000
    const signal = { ...saved, savedAt: f.state.now }
    await f.boot().observe('a', signal)
    expect(f.post).not.toHaveBeenCalled()
    f.state.now += 200
    await f.say('《雾港来信》恢复提醒')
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
    await f.say('《雾港来信》关闭提醒', 'book')
    await f.say('她说：“这本书先别提醒了。”', 'book')
    expect(f.store.read().account.bookAttention).toBeUndefined()
  })
  it('includes every current watch that fits, even if more than four are newer', async () => {
    const f = fixture()
    await f.adopt()
    const interests = ['灯塔', '信封', '苍鹭', '手帕', '相机', '电池', '足迹', '电报']
    for (const text of interests) await f.act({ kind: 'watch', novelId: 'book', text })
    await f.say('停止关注手帕', 'book')
    await f.store.locked('a', async tx => {
      tx.account.agreements.push({ kind: 'watch', text: '无关的书', id: 'elsewhere', novelId: 'other' })
    })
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
