// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WelcomeInkFilm from '@/features/account/WelcomeInkFilm'

let onIntersection: IntersectionObserverCallback
let motionListener: (() => void) | undefined
let allowMotion: boolean
let finePointer: boolean

beforeEach(() => {
  allowMotion = true
  finePointer = true
  motionListener = undefined
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { onIntersection = callback }
    observe() {}
    disconnect() {}
  })
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return query.includes('prefers-reduced-motion') ? allowMotion : finePointer },
    addEventListener: (_event: string, callback: () => void) => {
      if (query.includes('prefers-reduced-motion')) motionListener = callback
    },
    removeEventListener: vi.fn(),
  }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function intersect(visible: boolean) {
  act(() => onIntersection([{ isIntersecting: visible } as IntersectionObserverEntry], {} as IntersectionObserver))
}

const inkFilm = <WelcomeInkFilm src="/desktop.mp4" poster="/poster.webp" mobileFrames={["/mobile.webp", "/mobile-drift.webp"]} />

it('animates two static frames after loading on mobile, never mounts a video, and unloads offscreen', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15)')
  const { container } = render(inkFilm)
  expect(container.querySelector('img,video')).toBeNull()
  intersect(true)
  const images = [...container.querySelectorAll('img')]
  expect(images.map(image => image.getAttribute('src'))).toEqual(['/mobile.webp', '/mobile-drift.webp'])
  const motion = container.querySelector('.welcome-ink-stills')
  expect(motion?.hasAttribute('data-playing')).toBe(false)
  fireEvent.load(images[0])
  expect(motion?.hasAttribute('data-playing')).toBe(false)
  fireEvent.load(images[1])
  expect(motion?.hasAttribute('data-playing')).toBe(true)
  expect(container.querySelector('video')).toBeNull()
  intersect(false)
  expect(container.querySelector('img,video')).toBeNull()
})

it('keeps the CSS poster when a touch browser cannot load the animation or asks for reduced motion', () => {
  finePointer = false
  const { container } = render(inkFilm)
  intersect(true)
  const image = container.querySelector('img')
  expect(image).not.toBeNull()
  fireEvent.error(image!)
  expect(container.querySelector('.welcome-ink-layer')).toBeNull()

  cleanup()
  allowMotion = false
  const reduced = render(inkFilm).container
  expect(reduced.querySelector('img,video')).toBeNull()
  allowMotion = true
  act(() => motionListener?.())
  intersect(true)
  expect(reduced.querySelector('img')).not.toBeNull()
  allowMotion = false
  act(() => motionListener?.())
  expect(reduced.querySelector('img,video')).toBeNull()
})

it('continues to play and pause a muted inline video on compatible desktops', () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const { container } = render(inkFilm)
  const video = container.querySelector('video')
  expect(video?.playsInline).toBe(true)
  expect(video?.muted).toBe(true)
  expect(container.querySelector('img')).toBeNull()
  expect(play).not.toHaveBeenCalled()
  intersect(true)
  expect(play).toHaveBeenCalledTimes(1)
  intersect(false)
  expect(pause).toHaveBeenCalledTimes(1)
})
