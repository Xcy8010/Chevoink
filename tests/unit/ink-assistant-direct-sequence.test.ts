import { describe, expect, it, vi } from 'vitest'
import { toolRegistry } from '../../api/lib/ink-assistant/tool-loop.js'
import { command, fixture, iso, receipt } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { askSubject } from './ink-assistant-device.fixture.js'
import { nativeCall as call, discover, queueTools } from './ink-assistant-native.fixture.js'

const pref = 'writing_preferences_update'
const undo = 'account_settings_undo'
const grants = [
  { name: pref, args: { detail: 'less' } },
  { name: pref, args: { detail: 'more' } },
]
const first = () => call(pref, { detail: 'less' })
const second = () => call(pref, { detail: 'more' })
const zone = 'Asia/Shanghai'
const time = '2026-12-19T00:00:00Z'
const local = '2026-12-19T08:00:00+08:00'
const instruction = '写作助手先设为简略，再改成详细。'
async function setup() {
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValue({ facts: { 结果: '已保存' }, changed: 'preferences', readTools: ['account_preferences_update'] })
  return f
}

describe('ordered direct approvals across batches', () => {
  it.each([
    ['ordered', ['less', 'more']], ['reversed', ['less']], ['skipped', []],
    ['invalid', []], ['withdrawn', ['less']], ['duplicate', ['less', 'more']],
    ['split', ['less', 'more']], ['split reversed', ['less']],
  ] as const)('executes only an approved prefix for %s and preserves billed replay', async (scenario, expected) => {
    const f = await setup()
    directReview(f, ...scenario === 'withdrawn' ? grants.slice(0, 1) : grants)
    const batches = scenario === 'split' ? [[first()], [second()]] :
      scenario === 'split reversed' ? [[second()], [first()]] :
      scenario === 'reversed' ? [[second(), first()]] :
      scenario === 'invalid' ? [[call(pref, { detail: 'invalid' }), second()]] :
      scenario === 'skipped' ? [[second()]] :
      scenario === 'duplicate' ? [[first(), first()], [second(), second(), first()]] :
      [[first(), second()]]
    queueTools(f, [[discover(pref)], ...batches], '收到。')
    const req = command({ kind: 'chat', text: instruction + (scenario === 'withdrawn' ? '第二步先不做了。' : '') })
    await f.service.execute('a', req)
    const { charges } = f.store.read()
    expect(charges).toHaveLength(batches.length + 3)
    await f.boot().execute('a', req)
    expect(f.store.read().charges).toEqual(charges)
    expect(f.review).toHaveBeenCalledOnce()
    expect(f.studio.account.mock.calls.map(c => c[1])).toEqual(expected.map(detail => ({ settings: { preferences: { detail } } })))
  })

  it('allows a different field without unlocking a later conflicting multi-field update', async () => {
    const f = await setup()
    directReview(f, { name: pref, args: { detail: 'less', warmth: 'less' } }, grants[1],
      { name: pref, args: { emoji: 'more' } })
    queueTools(f, [[discover(pref)], [second(), call(pref, { emoji: 'more' })]], '收到。')
    await f.say('先简略且冷静，再切到详细。另外多用表情。')
    expect(f.studio.account).toHaveBeenCalledExactlyOnceWith('a', { settings: { preferences: { emoji: 'more' } } }, f.state.now)
  })

  it.each(['failed', 'unknown', 'pending'] as const)('never redispatches a %s first effect or its successor', async status => {
    const f = await setup()
    const tool = toolRegistry.find(t => t.definition.function.name === pref)!
    const run = vi.spyOn(tool, 'run').mockResolvedValueOnce({ status, data: {} })
    try {
      directReview(f, ...grants)
      queueTools(f, [[discover(pref)], [first()], [first(), second()]], '尚未确认。')
      const req = command({ kind: 'chat', text: instruction })
      await f.service.execute('a', req)
      const { entries, charges } = f.store.read()
      expect(entries.get(req.id)?.tools?.steps[1].state).toBe(status)
      await f.boot().execute('a', req)
      expect(f.store.read().charges).toEqual(charges)
      expect(run).toHaveBeenCalledOnce()
      expect(f.studio.account).not.toHaveBeenCalled()
      expect(f.review).toHaveBeenCalledOnce()
    } finally { run.mockRestore() }
  })

  it.each(['ordered', 'skipped', 'failed'] as const)('keeps undo bound to its real predecessor (%s)', async mode => {
    const f = await setup()
    const before = { preferences: { detail: 'less' as const } }
    const after = { preferences: { detail: 'more' as const } }
    await f.store.locked('a', async ({ account }) => {
      account.lastSetting = { id: command({ kind: 'chat', text: '前情' }).id, at: f.state.now, account: { before, after } }
    })
    if (mode === 'failed') f.studio.account.mockResolvedValueOnce({ facts: { 原因: '其他设备已经修改' } })
    directReview(f, { name: undo, args: { fields: ['preferences.detail'] } }, grants[1])
    queueTools(f, [[discover(pref, undo)], mode === 'skipped' ? [second(), call(undo)] :
      [call(undo), call(undo), second()]], '收到。')
    await f.say('先撤销上次的修改，再把详略改成详细。')
    expect(f.studio.account.mock.calls.map(c => c[1])).toEqual([
      { undo: { before, after } }, ...(mode === 'ordered' ? [{ settings: { preferences: { detail: 'more' } } }] : []),
    ])
  })

  it('does not grant the second step after the initial evidence expires', async () => {
    const f = await setup()
    directReview(f, ...grants)
    queueTools(f, [[discover(pref)], [first()]])
    f.post.mockImplementationOnce(async () => {
      f.state.now += 120001
      return { ...receipt(''), calls: [second()] }
    })
    await f.say(instruction)
    expect(f.studio.account).toHaveBeenCalledExactlyOnceWith('a', { settings: { preferences: { detail: 'less' } } }, f.state.now - 120001)
    expect(f.review).toHaveBeenCalledOnce()
  })

  it.each(['ordered', 'reversed', 'skipped'])('checks same-book settings across changes of version (%s)', async mode => {
    const f = await setup()
    const name = 'book_attention_set'
    directReview(f, { name, args: { current: true, muted: true } }, { name, args: { current: true, muted: false } })
    const mute = call(name, { current: true, muted: true })
    const unmute = call(name, { current: true, muted: false })
    const steps = mode === 'ordered' ? [[mute], [unmute]] : mode === 'reversed' ? [[unmute], [mute]] : [[unmute]]
    queueTools(f, [[discover(name)], ...steps], '收到。')
    const req = command({ kind: 'chat', text: '先关闭本书主动建议，再恢复。', novelId: 'book' })
    await f.service.execute('a', req)
    const { entries, account } = f.store.read()
    expect(entries.get(req.id)?.tools?.steps.slice(1).map(s => s.state)).toEqual(
      mode === 'ordered' ? ['ok', 'ok'] : mode === 'reversed' ? ['failed', 'ok'] : ['failed'])
    expect(account.version).toBe(mode === 'ordered' ? 3 : mode === 'reversed' ? 2 : 1)
    if (mode !== 'skipped') expect(account.bookAttention).toMatchObject([{ novelId: 'book', muted: mode !== 'ordered' }])
  })
})

