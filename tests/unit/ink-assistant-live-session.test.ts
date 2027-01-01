import { EventEmitter } from 'node:events'
import type { Request, Response } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isDeviceSessionActive } from '../../api/lib/auth-session.js'
import {
  closeConfigurationStreams, hasForegroundSession, notifyConfigurationChange, notifyCreditResetCommitted,
  notifyInkCommitted, notifyInkStudioCommitted, notifyMembershipCommitted, streamConfigurationChanges,
} from '../../api/lib/live-configuration.js'

const login = { userId: 'author', deviceId: 'tablet', tokenVersion: 7 }
type Login = typeof login & { accessOnlyUntil?: number }
const hint = { novelId: 'book', sessionId: 'task' }
const active = vi.mocked(isDeviceSessionActive)
vi.mock('../../api/lib/auth-session.js', () => ({
  getSessionUserId: (req: { login: Login | null }) => req.login?.userId ?? null,
  requireDeviceIdentity: (req: { login: Login }) => req.login,
  isDeviceSessionActive: vi.fn(),
}))

function connect(identity: Login | null = login, mode: 'background' | 'head' | 'foreground' = 'foreground') {
  const res = Object.assign(new EventEmitter(), {
    set: vi.fn(), write: vi.fn((_frame: string) => true), end: vi.fn(), destroy: vi.fn(),
  })
  const req = { method: mode === 'head' ? 'HEAD' : 'GET', login: identity, query: mode === 'background' ? { inkBackground: '1' } : {} }
  streamConfigurationChanges(req as unknown as Request, res as unknown as Response, vi.fn())
  res.write.mockClear()
  return res
}

function deferCheck() {
  let finish!: (allowed: boolean) => void
  active.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
  return (allowed: boolean) => finish(allowed)
}

beforeEach(() => {
  vi.useFakeTimers()
  active.mockReset().mockResolvedValue(true)
})
afterEach(() => { closeConfigurationStreams(); vi.useRealTimers() })

