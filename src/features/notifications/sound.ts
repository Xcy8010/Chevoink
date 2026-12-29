import type { Tone } from './preferences'
import modi from './tones/modi.mp3'
import kouzhu from './tones/kouzhu.mp3'
import chenyan from './tones/chenyan.mp3'
import ciling from './tones/ciling.mp3'
import luoyin from './tones/luoyin.mp3'
import liuying from './tones/liuying.mp3'
import boxian from './tones/boxian.mp3'
import qingfeng from './tones/qingfeng.mp3'

const files = { modi, kouzhu, chenyan, ciling, luoyin, liuying, boxian, qingfeng }
type AudibleTone = keyof typeof files

// Unlock during a real interaction. No silent loop or keep-alive in background.
export function createSoundPlayer() {
  let context: AudioContext | undefined
  const cache = new Map<AudibleTone, Promise<AudioBuffer | null>>()
  const stops = new Set<() => void>()
  let disposed = false
  let attach: (() => Promise<void>) | undefined
  let connecting: Promise<void> | undefined
  let useDefault = false

  // Opening the physical device can block the main thread even when
  // setSinkId returns a promise. Unlock in the gesture, connect only for
  // an actual alert or preview. Never play a silent track to keep it alive.
  function openContext() {
    const prototype: AudioContext & { setSinkId?(id: string): Promise<void> } = AudioContext.prototype
    const route = prototype.setSinkId
    if (useDefault || !route) return new AudioContext()
    const options = { sinkId: { type: 'none' }, sampleRate: 48000 } as const
    let ctx: AudioContext
    try { ctx = new AudioContext(options) } catch { return new AudioContext() }
    attach = async () => {
      try {
        await route.call(ctx, '')
        // Chromium can resolve the device switch before it resumes the
        // graph. Wait for that transition instead of starting HTML audio too.
        if (!disposed && ctx.state === 'suspended') await ctx.resume()
      } catch {
        if (disposed) return
        useDefault = true
        context = undefined
        cache.clear()
        void ctx.close().catch(() => {})
      }
    }
    return ctx
  }
  function decode(tone: AudibleTone) {
    const ctx = context
    if (!ctx) return null
    const pending = cache.get(tone)
    if (pending) return pending
    const decoded = fetch(files[tone]).then(res => res.arrayBuffer()).then(bytes => ctx.decodeAudioData(bytes))
      .catch(() => { if (ctx === context) cache.delete(tone); return null })
    cache.set(tone, decoded)
    return decoded
  }
  function unlock(tones: Tone[] = []) {
    if (disposed || !window.AudioContext) return
    try {
      context ??= openContext()
      if (context.state !== 'running') void context.resume().catch(() => {})
      for (const tone of tones) if (tone !== 'mute') void decode(tone)
    } catch { /* HTML audio remains available on browsers with no usable context. */ }
  }

  function play(tone: Tone, volume: number, onEnd?: (failed: boolean) => void, current?: () => boolean) {
    if (disposed || !volume || tone === 'mute') { onEnd?.(false); return () => {} }
    const started = Date.now()
    let stopSource: (() => void) | undefined
    function finish(failed = false) {
      if (!stops.delete(cancel)) return
      window.clearTimeout(timer)
      stopSource?.()
      onEnd?.(failed)
    }
    function cancel() { finish() }
    stops.add(cancel)
    const timer = window.setTimeout(() => finish(true), 4500)
    async function start(id: AudibleTone) {
      const player = context
      if (attach) {
        connecting = attach().finally(() => { connecting = undefined })
        attach = undefined
      }
      const buffer = await decode(id)
      if (connecting) await connecting
      if (!stops.has(cancel)) return
      if (current && !current()) return finish()
      if (Date.now() - started > 3000) return finish(true)
      if (buffer && player === context && context?.state === 'running') {
        const source = context.createBufferSource()
        const gain = context.createGain()
        source.buffer = buffer
        gain.gain.value = volume / 100
        source.connect(gain).connect(context.destination)
        source.onended = () => finish()
        stopSource = () => {
          source.onended = null
          source.disconnect()
          gain.disconnect()
        }
        source.start()
        return
      }
      const audio = new Audio(files[id])
      audio.volume = volume / 100
      audio.onended = () => finish()
      audio.onerror = () => finish(true)
      stopSource = () => { audio.onended = audio.onerror = null; audio.pause() }
      await audio.play()
    }
    void start(tone).catch(() => finish(true))
    return cancel
  }
  function close() {
    disposed = true
    stops.forEach(stop => stop())
    cache.clear()
    void context?.close().catch(() => {})
  }
  const unlocked = () => !disposed && context?.state === 'running'
  return { play, unlock, close, unlocked, ready: () => unlocked() && !attach && !connecting }
}