describe('appointment evidence in the native loop', () => {
  it('never uses a repeated subject itself to fill a missing time', async () => {
    const f = await setup()
    directReview(f, { name: 'reminder_time_question', args: { text: '喝水', zone } })
    queueTools(f, [[discover('reminder_time_question')], [call('reminder_time_question', { text: '喝水', zone })]], '什么时候？')
    await f.say('提醒我喝水。')
    expect(f.store.read().account.reminderQuestionId).toBeTruthy()
    directReview(f, { name: 'reminder_create', args: { source: 'previous', due: time, zone } })
    queueTools(f, [[discover('reminder_create')], [call('reminder_create', { source: 'previous', text: '喝水', due: local, zone })]], '收到。')
    await f.say('喝水。')
    expect(f.store.read().account.agreements).toHaveLength(0)
  })

  it.each(['ok', 'elapsed', 'withdrawn', 'unrelated', 'scope', 'hidden', 'altered', 'disabled', 'expiry in review',
    'wrong zone', 'substituted zone', 'repeat', 'different time', 'new request', 'no question'])(
    'ties a literal subject to the actual open time (%s)', async mode => {
      const f = await setup()
      if (mode !== 'no question') {
        directReview(f, { name: 'reminder_question', args: { due: time, zone } })
        askSubject(f)
        await f.say('明早八点提醒我。')
        expect(f.store.read().account.reminderQuestionId).toBeTruthy()
      }
      if (mode === 'elapsed' || mode === 'new request') f.state.now += 601000
      if (mode === 'withdrawn') await f.say('算了，先不提醒。')
      if (mode === 'unrelated') await f.say('聊别的。')
      if (mode === 'disabled') await f.store.locked('a', async ({ account }) => { account.assistantMemoryDisabled = true })
      if (mode === 'hidden' || mode === 'altered') await f.store.locked('a', async tx => {
        const row = (await tx.entry(tx.account.reminderQuestionId!))!
        if (mode === 'hidden') row.hidden = true
        if (mode === 'altered' && row.privateQuestion?.kind === 'subject') row.privateQuestion.due += 3600000
        await tx.save(row)
      })
      const name = 'reminder_create'
      const text = mode === 'new request' ? '明早九点提醒我喝水。' : '喝水'
      const changed = mode === 'different time' || mode === 'new request'
      const args = { text: '喝水', zone: mode === 'wrong zone' ? 'UTC' : zone,
        due: changed ? '2026-12-19T01:00:00Z' : time, ...(mode === 'repeat' && { repeat: 'daily' }) }
      if (mode === 'expiry in review') {
        f.state.now += 599000
        f.review.mockImplementationOnce(async () => {
          f.state.now += 2000
          return { ...receipt(''), calls: [call('report_identity_requests', { changes: [],
            operations: [{ name, args, source: text, speech: 'decision', authority: 'speaker', effective: 'now' }] })] }
        })
      } else directReview(f, { name, args })
      const proposedZone = mode === 'substituted zone' || mode === 'wrong zone' ? 'UTC' : zone
      queueTools(f, [[discover(name)], [call(name, { text: '喝水', zone: proposedZone,
        due: changed ? '2026-12-19T09:00:00+08:00' : proposedZone === 'UTC' ? time : local,
        ...(mode === 'repeat' && { repeat: 'daily' }) })]], '收到。')
      const req = command({ kind: 'chat', text, zone, ...(mode === 'scope' && { novelId: 'book' }) })
      await f.service.execute('a', req)
      const { account, charges } = f.store.read()
      const review = f.model.prepare.mock.calls.map(([d]) => d).filter(d => d.tools?.[0]?.function.name === 'report_identity_requests').at(-1)!
      if (['elapsed', 'withdrawn', 'unrelated', 'scope', 'hidden', 'disabled', 'new request', 'no question'].includes(mode)) {
        expect(review.messages.map(m => m.content).join('\n')).not.toContain('"pending":')
      }
      if (mode === 'ok' || mode === 'new request') {
        expect(account.agreements).toMatchObject([{ text: '喝水', zone, due: Date.parse(args.due) }])
      } else expect(account.agreements).toHaveLength(0)
      await f.boot().execute('a', req)
      expect(f.store.read().charges).toEqual(charges)
      expect(f.store.read().account.agreements).toEqual(account.agreements)
    })

  it('retains the approved local clock for a complete UTC projection and deduplicates equal instants only', async () => {
    const f = await setup()
    const name = 'reminder_create'
    directReview(f, { name, args: { text: '喝水', due: local, zone } },
      { name, args: { text: '交稿', due: local, zone } },
      { name, args: { text: '喝水', due: '2026-12-19T09:00:00+08:00', zone } })
    queueTools(f, [[discover(name)], [call(name, { text: '喝水', due: time, zone: 'UTC' }),
      call(name, { text: '喝水', due: local, zone }), call(name, { text: '交稿', due: time, zone: 'UTC' }),
      call(name, { text: '喝水', due: '2026-12-19T01:00:00Z', zone: 'UTC' })]], '收到。')
    await f.say('明天八点提醒我喝水和交稿，九点再提醒我喝水。')
    expect(f.store.read().account.agreements).toMatchObject([
      { text: '喝水', due: Date.parse(time), zone }, { text: '交稿', due: Date.parse(time), zone },
      { text: '喝水', due: Date.parse(time) + 3600000, zone },
    ])
  })

  it.each(['ok', 'elapsed', 'overdue', 'other', 'withdrawn', 'incomplete', 'rewritten', 'hidden', 'reordered', 'changed clock',
    'expiry during audit', 'later message'])('rechecks the full displayed list before ordinal cancellation (%s)', async mode => {
    const f = await setup()
    for (const [i, text] of ['交稿', '复盘'].entries()) {
      await f.act({ kind: 'remind', text, due: iso((i + 1) * 60000), zone })
    }
    queueTools(f, [[discover('assistant_agreements')], [call('assistant_agreements')]],
      mode === 'incomplete' ? '交稿。' : mode === 'reordered' ? '复盘和交稿。' : '交稿和复盘。')
    const inquiry = command({ kind: 'chat', text: '我的提醒有哪些？', zone })
    await f.service.execute('a', inquiry)
    if (mode === 'elapsed') f.state.now += 601000
    if (mode === 'overdue') f.state.now += 61000
    if (mode === 'other' || mode === 'withdrawn') await f.say(mode === 'other' ? '你现在忙吗？' : '先别改提醒。')
    await f.store.locked('a', async tx => {
      const a = tx.account.agreements[0]
      if (mode === 'rewritten') a.text = '重新交稿'
      if (mode === 'changed clock' && a.kind === 'remind') a.due += 5000
      if (mode === 'hidden') {
        const row = (await tx.entry(inquiry.id))!
        row.hidden = true
        await tx.save(row)
      }
    })
    const initial = f.store.read().account.agreements
    const name = 'agreement_cancel'
    const text = mode === 'withdrawn' ? '第二条讲什么？' : '取消第二条。'
    if (mode === 'expiry during audit' || mode === 'later message') {
      f.review.mockImplementationOnce(async () => {
        if (mode === 'expiry during audit') f.state.now += 61000
        else await f.store.locked('a', async tx => {
          await tx.save({ turn: { id: command({ kind: 'chat', text: '稍等' }).id, at: iso(0),
            message: '稍等', reply: { text: '' } }, epoch: tx.account.epoch, phase: 'pending',
            version: tx.account.version, fingerprint: 'synthetic' })
        })
        return { ...receipt(''), calls: [call('report_identity_requests', { changes: [], operations: [{
          name, args: { kind: 'remind', index: 2 }, source: text, speech: 'decision', authority: 'speaker', effective: 'now',
        }] })] }
      })
    } else directReview(f, { name, args: { kind: 'remind', index: 2 } })
    queueTools(f, [[discover(name)], [call(name, { agreementId: initial[1].id })]], '收到。')
    await f.say(text)
    expect(f.store.read().account.agreements).toEqual(mode === 'ok' ? [initial[0]] : initial)
  })
})
