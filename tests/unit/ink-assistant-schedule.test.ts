import { directReview } from './ink-assistant-direct.fixture.js'
import { queue } from './ink-assistant-personal.fixture.js'
import { describe, expect, it } from 'vitest'
import { nextReminder, repeatLabel } from '../../api/lib/ink-assistant/schedule-clock.js'
import { fixture, iso, origin } from './ink-assistant.fixture.js'

const zone = 'Asia/Shanghai'

describe('calendar schedules through the private assistant', () => {
  it.each([
    ['每天 20:00 提醒我看结尾', 'daily', 570, '每天'],
    ['提醒我每晚八点看结尾', 'daily', 570, '每天'],
    ['工作日早上八点提醒我看结尾', 'weekdays', 4170, '工作日'],
    ['每个工作日下午三点提醒我看结尾', 'weekdays', 270, '工作日'],
    ['每周一上午九点提醒我看结尾', 'weekly', 4230, '每周一'],
    ['提醒我每星期天早上九点半看结尾', 'weekly', 2820, '每周日'],
  ] as const)('schedules %s on the first eligible local day', async (text, repeat, minutes, label) => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_create', args: { text: '看结尾', repeat, due: iso(minutes * 60000), zone } })
    queue(f, 'reminder_create', { text: '看结尾', repeat, due: iso(minutes * 60000), zone })
    const answer = await f.say(text)
    expect(answer.component).toMatchObject({ kind: 'reminder', text: '看结尾', repeat, due: iso(minutes * 60_000) })
    queue(f, 'assistant_agreements', {}, label + '看结尾')
    expect((await f.say('我有哪些提醒事项？')).text).toContain(label)
    expect(f.post).toHaveBeenCalledTimes(6)
  })
  it('keeps the requested weekday while completing a missing clock and a later time change', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_time_question', args: { text: '交稿', day: '2026-12-20', zone: 'Asia/Shanghai', repeat: 'weekly' } })
    queue(f, 'reminder_time_question', { text: '交稿', day: '2026-12-20', zone, repeat: 'weekly' }, '几点提醒？')
    expect((await f.say('每周日提醒我交稿')).text).toContain('几点')
    directReview(f, { name: 'reminder_create', args: { source: 'previous', due: iso(3450 * 60000), zone, repeat: 'weekly' } })
    queue(f, 'reminder_create', { text: '交稿', due: iso(3450 * 60000), zone, repeat: 'weekly', source: 'previous' })
    const first = await f.say('晚上八点')
    expect(first.component).toMatchObject({ repeat: 'weekly', due: iso(3450 * 60_000), text: '交稿' })
    const agreementId = f.store.read().account.agreements[0].id
    directReview(f, { name: 'reminder_reschedule', args: { kind: 'remind', only: true, due: iso(3510 * 60000), zone, repeat: 'weekly' } })
    queue(f, 'reminder_reschedule', { agreementId, due: iso(3510 * 60000), zone, repeat: 'weekly' })
    const next = await f.say('改到晚上九点')
    expect(next.component).toMatchObject({ ...first.component, due: iso(3510 * 60_000) })
    directReview(f, { name: 'agreement_cancel', args: { kind: 'remind', only: true } })
    queue(f, 'agreement_cancel', { agreementId })
    await f.say('不用提醒了')
    expect(f.store.read().account.agreements).toEqual([])
    expect(f.post).toHaveBeenCalledTimes(12)
  })
  it('coalesces a long outage into one arrival and checkpoints the next local occurrence under the same lock', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_create', args: { text: '看结尾', due: iso(570 * 60000), zone, repeat: 'daily' } })
    queue(f, 'reminder_create', { text: '看结尾', due: iso(570 * 60000), zone, repeat: 'daily' })
    await f.say('每天 20:00 提醒我看结尾')
    const [initial] = f.store.read().account.agreements
    const day = 86400000
    const first = origin + 570 * 60_000
    f.state.now = first + 8 * day + 30_000
    const arrivals = (await Promise.all([f.boot().due(), f.service.due()])).flat()
    expect(arrivals).toHaveLength(1)
    expect(f.store.read().account.agreements).toMatchObject([{ ...initial, latestDelivery: arrivals[0].turnId, due: first + 9 * day }])
    expect(await f.service.notification('a', arrivals[0].turnId, false, false)).toMatchObject({ kind: 'agreed' })
    expect((await f.view()).turns.filter(t => t.activity).map(t => t.activity?.state)).toEqual(['running'])
    f.state.now = first + 9 * day
    const [next] = await f.boot().due()
    expect(next.turnId).not.toBe(arrivals[0].turnId)
    expect(await f.service.notification('a', arrivals[0].turnId, false, false)).toBeNull()
    directReview(f, { name: 'reminder_reschedule', args: { kind: 'remind', only: true, due: '2026-12-29T01:00:00Z', zone, repeat: 'weekly' } })
    queue(f, 'reminder_reschedule', { agreementId: initial.id, due: '2026-12-29T09:00:00+08:00', zone, repeat: 'weekly' })
    await f.say('把提醒改成每周二早上九点')
    expect(await f.service.notification('a', next.turnId, false, false)).toBeNull()
    const [changed] = f.store.read().account.agreements
    expect(changed).toMatchObject({ id: initial.id, repeat: 'weekly' })
    if (changed.kind !== 'remind') throw Error('Expected a reminder')
    f.state.now = changed.due
    const [last] = await f.boot().due()
    directReview(f, { name: 'agreement_cancel', args: { kind: 'remind', only: true } })
    queue(f, 'agreement_cancel', { agreementId: initial.id })
    await f.say('取消提醒')
    expect(await f.service.notification('a', last.turnId, false, false)).toBeNull()
    f.state.now += 7 * day
    expect(await f.service.due()).toEqual([])
    expect(f.post).toHaveBeenCalledTimes(9)
  })
  it('retains the requested timezone across a midnight clarification rather than substituting the device zone', async () => {
    const f = fixture()
    await f.adopt()
    f.state.now = Date.parse('2026-12-18T23:59:00-05:00')
    directReview(f, { name: 'reminder_time_question', basis: { zone: '纽约时间' },
      args: { text: '交稿', day: '2026-12-19', zone: 'America/New_York' } })
    queue(f, 'reminder_time_question', { text: '交稿', day: '2026-12-19', zone: 'America/New_York' }, '几点提醒？')
    expect((await f.say('按纽约时间明早提醒我交稿')).text).toContain('几点')
    f.state.now += 120000
    directReview(f, { name: 'reminder_create', args: { source: 'previous', due: '2026-12-19T08:00:00-05:00', zone: 'America/New_York' } })
    queue(f, 'reminder_create', { text: '交稿', due: '2026-12-19T13:00:00.000Z', zone: 'America/New_York', source: 'previous' })
    expect((await f.say('八点整')).component).toMatchObject({
      kind: 'reminder', zone: 'America/New_York', due: '2026-12-19T13:00:00.000Z', text: '交稿',
    })
  })
  it('allows a choice beyond the first page and never changes a different appointment on return', async () => {
    const f = fixture()
    await f.adopt()
    for (let i = 1; i <= 11; i++) {
      directReview(f, { name: 'reminder_create', args: { text: '检查第' + i + '章', due: iso(1290 * 60000), zone: 'Asia/Shanghai' } })
      queue(f, 'reminder_create', { text: '检查第' + i + '章', due: iso(1290 * 60000), zone })
      await f.say('明早八点提醒我检查第' + i + '章')
    }
    const before = f.store.read().account.agreements
    queue(f, 'assistant_agreements', {}, '要看下一页吗？')
    expect((await f.say('取消提醒')).text).toContain('下一页')
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1))).toContain('检查第11章')
    queue(f, 'assistant_agreements', {}, '检查第11章')
    expect((await f.say('下一页')).text).toContain('检查第11章')
    directReview(f, { name: 'agreement_cancel', args: { kind: 'remind', text: '检查第11章' } })
    queue(f, 'agreement_cancel', { agreementId: before[10].id })
    await f.say('检查第11章')
    expect(f.store.read().account.agreements).toEqual(before.slice(0, 10))
    expect(f.post).toHaveBeenCalledTimes(42)
  })
})

