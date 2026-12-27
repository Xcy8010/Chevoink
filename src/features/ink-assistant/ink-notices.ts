import { inkApi } from './ink-client'
import { backgroundLogin, noticeLogin, noticePreference, preferenceChanged } from './notice-preference'

const scope = '/api/ink-assistant/notifications/'
const worker = scope + 'worker.js'
const click = 'chevoink:open-ink'
const loginScope = (binding: string) => scope + binding + '/'
const script = (binding: string) => worker + '?login=' + binding
export const supported = () => window.isSecureContext && 'Notification' in window
const persistent = () => 'serviceWorker' in navigator && 'PushManager' in window
const text = (kind: 'attention' | 'agreed' | 'both') => kind === 'both'
  ? '约好的时间到了，还有创作任务等你确认。' : kind === 'attention' ? '有一项创作任务等你确认。' : '到约好的时间了，来看看小墨的消息吧。'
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
  if (await Notification.requestPermission() !== 'granted') return 'denied'
  if (publicKey && persistent()) {
    const reg = await registration(binding)
    const bytes = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'))
    const applicationServerKey = Uint8Array.from(bytes, character => character.charCodeAt(0))
    const prior = await reg.pushManager.getSubscription()
    const sub = prior ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
    try {
      const keys = sub.toJSON().keys
      if (!keys || !(await inkApi.enroll(binding, { mode: 'push', subscription: { endpoint: sub.endpoint,
        keys: { auth: keys.auth, p256dh: keys.p256dh } } })).ok) throw Error('Unavailable')
    } catch (error) {
      if (!prior) await sub.unsubscribe().catch(() => false)
      throw error
    }
    remember(owner, 'push', binding)
    return 'push'
  }
  if ('serviceWorker' in navigator) await registration(binding).catch(() => null)
  if (!(await inkApi.enroll(binding, { mode: 'page' })).ok) throw Error('Unavailable')
  remember(owner, 'page', binding)
  return 'page'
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

// This path is for an open background tab without a cloud push provider.
// Never poll a user who has no pending event. Server claims are per device.
export function listenForNotices(owner: string, open: () => void) {
  let closed = false
  let timer = 0
  const focus = () => {
    if (closed) return
    window.focus()
    open()
  }
  const onMessage = (event: MessageEvent) => {
    const login = noticeLogin(owner, 'page') ?? noticeLogin(owner, 'push')
    if (login && event.data === click && event.origin === window.location.origin &&
      event.source && 'scriptURL' in event.source && event.source.scriptURL === location.origin + script(login)) focus()
  }
  const current = () => !closed && document.visibilityState === 'hidden' ? backgroundLogin(owner) : undefined
  async function check() {
    const login = current()
    if (!login) return
    const reg = 'serviceWorker' in navigator
      ? await navigator.serviceWorker.getRegistration(loginScope(login)).catch(() => null) : null
    if (login !== current()) return
    const info = await inkApi.nextNotice(login)
    if (!info || login !== current()) return
    const options = { tag: 'ink-reminder', body: text(info.kind), icon: '/favicon-48.png' }
    if (reg?.active && new URL(reg.scope).pathname === loginScope(login)) await reg.showNotification('启创墨域', options)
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
    closed = true
    window.clearTimeout(timer)
    window.removeEventListener('chevoink:ink-updated', changed)
    window.removeEventListener(preferenceChanged, changed)
    window.removeEventListener('storage', storage)
    document.removeEventListener('visibilitychange', changed)
    navigator.serviceWorker?.removeEventListener('message', onMessage)
  }
}
