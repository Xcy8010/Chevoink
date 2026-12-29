import { directReview } from './ink-assistant-direct.fixture.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { askSubject, nominate, respondSubject } from './ink-assistant-device.fixture.js'
import { describe, expect, it } from 'vitest'
import { command, fixture } from './ink-assistant.fixture.js'

const state = { theme: 'system', bodyFont: 'sans', fontSize: 16, lineHeight: 1.8, contentWidth: 880,
  reducedMotion: false, autoFollow: true, fullscreenEnabled: false } as const
const check = (text = '改成深色模式') => command({ kind: 'chat', text, deviceCheck: true, device: state, zone: 'Asia/Shanghai' })
const done = (id: string, deviceReceipt: string, text = '改成深色模式') => command({
  kind: 'chat', text, deviceReceipt, device: { ...state, theme: 'dark', modified: true }, zone: 'Asia/Shanghai',
}, 0, id)

describe('validates device changes against the actual conversation before the device acts', () => {
  it('bills only the selected provider rounds and keeps the one-shot grant silent, accepting just the matching result once', async () => {
    const f = fixture()
    await f.adopt()
    const req = check()
    directReview(f, { name: 'device_settings_apply', args: { patch: { theme: 'dark' } } })
    nominate(f, { patch: { theme: 'dark' } })
    const grant = await f.service.execute('a', req)
    expect(grant).toMatchObject({ text: '', deviceReady: true, devicePlan: { request: req.id, epoch: 0, plan: { patch: { theme: 'dark' } } } })
    const ticket = grant.devicePlan!.ticket
    expect(JSON.stringify(await f.view())).not.toContain(ticket)
    expect(await f.service.status('a', req.id, req.epoch)).toEqual({ text: '', deviceReady: true })
    expect((await f.service.execute('a', done(req.id, check().id))).deviceReady).toBeUndefined()
    expect((await f.service.execute('a', req)).deviceReady).toBeUndefined()
    expect((await f.service.execute('a', done(req.id, ticket, '你以后叫黑猫'))).deviceReady).toBeUndefined()
    expect(f.store.read().account.profile?.name).toBe('小墨')
    expect(f.post).toHaveBeenCalledTimes(2)
    const result = await f.boot().execute('a', done(req.id, ticket))
    expect(result.text).toBeTruthy()
    expect(await f.service.execute('a', done(req.id, ticket))).toEqual(result)
    expect(f.post).toHaveBeenCalledTimes(3)
    expect(f.model.prepare.mock.calls.at(-1)?.[0].messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringContaining('"status":"ok"') })
    expect(JSON.stringify(f.model.prepare.mock.calls)).not.toContain(ticket)
    expect((await f.view()).turns.filter(t => t.id === req.id)).toHaveLength(1)
  })
  it.each(['改成深色模式', '把创作模式改成严谨创作', '把字号调到18号'])('uses the reminder subject as text only: %s', async text => {
    const f = fixture()
    await f.adopt()
    directReview(f, { name: 'reminder_question', args: { due: '2026-12-19T00:00:00Z', zone: 'Asia/Shanghai' } })
    askSubject(f)
    await f.say('明早八点提醒我')
    expect(f.store.read().account.reminderQuestionId).toBeTruthy()
    directReview(f, { name: 'reminder_create', args: { text: text, due: '2026-12-19T00:00:00Z', zone: 'Asia/Shanghai' } })
    respondSubject(f, text)
    expect((await f.service.execute('a', check(text))).deviceReady).toBeUndefined()
    expect(f.store.read().account.agreements).toMatchObject([{ text, kind: 'remind' }])
    expect(f.post).toHaveBeenCalledTimes(6)
  })
  it('does not turn a late device result into the answer to a newer question', async () => {
    const f = fixture()
    await f.adopt()
    const req = check()
    directReview(f, { name: 'device_settings_apply', args: { patch: { theme: 'dark' } } })
    nominate(f, { patch: { theme: 'dark' } })
    const ticket = (await f.service.execute('a', req)).devicePlan!.ticket
    directReview(f, { name: 'reminder_question', args: { due: '2026-12-19T00:00:00Z', zone: 'Asia/Shanghai' } })
    askSubject(f)
    await f.say('明早八点提醒我')
    const question = f.store.read().account.reminderQuestionId
    expect(question).toBeTruthy()
    await f.service.execute('a', done(req.id, ticket))
    expect(f.store.read().account.reminderQuestionId).toEqual(question)
    expect(f.store.read().account.agreements).toEqual([])
    expect(f.post).toHaveBeenCalledTimes(5)
  })
  it('allows only the current device receipt to restore a change and consumes it once', async () => {
    const f = fixture()
    await f.adopt()
    const first = check()
    directReview(f, { name: 'device_settings_apply', args: { patch: { theme: 'dark' } } })
    nominate(f, { patch: { theme: 'dark' } })
    const ticket = (await f.service.execute('a', first)).devicePlan!.ticket
    const dark = { ...state, theme: 'dark' as const }
    await f.service.execute('a', command({ kind: 'chat', text: '改成深色模式', zone: 'Asia/Shanghai',
      deviceReceipt: ticket, device: { ...dark, modified: true } }, 0, first.id))
    expect(f.store.read().account.lastSetting).toMatchObject({ device: true, id: first.id })
    const text = '撤销刚才的主题设置'
    const undo = (undoOf: string) => command({ kind: 'chat', text, deviceCheck: true, device: { ...dark, undoOf } })
    directReview(f, { name: 'device_settings_apply', args: { undo: {} } })
    nominate(f, { undo: {} })
    expect((await f.service.execute('a', undo(check().id))).deviceReady).toBeUndefined()
    const ready = undo(first.id)
    directReview(f, { name: 'device_settings_apply', args: { undo: {} } })
    nominate(f, { undo: {} })
    const deviceReceipt = (await f.service.execute('a', ready)).devicePlan!.ticket
    const restored = command({ kind: 'chat', text, deviceReceipt, device: { ...state, undoOf: first.id,
      outcome: { status: 'undone', fields: ['theme'] } } }, 0, ready.id)
    const receipt = await f.boot().execute('a', restored)
    expect(f.store.read().account.lastSetting).toBeUndefined()
    expect(await f.service.execute('a', restored)).toEqual(receipt)
    directReview(f, { name: 'device_settings_apply', args: { undo: {} } })
    nominate(f, { undo: {} })
    expect((await f.service.execute('a', undo(first.id))).deviceReady).toBeUndefined()
    expect((await f.view()).turns.filter(turn => turn.id === ready.id)).toHaveLength(1)
  })

  it.each(['status', 'review'] as const)('closes a lost grant on %s without replay or a permanently busy turn', async path => {
    const f = fixture()
    await f.adopt()
    const req = check()
    directReview(f, { name: 'device_settings_apply', args: { patch: { theme: 'dark' } } })
    nominate(f, { patch: { theme: 'dark' } })
    const ticket = (await f.service.execute('a', req)).devicePlan!.ticket
    f.state.now += 120001
    if (path === 'status') await f.service.status('a', req.id, 0)
    else await f.boot().review('a')
    expect(f.store.read().entries.get(req.id)?.phase).toBe('done')
    expect(f.store.read().account.activeDevice).toBeUndefined()
    expect((await f.view()).turns.find(t => t.id === req.id)?.pending).toBeFalsy()
    expect(await f.service.status('a', req.id, 0)).toMatchObject({ failure: 'unknown', delivery: 'unanswered' })
    await f.service.execute('a', done(req.id, ticket))
    expect(f.store.read().account.lastSetting).toBeUndefined()
    expect(f.post).toHaveBeenCalledTimes(2)
    directReview(f, { name: 'device_settings_apply', args: { patch: { theme: 'dark' } } })
    nominate(f, { patch: { theme: 'dark' } })
    expect((await f.service.execute('a', check())).deviceReady).toBe(true)
  })

  it('keeps verified mixed results only for the original device continuation', async () => {
    const f = fixture()
    await f.adopt()
    const req = check('看看我的作品，再改成深色模式')
    f.studio.library.mockResolvedValueOnce({ facts: { 可见作品数: 17 }, dependencies: [] })
    directReview(f, { name: 'device_settings_apply', args: { patch: { theme: 'dark' } } })
    queueTools(f, [[discover('device_settings_apply'), nativeCall('ink_find', { area: 'books' })],
      [nativeCall('device_settings_apply', { patch: { theme: 'dark' } })]])
    const ticket = (await f.service.execute('a', req)).devicePlan!.ticket
    expect(JSON.stringify(f.store.read().entries.get(req.id))).not.toContain('可见作品数')
    const command = done(req.id, ticket, '看看我的作品，再改成深色模式')
    await f.service.execute('a', command)
    expect(JSON.stringify(f.model.prepare.mock.calls.at(-1)?.[0].messages)).toContain('可见作品数')
    expect(f.studio.library).toHaveBeenCalledOnce()
    await f.service.execute('a', command)
    expect(f.post).toHaveBeenCalledTimes(3)
  })
})
