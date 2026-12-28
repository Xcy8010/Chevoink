import { describe, expect, it } from 'vitest'
import { command, fixture } from './ink-assistant.fixture.js'

const state = { theme: 'system', bodyFont: 'sans', fontSize: 16, lineHeight: 1.8, contentWidth: 880,
  reducedMotion: false, autoFollow: true, fullscreenEnabled: false } as const
const check = (text = '改成深色模式') => command({ kind: 'chat', text, deviceCheck: true, device: state, zone: 'Asia/Shanghai' })
const done = (id: string, text = '改成深色模式') => command({
  kind: 'chat', text, device: { ...state, theme: 'dark' }, zone: 'Asia/Shanghai',
}, 0, id)

describe('validates device changes against the actual conversation before the device acts', () => {
  it('keeps the one-shot check silent and unbilled, accepting just the matching result once', async () => {
    const f = fixture()
    await f.adopt()
    const req = check()
    const first = await f.view()
    expect(await f.service.execute('a', req)).toEqual({ text: '', deviceReady: true })
    expect((await f.view()).turns).toEqual(first.turns)
    expect((await f.service.execute('a', req)).deviceReady).toBeUndefined()
    expect((await f.service.execute('a', done(req.id, '你以后叫黑猫'))).deviceReady).toBeUndefined()
    expect(f.store.read().account.profile?.name).toBe('小墨')
    expect(f.post).not.toHaveBeenCalled()
    const result = await f.boot().execute('a', done(req.id))
    expect(result.text).toBeTruthy()
    expect(await f.service.execute('a', done(req.id))).toEqual(result)
    expect(f.post).toHaveBeenCalledTimes(1)
    expect((await f.view()).turns.filter(t => t.id === req.id)).toHaveLength(1)
  })
  it.each(['改成深色模式', '把创作模式改成严谨创作', '把字号调到18号'])('uses the reminder subject as text only: %s', async text => {
    const f = fixture()
    await f.adopt()
    await f.say('明早八点提醒我')
    expect(f.store.read().account.reminderQuestionId).toBeTruthy()
    expect((await f.service.execute('a', check(text))).deviceReady).toBeUndefined()
    expect(f.store.read().account.agreements).toMatchObject([{ text, kind: 'remind' }])
    expect(f.post).not.toHaveBeenCalled()
  })
  it('does not turn a late device result into the answer to a newer question', async () => {
    const f = fixture()
    await f.adopt()
    const req = check()
    expect((await f.service.execute('a', req)).deviceReady).toBe(true)
    await f.say('明早八点提醒我')
    const question = f.store.read().account.reminderQuestionId
    expect(question).toBeTruthy()
    await f.service.execute('a', done(req.id))
    expect(f.store.read().account.reminderQuestionId).toEqual(question)
    expect(f.store.read().account.agreements).toEqual([])
    expect(f.post).not.toHaveBeenCalled()
  })
  it('allows only the current device receipt to restore a change and consumes it once', async () => {
    const f = fixture()
    await f.adopt()
    const first = check()
    expect((await f.service.execute('a', first)).deviceReady).toBe(true)
    const dark = { ...state, theme: 'dark' as const }
    await f.service.execute('a', command({ kind: 'chat', text: '改成深色模式', zone: 'Asia/Shanghai',
      device: { ...dark, modified: true } }, 0, first.id))
    expect(f.store.read().account.lastSetting).toMatchObject({ device: true, id: first.id })
    const text = '撤销刚才的主题设置'
    const undo = (undoOf: string) => command({ kind: 'chat', text, deviceCheck: true, device: { ...dark, undoOf } })
    expect((await f.service.execute('a', undo(check().id))).deviceReady).toBeUndefined()
    const ready = undo(first.id)
    expect((await f.service.execute('a', ready)).deviceReady).toBe(true)
    const restored = command({ kind: 'chat', text, device: { ...state, undoOf: first.id,
      outcome: { status: 'undone', fields: ['theme'] } } }, 0, ready.id)
    const receipt = await f.boot().execute('a', restored)
    expect(f.store.read().account.lastSetting).toBeUndefined()
    expect(await f.service.execute('a', restored)).toEqual(receipt)
    expect((await f.service.execute('a', undo(first.id))).deviceReady).toBeUndefined()
    expect((await f.view()).turns.filter(turn => turn.id === ready.id)).toHaveLength(1)
  })
})
