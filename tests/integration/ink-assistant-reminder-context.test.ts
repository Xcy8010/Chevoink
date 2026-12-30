import { expect, it } from 'vitest'
import { createInkService } from '../../api/lib/ink-assistant/service.js'
import { postgresInkStore } from '../../api/lib/ink-assistant/store.js'
import { temporaryJournal } from '../support/ink-assistant-journal.js'
import { available, withWriter } from '../support/ink-assistant-writing.js'
import { command, fixture, receipt } from '../unit/ink-assistant.fixture.js'
import { discover, nativeCall, queueTools } from '../unit/ink-assistant-native.fixture.js'

it.runIf(available)('recalls the committed reminder delivery as past history, not a new request', () =>
  withWriter(owner => temporaryJournal(owner, async db => {
    const f = fixture()
    const store = postgresInkStore(db)
    const boot = () => createInkService({ ...f, store, now: () => f.state.now })
    f.state.now = Date.parse('2026-12-30T07:47:00+08:00')
    await boot().execute(owner, command({ kind: 'adopt', name: '小墨', look: 'ink' }))
    const first = command({ kind: 'chat', text: '五分钟后叫我', zone: 'Asia/Shanghai' })
    const schedule = () => queueTools(f, [[discover('reminder_create')], [nativeCall('reminder_create', { afterSeconds: 300 })]], '时间到了我就喊你。')
    schedule()
    expect((await boot().execute(owner, first)).component?.kind).toBe('reminder')
    f.state.now = Date.parse('2026-12-30T07:54:00+08:00')
    const [arrival] = await boot().due()
    expect(arrival.owner).toBe(owner)
    expect(await boot().due()).toEqual([])
    await store.locked(owner, async tx => {
      expect(tx.account.agreements).toEqual([])
      expect((await tx.entry(first.id))?.outcome).toBe('done')
      const notice = (await tx.entry(arrival.turnId))!
      expect(notice).toMatchObject({ context: true, phase: 'done', notification: 'agreed', replySequence: expect.any(Number) })
      // Simulate precisely the old persisted r173 notification format, with no context flag.
      delete notice.context
      delete notice.memoryRevision
      await tx.save(notice)
    })
    f.state.now = Date.parse('2026-12-30T09:19:00+08:00')
    f.post.mockResolvedValueOnce(receipt('😘'))
    const emoji = command({ kind: 'chat', text: '😍', zone: 'Asia/Shanghai' })
    const before = f.post.mock.calls.length
    await boot().execute(owner, emoji)
    const messages = f.model.prepare.mock.calls.at(-1)![0].messages
    expect(messages.at(-1)).toEqual({ role: 'user', content: '😍' })
    expect(messages.some(m => m.role === 'assistant' && m.content.includes('这项历史提醒已触发并发送'))).toBe(true)
    expect(messages).toContainEqual({ role: 'assistant', content: '[2026-12-29T23:54:00.000Z，定时提醒已发送] 时间到啦。' })
    expect(messages.map(m => m.content).join('\n')).toContain('2026-12-30T01:19:00.000Z')
    expect(f.post).toHaveBeenCalledTimes(before + 1)
    expect(await store.locked(owner, tx => Promise.resolve(tx.account.agreements))).toEqual([])

    f.state.now += 60_000
    schedule()
    const again = command({ kind: 'chat', text: '再过五分钟提醒我一次', zone: 'Asia/Shanghai' })
    expect((await boot().execute(owner, again)).component?.kind).toBe('reminder')
    expect(await store.locked(owner, tx => Promise.resolve(tx.account.agreements))).toMatchObject([
      { anchor: again.id, due: f.state.now + 300000, kind: 'remind' },
    ])
  })), 45_000)
