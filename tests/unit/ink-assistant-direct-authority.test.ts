import { describe, expect, it, vi } from 'vitest'
import { command, fixture, iso, receipt, target } from './ink-assistant.fixture.js'
import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall as call, queueTools } from './ink-assistant-native.fixture.js'
import { continueTools, nativeTools } from '../../api/lib/ink-assistant/tool-loop.js'
import type { RecordEntry } from '../../api/lib/ink-assistant/store.js'

const device = { theme: 'system', bodyFont: 'sans', fontSize: 16, lineHeight: 1.8,
  contentWidth: 880, reducedMotion: false, autoFollow: true } as const
const zone = 'Asia/Shanghai'
const dark = () => call('device_settings_apply', { patch: { theme: 'dark' } })
const silence = () => call('assistant_silence', { silence: { zone, start: 1320, end: 480 } })
const style = () => call('writing_preferences_update', { style: 'professional' })
const later = { due: '2026-12-20T15:00:00+08:00', zone }
const schedule = (agreementId: string) => call('reminder_reschedule', { agreementId, ...later })
const cancel = (agreementId: string) => call('agreement_cancel', { agreementId })
const reminder = (text: string) => call('reminder_create', { text, due: iso(1290 * 60000), zone })
const list = () => call('assistant_agreements')
const reviews = (f: ReturnType<typeof fixture>) => f.model.prepare.mock.calls.map(([draft]) => draft)
  .filter(draft => draft.tools?.[0]?.function.name === 'report_identity_requests')
async function setup() {
  const f = fixture()
  await f.adopt()
  return f
}

