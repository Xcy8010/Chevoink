import { isWindowsDesktopApp } from '../../../../lib/desktop-app'
import { VOICE_CACHE_NAME, VOICE_MANIFEST } from './voice-manifest'

export const voiceAssetUrl = (name: string) => new URL(VOICE_MANIFEST.baseUrl + name, globalThis.location.origin).href
export const voicePackFingerprint = VOICE_MANIFEST.files.map(file => file.sha256).join(':')
type Asset = typeof VOICE_MANIFEST.files[number]
export function voiceResponse(file: Asset, bytes: BodyInit) {
  return new Response(bytes, { headers: {
    'Content-Type': file.type, 'Content-Length': String(file.bytes), 'X-Voice-Sha256': file.sha256,
  } })
}

type VoiceStorage = {
  match(url: string): Promise<Response | undefined>
  put(url: string, response: Response): Promise<void>
  delete(url: string): Promise<unknown>
}

const directory = 'chevoink-voice-models'
const notFound = (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError'

// Under Windows this lives in the app's WebView2 profile. File names include
// the content hash. Closing the writable stream commits each verified file.
async function desktopStorage(create: boolean): Promise<VoiceStorage | undefined> {
  if (!isWindowsDesktopApp() || !navigator.storage?.getDirectory) return
  let dir: FileSystemDirectoryHandle
  try {
    const root = await navigator.storage.getDirectory()
    dir = await root.getDirectoryHandle(directory, { create })
  } catch (error) {
    if (!create && notFound(error)) return
    throw error
  }
  const assets = new Map(VOICE_MANIFEST.files.map(file => [voiceAssetUrl(file.name), file]))
  const key = (url: string) => assets.get(url)?.sha256 ?? 'verified-' + VOICE_MANIFEST.version
  return {
    async match(url) {
      try {
        const blob = await (await dir.getFileHandle(key(url))).getFile()
        const file = assets.get(url)
        if (!file) return new Response(blob)
        return blob.size === file.bytes ? voiceResponse(file, blob) : new Response(blob)
      } catch (error) {
        if (!notFound(error)) throw error
      }
    },
    async put(url, response) {
      const handle = await dir.getFileHandle(key(url), { create: true })
      const out = await handle.createWritable()
      await response.body!.pipeTo(out)
    },
    async delete(url) {
      try { await dir.removeEntry(key(url)) } catch (error) { if (!notFound(error)) throw error }
    },
  }
}

export async function deleteDesktopVoicePack() {
  if (!isWindowsDesktopApp() || !navigator.storage?.getDirectory) return
  const root = await navigator.storage.getDirectory()
  try { await root.removeEntry(directory, { recursive: true }) } catch (error) { if (!notFound(error)) throw error }
}

// Existing WebView2 installations stay readable in place without a second 240 MB copy.
export async function openVoiceStorage(create: boolean): Promise<VoiceStorage | undefined> {
  if (globalThis.caches && await caches.has(VOICE_CACHE_NAME)) return caches.open(VOICE_CACHE_NAME)
  const local = await desktopStorage(create)
  if (local) return local
  if (!globalThis.caches) throw new Error('无法访问本机语音包存储。')
  if (create) return caches.open(VOICE_CACHE_NAME)
}

/** Only a damaged marker or file metadata needs a local re-verification worker. */
export async function inspectVoiceStorage() {
  const store = await openVoiceStorage(false)
  if (!store) return 'missing'
  const marker = await store.match(voiceAssetUrl('.verified'))
  let verified = !!marker && await marker.text() === voicePackFingerprint
  let count = 0
  for (const file of VOICE_MANIFEST.files) {
    const response = await store.match(voiceAssetUrl(file.name))
    if (!response) continue
    count++
    if (response.headers.get('Content-Length') !== String(file.bytes) || response.headers.get('X-Voice-Sha256') !== file.sha256) verified = false
  }
  if (!count && !marker) return 'missing'
  if (count !== VOICE_MANIFEST.files.length) return 'incomplete'
  return verified ? 'ready' : 'verify'
}

export async function hasCachedVoicePack() {
  return await inspectVoiceStorage() === 'ready'
}