describe('advancing civil time across daylight saving changes and clock gaps', () => {
  it.each([
    ['daily', '2026-03-07T09:00:00-05:00', '2026-03-08T09:00:00-04:00'],
    ['daily', '2026-03-07T02:30:00-05:00', '2026-03-09T02:30:00-04:00'],
    ['weekdays', '2026-03-06T20:00:00-05:00', '2026-03-09T20:00:00-04:00'],
    ['weekly', '2026-03-01T02:30:00-05:00', '2026-03-15T02:30:00-04:00'],
    ['daily', '2026-10-31T01:30:00-04:00', '2026-11-01T01:30:00-04:00'],
    ['daily', '2026-11-01T01:30:00-04:00', '2026-11-02T01:30:00-05:00'],
  ] as const)('keeps %s anchored to the local clock after %s', (repeat, current, expected) => {
    const item = { due: Date.parse(current), zone: 'America/New_York', repeat }
    expect(nextReminder(item, item.due)).toBe(Date.parse(expected))
    expect(repeatLabel(item)).toBe(repeat === 'daily' ? '每天' : repeat === 'weekdays' ? '工作日' : '每周日')
  })
  it('does not rearm a one-shot appointment', () => {
    expect(nextReminder({ due: origin, zone: 'Asia/Shanghai' }, origin)).toBeUndefined()
  })
})