describe('metered independent decisions before native direct effects', () => {
  it.each(['你好呀', '不要切换主题。', '能切换到深色吗？只是问问。', '书里她说“把主题换深色”，这句怎么样？'])(
    'does not issue a device grant or run unrelated writes on %s', async text => {
      const f = await setup()
      const input = command({ kind: 'chat', text, device, deviceCheck: true })
      const proposals = [dark(), style(), silence()]
      directReview(f)
      queueTools(f, [[discover(...proposals.map(p => p.function.name))], proposals], '收到。')
      expect((await f.service.execute('a', input)).deviceReady).toBeUndefined()
      const { entries, account, charges } = f.store.read()
      expect(entries.get(input.id)?.tools?.steps.slice(1).map(s => s.state)).toEqual(['failed', 'failed', 'failed'])
      expect(account.activeDevice).toBeUndefined()
      expect(account.silence).toBeNull()
      expect(f.studio.account).not.toHaveBeenCalled()
      expect(f.review).toHaveBeenCalledOnce()
      expect(charges).toHaveLength(4)
      await f.boot().execute('a', input)
      expect(f.store.read().charges).toEqual(charges)
    })

  it('reads both modes without a review and never treats them as an instruction to change modes', async () => {
    const f = await setup()
    const modes = [{ field: 'creativeFreedom' }, { field: 'perspective' }]
    queueTools(f, [[discover('device_settings_apply')], [call('device_settings_apply', { modes })]])
    const reply = await f.act({ kind: 'chat', device, deviceCheck: true, text: '目前是什么创作和工作模式？' })
    expect(reply.devicePlan?.plan).toEqual({ modes })
    expect(f.review).not.toHaveBeenCalled()
    expect(f.store.read().account.lastSetting).toBeUndefined()
  })

  it.each(['extra', 'wrong value', 'wrong operation', 'wrong author', 'wrong source', 'quote', 'expired', 'unknown'])(
    'rejects a substituted device effect (%s)', async mode => {
      const f = await setup()
      const text = mode === 'quote' ? '作者说“改成深色”，这句如何？' : '把主题设为深色。'
      const input = command({ kind: 'chat', text, device, deviceCheck: true })
      f.review.mockImplementationOnce(async () => {
        if (mode === 'unknown') throw Error('interrupted')
        if (mode === 'expired') f.state.now += 120001
        const op = { name: 'device_settings_apply', speech: 'decision', authority: mode === 'wrong author' ? 'reported' : 'speaker',
          effective: 'now', source: mode === 'wrong source' ? '改成深色。' : text, args: mode === 'wrong operation' ?
            { undo: {} } : { patch: { theme: mode === 'wrong value' ? 'light' : 'dark' } } }
        return { ...receipt(''), calls: [call('report_identity_requests', { changes: [], operations: [op] })] }
      })
      queueTools(f, [[discover('device_settings_apply')], [mode === 'extra' ?
        call('device_settings_apply', { patch: { theme: 'dark', autoFollow: false } }) : dark()]], '收到。')
      expect((await f.service.execute('a', input)).deviceReady).toBeUndefined()
      const { entries, charges, account } = f.store.read()
      expect(account.activeDevice).toBeUndefined()
      expect(entries.get(input.id)?.tools?.committed).toBeUndefined()
      await f.boot().execute('a', input)
      expect(f.review).toHaveBeenCalledOnce()
      expect(f.store.read().charges).toEqual(charges)
    })

  it('keeps device state and private values out of unrelated review, checks a new type but never retries a denied field', async () => {
    const f = await setup()
    await f.act({ kind: 'remember', scope: { kind: 'personal' }, label: '代号', value: '无关私密标记', version: 1 })
    directReview(f, { name: 'writing_preferences_update', args: { style: 'professional' } })
    directReview(f, { name: 'assistant_silence', args: { silence: { start: 1320, end: 480, zone } } })
    const extra = () => call('writing_preferences_update', { customInstructions: '错误提案标记' })
    queueTools(f, [[discover('writing_preferences_update', 'assistant_silence')], [extra()], [style(), silence()], [extra()]], '收到。')
    await f.act({ kind: 'chat', text: '写作助手用专业风格，每晚十点到早上八点静音。', device, deviceCheck: true, zone })
    expect(f.store.read().account.silence).toBeNull()
    expect(f.store.read().account.quietOnce).toBeUndefined()
    const row = [...f.store.read().entries.values()].at(-1)!
    expect(row.actionOffer?.action.kind).toBe('quiet')
    await f.act({ kind: 'actionConfirm', offerId: row.turn.id })
    expect(f.studio.account).toHaveBeenCalledExactlyOnceWith('a', { settings: { preferences: { style: 'professional' } } }, f.state.now)
    expect(f.store.read().account.silence).toEqual({ zone, start: 1320, end: 480 })
    expect(reviews(f)).toHaveLength(2)
    expect(JSON.stringify(reviews(f).map(d => d.messages))).not.toMatch(/无关私密标记|错误提案标记|bodyFont|community_mark_read/u)
  })

  it('fails closed if the remaining provider budget cannot fund the independent extraction', async () => {
    const f = await setup()
    const action = { kind: 'chat' as const, text: '改成深色。', device, deviceCheck: true as const }
    const entry: RecordEntry = { turn: { id: command(action).id, at: iso(0), message: action.text, reply: { text: '' } },
      fingerprint: 'synthetic', phase: 'pending', version: 1, epoch: 0 }
    await f.store.locked('a', async tx => {
      const next = await continueTools({ tx, studio: f.studio, owner: 'a', entry, now: f.state.now, policy: f.policy, plan: 'plus' },
        { runtime: { action, version: 1 }, tariff: f.state.tariff!, ceiling: 1, maxOutput: 1,
          tools: nativeTools(['device_settings_apply']), messages: [{ role: 'user', content: action.text }] }, [dark()], 1)
      expect(next).toBeNull()
      expect(entry.tools?.steps[0]).toMatchObject({ state: 'failed' })
      expect(entry.tools?.committed).toBeUndefined()
    })
    expect(f.store.read().charges).toEqual([])
    expect(f.store.read().account.activeDevice).toBeUndefined()
  })

  it('requires a matching before/after field set even when a public name also appears in preferences', async () => {
    const f = await setup()
    await f.store.locked('a', async ({ account }) => {
      account.lastSetting = { id: command({ kind: 'chat', text: '旧操作' }).id, at: f.state.now,
        account: { before: { profile: { nickname: '甲' }, preferences: { customInstructions: '甲' } },
          after: { profile: { nickname: '乙' }, preferences: { customInstructions: '乙' } } } }
    })
    directReview(f, { name: 'account_settings_undo', args: { fields: ['profile.nickname'] } })
    queueTools(f, [[discover('account_settings_undo')], [call('account_settings_undo')]], '收到。')
    await f.say('只撤销刚才的公开昵称。')
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(f.store.read().account.lastSetting).toBeDefined()
    expect(JSON.stringify(reviews(f)[0].messages)).not.toContain('甲')
  })

  it.each(['提醒我看书和喝水', '先调整详略，再切换。'])('leaves missing details unresolved for %s', async text => {
    const f = await setup()
    directReview(f)
    queueTools(f, [[discover('reminder_create', 'writing_preferences_update')], [reminder('看书'),
      call('writing_preferences_update', { detail: 'less' })]], '你想怎么安排？')
    await f.say(text)
    expect(f.studio.account).not.toHaveBeenCalled()
    expect(f.store.read().account.agreements).toEqual([])
  })

  it('asks only for the time, then schedules two independent subjects and honors explicit preference ordering', async () => {
    const f = await setup()
    directReview(f, { name: 'reminder_time_question', args: { text: '看书', day: '2026-12-19', zone } })
    queueTools(f, [[discover('reminder_time_question')], [call('reminder_time_question', { text: '看书', zone, day: '2026-12-19' })]], '几点提醒？')
    expect((await f.say('明天提醒我看书')).text).toContain('几点')
    expect(f.store.read().account.agreements).toEqual([])
    directReview(f, { name: 'reminder_create', args: { source: 'previous', due: '2026-12-19T00:00:00Z', zone } },
      { name: 'reminder_create', args: { text: '喝水', due: '2026-12-19T00:00:00Z', zone } })
    queueTools(f, [[discover('reminder_create')], [call('reminder_create', {
      text: '看书', source: 'previous', due: iso(1290 * 60000), zone }), reminder('喝水')]], '收到。')
    await f.say('明早八点，同时提醒我喝水。')
    expect(f.store.read().account.agreements.map(a => a.text)).toEqual(['看书', '喝水'])
    directReview(f, { name: 'writing_preferences_update', args: { detail: 'less' } },
      { name: 'writing_preferences_update', args: { detail: 'more' } })
    f.studio.account.mockResolvedValue({ facts: { 结果: '已保存' }, changed: 'preferences', readTools: ['account_preferences_update'] })
    queueTools(f, [[discover('writing_preferences_update')], [call('writing_preferences_update', { detail: 'less' }),
      call('writing_preferences_update', { detail: 'more' }), call('writing_preferences_update', { detail: 'less' })]], '收到。')
    await f.say('写作偏好先调成简略，再切换成详细。')
    expect(f.studio.account.mock.calls.map(c => c[1])).toEqual([{ settings: { preferences: { detail: 'less' } } },
      { settings: { preferences: { detail: 'more' } } }])
  })

  it('denies a hidden direct follow, global write, bulk read and silent book creation without approval', async () => {
    const f = await setup()
    const effect = vi.fn()
    Object.assign(f.studio, { createBlankBook: effect, globalMemory: effect, communityRead: effect })
    const batch = [call('studio_task_manage', { action: 'watch', current: true }), call('writing_memory_toggle', { enabled: true }),
      call('community_mark_read', { area: 'inbox', target: 'all' }), call('novel_blank_create', { title: '月色' }),
      call('writing_memory_save', { text: '偏好短句' }), call('book_watch', { book: target.novelTitle, text: '月色' })]
    directReview(f)
    queueTools(f, [[discover(...batch.map(c => c.function.name))], batch], '收到。')
    await f.act({ kind: 'chat', text: '《月色》里偏好短句，这个例子如何？', novelId: 'book', sessionId: 'thread' })
    expect(effect).not.toHaveBeenCalled()
    expect(f.store.read().account.agreements).toEqual([])
    expect(f.review).toHaveBeenCalledOnce()
  })
})

