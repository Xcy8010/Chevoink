import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InkNoticeSetting } from '../../src/features/ink-assistant/ink-client.js'
import { deviceNoticeMode, listenForNotices } from '../../src/features/ink-assistant/ink-notices.js'
import { noticePreference } from '../../src/features/ink-assistant/notice-preference.js'
import { noticeWorker } from '../../api/lib/ink-assistant/worker.js'

const inkApi = vi.hoisted(() => ({ notices: vi.fn(), enroll: vi.fn(), nextNotice: vi.fn() }))
vi.mock('../../src/features/ink-assistant/ink-client.js', () => ({ inkApi }))
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })

const settle = () => new Promise<void>(resolve => setImmediate(resolve))
const owner = 'writer'
const origin = 'https://site.invalid'
const base = '/api/ink-assistant/notifications/'
function browser(letter: string) {
  const binding = letter.repeat(64)
  const setting: InkNoticeSetting = { owner, binding, mode: 'push', publicKey: 'AQID' }
  const preference = { value: 'push:' + binding }
  const permission = { permission: 'granted', requestPermission: vi.fn() }
  const sub = { endpoint: 'https://push.invalid', expirationTime: null, unsubscribe: vi.fn() }
  const reg = {
    scope: origin + base + binding + '/', active: { scriptURL: origin + base + 'worker.js?login=' + binding },
    update: vi.fn(async () => {}), unregister: vi.fn(), showNotification: vi.fn(),
    pushManager: { permissionState: vi.fn(async () => 'granted'), subscribe: vi.fn(), getSubscription: vi.fn(async () => sub) },
  }
  const serviceWorker = Object.assign(new EventTarget(), { register: vi.fn(), getRegistration: vi.fn(async () => reg) })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { isSecureContext: true, PushManager: {}, clearTimeout, setTimeout }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  vi.stubGlobal('Notification', permission)
  vi.stubGlobal('navigator', { serviceWorker })
  vi.stubGlobal('location', { origin })
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === noticePreference(owner) ? preference.value : null })
  inkApi.notices.mockResolvedValue(setting)
  const passive = () => {
    for (const fn of [permission.requestPermission, serviceWorker.register, reg.pushManager.subscribe, sub.unsubscribe,
      reg.unregister, reg.showNotification, inkApi.enroll, inkApi.nextNotice]) expect(fn).not.toHaveBeenCalled()
  }
  return { reg, sub, preference, permission, setting, serviceWorker, passive }
}

describe('same-URL notification worker upgrades', () => {
  it('checks the existing registration on startup once across StrictMode, navigation, settings and live events', async () => {
    const { reg, setting, serviceWorker, passive } = browser('a')
    listenForNotices(owner, vi.fn())()
    const close = listenForNotices(owner, vi.fn())
    await settle()
    expect(serviceWorker.getRegistration).toHaveBeenCalledWith(base + setting.binding + '/')
    expect(reg.update).toHaveBeenCalledOnce()
    for (let i = 0; i < 10; i++) window.dispatchEvent(new Event('chevoink:ink-updated'))
    close()
    const again = listenForNotices(owner, vi.fn())
    await settle()
    expect(await deviceNoticeMode(owner, setting)).toBe('push')
    expect(inkApi.notices).toHaveBeenCalledOnce()
    expect(reg.update).toHaveBeenCalledOnce()
    again()
    passive()
  })

  it('leaves the existing subscription usable if an update cannot reach the server', async () => {
    const { reg, setting, passive } = browser('b')
    reg.update.mockRejectedValueOnce(Error('offline'))
    expect(await deviceNoticeMode(owner, setting)).toBe('push')
    expect(await deviceNoticeMode(owner, setting)).toBe('push')
    expect(reg.update).toHaveBeenCalledOnce()
    passive()
  })

  it('skips opt-outs and checks the current server login and exact worker before an update', async () => {
    const { reg, setting, permission, serviceWorker, passive } = browser('c')
    async function visit() {
      const close = listenForNotices(owner, vi.fn())
      await settle()
      close()
    }
    permission.permission = 'denied'
    await visit()
    expect(inkApi.notices).not.toHaveBeenCalled()
    permission.permission = 'granted'
    for (const change of [{ mode: 'off' }, { owner: 'other' }, { binding: 'd'.repeat(64) }]) {
      inkApi.notices.mockResolvedValueOnce({ ...setting, ...change })
      await visit()
    }
    expect(serviceWorker.getRegistration).not.toHaveBeenCalled()
    reg.active.scriptURL += '&different=1'
    await visit()
    expect(reg.pushManager.getSubscription).not.toHaveBeenCalled()
    expect(reg.update).not.toHaveBeenCalled()
    passive()
  })

  it.each(['unmount', 'login', 'permission', 'worker'])('abandons a check after a late change in %s', async change => {
    const { reg, sub, permission, preference, passive } = browser('e')
    reg.pushManager.getSubscription.mockImplementationOnce(async () => {
      if (change === 'unmount') close()
      if (change === 'login') preference.value = 'push:' + 'f'.repeat(64)
      if (change === 'permission') permission.permission = 'denied'
      if (change === 'worker') reg.active.scriptURL += '&different=1'
      return sub
    })
    const close = listenForNotices(owner, vi.fn())
    await settle()
    expect(reg.pushManager.getSubscription).toHaveBeenCalledOnce()
    expect(reg.update).not.toHaveBeenCalled()
    close()
    passive()
  })

  it('activates the notification-only replacement without controlling Studio or making an alert on install', () => {
    const handlers: Record<string, (event: unknown) => void> = {}
    const skipWaiting = vi.fn(async () => {})
    const waitUntil = vi.fn()
    runInNewContext(noticeWorker, { self: { skipWaiting,
      addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn } } })
    handlers.install({ waitUntil })
    expect(skipWaiting).toHaveBeenCalledOnce()
    expect(waitUntil).toHaveBeenCalledWith(skipWaiting.mock.results[0].value)
    expect(Object.keys(handlers).sort()).toEqual(['install', 'notificationclick', 'push'])
  })
})
