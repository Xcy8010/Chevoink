import { inkApi, type InkNotice, type InkNoticeSetting } from './ink-client'
import { backgroundLogin, noticeLogin, noticePreference, preferenceChanged } from './notice-preference'

const scope = '/api/ink-assistant/notifications/'
const worker = scope + 'worker.js'
const click = 'chevoink:open-ink'
const loginScope = (binding: string) => scope + binding + '/'
const script = (binding: string) => worker + '?login=' + binding
export const supported = () => window.isSecureContext && typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function'
const persistent = () => !!navigator.serviceWorker && 'PushManager' in window
const granted = () => supported() && Notification.permission === 'granted'
const applicationKey = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
export function noticeText({ kind, result }: InkNotice) {
  if (!['agreed', 'attention', 'both', 'result'].includes(kind)) return ''
  return [(kind === 'agreed' || kind === 'both') && '到约好的时间了。',
    (kind === 'attention' || kind === 'both') && '有创作任务等你回复。',
    (kind === 'result' || result === true) && '你关注或交办的事有了新消息。'].filter(Boolean).join('')
}

function sameLogin(reg: ServiceWorkerRegistration, binding: string) {
  return reg.scope === location.origin + loginScope(binding) && reg.active?.scriptURL === location.origin + script(binding)
}

function usableSubscription(sub: PushSubscription, key: Uint8Array) {
  if (!sub.endpoint || sub.expirationTime !== null && sub.expirationTime <= Date.now()) return false
  const application = sub.options?.applicationServerKey
  if (!application) return true
  const saved = new Uint8Array(application)
  return saved.length === key.length && saved.every((v, i) => v === key[i])
}

// Studio is outside the notification scope, so navigation does not reliably
// check for a new script. Refresh the same registration, never its subscription.
let lastUpdate: { binding: string; at: number } | undefined
const recentlyChecked = (binding: string) => lastUpdate?.binding === binding && Date.now() - lastUpdate.at < 60 * 60_000
async function updateWorker(reg: ServiceWorkerRegistration, binding: string) {
  if (recentlyChecked(binding) || reg.installing || reg.waiting || typeof reg.update !== 'function') return
  lastUpdate = { binding, at: Date.now() }
  try { await reg.update() } catch { /* Offline checks leave the active worker and current subscription intact. */ }
}

// Server registration can outlive the browser's permission or subscription.
// Checking the current login must not trigger a prompt or create a new one.
export async function deviceNoticeMode(owner: string, setting: InkNoticeSetting, current = () => true): Promise<InkNoticeSetting['mode']> {
  const { binding, mode, publicKey } = setting
  if (setting.owner !== owner || !/^[a-f0-9]{64}$/.test(binding) || !granted()) return 'off'
  if (mode === 'page') return backgroundLogin(owner) === binding ? 'page' : 'off'
  if (mode !== 'push' || !publicKey || !persistent()) return 'off'
  try {
    const reg = await navigator.serviceWorker.getRegistration(loginScope(binding))
    if (!reg || !sameLogin(reg, binding)) return 'off'
    const applicationServerKey = applicationKey(publicKey)
    if (reg.pushManager.permissionState &&
      await reg.pushManager.permissionState({ userVisibleOnly: true, applicationServerKey }) !== 'granted') return 'off'
    const sub = await reg.pushManager.getSubscription()
    if (!sub || !usableSubscription(sub, applicationServerKey) || !granted() || !sameLogin(reg, binding) || !current()) return 'off'
    void updateWorker(reg, binding)
    return 'push'
  } catch { return 'off' }
}

// Only a locally opted-in login needs a startup check. The authenticated
// device settings must still agree, including after a login change in another tab.
async function checkPushWorker(owner: string, signal: AbortSignal) {
  const binding = noticeLogin(owner, 'push')
  if (signal.aborted || !binding || !granted() || !persistent() || recentlyChecked(binding)) return
  const setting = await inkApi.notices(signal)
  const current = () => !signal.aborted && noticeLogin(owner, 'push') === binding
  if (setting.mode === 'push' && setting.binding === binding && current()) await deviceNoticeMode(owner, setting, current)
}

function remember(owner: string, mode: string, binding: string) {
  try { localStorage.setItem(noticePreference(owner), mode + ':' + binding) } catch { /* Optional page fallback. */ }
  window.dispatchEvent(new Event(preferenceChanged))
}

async function registration(binding: string) {
  if (!/^[a-f0-9]{64}$/.test(binding)) throw Error('Invalid login')
  // Login-specific scopes prevent a late permission dialog from replacing
  // a different account's subscription in the same browser.
  const registered = await navigator.serviceWorker.register(script(binding), { scope: loginScope(binding) })
  if (registered.active) return registered
  const fresh = registered.installing ?? registered.waiting
  if (!fresh) throw Error('Unavailable')
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      window.clearTimeout(timer)
      fresh.removeEventListener('statechange', changed)
      if (fresh.state === 'activated') resolve()
      else reject(Error('Unavailable'))
    }
    const changed = () => {
      if (fresh.state === 'activated' || fresh.state === 'redundant') finish()
    }
    const timer = window.setTimeout(finish, 8000)
    fresh.addEventListener('statechange', changed)
    changed()
  })
  return registered
}

