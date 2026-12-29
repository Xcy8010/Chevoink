import { describe, expect, it } from 'vitest'
import { decisions, type TimingEvidence } from '../../api/lib/ink-assistant/direct-review.js'
import { ianaZone, scheduledWall } from '../../api/lib/ink-assistant/schedule-clock.js'
import { command, fixture, origin, receipt } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'

type F = ReturnType<typeof fixture>
const zone = 'Asia/Shanghai'
const tokyo = 'Asia/Tokyo'
const day = '2026-12-19'
const text = '核对船票'
const due = day + 'T00:00:00Z'
const japan = day + 'T08:00:00+09:00'
const ask = 'reminder_time_question'
const create = 'reminder_create'
const mute = 'assistant_silence'
const daily = { start: 1320, end: 480, zone }
const once = { start: origin + 1000, end: origin + 60000 }

function propose(f: F, name: string, args: object, answer = '收到。') {
  queueTools(f, [[discover(name)], [nativeCall(name, args)]], answer)
}

async function question(args: object = { text, day, zone }, device = zone, basis?: TimingEvidence,
  message = '明天提醒我核对船票。') {
  const f = fixture()
  await f.adopt()
  directReview(f, { name: ask, args, basis })
  propose(f, ask, args, '几点提醒你？')
  await f.act({ kind: 'chat', zone: device, text: message })
  expect(f.store.read().account.reminderQuestionId).toBeTruthy()
  return f
}

function fill(f: F, args: object, basis?: TimingEvidence, proposed = args) {
  directReview(f, { name: create, args: { source: 'previous', ...args }, basis })
  propose(f, create, { text, source: 'previous', ...proposed }, '按哪里的时间？')
}