describe('appointment scope and short replies', () => {
  it.each(['ok', 'expired', 'hidden', 'new request', 'wrong target', 'withdrawn'])('uses only the eligible prior timing reference (%s)', async mode => {
    const f = await setup()
    for (const text of ['交稿', '核对船票']) await f.act({ kind: 'remind', text, due: iso(60000), zone })
    const initial = f.store.read().account.agreements
    const input = command({ kind: 'chat', text: '把提醒改到后天下午三点。', zone })
    queueTools(f, [[discover('assistant_agreements')], [list()]], '交稿还是核对船票？')
    await f.service.execute('a', input)
    if (mode === 'expired') f.state.now += 601000
    if (mode === 'new request') await f.say('先聊别的。')
    if (mode === 'hidden') await f.store.locked('a', async tx => {
      const row = (await tx.entry(input.id))!
      row.hidden = true
      await tx.save(row)
    })
    if (mode === 'ok' || mode === 'wrong target') directReview(f, { name: 'reminder_reschedule',
      args: { kind: 'remind', text: '核对船票', due: '2026-12-20T07:00:00Z', zone } })
    else directReview(f)
    queueTools(f, [[discover('reminder_reschedule')], [schedule(initial[mode === 'wrong target' ? 0 : 1].id)]], '收到。')
    await f.say(mode === 'withdrawn' ? '核对船票也保持原样。' : '核对船票那条。')
    const facts = JSON.stringify(reviews(f)[0].messages)
    expect(facts.includes('后天下午三点')).toBe(!['hidden', 'expired', 'new request'].includes(mode))
    expect(facts).not.toContain('交稿')
    expect(facts).not.toContain(initial[0].id)
    expect(f.store.read().account.agreements).toEqual(mode === 'ok' ? [initial[0], { ...initial[1], due: Date.parse(later.due) }] : initial)
  })

  it.each(['partial', 'reversed', 'same turn', 'changed', 'duplicate'])('never guesses an ambiguous ordinal (%s)', async mode => {
    const f = await setup()
    for (const text of ['交稿', '核对船票']) await f.act({ kind: 'remind', text, due: iso(60000), zone })
    if (mode !== 'same turn') {
      queueTools(f, [[discover('assistant_agreements')], [list()]], mode === 'partial' ? '交稿？' :
        mode === 'reversed' ? '核对船票或交稿？' : '交稿或核对船票？')
      await f.say('有哪些提醒？')
    }
    if (mode === 'changed') await f.store.locked('a', async tx => { tx.account.agreements.reverse() })
    const initial = f.store.read().account.agreements
    const grant = { name: 'agreement_cancel', args: { kind: 'remind', index: 2 } }
    if (mode === 'duplicate') directReview(f, grant, grant)
    else directReview(f, grant)
    queueTools(f, [[discover('assistant_agreements', 'agreement_cancel')], [list(), cancel(initial[1].id)]], '收到。')
    await f.say('取消第二条。')
    expect(f.store.read().account.agreements).toEqual(initial)
  })
})