export async function enableNotice(owner: string, binding: string, publicKey: string | null) {
  if (!supported()) return 'unsupported'
  if (await Notification.requestPermission() !== 'granted' || !granted()) return 'denied'
  if (publicKey && persistent()) {
    const reg = await registration(binding)
    if (!sameLogin(reg, binding)) throw Error('Unavailable')
    const applicationServerKey = applicationKey(publicKey)
    const prior = await reg.pushManager.getSubscription()
    const reuse = prior && usableSubscription(prior, applicationServerKey)
    if (prior && !reuse) await prior.unsubscribe()
    const sub = reuse ? prior : await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
    try {
      const keys = sub.toJSON().keys
      if (!granted() || !usableSubscription(sub, applicationServerKey) || !keys) throw Error('Unavailable')
      const subscription = { endpoint: sub.endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } }
      if (!(await inkApi.enroll(binding, { mode: 'push', subscription })).ok) throw Error('Unavailable')
    } catch (error) {
      if (!reuse) await sub.unsubscribe().catch(() => false)
      throw error
    }
    if (!granted()) return 'denied'
    remember(owner, 'push', binding)
    return 'push'
  }
  if ('serviceWorker' in navigator) await registration(binding).catch(() => null)
  if (!granted()) return 'denied'
  if (!(await inkApi.enroll(binding, { mode: 'page' })).ok) throw Error('Unavailable')
  remember(owner, 'page', binding)
  return backgroundLogin(owner) === binding ? 'page' : 'unsupported'
}

export async function disableNotice(owner: string, binding: string) {
  if (!(await inkApi.enroll(binding, { mode: 'off' })).ok) throw Error('Unavailable')
  if ([noticeLogin(owner, 'page'), noticeLogin(owner, 'push')].includes(binding)) remember(owner, 'off', binding)
  if (!('serviceWorker' in navigator)) return
  try {
    const reg = await navigator.serviceWorker.getRegistration(loginScope(binding))
    if (!reg || new URL(reg.scope).pathname !== loginScope(binding)) return
    await (await reg.pushManager?.getSubscription())?.unsubscribe()
    for (const item of await reg.getNotifications()) item.close()
    await reg.unregister()
  } catch { /* The authenticated device has already been opted out. */ }
}

// Push checks run on mount only. Background page delivery stays event-driven.
export function listenForNotices(owner: string, open: () => void) {
  const controller = new AbortController()
  const { signal } = controller
  queueMicrotask(() => { void checkPushWorker(owner, signal).catch(() => {}) })
  let timer = 0
  const focus = () => {
    if (signal.aborted) return
    window.focus()
    open()
  }
  const onMessage = (event: MessageEvent) => {
    const login = noticeLogin(owner, 'page') ?? noticeLogin(owner, 'push')
    if (login && event.data === click && event.origin === window.location.origin &&
      event.source && 'scriptURL' in event.source && event.source.scriptURL === location.origin + script(login)) focus()
  }
  const current = () => !signal.aborted && document.visibilityState === 'hidden' ? backgroundLogin(owner) : undefined
  async function check() {
    const login = current()
    if (!login) return
    const reg = 'serviceWorker' in navigator
      ? await navigator.serviceWorker.getRegistration(loginScope(login)).catch(() => null) : null
    if (login !== current()) return
    const info = await inkApi.nextNotice(login)
    if (!info || login !== current()) return
    const body = noticeText(info)
    if (!body) return
    const options = { tag: 'ink-reminder', body, icon: '/favicon-48.png' }
    if (reg && sameLogin(reg, login)) await reg.showNotification('启创墨域', options)
    else {
      const alert = new Notification('启创墨域', options)
      alert.onclick = () => { alert.close(); focus() }
    }
  }
  const changed = () => {
    window.clearTimeout(timer)
    if (current()) timer = window.setTimeout(() => { void check().catch(() => {}) }, 700)
  }
  const storage = (event: StorageEvent) => { if (event.key === noticePreference(owner)) changed() }
  window.addEventListener('chevoink:ink-updated', changed)
  window.addEventListener(preferenceChanged, changed)
  window.addEventListener('storage', storage)
  document.addEventListener('visibilitychange', changed)
  navigator.serviceWorker?.addEventListener('message', onMessage)
  changed()
  return () => {
    controller.abort()
    window.clearTimeout(timer)
    window.removeEventListener('chevoink:ink-updated', changed)
    window.removeEventListener(preferenceChanged, changed)
    window.removeEventListener('storage', storage)
    document.removeEventListener('visibilitychange', changed)
    navigator.serviceWorker?.removeEventListener('message', onMessage)
  }
}