describe('civil clock and independently bound reminder continuations', () => {
  it.each(['original', 'current', 'split'])('keeps an unresolved device change pending (%s)', async mode => {
    const f = await question()
    const root = f.store.read().account.reminderQuestionId!
    const approved = mode === 'current' ? { zone: tokyo, due: japan } : { zone, due }
    fill(f, approved, undefined, mode === 'split' ? { zone: tokyo, due: japan } : approved)
    f.model.prepare.mockClear()
    const second = command({ kind: 'chat', zone: tokyo, text: '早上八点。' })
    await f.service.execute('a', second)
    const { account, entries, charges } = f.store.read()
    expect(account.agreements).toEqual([])
    expect(account.reminderQuestionId).toBe(second.id)
    expect(entries.get(root)?.actionConsumedBy).toBe(second.id)
    expect(entries.get(second.id)?.privateQuestion).toMatchObject({ text, day, localTime: '08:00:00.000',
      original: { id: root, askedAt: origin } })
    expect(entries.get(second.id)?.tools?.steps.at(-1)).toMatchObject({ name: create, state: 'pending' })
    const calls = f.model.prepare.mock.calls.map(([draft]) => draft)
    const main = JSON.parse(calls[0].messages[1].content.split('\n')[1]).墨域资料.待补提醒
    const review = calls.find(d => d.tools?.[0].function.name === 'report_identity_requests')!
    const pending = JSON.parse(review.messages[1].content.split('\n')[1]).pending
    expect(pending).toMatchObject({ firstDeviceZone: zone, currentDeviceZone: tokyo, day, explicit: false, needsZone: true })
    expect(main).toEqual({ ...pending, text })
    expect(JSON.parse(calls.at(-1)!.messages.at(-1)!.content)).toMatchObject({
      status: 'pending', data: { missing: 'zone', executed: false, day, localTime: '08:00:00.000' },
    })
    await f.boot().execute('a', second)
    expect(f.store.read().charges).toEqual(charges)
    fill(f, { zone: tokyo, due: japan }, { zone: '东京时间' })
    const third = command({ kind: 'chat', zone: tokyo, text: '用东京时间。' })
    await f.boot().execute('a', third)
    expect(f.store.read().account.agreements).toMatchObject([{ text, zone: tokyo, due: Date.parse(japan) }])
    expect(f.store.read().entries.get(second.id)?.actionConsumedBy).toBe(third.id)
    const after = f.store.read().charges
    await f.service.execute('a', third)
    expect(f.store.read().charges).toEqual(after)
    expect(f.store.read().account.agreements).toHaveLength(1)
  })

  it.each(['first', 'second', 'alias', 'change', 'midnight'])('respects the selected calendar (%s)', async mode => {
    const first = mode === 'first' || mode === 'change'
    const f = await question({ text, day, zone }, zone, first ? { zone: '北京' } : undefined,
      first ? '明天按北京的时间提醒我核对船票' : '明天提醒我核对船票')
    const selected = mode === 'second' || mode === 'change'
    const args = selected ? { zone: tokyo, due: japan } : { zone, due: mode === 'midnight' ? '2026-12-18T16:01:00Z' : due }
    fill(f, args, selected ? { zone: '东京' } : undefined, mode === 'alias' ? { ...args, zone: 'Asia/Chongqing' } : args)
    await f.act({ kind: 'chat', zone: mode === 'alias' ? 'Asia/Chongqing' : mode === 'midnight' ? zone : tokyo,
      text: selected ? '改用东京的八点' : mode === 'midnight' ? '零点一分' : '八点' })
    expect(f.store.read().account.agreements).toMatchObject([{ text, zone: args.zone, due: Date.parse(args.due) }])
  })

  it.each(['expired', 'rollback', 'revoked', 'hidden', 'substituted', 'other owner', 'clock drift', 'no choice', 'intervening'])(
    'never broadens or extends the original question (%s)', async mode => {
      const f = await question()
      const first = f.store.read().account.reminderQuestionId!
      f.state.now += 599000
      fill(f, { zone, due })
      await f.act({ kind: 'chat', zone: tokyo, text: '早八点' })
      expect(f.store.read().account.reminderQuestionId).toBeTruthy()
      expect(f.store.read().account.reminderQuestionId).not.toBe(first)
      expect(f.store.read().account.agreements).toEqual([])
      if (mode === 'expired') f.state.now += 1001
      if (mode === 'rollback') f.state.now -= 1
      if (mode === 'intervening') await f.say('算了，先别安排。')
      if (mode === 'other owner') await f.adopt('b')
      await f.store.locked('a', async tx => {
        const row = (await tx.entry(first))!
        if (mode === 'revoked') row.outcome = 'cancelled'
        if (mode === 'hidden') row.hidden = true
        if (mode === 'substituted' && row.privateQuestion?.kind === 'time') row.privateQuestion.day = '2026-12-20'
        await tx.save(row)
      })
      fill(f, { zone: tokyo, due: mode === 'clock drift' ? day + 'T09:00:00+09:00' : japan },
        mode === 'no choice' ? undefined : { zone: '东京' })
      await f.act({ kind: 'chat', zone: tokyo, text: mode === 'no choice' ? '还是早上八点。' : '按东京的。' },
        0, mode === 'other owner' ? 'b' : 'a')
      expect(f.store.read().account.agreements).toEqual([])
      expect(f.store.read('b').account.agreements).toEqual([])
    })

  it.each(['date', 'zone', 'repeat', 'offset', 'fabricated', 'quotation'])('rejects altered locked evidence (%s)', async mode => {
    const f = await question({ text, zone, day, repeat: 'daily' }, zone, undefined, '从明天起每天提醒我核对船票。')
    const args = { zone: mode === 'zone' ? 'Asia/Singapore' : zone,
      due: mode === 'date' ? day + 'T16:01:00Z' : mode === 'offset' ? day + 'T08:00:00+09:00' : due,
      repeat: mode === 'repeat' ? 'weekly' : 'daily' }
    fill(f, args, mode === 'fabricated' || mode === 'quotation' ? { zone: '东京' } : undefined)
    await f.say(mode === 'quotation' ? '八点，书里她说“东京”。' : '八点')
    expect(f.store.read().account.agreements).toEqual([])
  })

  it('accepts independently evidenced corrections of day and repetition', async () => {
    const f = await question()
    const args = { zone, due: '2026-12-20T00:00:00Z', repeat: 'weekly' }
    fill(f, args, { day: '后天', repeat: '每周' })
    await f.say('改到后天早八点，每周一次。')
    expect(f.store.read().account.agreements).toMatchObject([{ text, repeat: 'weekly', due: Date.parse(args.due) }])
  })

  it.each(['legacy', 'invalid device', 'invalid next'])('does not invent a device timezone (%s)', async mode => {
    const f = mode === 'invalid device' ? await question({ text, day }, '+08:00') : await question()
    if (mode === 'legacy') await f.store.locked('a', async tx => {
      const row = (await tx.entry(tx.account.reminderQuestionId!))!
      if (row.privateQuestion?.kind === 'time') delete row.privateQuestion.deviceZone
      await tx.save(row)
    })
    f.model.prepare.mockClear()
    fill(f, { zone, due })
    await f.act({ kind: 'chat', text: '八点吧', zone: mode === 'invalid next' ? 'not/a/zone' : zone })
    const facts = JSON.parse(f.model.prepare.mock.calls[0][0].messages[1].content.split('\n')[1]).墨域资料
    if (mode === 'invalid next') expect(facts.时区).toBeNull()
    else expect(facts.待补提醒.firstDeviceZone).toBeNull()
    expect(f.store.read().account.agreements).toEqual([])
  })

  it('keeps the new independent reminder separate from the unfinished one', async () => {
    const f = await question()
    const args = { text: '拍照', zone: tokyo, due: japan }
    directReview(f, { name: create, args })
    propose(f, create, args)
    await f.act({ kind: 'chat', text: '另加一个明天按东京早八点提醒我拍照', zone: tokyo })
    expect(f.store.read().account.agreements).toMatchObject([{ text: '拍照', zone: tokyo, due: Date.parse(japan) }])
  })

  it('retains an already fixed instant across a device change when only the subject is missing', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_question', args: { due, zone } })
    propose(f, 'reminder_question', { due, zone }, '提醒你做什么？')
    await f.say('明早八点提醒我')
    directReview(f, { name: create, args: { due, zone, text } })
    propose(f, create, { due, zone, text })
    await f.act({ kind: 'chat', text, zone: tokyo })
    expect(f.store.read().account.agreements).toMatchObject([{ text, zone, due: Date.parse(due) }])
  })

  it('validates IANA identifiers and real wall times including gaps and folds', () => {
    const ny = 'America/New_York'
    expect(ianaZone('US/Eastern')).toBe(ianaZone(ny))
    expect(ianaZone('Asia/Singapore')).not.toBe(ianaZone(zone))
    for (const invalid of ['+08:00', 'UTC+8', '上海', 'not/a/zone', undefined]) expect(ianaZone(invalid)).toBeUndefined()
    expect(scheduledWall('2027-03-14T02:30:00-05:00', ny)).toBeUndefined()
    expect(scheduledWall('2027-03-14T07:30:00Z', ny)).toMatchObject({ time: '03:30:00.000', repeated: false })
    for (const offset of ['-04:00', '-05:00']) expect(scheduledWall('2027-11-07T01:30:00' + offset, ny))
      .toMatchObject({ time: '01:30:00.000', repeated: true })
  })
})

