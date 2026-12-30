// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAgentNotifications, wakeAgentNotice, type AgentNoticeEvent } from '@/features/notifications/use-agent-notifications'
import { useAgentUnreadSessions } from '@/features/notifications/agent-unread'
import { bindNotifications, setTaskView } from '@/features/notifications/delivery'
import { requestJson } from '@/app/api-client'
import { defaults, saveSettings } from '@/features/notifications/preferences'
const play = vi.hoisted(() => vi.fn())
vi.mock('@/features/notifications/sound', () => ({
  createSoundPlayer: () => ({ play, unlock: vi.fn(), close: vi.fn(), unlocked: () => true }),
}))
vi.mock('@/app/api-client', () => ({ requestJson: vi.fn() }))
const now = Date.parse('2026-12-28T12:00:00Z')
const iso = (n: number) => new Date(now + n).toISOString()
function item(id: string, session = 's', at = 1000): AgentNoticeEvent {
  return { id, sessionId: session, novelId: 'book', runId: 'r', seq: 1, kind: 'message', at: iso(at), title: '真实写作任务', body: '真实完成文本' }
}
let owner = 0
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('Notification', undefined)
  vi.mocked(requestJson).mockReset()
  play.mockClear()
})
afterEach(() => {
  setTaskView(null, false)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
it('uses a single real feed, suppresses initial history, clears only the actual loaded session, and honors silence', async () => {
  const uid = 'observer-' + (++owner)
  let feed = { serverAt: iso(0), items: [] as AgentNoticeEvent[] }
  vi.mocked(requestJson).mockImplementation(async () => feed)
  const card = vi.fn()
  const stop = bindNotifications(uid, null, card)
  const hook = renderHook(() => { useAgentNotifications(uid, null); return useAgentUnreadSessions(uid) })
  try {
    await act(async () => vi.advanceTimersByTimeAsync(80))
    expect(card).not.toHaveBeenCalled()
    feed = { serverAt: iso(1000), items: [item('before', 'old', -1000), item('new')] }
    await act(async () => { wakeAgentNotice(); await vi.advanceTimersByTimeAsync(80) })
    expect(card).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: '真实完成文本', source: '真实写作任务', route: '/studio/novel/book?session=s' }))
    expect(play).toHaveBeenCalledTimes(1)
    expect([...hook.result.current]).toEqual(['s'])
    saveSettings(uid, { ...defaults(), volume: 0 })
    feed = { serverAt: iso(2000), items: [item('new'), item('silent', 'b', 2000)] }
    await act(async () => { wakeAgentNotice(); await vi.advanceTimersByTimeAsync(80) })
    expect(card).toHaveBeenCalledTimes(2)
    expect(play).toHaveBeenCalledTimes(1)
    expect([...hook.result.current]).toEqual(['s','b'])
    await act(async () => setTaskView('s', false, false))
    expect([...hook.result.current]).toEqual(['s','b'])
    await act(async () => setTaskView('s', false, true))
    expect([...hook.result.current]).toEqual(['b'])
    feed = { serverAt: iso(40000), items: [item('old-reconnect', 'c', 3000)] }
    await act(async () => { wakeAgentNotice(); await vi.advanceTimersByTimeAsync(80) })
    expect([...hook.result.current]).toEqual(['b','c'])
    expect(card).toHaveBeenCalledTimes(2)
    expect(play).toHaveBeenCalledTimes(1)
  } finally { hook.unmount(); stop() }
})
it('uses hints only to request an exact authenticated run, without alerting on a missing event or leaking an owner', async () => {
  const uid = 'observer-' + (++owner)
  vi.mocked(requestJson).mockResolvedValue({ serverAt: iso(0), items: [] })
  const card = vi.fn(), stop = bindNotifications(uid, null, card)
  const hook = renderHook(({ scope }) => { useAgentNotifications(scope, null); return useAgentUnreadSessions(scope) }, { initialProps: { scope: uid } })
  try {
    await act(async () => vi.advanceTimersByTimeAsync(80))
    await act(async () => { wakeAgentNotice({ runId: 'r', sessionId: 's', throughSeq: 4 }); await vi.advanceTimersByTimeAsync(80) })
    expect(vi.mocked(requestJson).mock.calls.map(call => call[0]).some(url => url.includes('runId=r') && url.includes('sessionId=s') && url.includes('throughSeq=4'))).toBe(true)
    expect(hook.result.current.size).toBe(0)
    expect(card).not.toHaveBeenCalled()
    // A newly committed exact event may have been created just before the
    // initial baseline. Other pre-baseline journal history remains silent.
    vi.mocked(requestJson).mockImplementation(async (url) => ({
      serverAt: iso(0), items: url.includes('runId=r') ?
        [{ ...item('late', 's', -50), seq: 4 }, { ...item('old', 'old', -50), seq: 3 }] : [],
    }))
    await act(async () => { wakeAgentNotice({ runId: 'r', sessionId: 's', throughSeq: 4 }); await vi.advanceTimersByTimeAsync(80) })
    expect(card).toHaveBeenCalledTimes(1)
    expect([...hook.result.current]).toEqual(['s'])
    expect(vi.mocked(requestJson).mock.calls.some(([url]) => url.includes('runId=r') && new URL('https://local.test' + url).searchParams.get('since') === iso(0))).toBe(true)
    hook.rerender({ scope: uid + '-other' })
    expect(hook.result.current.size).toBe(0)
  } finally { hook.unmount(); stop() }
})
