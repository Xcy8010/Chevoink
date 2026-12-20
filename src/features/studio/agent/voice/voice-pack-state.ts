import { deleteVoiceModel, getVoiceModelStatus } from './speech-engine'
import { VOICE_PACK_CHANGED, voicePackProgress } from './voice-pack-download'

export type PackState = 'checking' | 'ready' | 'missing' | 'incomplete' | 'unavailable' | 'deleting'
let state: PackState = 'checking'
let inspection: AbortController | undefined
let channel: BroadcastChannel | undefined
const listeners = new Set<() => void>()

export const readPack = () => state

function publish(next: PackState) {
  state = next
  for (const listener of listeners) listener()
}

function invalidate() {
  inspection?.abort()
  inspection = undefined
}

// The installation belongs to this device, independently of a composer, recording or task.
export function refreshPack() {
  if (state === 'deleting' || voicePackProgress() !== null || !listeners.size) return
  invalidate()
  const request = new AbortController()
  inspection = request
  if (state !== 'ready') publish('checking')
  void getVoiceModelStatus(request.signal).then(ready => {
    if (inspection === request) publish(ready ? 'ready' : 'missing')
  }, error => {
    if (inspection === request) publish(error?.name === 'VoicePackIncomplete' ? 'incomplete' : 'unavailable')
  }).finally(() => {
    if (inspection === request) inspection = undefined
  })
}

function onVisible() {
  if (!document.hidden) refreshPack()
}

function changed(event: Event) {
  if (event instanceof CustomEvent && event.detail === 'installed') {
    invalidate()
    publish('ready')
  } else refreshPack()
  channel?.postMessage(null)
}

export function subscribePack(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener(VOICE_PACK_CHANGED, changed)
    window.addEventListener('pageshow', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    if (typeof window.BroadcastChannel === 'function') {
      channel = new BroadcastChannel(VOICE_PACK_CHANGED)
      channel.onmessage = refreshPack
    }
    refreshPack()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    invalidate()
    window.removeEventListener(VOICE_PACK_CHANGED, changed)
    window.removeEventListener('pageshow', onVisible)
    document.removeEventListener('visibilitychange', onVisible)
    channel?.close()
    channel = undefined
    if (state !== 'deleting') state = 'checking'
  }
}

export async function removePack() {
  if (state === 'deleting' || voicePackProgress() !== null) return
  invalidate()
  publish('deleting')
  try {
    await deleteVoiceModel()
    publish('missing')
    channel?.postMessage(null)
  } catch (error) {
    publish('unavailable')
    throw error
  }
}
