// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { companionRig } from '@/features/ink-assistant/motion/companion-rig.js'
import { tracks } from '@/features/ink-assistant/motion/eye-tracks.js'
import { clipURL, profiles, repertoire } from '@/features/ink-assistant/motion/player.js'
import { skinIds } from '@/features/ink-assistant/motion/skins'

const companions = ['qivi', 'whale', 'dragonGirl', 'dragonBoy', 'catGirl', 'catBoy'] as const
afterEach(() => { vi.unstubAllGlobals() })

function rigCanvas(rows = 21) {
  const drawImage = vi.fn(), canvas = document.createElement('canvas')
  vi.stubGlobal('Image', class {
    naturalWidth = 9 * 240
    naturalHeight = rows * 240
    async decode() {}
  })
  const context = { save() {}, restore() {}, clearRect() {}, translate() {}, rotate() {}, drawImage }
  canvas.getContext = vi.fn(() => context) as unknown as typeof canvas.getContext
  return { canvas, drawImage }
}

it.each(companions)('loads all 22 performances from the %s directory', look => {
  const id = skinIds[look]
  expect(profiles[id].driver).toBe(look)
  expect(new Set(repertoire).size).toBe(22)
  for (const action of repertoire) expect(clipURL(id, action)).toContain('/' + look + '/' + action + '.webm')
})

it.each(companions)('draws exactly one %s face at the same angle and elevation through each blink', async look => {
  const { canvas, drawImage } = rigCanvas()
  const rig = await companionRig(canvas, look)
  for (const headX of [-1, 0, 1]) for (const headY of [-1, 0, 1]) {
    const blinks = look === 'catBoy' ? [1.35, 4.84, 5.19, 8.3] : look === 'catGirl' ? [1.93, 5.3, 8.18] : [1.76, 5.44, 8.53]
    for (const center of blinks) {
      for (const [dt, shift] of [[-.16, 0], [-.08, 7], [0, 14], [.08, 7], [.16, 0]]) {
        drawImage.mockClear()
        rig.render('idle', center + dt, { headX, headY }, null)
        expect(drawImage).toHaveBeenCalledTimes(1)
        const [sheet, x, y, width, height] = drawImage.mock.calls[0]
        expect(sheet.src).toContain('/' + look + '/gaze.webp')
        expect([x, y, width, height]).toEqual([(4 + 4 * headX) * 240, (3 + 3 * headY + shift) * 240, 240, 240])
      }
    }
  }
})

it('yields to the video outside gaze and only draws the held pat once', async () => {
  const { canvas, drawImage } = rigCanvas()
  const rig = await companionRig(canvas, 'whale')
  const movie = document.createElement('video')
  expect(rig.render('dream', 0, {}, movie)).toBe(false)
  expect(rig.render('pat', 0, {}, movie)).toBe(false)
  rig.render('pat', 0, { care: { t: .5, intensity: 1 }, rub: .1 }, movie)
  expect(drawImage).toHaveBeenCalledTimes(1)
  expect(drawImage.mock.calls[0][0]).toBe(movie)
})

it('rejects an older sheet without complete closed-eye poses', async () => {
  await expect(companionRig(rigCanvas(9).canvas, 'whale')).rejects.toThrow('Invalid gaze sheet')
})

it('leaves the Qivi eyelids still for the entire time each blink frame is displayed', async () => {
  const { canvas } = rigCanvas()
  const movie = document.createElement('video')
  Object.defineProperties(movie, { videoWidth: { value: 352 }, readyState: { value: 4 } })
  const read = vi.fn(() => ({ data: new Uint8ClampedArray(25 * 19 * 4) }))
  Object.assign(canvas.getContext('2d')!, { getImageData: read, putImageData: vi.fn() })
  const rig = await companionRig(canvas, 'qivi', movie.videoWidth)
  // The film is 24 fps but the mouse samples keys at 8 Hz. The last closed
  // frame must not start tracking again between its timestamp and the next.
  for (const start of [41, 129, 204]) {
    for (let frame = start; frame < start + 5; frame++) {
      for (const fraction of [0, .25, .5, .9, .999]) {
        rig.render('idle', (frame + fraction) / 24, { eyeX: 1, eyeY: -1 }, movie)
      }
    }
  }
  expect(read).not.toHaveBeenCalled()
  rig.render('idle', 9, { eyeX: 1, eyeY: -1 }, movie)
  expect(read).toHaveBeenCalledTimes(2)
})

it.each(companions)('keeps the entire %s idle pose in place during pointer reversals', async look => {
  const { canvas, drawImage } = rigCanvas()
  const ctx = canvas.getContext('2d')!
  const movie = document.createElement('video')
  Object.defineProperties(movie, { videoWidth: { value: 352 }, readyState: { value: 4 } })
  const pixels = () => new Uint8ClampedArray(25 * 19 * 4).map((_, i) => i % 4 === 3 ? 255 : (i >> 2) % 25 * 10)
  const put = vi.fn(), turn = vi.fn(), shift = vi.fn()
  Object.assign(ctx, { getImageData: () => ({ data: pixels() }), putImageData: put, rotate: turn, translate: shift })
  vi.stubGlobal('Image', class { constructor() { throw new Error('unnecessary atlas fetch') } })
  const rig = await companionRig(canvas, look, movie.videoWidth)
  expect(tracks[look]).toHaveLength(81)
  const sample = (x: number) => {
    put.mockClear()
    rig.render('idle', 0, { eyeX: x, eyeY: 0, headX: -x, headY: 1 }, movie)
    expect(drawImage).toHaveBeenLastCalledWith(movie, 0, 0, 352, 352)
    expect(put).toHaveBeenCalledTimes(2)
    const tile = put.mock.calls[0][0].data
    expect(tile[0]).toBe(0)
    expect(tile[24 * 4]).toBe(240)
    return tile[(9 * 25 + 12) * 4]
  }
  expect(sample(1)).toBeLessThan(120)
  expect(sample(-1)).toBeGreaterThan(120)
  expect(turn).not.toHaveBeenCalled()
  expect(shift).not.toHaveBeenCalled()
  put.mockClear()
  const blink = tracks[look].findIndex(p => !p[4])
  expect(blink).toBeGreaterThan(0)
  rig.render('idle', blink / 8, { eyeX: 1, eyeY: 1 }, movie)
  expect(put).not.toHaveBeenCalled()
})
