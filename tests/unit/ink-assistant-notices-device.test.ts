import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { noticeWorker } from '../../api/lib/ink-assistant/worker.js'
import { deviceNoticeMode, enableNotice, noticeText } from '../../src/features/ink-assistant/ink-notices.js'
import type { InkNotice, InkNoticeSetting } from '../../src/features/ink-assistant/ink-client.js'

const enroll = vi.hoisted(() => vi.fn())
vi.mock('../../src/features/ink-assistant/ink-client.js', () => ({ inkApi: { enroll } }))
afterEach(() => { enroll.mockReset(); vi.unstubAllGlobals() })

const binding = 'a'.repeat(64)
const setting: InkNoticeSetting = { owner: 'author', binding, mode: 'push', publicKey: 'AQID' }
const origin = 'https://site.invalid'
const scope = origin + '/api/ink-assistant/notifications/'
function device() {
  const values = new Map<string, string>()
  const permission = { permission: 'granted', requestPermission: vi.fn(async () => 'granted') }
  const sub = { endpoint: 'https://push.invalid', expirationTime: null as number | null,
    options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
    toJSON: () => ({ keys: { auth: 'only-test', p256dh: 'only-test' } }), unsubscribe: vi.fn(async () => true) }
  const reg = { scope: scope + binding + '/', active: { scriptURL: scope + 'worker.js?login=' + binding },
    pushManager: { getSubscription: vi.fn(async (): Promise<typeof sub | null> => sub), subscribe: vi.fn(async () => sub),
      permissionState: vi.fn(async () => 'granted') } }
  const serviceWorker = { getRegistration: vi.fn(async () => reg), register: vi.fn(async () => reg) }
  vi.stubGlobal('location', { origin })
  vi.stubGlobal('navigator', { serviceWorker })
  vi.stubGlobal('window', { PushManager: {}, isSecureContext: true, dispatchEvent: vi.fn() })
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key), setItem: (key: string, v: string) => values.set(key, v) })
  vi.stubGlobal('Notification', permission)
  enroll.mockResolvedValue({ ok: true })
  return { permission, reg, serviceWorker, sub }
}

describe('current-login capability rather than a stored toggle', () => {
  it('does not register or prompt while checking for a revoked, expired or mismatched subscription', async () => {
    const { permission, reg, sub, serviceWorker } = device()
    const read = () => deviceNoticeMode('author', setting)
    expect(await read()).toBe('push')
    expect(await deviceNoticeMode('other', setting)).toBe('off')
    expect(await deviceNoticeMode('author', { ...setting, publicKey: null })).toBe('off')
    expect(await deviceNoticeMode('author', { ...setting, binding: 'b'.repeat(64) })).toBe('off')
    permission.permission = 'denied'
    expect(await read()).toBe('off')
    permission.permission = 'granted'
    reg.pushManager.permissionState.mockResolvedValueOnce('denied')
    expect(await read()).toBe('off')
    reg.pushManager.getSubscription.mockResolvedValueOnce(null)
    expect(await read()).toBe('off')
    sub.expirationTime = Date.now() - 1
    expect(await read()).toBe('off')
    sub.expirationTime = null
    sub.options.applicationServerKey = new Uint8Array([8, 9]).buffer
    expect(await read()).toBe('off')
    expect(permission.requestPermission).not.toHaveBeenCalled()
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled()
    expect(serviceWorker.register).not.toHaveBeenCalled()
    expect(enroll).not.toHaveBeenCalled()
  })
  it('denies a stale granted response and reports only page delivery without a configured push service', async () => {
    const { permission, reg } = device()
    permission.permission = 'denied'
    expect(await enableNotice('author', binding, setting.publicKey)).toBe('denied')
    expect(enroll).not.toHaveBeenCalled()
    permission.permission = 'granted'
    expect(await enableNotice('author', binding, null)).toBe('page')
    expect(enroll).toHaveBeenCalledWith(binding, { mode: 'page' })
    expect(await deviceNoticeMode('author', { ...setting, mode: 'page' })).toBe('page')
    expect(await deviceNoticeMode('author', { ...setting, mode: 'page', binding: 'c'.repeat(64) })).toBe('off')
    expect(reg.pushManager.subscribe).not.toHaveBeenCalled()
  })
  it('replaces only a stale subscription on this login and never claims success on an unsuccessful enrollment', async () => {
    const { reg, sub } = device()
    const stale = { ...sub, expirationTime: 1, unsubscribe: vi.fn(async () => true) }
    reg.pushManager.getSubscription.mockResolvedValueOnce(stale)
    expect(await enableNotice('author', binding, setting.publicKey)).toBe('push')
    expect(stale.unsubscribe).toHaveBeenCalledOnce()
    expect(reg.pushManager.subscribe).toHaveBeenCalledOnce()
    reg.pushManager.getSubscription.mockResolvedValueOnce(null)
    enroll.mockResolvedValueOnce({ ok: false })
    await expect(enableNotice('author', binding, setting.publicKey)).rejects.toThrow('Unavailable')
    expect(sub.unsubscribe).toHaveBeenCalledOnce()
  })
})

function simulatePush(packet: object) {
  const showNotification = vi.fn()
  const handlers: Record<string, (event: unknown) => void> = {}
  runInNewContext(noticeWorker, { self: { registration: { showNotification },
    addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn } } })
  handlers.push({ data: { json: () => ({ ...packet, turnId: 'server-only', body: '秘密正文', text: '秘密标题' }) }, waitUntil: vi.fn() })
  return showNotification.mock.calls
}

describe('fixed private copy for worker and page alerts', () => {
  it.each<[InkNotice, object, string]>([
    [{ kind: 'agreed' }, { kind: 'agreed' }, '到约好的时间了。'],
    [{ kind: 'result' }, { kind: 'result' }, '你关注或交办的事有了新消息。'],
    [{ kind: 'attention' }, { kind: 'attention' }, '有创作任务等你回复。'],
    [{ kind: 'both' }, { kind: 'attention', agreed: true }, '到约好的时间了。有创作任务等你回复。'],
    [{ kind: 'attention', result: true }, { kind: 'attention', result: true }, '有创作任务等你回复。你关注或交办的事有了新消息。'],
    [{ kind: 'agreed', result: true }, { kind: 'agreed', result: true }, '到约好的时间了。你关注或交办的事有了新消息。'],
    [{ kind: 'both', result: true }, { kind: 'attention', agreed: true, result: true }, '到约好的时间了。有创作任务等你回复。你关注或交办的事有了新消息。'],
  ])('preserves only the expected categories %j', (page, packet, text) => {
    expect(noticeText(page)).toBe(text)
    const calls = simulatePush(packet)
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('启创墨域')
    expect(calls[0][1].body).toBe(text)
    expect(JSON.stringify(calls)).not.toMatch(/秘密|server-only/u)
  })
  it('never renders an unrelated event as an agreed reminder', () => {
    expect(simulatePush({ kind: 'suggestion' })).toEqual([])
    expect(noticeText({ kind: 'unknown' } as unknown as InkNotice)).toBe('')
  })
})