describe('private configuration updates', () => {
  it('delivers a plan invalidation to the author only without including the plan or overwriting other book hints', async () => {
    const author = connect(), other = connect({ ...login, userId: 'other' })
    const changed = { novelId: 'book', planSaved: true as const, title: '私密题名', content: '未发布正文' }
    notifyInkStudioCommitted('author', changed)
    notifyInkStudioCommitted('author', changed)
    notifyInkStudioCommitted('author', { novelId: 'book' })
    await vi.advanceTimersByTimeAsync(50)
    expect(other.write).not.toHaveBeenCalled()
    expect(author.write.mock.calls.map(([frame]) => JSON.parse(frame.split('\n')[1].slice(6)))).toEqual([
      { id: expect.any(String), novelId: 'book', planSaved: true }, { id: expect.any(String), novelId: 'book' },
    ])
  })

  it('checks the original device and version again on every batch, isolating revoked tabs and accounts', async () => {
    const first = connect(), second = connect()
    const other = connect({ ...login, userId: 'other' })
    const phone = connect({ ...login, deviceId: 'phone' }, 'background')
    notifyInkStudioCommitted('author', hint)
    await vi.advanceTimersByTimeAsync(50)
    expect(active).toHaveBeenCalledTimes(2)
    expect(active).toHaveBeenCalledWith(login)
    expect(first.write).toHaveBeenCalledOnce()
    expect(second.write.mock.calls).toEqual(first.write.mock.calls)
    active.mockImplementation(async identity => identity.deviceId !== login.deviceId || identity.tokenVersion !== login.tokenVersion)
    const renewed = connect({ ...login, tokenVersion: 8 }, 'background')
    notifyInkStudioCommitted('author', { ...hint, sessionId: 'new' })
    notifyCreditResetCommitted(['author'])
    notifyMembershipCommitted('author')
    notifyInkCommitted('author')
    await vi.advanceTimersByTimeAsync(50)
    expect(active).toHaveBeenCalledTimes(5)
    for (const tab of [first, second]) {
      expect(tab.end).toHaveBeenCalledOnce()
      expect(tab.write).toHaveBeenCalledOnce()
    }
    expect(phone.write).toHaveBeenCalledTimes(5)
    expect(renewed.write).toHaveBeenCalledTimes(4)
    expect(other.write).not.toHaveBeenCalled()
    expect(other.end).not.toHaveBeenCalled()
    expect(hasForegroundSession('author')).toBe(false)
    expect(hasForegroundSession('other')).toBe(true)
  })

  it('coalesces repeated invalidations without combining distinct sessions or delaying public events', async () => {
    const first = connect(), second = connect(), guest = connect(null), head = connect(login, 'head')
    for (let i = 0; i < 500; ++i) notifyInkStudioCommitted('author', hint)
    notifyInkStudioCommitted('author', { ...hint, sessionId: 'next', library: true, created: true })
    notifyConfigurationChange('models')
    for (const tab of [first, second, guest]) expect(tab.write).toHaveBeenCalledExactlyOnceWith('event: models\ndata: changed\n\n')
    expect(active).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(50)
    expect(active).toHaveBeenCalledOnce()
    expect(first.write).toHaveBeenCalledTimes(3)
    expect(first.write.mock.calls[1][0]).toContain('"sessionId":"task"')
    expect(first.write.mock.calls[2][0]).toContain('"sessionId":"next","library":true,"created":true')
    expect(second.write.mock.calls).toEqual(first.write.mock.calls)
    expect(guest.write).toHaveBeenCalledOnce()
    expect(head.write).not.toHaveBeenCalled()
    expect(head.end).toHaveBeenCalledOnce()
  })

  it('never uses an in-flight check for a later commit or a newly opened tab', async () => {
    const first = connect(), closing = connect()
    const finish = deferCheck()
    notifyInkStudioCommitted('author', hint)
    await vi.advanceTimersByTimeAsync(50)
    closing.emit('close')
    const later = connect()
    active.mockResolvedValue(false)
    notifyInkStudioCommitted('author', { novelId: 'later' })
    await vi.advanceTimersByTimeAsync(500)
    expect(active).toHaveBeenCalledOnce()
    expect(first.write).not.toHaveBeenCalled()
    finish(true)
    await vi.advanceTimersByTimeAsync(50)
    expect(active).toHaveBeenCalledTimes(2)
    expect(first.write).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"novelId":"book"'))
    expect(closing.write).not.toHaveBeenCalled()
    expect(later.write).not.toHaveBeenCalled()
    expect(later.end).toHaveBeenCalledOnce()
  })

  it('drops queued work on close and ignores a late failure after shutdown and reconnect', async () => {
    const closing = connect()
    notifyInkCommitted('author')
    closing.emit('close')
    await vi.advanceTimersByTimeAsync(50)
    expect(active).not.toHaveBeenCalled()
    const first = connect()
    const finish = deferCheck()
    notifyInkStudioCommitted('author', hint)
    await vi.advanceTimersByTimeAsync(50)
    closeConfigurationStreams()
    const replacement = connect()
    finish(false)
    notifyInkCommitted('author')
    await vi.advanceTimersByTimeAsync(50)
    expect(first.write).not.toHaveBeenCalled()
    expect(first.end).toHaveBeenCalledOnce()
    expect(replacement.write).toHaveBeenCalledExactlyOnceWith('event: ink\ndata: changed\n\n')
    expect(replacement.end).not.toHaveBeenCalled()
  })

  it('fails closed on unavailable authorization, retaining the anonymous heartbeat and announcements', async () => {
    const tab = connect(), guest = connect(null)
    active.mockRejectedValueOnce(new Error('unavailable'))
    notifyInkStudioCommitted('author', hint)
    await vi.advanceTimersByTimeAsync(50)
    expect(tab.end).toHaveBeenCalledOnce()
    expect(hasForegroundSession('author')).toBe(false)
    notifyCreditResetCommitted('all')
    notifyConfigurationChange('announcements')
    await vi.advanceTimersByTimeAsync(25_000)
    expect(active).toHaveBeenCalledOnce()
    expect(tab.write).not.toHaveBeenCalled()
    expect(guest.write.mock.calls).toEqual([['event: announcements\ndata: changed\n\n'], [': keep-alive\n\n']])
  })

  it('respects a shorter credential lease even if another tab on the device remains active', async () => {
    vi.setSystemTime(0)
    const short = connect({ ...login, accessOnlyUntil: 1 }), normal = connect()
    const finish = deferCheck()
    notifyInkStudioCommitted('author', hint)
    await vi.advanceTimersByTimeAsync(1000)
    finish(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(short.write).not.toHaveBeenCalled()
    expect(short.end).toHaveBeenCalledOnce()
    expect(normal.write).toHaveBeenCalledOnce()
  })
})
