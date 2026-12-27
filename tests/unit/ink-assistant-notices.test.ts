import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateVAPIDKeys } from 'web-push'
import { env } from '../../api/config/env.js'
import { pushDestination, sendBrowserNotice, subscription, vapidConfig } from '../../api/lib/ink-assistant/push-transport.js'
import { quietNow } from '../../api/lib/ink-assistant/attention.js'

const transport = vi.hoisted(() => vi.fn())
vi.mock('undici', async importOriginal => ({
  ...await importOriginal<typeof import('undici')>(),
  fetch: transport,
}))

const prior = { inkPushPublicKey: env.inkPushPublicKey, inkPushPrivateKey: env.inkPushPrivateKey, inkPushSubject: env.inkPushSubject }
afterEach(() => {
  Object.assign(env, prior)
  transport.mockReset()
})
const token = 'test-long-browser-address-123'
const endpoint = 'https://fcm.googleapis.com/fcm/send/' + token
function keys() {
  const vapid = generateVAPIDKeys()
  Object.assign(env, {
    inkPushPublicKey: vapid.publicKey,
    inkPushPrivateKey: vapid.privateKey,
    inkPushSubject: 'mailto:notice@example.invalid',
  })
  return { endpoint, keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') } }
}

describe('private browser notification delivery', () => {
  it.each(['fcm.googleapis.com/fcm/send/', 'fcm.googleapis.com/wp/', 'web.push.apple.com/',
    'updates.push.services.mozilla.com/wpush/v2/', 'wns2-bl2p.notify.windows.com/w/', 'a1.notify.windows.com/w/'])(
    'accepts a canonical browser destination at %s', prefix => expect(pushDestination('https://' + prefix + token)).toBe(true))
  it.each(['http://fcm.googleapis.com/fcm/send/' + token, endpoint + '?token=extra', endpoint + '#x', endpoint + '/path',
    'https://user@web.push.apple.com/' + token, 'https://web.push.apple.com:444/' + token,
    'https://a.notify.windows.com.invalid/w/' + token, 'https://example.invalid/w/' + token,
    'https://127.0.0.1/w/' + token, 'https://web.push.apple.com/short', 'not a URL'])(
    'rejects non-browser addresses and decorations (%s)', value => expect(pushDestination(value)).toBe(false))
  it('sends a single encrypted, short-lived wakeup through the configured dispatcher with no identifier or redirects', async () => {
    const target = keys()
    expect(subscription.safeParse(target).success).toBe(true)
    expect(subscription.safeParse({ ...target, keys: { ...target.keys, auth: 'not-valid' } }).success).toBe(false)
    expect(subscription.safeParse({ ...target, keys: { ...target.keys, p256dh: target.keys.p256dh + '=' } }).success).toBe(false)
    const cancel = vi.fn(async () => {})
    transport.mockResolvedValueOnce({ status: 201, body: { cancel } })
    const notice = { turnId: 'only-for-server', kind: 'agreed' } as const
    expect(await sendBrowserNotice(target, notice)).toBe(201)
    expect(transport).toHaveBeenCalledTimes(1)
    const [url, params] = transport.mock.calls[0]
    expect(url === endpoint && params.redirect === 'error' && params.method === 'POST').toBe(true)
    const headers = new Headers(params.headers)
    expect(headers.get('Content-Encoding')).toBe('aes128gcm')
    expect(headers.get('TTL')).toBe('90')
    expect(headers.has('Authorization')).toBe(true)
    expect(Buffer.isBuffer(params.body) && params.body.length > 100).toBe(true)
    expect(params.body.includes(notice.turnId) || params.body.includes('agreed')).toBe(false)
    expect(params.dispatcher.destroyed).toBe(true)
    expect(cancel).toHaveBeenCalledOnce()
  })
  it('keeps a definite response even if the body cannot be discarded, and never resends an unknown result', async () => {
    const target = keys()
    const notice = { turnId: 't', kind: 'attention' } as const
    transport.mockResolvedValueOnce({ status: 429, body: { cancel: async () => { throw Error('closed') } } })
    expect(await sendBrowserNotice(target, notice)).toBe(429)
    transport.mockRejectedValueOnce(Error('unknown delivery'))
    await expect(sendBrowserNotice(target, notice)).rejects.toThrow('unknown delivery')
    expect(transport).toHaveBeenCalledTimes(2)
    expect(transport.mock.calls[1][1].dispatcher.destroyed).toBe(true)
  })
  it('does not contact a browser endpoint without valid service credentials', async () => {
    const target = keys()
    env.inkPushSubject = 'invalid'
    expect(vapidConfig()).toBeNull()
    expect(await sendBrowserNotice(target, { turnId: 't', kind: 'agreed' })).toBe(503)
    expect(transport).not.toHaveBeenCalled()
  })
  it('honors an overnight quiet interval in local wall time, including its exact edges', () => {
    const quiet = (when: string, device = false) =>
      quietNow({ start: 22 * 60, end: 7 * 60, zone: 'Asia/Shanghai' }, Date.parse('2026-12-18T' + when + ':00+08:00'), device)
    expect(['21:59', '22:00', '23:59', '00:00', '06:59', '07:00'].map(t => quiet(t))).toEqual([false, true, true, true, true, false])
    expect(quiet('12:30', true)).toBe(true)
  })
})
