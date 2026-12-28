// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { observeGaze } from '../../src/features/ink-assistant/motion/gaze.js'

const host = document.createElement('div')
const movie = { currentTime: 4.96, readyState: 4 }
const profile = { driver: 'fish', scale: 1.855, lift: -.045, focus: [.5, .5] }
type Stamp = { source: string; frame: number }
let paints: Stamp[] = []
let tick: FrameRequestCallback | undefined
let time = 1000
let care: { x: number; t: number; intensity: number } | undefined
let watcher: ReturnType<typeof observeGaze>

beforeAll(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }))
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { tick = fn; return 1 })
  vi.stubGlobal('Image', class { src = ''; async decode() {} })
  const context = {
    save() {}, restore() {}, clearRect() {}, translate() {}, rotate() {},
    drawImage(img: { src?: string }, x: number, y: number) {
      const source = img.src?.match(/fish-(\w+)\./u)?.[1] ?? 'video'
      paints.push({ source, frame: (x + y * (source === 'blink' ? 6 : 8)) / 344 })
    },
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  document.body.append(host)
  host.dataset.clip = 'idle'
  host.getBoundingClientRect = () => new DOMRect(0, 0, 144, 144)
  watcher = observeGaze(host, () => profile, () => movie, () => true, () => care)
  watcher.enable(true)
  await vi.dynamicImportSettled()
})

afterEach(() => {
  care = undefined
  movie.currentTime = 4.96
  movie.readyState = 4
  host.dataset.clip = 'idle'
  watcher.refresh()
})
afterAll(() => {
  watcher.enable(false)
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function step(x: number, y: number, hz = 60) {
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 72 + x, clientY: 72 + y }))
  paints = []
  const callback = tick
  tick = undefined
  callback?.(time += 1000 / hz)
  if (paints.length > 1) throw Error('A turn drew two faces')
  return paints[0]
}
const run = (frames: number, x: number, y: number, hz = 60) =>
  Array.from({ length: frames }, () => step(x, y, hz))

describe('painted fish gaze', () => {
  it.each([30, 60, 120])('reverses through the front without a stale turn at %i Hz', hz => {
    run(hz, -110, 0, hz)
    const right = run(hz, 110, 0, hz).map(p => p.frame)
    const left = run(hz, -110, 0, hz).map(p => p.frame)
    expect(right).toEqual([...right].sort((a, b) => a - b))
    expect(left).toEqual([...left].sort((a, b) => b - a))
    expect(right[Math.floor(.23 * hz)]).toBeGreaterThan(18)
    expect(left[Math.floor(.23 * hz)]).toBeLessThan(17)
    expect(Math.max(...right)).toBeGreaterThan(32)
    expect(Math.min(...left)).toBeLessThan(8)
  })

  it('keeps one turn active through diagonal sweeps, the side blink and a decoder loop', () => {
    for (let i = 0; i < 200; i++) {
      movie.currentTime = (7.1 + i / 60) % 10.04
      movie.readyState = i === 177 ? 1 : 4
      const angle = i * Math.PI / 36
      expect(step(98 * Math.cos(angle), 84 * Math.sin(angle)).source).toBe('turns')
    }
    expect(host.dataset.motion).toBe('look')
    expect(host.querySelectorAll('canvas')).toHaveLength(1)
  })

  it('opens once from an existing blink and never borrows the sleeping movie to center', () => {
    movie.currentTime = 1.9
    const frames = run(60, 0, 0)
    expect(frames[0].source).toBe('blink')
    expect(frames.slice(8).every(p => p.source === 'turns' && p.frame === 17)).toBe(true)
  })

  it('nods only on sustained vertical intent, skipping closed eyes and releasing shallow looks', () => {
    const up = run(45, 0, -110)
    const down = run(45, 0, 110)
    const shallow = run(45, 0, 17)
    expect(up.at(-1)).toEqual({ source: 'pitch', frame: 15 })
    expect(down.at(-1)?.source).toBe('pitch')
    expect(down.at(-1)?.frame).toBeGreaterThan(16)
    expect(shallow.at(-1)).toEqual({ source: 'turns', frame: 17 })
    for (const pose of [...up, ...down, ...shallow]) {
      if (pose.source === 'pitch') expect([5, 6, 7, 8, 9, 10, 24, 25, 26, 27]).not.toContain(pose.frame)
    }
  })

  it('yields to the live idle, the held pat and the walk, with no leftover overlay', () => {
    run(30, -110, 0)
    movie.currentTime = 6.5
    run(40, 320, 0)
    expect(host.dataset.motion).toBeUndefined()
    expect(movie.currentTime).toBe(6.5)
    host.dataset.clip = 'pat'
    care = { x: .4, t: .5, intensity: 1 }
    expect(step(0, 0).source).toBe('video')
    expect(host.dataset.motion).toBe('stroke')
    care = undefined
    host.dataset.clip = 'walk'
    step(0, 0)
    expect(host.dataset.motion).toBeUndefined()
    expect(host.querySelector('canvas')).toBeNull()
  })
})
