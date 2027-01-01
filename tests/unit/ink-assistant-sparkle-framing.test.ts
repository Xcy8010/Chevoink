// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { alignEffects, fitClip } from '../../src/features/ink-assistant/motion/framing.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([0, .125, .18])('returns to idle with fixed soles and enough room for the last petal (%s)', room => {
  let last = 1.33
  for (let tick = 8 * 120; tick <= 239 * 5; tick++) {
    const t = tick / 120
    const { scale, lift } = fitClip('sparkle', t, 1, room)
    const radius = tick < 233 * 5 ? 212 : 150
    expect(.5 - radius * scale / 640).toBeGreaterThanOrEqual(-room)
    expect(lift + scale * 74 / 320).toBeCloseTo(-.045 + 1.855 * 74 / 320, 8)
    expect(scale - last).toBeGreaterThanOrEqual(-1e-9)
    expect(scale - last).toBeLessThan(.019)
    last = scale
  }
  expect(last).toBeCloseTo(1.855, 8)
})

it.each([
  ['landing', 48, 20, 1.855, 1.855],
  ['landing', 55, 20, 1.855, 1.855],
  ['profilepic', 70, 20, 1.855, 1.855],
  ['ink-portrait', 132, 20, 1.855, 1.855],
  ['landing', 48, 0, 1.6775, 1.855],
  ['landing', 48, 952, 1.6775, 1.855],
  ['buddy', 154, 846, 1.6775, 1.855],
  ['buddy', 154, 400, 1.855, 1.855],
] as const)('frames sparkle in %s at width %i and left %i', (name, width, left, late, end) => {
  vi.stubGlobal('innerWidth', 1000)
  const parent = document.createElement('span')
  if (name === 'buddy') parent.id = name
  else parent.className = name
  const host = document.createElement('span')
  const video = document.createElement('video')
  parent.append(host)
  const rect = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 100, width, width))
  const outer = vi.spyOn(parent, 'getBoundingClientRect')
  video.currentTime = 236 / 24
  alignEffects(host, video, 'sparkle')
  expect(Number(video.style.scale)).toBe(late)
  video.currentTime = 239 / 24
  alignEffects(host, video, 'sparkle')
  expect(Number(video.style.scale)).toBe(end)
  expect(rect).toHaveBeenCalledTimes(2)
  expect(outer).not.toHaveBeenCalled()
})
