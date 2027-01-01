// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { InkPortrait } from '@/features/ink-assistant/InkPortrait'
import { inkLookIds } from '../../shared/ink-profile-look'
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
  vi.useRealTimers()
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

it('keeps all skin thumbnails visible without starting any WebM decoder', () => {
  const mounted = render(<>{inkLookIds.map(look => <InkPortrait key={look} look={look} size={82} still/>)}</>)
  const choices = mounted.container.querySelectorAll<HTMLElement>('.paint')
  expect(choices).toHaveLength(inkLookIds.length)
  for (const [i, look] of inkLookIds.entries()) {
    const asset = look === 'ink' ? 'master.png' : look === 'fish' ? 'fish-turns.webp' : look + '/front.webp'
    expect(choices[i].style.background).toContain(asset)
  }
  expect(mounted.container.querySelectorAll('video')).toHaveLength(0)
})

it.each([0, 9, 3, 4, 5, 6, 7, 8])('keeps the selected artwork until a visible real frame even if play resolves (skin=%s)', async skin => {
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

it('never exchanges stills or late frames when switching from whale to fish and back', async () => {
  const mounted = render(<InkPortrait look="whale" preview/>)
  const poster = () => mounted.container.querySelector<HTMLElement>('.paint > span[aria-hidden]')!
  await Promise.resolve()
  const first = callbacks.values().next().value!
  expect(poster().style.background).toContain('whale/front.webp')
  mounted.rerender(<InkPortrait look="fish" preview/>)
  await Promise.resolve()
  const second = callbacks.values().next().value!
  expect(poster().style.background).toContain('fish-turns.webp')
  mounted.rerender(<InkPortrait look="whale" preview/>)
  await Promise.resolve()
  ready = 4; alpha = 255
  first(); second()
  expect(poster().hidden).toBe(false)
  expect(callbacks.size).toBe(1)
  present()
  expect(mounted.container.querySelector<HTMLElement>('video.front')?.dataset.skinId).toBe('4')
  expect(poster().hidden).toBe(true)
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

it('keeps the live profile visible through primed, empty and superseded action frames', async () => {
  ready = 4
  const host = document.createElement('div')
  document.body.append(host)
  const actor = player(host)
  actor.pause(false)
  await Promise.resolve()
  expect(host.querySelector<HTMLElement>('span[aria-hidden]')?.hidden).toBe(false)
  alpha = 255
  present()
  const current = () => host.querySelector<HTMLVideoElement>('video.front')?.dataset.action
  expect(current()).toBe('idle')
  actor.act('whale')
  alpha = 0
  await Promise.resolve()
  present()
  expect(current()).toBe('idle')
  const stale = callbacks.values().next().value!
  actor.act('dance')
  alpha = 255
  stale()
  expect(current()).toBe('idle')
  present()
  expect(current()).toBe('dance')
  expect(host.querySelectorAll('video.front')).toHaveLength(1)
  actor.dispose()
  expect(callbacks.size).toBe(0)
})

it('holds the last decoded settings portrait while another skin is slow or cancelled', async () => {
  vi.useFakeTimers()
  ready = 4
  alpha = 255
  const mounted = render(<InkPortrait look="whale" preview/>)
  await Promise.resolve()
  present()
  const front = () => mounted.container.querySelector<HTMLVideoElement>('video.front')
  const previous = front()
  expect(previous?.dataset.skinId).toBe('4')
  mounted.rerender(<InkPortrait look="catGirl" preview/>)
  await vi.advanceTimersByTimeAsync(110)
  ready = 0
  present()
  expect(front()).toBe(previous)
  mounted.rerender(<InkPortrait look="qivi" preview/>)
  await vi.advanceTimersByTimeAsync(110)
  expect(front()).toBe(previous)
  ready = 4
  present()
  expect(front()?.dataset.skinId).toBe('9')
  expect(mounted.container.querySelectorAll('video.front')).toHaveLength(1)
  mounted.unmount()
  expect(callbacks.size).toBe(0)
})

it('only lands the latest entrance, keeps its framing, then returns to the matching idle', async () => {
  vi.useFakeTimers()
  ready = 4
  alpha = 255
  const mounted = render(<InkPortrait look="ink" preview/>)
  await Promise.resolve()
  present()
  const front = () => mounted.container.querySelector<HTMLVideoElement>('video.front')!
  for (const look of inkLookIds.slice(1)) {
    mounted.rerender(<InkPortrait look={look} preview/>)
    await vi.advanceTimersByTimeAsync(45)
    expect(callbacks.size).toBe(0)
  }
  await vi.advanceTimersByTimeAsync(65)
  expect(callbacks.size).toBe(1)
  expect(front().dataset.skinId).toBe('0')
  present()
  expect(front().src).toContain('/arrivals/catBoy.webm')
  const stale = front().onended!.bind(front())
  mounted.rerender(<InkPortrait look="fish" preview/>)
  await vi.advanceTimersByTimeAsync(110)
  stale(new Event('ended'))
  present()
  expect(front().src).toContain('/arrivals/fish.webm')
  expect(front().style.scale).toBe('')
  front().dispatchEvent(new Event('ended'))
  await Promise.resolve()
  present()
  expect(front().src).toContain('/fish/idle.webm')
  expect(front().style.scale).toBe('1.855')
  expect(mounted.container.querySelectorAll('video.front')).toHaveLength(1)
})

it('falls back to the intended idle when a short entrance fails', async () => {
  vi.useFakeTimers()
  ready = 4
  alpha = 255
  const mounted = render(<InkPortrait look="ink" preview/>)
  await Promise.resolve()
  present()
  mounted.rerender(<InkPortrait look="qivi" preview/>)
  await vi.advanceTimersByTimeAsync(110)
  mounted.container.querySelector('video[data-action="arrival"]')!.dispatchEvent(new Event('error'))
  await Promise.resolve()
  present()
  expect(mounted.container.querySelector<HTMLVideoElement>('video.front')!.src).toContain('/qivi/idle.webm')
})

it('presents successive clips on one canvas and ignores blank frames during playback', async () => {
  ready = 4
  alpha = 255
  const host = document.createElement('div')
  document.body.append(host)
  const draw = vi.fn()
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
    return {
      canvas: this, clearRect() {}, drawImage: this.className === 'ink-frame' ? draw : vi.fn(),
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, alpha]) }),
    } as unknown as CanvasRenderingContext2D
  })
  vi.spyOn(videoPrototype, 'videoWidth', 'get').mockReturnValue(352)
  vi.spyOn(videoPrototype, 'videoHeight', 'get').mockReturnValue(352)
  const actor = player(host)
  actor.pause(false)
  await Promise.resolve()
  present()
  const screen = host.querySelector('.ink-frame')!
  expect(screen).toBeTruthy()
  expect(draw).toHaveBeenCalledTimes(1)
  alpha = 0
  present()
  expect(draw).toHaveBeenCalledTimes(1)
  actor.select(9)
  await Promise.resolve()
  alpha = 255
  present()
  expect(host.querySelector('.ink-frame')).toBe(screen)
  expect(host.querySelector<HTMLElement>('video.front')?.dataset.skinId).toBe('9')
  expect(draw).toHaveBeenCalledTimes(2)
  screen.dispatchEvent(new Event('contextlost'))
  expect(host.dataset.projected).toBeUndefined()
  expect(host.querySelector('.ink-frame')).toBeNull()
  expect(host.querySelector('video.front')).toBeTruthy()
  actor.dispose()
  expect(callbacks.size).toBe(0)
})
