// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindNotifications, notify, setInkView, setTaskView } from '@/features/notifications/delivery'
import { defaults, saveSettings, settingsKey } from '@/features/notifications/preferences'

const play = vi.hoisted(() => vi.fn())
vi.mock('@/features/notifications/sound', () => ({
  createSoundPlayer: () => ({ play, unlock: vi.fn(), close: vi.fn() }),
}))

const owner = 'notification-test'
const event = { kind: 'done', id: 'done:r', session: 'a' } as const
let dispose: () => void
let focused = true
beforeEach(() => {
  vi.useFakeTimers()
  focused = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('Notification', undefined)
  setTaskView('a', false)
  dispose = bindNotifications(owner)
})
afterEach(() => {
  dispose()
  setTaskView(null, false)
  setInkView(false)
  localStorage.removeItem(settingsKey(owner))
  localStorage.removeItem('chevoink:studio:notice-receipts:' + owner)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  play.mockClear()
})

it('does not replay an already viewed result on blur, but plays the next one once', async () => {
  notify(owner, event)
  await vi.runAllTimersAsync()
  focused = false
  notify(owner, event)
  expect(play).not.toHaveBeenCalled()
  notify(owner, { ...event, id: 'done:next' })
  dispose()
  dispose = bindNotifications(owner)
  notify(owner, { ...event, id: 'done:next' })
  await vi.runAllTimersAsync()
  expect(play).toHaveBeenCalledExactlyOnceWith('kouzhu', 78, undefined, expect.any(Function))
  expect(play.mock.calls[0][3]()).toBe(false)
})

it('honors the latest owner, custom sounds, viewing scope, and silence settings', async () => {
  setInkView(true)
  const prefs = defaults()
  prefs.mode = '自定义'
  prefs.volume = 45
  prefs.sounds.question = 'boxian'
  prefs.alerts.failed = false
  saveSettings(owner, prefs)
  notify('different-owner', { ...event, session: 'b' })
  notify(owner, { kind: 'ink', id: 'ink:1' })
  notify(owner, { kind: 'failed', session: 'b', id: 'failed:1' })
  notify(owner, { kind: 'question', session: 'b', id: 'ask:1' })
  await vi.runAllTimersAsync()
  expect(play).toHaveBeenCalledExactlyOnceWith('boxian', 45, undefined, expect.any(Function))
  const stillAudible = play.mock.calls[0][3]
  expect(stillAudible()).toBe(true)
  setTaskView('b', false)
  expect(stillAudible()).toBe(false)
  setTaskView('a', false)
  saveSettings(owner, { ...prefs, volume: 0 })
  expect(stillAudible()).toBe(false)
})

it('checks the foreground window before playing and cancels delayed audio on sign-out', async () => {
  dispose()
  focused = false
  const post = vi.fn()
  class Channel {
    onmessage?: (e: { data: { viewed: string } }) => void
    postMessage(message: { check: { id: string } }) {
      post(message)
      if (message.check.id === event.id) this.onmessage?.({ data: { viewed: event.id } })
    }
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', Channel)
  dispose = bindNotifications(owner)
  notify(owner, event)
  await vi.advanceTimersByTimeAsync(1500)
  expect(post).toHaveBeenCalledWith({ check: event })
  expect(play).not.toHaveBeenCalled()
  notify(owner, { ...event, id: 'done:next' })
  dispose()
  await vi.runAllTimersAsync()
  expect(play).not.toHaveBeenCalled()
})

it('publishes an actual card without audio activation, suppresses display in the watched conversation, and relays a hidden claim once', async () => {
  dispose()
  const visual = vi.fn()
  dispose = bindNotifications(owner, null, visual)
  const item = { id: 'agent:visual', kind: 'done', avatar: 'agent', source: '任务', title: '任务完成', body: '正文', at: Date.now() } as const
  notify(owner, { ...event, foreground: { ...item, id: event.id } })
  expect(visual).not.toHaveBeenCalled()
  const next = { kind: 'done', id: item.id, session: 'b', foreground: item } as const
  focused = false
  notify(owner, next)
  expect(play).toHaveBeenCalledTimes(1)
  expect(visual).not.toHaveBeenCalled()
  focused = true
  notify(owner, next)
  notify(owner, next)
  expect(visual).toHaveBeenCalledExactlyOnceWith(item)
  expect(play).toHaveBeenCalledTimes(1)
  saveSettings(owner, { ...defaults(), volume: 0 })
  notify(owner, { ...next, id: 'silent', foreground: { ...item, id: 'silent' } })
  expect(visual).toHaveBeenCalledTimes(2)
  expect(play).toHaveBeenCalledTimes(1)
})