const positive = { name: mute, args: { silence: daily }, speech: 'decision', authority: 'speaker', effective: 'now' }
function inject(f: F, source: string, ...reports: object[]) {
  f.review.mockResolvedValueOnce({ ...receipt(''), calls: [nativeCall('report_identity_requests', {
    changes: [], operations: reports.map(report => ({ source, ...report })),
  })] })
}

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

describe('independent final decisions for daily and temporary quiet schedules', () => {
  it.each([
    ['别每天晚上十点到八点都静音了，先别动。', { speech: 'denial' }],
    ['每晚十点到八点静音。等等，撤回。', { speech: 'withdrawal' }],
    ['要是明天开会，就每天晚上十点到八点静音。', { effective: 'conditional' }],
    ['每天晚上十点到八点静音，还是别静音？我没定。', { speech: 'uncertain' }],
    ['每天晚上十点到八点静音，又要一直响。', { speech: 'conflict' }],
    ['她说“每天晚上十点到八点静音”。', { authority: 'quotation' }],
    ['是我同事要每天晚上十点到八点静音。', { authority: 'reported' }],
    ['每晚十点到八点静音是什么效果？', { speech: 'question' }],
    ['每晚十点到八点静音。', { args: { target: 'once', once } }],
  ] as const)('does not act on a mismatched or non-decision review of %s', async (message, change) => {
    const f = fixture()
    await f.adopt()
    inject(f, message, { ...positive, ...change })
    propose(f, mute, positive.args)
    await f.say(message)
    expect(f.store.read().account).toMatchObject({ version: 1, silence: null })
    expect(f.store.read().account.quietOnce).toBeUndefined()
    expect(f.review).toHaveBeenCalledOnce()
    expect(f.model.prepare.mock.calls.at(-1)![0].messages.at(-1)?.content).toContain('access_denied')
  })

  it('binds both quiet intervals to the same click and applies them once', async () => {
    const f = fixture()
    await f.adopt()
    const temp = { target: 'once', once }
    directReview(f, positive, { name: mute, args: temp })
    queueTools(f, [[discover(mute)], [nativeCall(mute, positive.args), nativeCall(mute, temp)]])
    await confirmQuiet(f, '每晚十点到八点静音，现在也临时静音一分钟。')
    expect(f.store.read().account).toMatchObject({ version: 2, silence: daily, quietOnce: once })
  })

  it('isolates a contradictory daily report from a requested temporary interval', async () => {
    const f = fixture()
    await f.adopt()
    const message = '每晚十点到八点先不改，临时静音一分钟。'
    const temp = { target: 'once', once }
    inject(f, message, positive, { ...positive, speech: 'withdrawal', args: { target: 'daily' } }, { ...positive, args: temp })
    queueTools(f, [[discover(mute)], [nativeCall(mute, positive.args), nativeCall(mute, temp)]], '只改了临时静音。')
    await confirmQuiet(f, message)
    expect(f.store.read().account).toMatchObject({ version: 2, silence: null, quietOnce: once })
    expect(f.review).toHaveBeenCalledOnce()
  })

  it('does not accept a daily action when the same schedule has two conflicting positive values', async () => {
    const f = fixture()
    await f.adopt()
    directReview(f, positive, { name: mute, args: { silence: { ...daily, start: 1200 } } })
    propose(f, mute, positive.args)
    await f.say('每天晚上十点到八点静音，也可能是八点开始。')
    expect(f.store.read().account.silence).toBeNull()
  })

  it('keeps the final revised decision and protects the other schedule on ordinary edits', async () => {
    const f = fixture()
    await f.adopt()
    for (const [args, message] of [
      [{ target: 'once', once }, '先临时静音一分钟。'],
      [{ target: 'daily', silence: daily }, '每天九点，不对，十点到早八点静音。'],
      [{ silence: null }, '取消每天静音。'],
    ] as const) {
      directReview(f, { name: mute, args })
      propose(f, mute, args)
      await confirmQuiet(f, message)
      expect(f.store.read().account.quietOnce).toEqual(once)
      expect(f.store.read().account.silence).toEqual('silence' in args ? args.silence : null)
    }
    expect(f.store.read().account.version).toBe(4)
    directReview(f, positive)
    propose(f, mute, positive.args)
    await confirmQuiet(f, '每晚十点到早八点免打扰。')
    const stop = { target: 'once', once: null }
    directReview(f, { name: mute, args: stop })
    propose(f, mute, stop)
    await confirmQuiet(f, '取消临时静音，不动每天的设置。')
    expect(f.store.read().account.quietOnce).toBeUndefined()
    expect(f.store.read().account.silence).toEqual(daily)
  })

  it.each(['mixed', 'overreach', 'bad review', 'direct settings'])('prevents implicit cancellation (%s)', async mode => {
    const f = fixture()
    await f.adopt()
    await f.act({ kind: 'silence', silence: null, once, version: 1 })
    expect(f.store.read().account.quietOnce).toEqual(once)
    if (mode === 'direct settings') {
      await f.act({ kind: 'silence', silence: daily, version: 2 })
      expect(f.store.read().account.silence).toEqual(daily)
      expect(f.store.read().account.quietOnce).toBeUndefined()
      return
    }
    const all = { target: 'all', silence: null }
    const one = { target: 'daily', silence: null }
    const both = { silence: daily, once }
    directReview(f, { name: mute, args: mode === 'mixed' ? both : mode === 'bad review' ? all : one })
    propose(f, mute, mode === 'mixed' ? both : mode === 'bad review' ? one : all)
    await f.say('只改每天静音。')
    expect(f.store.read().account).toMatchObject({ version: 2, silence: null, quietOnce: once })
  })

  it('documents the semantic boundary of two deliberately false positive judgements', () => {
    // The external dual-error negative probe remains a failure. A fabricated
    // affirmative report has the same wire shape as an honest one. This is
    // an audit of that limitation, not evidence of model comprehension.
    const scope = { version: 1, names: [mute] }
    const denial = '不要每天晚上十点到次日八点免打扰。'
    const grants = decisions(undefined, scope, denial, [{ ...positive, source: denial }])
    expect(grants.items.map(item => item.decision.args)).toEqual([positive.args])
  })
})
