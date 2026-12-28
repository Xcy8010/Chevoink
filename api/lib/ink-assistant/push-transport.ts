import { Agent, fetch } from 'undici'
import { z } from 'zod'
import { env } from '../../config/env.js'
import { parsePublicHttpUrl, publicEgressLookup } from '../public-http.js'

// Only browser-owned, capability-style Web Push destinations. Bind to a
// specific path family, reject all URL decorations and disable redirects.
export function pushDestination(value: string) {
  try {
    const url = parsePublicHttpUrl(value)
    if (url.href !== value || url.hash || url.search || value.length > 2048) return false
    const host = url.hostname
    if (host === 'fcm.googleapis.com') return /^\/(?:fcm\/send|wp)\/[a-zA-Z0-9_:-]{16,1900}$/.test(url.pathname)
    if (host === 'updates.push.services.mozilla.com') return /^\/wpush\/v[12]\/[a-zA-Z0-9_=-]{16,1900}$/.test(url.pathname)
    if (host === 'web.push.apple.com') return /^\/[a-zA-Z0-9_-]{16,1900}$/.test(url.pathname)
    if (host === 'wns2-bl2p.notify.windows.com' || /^[a-z0-9-]+\.notify\.windows\.com$/.test(host)) {
      return /^\/w\/[a-zA-Z0-9_=-]{16,1900}$/.test(url.pathname)
    }
    return false
  } catch { return false }
}

const key = (length: number) => z.string().max(100).regex(/^[a-zA-Z0-9_-]+$/).refine(value => {
  const data = Buffer.from(value, 'base64url')
  return data.length === length && data.toString('base64url') === value && (length !== 65 || data[0] === 4)
})
export const subscription = z.strictObject({
  endpoint: z.string().max(2048).refine(pushDestination),
  keys: z.strictObject({ p256dh: key(65), auth: key(16) }),
})
export type Subscription = z.infer<typeof subscription>
const noticeKind = z.enum(['agreed', 'attention', 'result'])
export type Notice = { turnId: string; kind: z.infer<typeof noticeKind> }
export type PushNotice = Notice & { agreed?: true; result?: true }

export function vapidConfig() {
  const { inkPushPublicKey: publicKey, inkPushPrivateKey: privateKey, inkPushSubject: subject } = env
  if (!key(65).safeParse(publicKey).success || !key(32).safeParse(privateKey).success ||
    !/^(?:https:\/\/|mailto:)[^\s]+$/.test(subject)) return null
  return { publicKey, privateKey, subject }
}

export async function sendBrowserNotice(target: Subscription, notice: PushNotice) {
  const config = vapidConfig()
  if (!config) return 503
  const { generateRequestDetails } = await import('web-push')
  // No account identifier, author text, nickname, task id or outbound href.
  const packet = { kind: noticeKind.parse(notice.kind), ...(notice.agreed === true && { agreed: true }),
    ...(notice.result === true && { result: true }) }
  const request = generateRequestDetails(subscription.parse(target), JSON.stringify(packet),
    { TTL: 90, urgency: 'normal', vapidDetails: config })
  if (!request.body || request.endpoint !== target.endpoint) throw Error('Invalid notification')
  const dispatcher = new Agent({ connections: 1, maxHeaderSize: 16384, allowH2: false,
    connect: { lookup: publicEgressLookup, timeout: 4500 } })
  try {
    const result = await fetch(request.endpoint, {
      method: 'POST', headers: request.headers, body: request.body, redirect: 'error',
      dispatcher, signal: AbortSignal.timeout(6500),
    })
    try { await result.body?.cancel() } catch { /* the status is authoritative */ }
    return result.status
  } finally { await dispatcher.destroy() }
}
