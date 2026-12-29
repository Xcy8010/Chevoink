// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindNotifications, notify, setTaskView } from '@/features/notifications/delivery'
import { defaults, saveSettings, toneIds } from '@/features/notifications/preferences'
import { createSoundPlayer } from '@/features/notifications/sound'

const owner = 'sound-test'
let dispose: (() => void) | undefined
let resolve: () => void
let reject: () => void
let route: Promise<void>
const output = vi.fn()
const close = vi.fn(async () => {})
const source = vi.fn()
const play = vi.fn(async () => {})
const resume = vi.fn(async () => {})
const contexts = vi.fn()

class Basic {
  constructor(options?: unknown) { contexts(options) }
  state = 'running'
  close = close
  resume = resume
  decodeAudioData = async () => ({})
  createBufferSource() { return { start: source, connect: () => ({ connect() {} }), disconnect() {} } }
  createGain() { return { gain: { value: 0 }, disconnect() {} } }
}
class Routed extends Basic {
  setSinkId(id: string) { output(id); return route }
}
beforeEach(() => {
  vi.useFakeTimers()
  route = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  vi.stubGlobal('AudioContext', Routed)
  vi.stubGlobal('Audio', class { play = play; pause() {} })
  vi.stubGlobal('fetch', vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(1) })))
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('Notification', undefined)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  setTaskView(null, false)
})
afterEach(() => {
  dispose?.()
  dispose = undefined
  localStorage.clear()
  setTaskView(null, false)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.useRealTimers()
})

it('waits for the default output without starting a source or claiming readiness early', async () => {
  const player = createSoundPlayer()
  player.unlock(toneIds)
  player.unlock(toneIds)
  expect(contexts).toHaveBeenCalledExactlyOnceWith({ sinkId: { type: 'none' }, sampleRate: 48000 })
  expect(output).not.toHaveBeenCalled()
  expect(player.unlocked()).toBe(true)
  expect(fetch).toHaveBeenCalledTimes(8)
  expect(player.ready()).toBe(false)
  player.play('modi', 64)
  expect(output).toHaveBeenCalledExactlyOnceWith('')
  await vi.advanceTimersByTimeAsync(100)
  expect(source).not.toHaveBeenCalled()
  resolve()
  await vi.advanceTimersByTimeAsync(1)
  expect(player.ready()).toBe(true)
  expect(source).toHaveBeenCalledOnce()
  expect(play).not.toHaveBeenCalled()
  player.close()
  expect(player.ready()).toBe(false)
})

it.each(['close', 'mute', 'foreground', 'switch', 'volume', 'tone', 'ok'])('checks delayed playback in a single window on %s', async mode => {
  dispose = bindNotifications(owner)
  saveSettings(owner, { ...defaults(), volume: 0 })
  document.dispatchEvent(new Event('pointerdown'))
  saveSettings(owner, { ...defaults(), mode: '静音' })
  document.dispatchEvent(new Event('keydown'))
  expect(contexts).not.toHaveBeenCalled()
  saveSettings(owner, defaults())
  document.dispatchEvent(new Event('touchend'))
  notify(owner, { kind: 'done', id: 'a', session: 'book' })
  await vi.advanceTimersByTimeAsync(50)
  expect(source).not.toHaveBeenCalled()
  if (mode === 'close') dispose()
  if (mode === 'switch') dispose = bindNotifications('other')
  if (mode === 'foreground') setTaskView('book', false)
  if (mode === 'mute') saveSettings(owner, { ...defaults(), mode: '静音' })
  if (mode === 'volume') saveSettings(owner, { ...defaults(), volume: 40 })
  if (mode === 'tone') saveSettings(owner, { ...defaults(), mode: '自定义', sounds: { ...defaults().sounds, done: 'boxian' } })
  resolve()
  await vi.advanceTimersByTimeAsync(100)
  expect(source).toHaveBeenCalledTimes(mode === 'ok' ? 1 : 0)
  expect(play).not.toHaveBeenCalled()
})

it('preserves one early receipt while the default device connects and suppresses relays after playback', async () => {
  let deliver!: (data: unknown) => void
  let request: unknown
  vi.stubGlobal('BroadcastChannel', class {
    onmessage?: (value: { data: unknown }) => void
    constructor() { deliver = data => this.onmessage?.({ data }) }
    postMessage(data: unknown) { request = data }
    close() {}
  })
  dispose = bindNotifications(owner)
  document.dispatchEvent(new Event('pointerdown'))
  const at = Date.now()
  localStorage.setItem('chevoink:studio:notice-receipts:' + owner, JSON.stringify([
    { id: 'a', at, audio: { kind: 'done', session: 'book' } },
  ]))
  request = { sound: 'a', at }
  await vi.advanceTimersByTimeAsync(40)
  deliver(request)
  expect(output).toHaveBeenCalledExactlyOnceWith('')
  expect(source).not.toHaveBeenCalled()
  resolve()
  await vi.advanceTimersByTimeAsync(1200)
  deliver(request)
  await vi.advanceTimersByTimeAsync(1)
  expect(source).toHaveBeenCalledOnce()
  expect(play).not.toHaveBeenCalled()
})

it('falls back only once on a refused default output and uses conventional unlock on the next gesture', async () => {
  const player = createSoundPlayer()
  player.unlock()
  player.play('kouzhu', 77)
  reject()
  await vi.advanceTimersByTimeAsync(5)
  expect(source).not.toHaveBeenCalled()
  expect(play).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(player.ready()).toBe(false)
  player.unlock()
  expect(contexts).toHaveBeenLastCalledWith(undefined)
  expect(output).toHaveBeenCalledOnce()
  player.close()
})

it('keeps synchronous gesture resume on browsers without output selection', () => {
  vi.stubGlobal('AudioContext', class extends Basic { state = 'suspended' })
  const player = createSoundPlayer()
  player.unlock()
  expect(resume).toHaveBeenCalledOnce()
  expect(output).not.toHaveBeenCalled()
  expect(source).not.toHaveBeenCalled()
  player.close()
})

it('waits for a suspended graph to resume after switching output instead of playing a second fallback', async () => {
  let finish!: () => void
  vi.stubGlobal('AudioContext', class extends Routed {
    async setSinkId(id: string) {
      await super.setSinkId(id)
      this.state = 'suspended'
    }
    resume = vi.fn(() => new Promise<void>(done => { finish = () => { this.state = 'running'; done() } }))
  })
  const player = createSoundPlayer()
  player.unlock()
  player.play('modi', 72)
  resolve()
  await vi.advanceTimersByTimeAsync(25)
  expect(player.ready()).toBe(false)
  expect(source).not.toHaveBeenCalled()
  expect(play).not.toHaveBeenCalled()
  finish()
  await vi.advanceTimersByTimeAsync(1)
  expect(source).toHaveBeenCalledOnce()
  expect(play).not.toHaveBeenCalled()
  player.close()
})
