// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { InkPortrait } from '@/features/ink-assistant/InkPortrait'
import { player } from '@/features/ink-assistant/motion/player.js'

vi.mock('@/features/ink-assistant/motion/walk.js', () => ({
  walkLayer: () => ({ reset() {}, render() {} }), preloadTurn() {},
}))
vi.mock('@/features/ink-assistant/motion/touch.js', () => ({
  headResponse: () => ({ stop() {}, live: false }), touchPet() {},
}))
vi.mock('@/features/ink-assistant/motion/gaze.js', () => ({
  observeGaze: () => ({ enable() {}, refresh() {} }),
}))

let callbacks: Map<number, () => void>, serial: number, ready: number, alpha: number
const videoPrototype = HTMLVideoElement.prototype
const requestDescriptor = Object.getOwnPropertyDescriptor(videoPrototype, 'requestVideoFrameCallback')
const cancelDescriptor = Object.getOwnPropertyDescriptor(videoPrototype, 'cancelVideoFrameCallback')

beforeEach(() => {
  callbacks = new Map(); serial = 0; ready = 0; alpha = 0
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockImplementation(() => ready)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    clearRect() {}, drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, alpha]) }),
  }) as unknown as CanvasRenderingContext2D)
  Object.defineProperty(videoPrototype, 'requestVideoFrameCallback', {
    configurable: true, value: (callback: () => void) => { const id = ++serial; callbacks.set(id, callback); return id },
  })
  Object.defineProperty(videoPrototype, 'cancelVideoFrameCallback', {
    configurable: true, value: (id: number) => callbacks.delete(id),
  })
})

afterEach(() => {
  cleanup(); document.body.replaceChildren()
  if (requestDescriptor) Object.defineProperty(videoPrototype, 'requestVideoFrameCallback', requestDescriptor)
  else Reflect.deleteProperty(videoPrototype, 'requestVideoFrameCallback')
  if (cancelDescriptor) Object.defineProperty(videoPrototype, 'cancelVideoFrameCallback', cancelDescriptor)
  else Reflect.deleteProperty(videoPrototype, 'cancelVideoFrameCallback')
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

function present() {
  const item = callbacks.entries().next().value!
  callbacks.delete(item[0]); item[1]()
}

it('keeps both skin thumbnails visible without starting any WebM decoder', () => {
  const mounted = render(<><InkPortrait fish={false} size={82} still/><InkPortrait fish size={82} still/></>)
  const choices = mounted.container.querySelectorAll<HTMLElement>('.paint')
  expect(choices[0].style.background).toContain('master.png')
  expect(choices[1].style.background).toContain('fish-turns.webp')
  expect(mounted.container.querySelectorAll('video')).toHaveLength(0)
})

it.each([0, 3])('keeps the selected artwork until a visible real frame even if play resolves (skin=%s)', async skin => {
  const host = document.createElement('div')
  document.body.append(host)
  const actor = player(host, undefined, undefined, skin, true)
  const poster = host.querySelector<HTMLElement>('span[aria-hidden]')!
  actor.pause(false)
  await Promise.resolve()
  expect(poster.hidden).toBe(false)
  expect(host.querySelector('video.front')).toBeNull()
  expect(callbacks.size).toBe(1)
  ready = 4
  present()
  expect(poster.hidden).toBe(false)
  alpha = 255
  present()
  expect(poster.hidden).toBe(true)
  expect(host.querySelector<HTMLElement>('video.front')?.dataset.skinId).toBe(String(skin))
  actor.dispose()
  expect(callbacks.size).toBe(0)
})

it('keeps the fallback when the browser cannot report an actual video frame', async () => {
  Reflect.deleteProperty(videoPrototype, 'requestVideoFrameCallback')
  const host = document.createElement('div')
  document.body.append(host)
  const actor = player(host, undefined, undefined, 0, true)
  const poster = host.querySelector<HTMLElement>('span[aria-hidden]')!
  actor.pause(false)
  await Promise.resolve()
  expect(poster.hidden).toBe(false)
  expect(host.querySelector('video.front')).toBeNull()
  actor.dispose()
})

it('cancels stale video frame callbacks when selecting a different skin and closing the preview', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const actor = player(host, undefined, undefined, 0, true)
  actor.pause(false)
  await Promise.resolve()
  const old = callbacks.values().next().value!
  actor.select(3)
  await Promise.resolve()
  const poster = host.querySelector<HTMLElement>('span[aria-hidden]')!
  expect(poster.style.background).toContain('fish-turns.webp')
  ready = 4; alpha = 255; old()
  expect(poster.hidden).toBe(false)
  expect(callbacks.size).toBe(1)
  present()
  expect(host.querySelector<HTMLElement>('video.front')?.dataset.skinId).toBe('3')
  actor.dispose()
  expect(callbacks.size).toBe(0)
  expect(host.querySelector('video,span[aria-hidden]')).toBeNull()
})

it('stops after six completely transparent frames without continuously reading back the GPU', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const actor = player(host, undefined, undefined, 0, true)
  actor.pause(false)
  await Promise.resolve()
  ready = 4
  for(let i=0;i<6;i++)present()
  expect(callbacks.size).toBe(0)
  expect(host.querySelector<HTMLElement>('span[aria-hidden]')?.hidden).toBe(false)
  expect(host.querySelector('video.front')).toBeNull()
  actor.dispose()
})
