// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { InkLookPicker } from '@/features/ink-assistant/InkLookPicker'
import { endLookSlide, prepareLookSlide, selectLook } from '@/features/ink-assistant/motion/look-transition'

const initial = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
const animations = new Map<HTMLElement, { frames: Keyframe[]; cancel: ReturnType<typeof vi.fn>; onfinish?: () => void }>()
let progress = 0
let reduce = false
beforeEach(() => {
  progress = 0
  reduce = false
  vi.stubGlobal('matchMedia', () => ({ matches: reduce }))
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value(this: HTMLElement, frames: Keyframe[]) {
    const run = { frames, cancel: vi.fn(), effect: { getComputedTiming: () => ({ progress }) } }
    animations.set(this, run)
    return run
  } })
})
afterEach(() => {
  cleanup()
  if (initial) Object.defineProperty(HTMLElement.prototype, 'animate', initial)
  else Reflect.deleteProperty(HTMLElement.prototype, 'animate')
  animations.clear()
  vi.unstubAllGlobals()
})

it('reverses a page transition in place and accepts the latest choice before motion finishes', () => {
  const choose = vi.fn()
  const { container, unmount } = render(<InkLookPicker editor selected="ink" busy={false} choose={choose}/>)
  const page = container.querySelector<HTMLElement>('.ink-look-page')!
  Object.defineProperty(page, 'clientWidth', { value: 250 })
  const key = (key: string) => fireEvent.keyDown(page.querySelector('button')!, { key })
  key('ArrowRight')
  const slide = () => animations.get(container.querySelector<HTMLElement>('.look-leaving')!)!
  const next = slide()
  expect(next.frames[1].transform).toContain('translateX(-262px)')
  expect(document.activeElement?.textContent).toBe('大肥鱼·鱼酱')
  key('ArrowLeft')
  expect(next.cancel).toHaveBeenCalledOnce()
  expect(slide().frames[1].transform).toContain('translateX(262px)')
  key('End')
  expect(page.querySelectorAll('button')).toHaveLength(2)
  expect(document.activeElement?.textContent).toBe('哈吉米·米酱')
  expect(container.querySelectorAll('.look-leaving')).toHaveLength(1)
  const leaving = container.querySelector<HTMLElement>('.look-leaving')!
  expect(leaving.inert).toBe(true)
  expect(leaving.getAttribute('aria-hidden')).toBe('true')
  expect(leaving.querySelector('button,video,[aria-pressed],[tabindex],style')).toBeNull()
  expect(choose).not.toHaveBeenCalled()
  const choice = page.querySelectorAll('button')[1]
  fireEvent.click(choice)
  expect(choose).toHaveBeenCalledExactlyOnceWith('catBoy')
  expect(animations.has(choice.querySelector('.ink-look-art')!)).toBe(true)
  expect(container.querySelector('.look-leaving')).toBeNull()
  expect(page.hasAttribute('data-sliding')).toBe(false)
  key('Home')
  const final = slide()
  unmount()
  expect(final.cancel).toHaveBeenCalledOnce()
})

it('keeps the visible edge when advancing before settling and reversing immediately', () => {
  const { container } = render(<InkLookPicker editor selected="ink" busy={false} choose={vi.fn()}/>)
  const page = container.querySelector<HTMLElement>('.ink-look-page')!
  Object.defineProperty(page, 'clientWidth', { value: 188 })
  const key = (key: string) => fireEvent.keyDown(page.querySelector('button')!, { key })
  const rail = () => container.querySelector<HTMLElement>('.look-leaving')!
  key('ArrowRight')
  progress = .8
  key('ArrowRight')
  expect(rail().children).toHaveLength(3)
  expect(animations.get(rail())!.frames[0].transform).toBe('translateX(40px)')
  expect(rail().firstElementChild?.textContent).toContain('小墨')
  progress = .1
  key('ArrowLeft')
  expect(rail().children).toHaveLength(2)
  expect(animations.get(rail())!.frames[0].transform).toBe('translateX(-184px)')
  expect(rail().lastElementChild?.textContent).toContain('大肥鱼·鱼仔')
  animations.get(rail())!.onfinish!()
  expect(rail()).toBeNull()
  expect(page.hasAttribute('data-sliding')).toBe(false)
  expect(document.activeElement?.textContent).toBe('大肥鱼·鱼酱')
})

it('keeps the native tour overlay decorative and honors reduced motion for both actions', () => {
  const viewport = document.createElement('div')
  viewport.innerHTML = '<div><button class="im-select" aria-pressed="true" data-skin="4"><span class="im-choose"></span>鱼仔</button></div>'
  const page = viewport.firstElementChild as HTMLElement
  const preview = document.createElement('div')
  const card = page.querySelector('button')!
  const slide = prepareLookSlide(page, -1)
  slide?.()
  expect(viewport.querySelectorAll('[data-skin]')).toHaveLength(1)
  expect(viewport.querySelector('.look-leaving .im-select[data-chosen]')).toBeTruthy()
  selectLook(card, preview)
  expect(animations.get(preview)?.frames.at(-1)?.transform).toBe('none')
  endLookSlide(page)
  animations.clear()
  reduce = true
  prepareLookSlide(page, 1)?.()
  selectLook(card, preview)
  expect(animations.size).toBe(0)
  expect(viewport.querySelector('.look-leaving')).toBeNull()
})
