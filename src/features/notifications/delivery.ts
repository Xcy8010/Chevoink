import { audible, notifications, readSettings, type NoticeKind } from './preferences'
import { createSoundPlayer } from './sound'
import { readDeviceSelection } from '@/lib/auth-token'

export type Notice = { kind: NoticeKind; id: string; session?: string }
type View = { ink: boolean; session: string | null; settings: boolean }
const view: View = { ink: false, session: null, settings: false }
const isFocused = () => document.visibilityState === 'visible' && document.hasFocus()

export function watching(current: View, event: Notice) {
  if (current.settings) return false
  return event.kind === 'ink' ? current.ink : !!event.session && current.session === event.session
}

export function setTaskView(session: string | null, settings: boolean) {
  view.session = session
  view.settings = settings
}
export function setInkView(open: boolean) { view.ink = open }

type Receipt = { id: string; at: number; audio?: Pick<Notice, 'kind' | 'session'> }
const receipts = (owner: string) => 'chevoink:studio:notice-receipts:' + owner
const timely = (at: number) => Number.isSafeInteger(at) && Date.now() >= at && Date.now() - at <= 5000
// Claim an event once across windows. Keep only short-lived opaque IDs, never text.
function claim(owner: string, receipt: Receipt) {
  try {
    const key = receipts(owner)
    const items: Receipt[] = JSON.parse(localStorage.getItem(key) ?? '[]')
    const now = Date.now()
    const recent = items.filter(item => now - item.at < 120_000 && item.at <= now)
    if (recent.some(item => item.id === receipt.id)) return false
    localStorage.setItem(key, JSON.stringify([...recent.slice(-63), receipt]))
  } catch { delete receipt.audio } // Storage unavailable: play only in the originating window.
  return true
}

// A channel message alone never authorizes an alert. A peer can only consume
// the audio portion of a matching, recent receipt under the same owner lock.
function takeAudio(owner: string, id: string, at: number): Notice | undefined {
  try {
    const key = receipts(owner)
    const items: Receipt[] = JSON.parse(localStorage.getItem(key) ?? '[]')
    const item = items.find(row => row.id === id && row.at === at)
    if (!item?.audio || !Object.prototype.hasOwnProperty.call(notifications, item.audio.kind)) return
    const { kind, session } = item.audio
    delete item.audio
    localStorage.setItem(key, JSON.stringify(items))
    return { kind, id, session }
  } catch { return }
}

let active: ReturnType<typeof bind> | undefined
function bind(owner: string, device: string | null) {
  const sound = createSoundPlayer()
  const seen = new Map<string, number>()
  const timers = new Set<number>()
  let channel: BroadcastChannel | undefined
  let closed = false
  let primed = false
  function current() {
    const selected = readDeviceSelection()
    return !closed && (selected?.id ?? null) === device && (!selected?.userId || selected.userId === owner)
  }
  const unlock = () => {
    if (!current()) return
    if (primed) {
      sound.unlock()
      return
    }
    const settings = readSettings(owner)
    if (settings.mode === '静音' || !settings.volume) return
    sound.unlock(Object.values(settings.sounds))
    primed = true
  }
  const gestures = ['pointerdown', 'keydown', 'touchend']
  gestures.forEach(name => document.addEventListener(name, unlock, true))
  const visible = (event: Notice) => isFocused() && watching(view, event)
  function later(delay: number, run: () => void) {
    const timer = window.setTimeout(() => { timers.delete(timer); run() }, delay)
    timers.add(timer)
  }
  function exclusive(commit: () => void) {
    if (navigator.locks) void navigator.locks.request('chevoink:studio:notice:' + owner, commit).catch(() => {})
    else commit()
  }
  function play(event: Notice, at: number) {
    const settings = readSettings(owner)
    if (!audible(settings, event.kind) || visible(event)) return
    const tone = settings.sounds[event.kind]
    sound.play(tone, settings.volume, undefined, () => {
      const latest = readSettings(owner)
      return current() && timely(at) && !visible(event) && audible(latest, event.kind) &&
        latest.sounds[event.kind] === tone && latest.volume === settings.volume
    })
  }
  function relay(id: string, at: number, fallback = false) {
    exclusive(() => {
      if (!current() || !timely(at) || !fallback && !sound.unlocked()) return
      const event = takeAudio(owner, id, at)
      if (event) play(event, at)
    })
  }
  function remember(id: string) {
    seen.set(id, Date.now())
    if (seen.size > 128) seen.delete(seen.keys().next().value!)
  }
  try {
    channel = new BroadcastChannel('chevoink:studio:notifications:' + owner)
    channel.onmessage = ({ data }) => {
      if (!current()) return
      if (data?.check && visible(data.check)) channel?.postMessage({ viewed: data.check.id })
      if (typeof data?.viewed === 'string') remember(data.viewed)
      if (typeof data?.sound === 'string' && timely(data.at) && primed) relay(data.sound, data.at)
    }
  } catch { /* Optional on embedded browsers. */ }

  function send(event: Notice) {
    if (!current()) return
    const now = Date.now()
    if (seen.has(event.id) && now - seen.get(event.id)! < 120_000) return
    const here = visible(event)
    if (here) channel?.postMessage({ viewed: event.id })
    else if (!isFocused()) channel?.postMessage({ check: { id: event.id, kind: event.kind, session: event.session } })
    function commit() {
      if (!current() || !timely(now)) return
      const watched = here || visible(event) || seen.has(event.id) && seen.get(event.id)! >= now
      remember(event.id)
      const settings = readSettings(owner)
      const receipt: Receipt = { id: event.id, at: now }
      if (!watched && channel && audible(settings, event.kind) && !(primed && sound.unlocked())) {
        receipt.audio = { kind: event.kind, session: event.session }
      }
      if (!claim(owner, receipt) || watched || !settings.alerts[event.kind]) return
      if (receipt.audio) {
        channel?.postMessage({ sound: event.id, at: now })
        later(1100, () => relay(event.id, now, true))
      } else play(event, now)
      // Ink already has its own device notification delivery and permission flow.
      if (event.kind !== 'ink' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          const notice = new Notification('启创墨域', { body: notifications[event.kind].name, silent: true, tag: event.id })
          notice.onclick = () => { notice.close(); if (current()) window.focus() }
        } catch { /* Mobile browsers can require a service worker for system alerts. */ }
      }
    }
    if (isFocused() || !channel) exclusive(commit)
    else later(160, () => exclusive(commit))
  }
  function close() {
    if (closed) return
    closed = true
    channel?.close()
    timers.forEach(id => window.clearTimeout(id))
    gestures.forEach(name => document.removeEventListener(name, unlock, true))
    sound.close()
  }
  return { owner, send, close }
}

export function bindNotifications(owner: string, device: string | null = readDeviceSelection()?.id ?? null) {
  active?.close()
  const binding = bind(owner, device)
  active = binding
  return () => {
    if (active === binding) active = undefined
    binding.close()
  }
}

export function notify(owner: string, event: Notice) {
  if (active?.owner === owner) active.send(event)
}
