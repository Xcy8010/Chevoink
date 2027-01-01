// @vitest-environment jsdom
import { useRef } from 'react'
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { foldLayout, isPhoneViewport, isStudioPocketViewport, isFoldLayout, setNativeFoldLayout, useFoldLayout, useFoldWindow } from '@/lib/handheld'
import { useDesktopStudioLayout } from '@/features/studio/components/use-workspace-layout'
import { useRailSlide } from '@/components/layout/use-rail-slide'
import { useComposerMotion } from '@/features/studio/agent/components/use-composer-motion'

afterEach(() => { cleanup(); setNativeFoldLayout(undefined); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function resize(width: number, height: number) {
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('innerHeight', height)
  window.dispatchEvent(new Event('resize'))
}

it.each([
  [390, 844, true, false], [844, 390, true, false],
  [599, 650, true, false], [600, 650, true, true],
  [626, 890, true, false], [890, 626, true, true],
  [784, 870, true, true], [803, 832, true, true],
  [768, 1024, true, false], [874, 888, true, true],
  [1023, 820, true, true], [1024, 820, false, false], [1440, 900, false, false],
] as const)('uses a single Studio shell at %d × %d without changing non-Studio routes', (width, height, pocket, rail) => {
  vi.stubGlobal('screen', { width, height })
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 16')
  resize(width, height)
  expect(isStudioPocketViewport()).toBe(pocket)
  expect(isFoldLayout()).toBe(rail)
  expect(isPhoneViewport()).toBe(width < 768)
  expect(renderHook(useDesktopStudioLayout).result.current).toBe(!pocket)
})

it.each([
  [466, 678, 'compact'], [421, 616, 'compact'], [448, 657, 'compact'],
  [380, 556, 'compact'], [480, 830, 'compact'], [520, 970, 'none'],
  [390, 844, 'none'], [392, 846, 'none'], [360, 840, 'none'],
  [430, 932, 'none'], [412, 732, 'none'], [378, 555, 'none'],
] as const)('classifies both rotations of the %d × %d cover by physical size, including an open keyboard', (short, long, kind) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 16')
  vi.stubGlobal('screen', { width: short, height: long })
  resize(short, long)
  expect(foldLayout()).toBe(kind)
  resize(short, long - 280)
  expect(foldLayout()).toBe(kind)
  resize(long, short)
  expect(foldLayout()).toBe(kind)
  resize(long, short - 160)
  expect(foldLayout()).toBe(kind)
})

it('rejects a desktop window and a mobile split pane even if the CSS ratio resembles an outer or inner screen', () => {
  for (const [width, height] of [[466, 678], [874, 888]]) {
    vi.stubGlobal('screen', { width, height })
    resize(width, height)
    expect(foldLayout()).toBe('none')
  }
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 16 ChevoinkApp/1.0.0')
  vi.stubGlobal('screen', { width: 1600, height: 1280 })
  expect(foldLayout()).toBe('none')
  resize(466, 678)
  expect(foldLayout()).toBe('none')
})

it('uses the Android window after landscape cutout fitting and respects native split-screen and cover changes', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 12 ChevoinkApp/1.1.1')
  vi.stubGlobal('screen', { width: 800, height: 712 })
  resize(797, 712)
  const { result } = renderHook(useFoldWindow)
  expect(result.current).toBe('none')
  act(() => setNativeFoldLayout('regular'))
  expect(result.current).toBe('regular')
  act(() => resize(758, 320))
  expect(result.current).toBe('regular')
  act(() => resize(800, 712))
  act(() => setNativeFoldLayout('none'))
  expect(result.current).toBe('none')
  act(() => setNativeFoldLayout(undefined))
  expect(result.current).toBe('regular')
  act(() => { setNativeFoldLayout('compact'); resize(466, 330) })
  expect(result.current).toBe('compact')
  act(() => resize(346, 802))
  expect(result.current).toBe('none')
})

it('keeps the same rail when Android resizes for the IME, including fractional pixel density', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 16 ChevoinkApp/1.0')
  vi.stubGlobal('screen', { width: 783, height: 863 })
  resize(782, 862)
  const { result } = renderHook(useFoldLayout)
  expect(result.current).toBe(true)
  act(() => resize(782, 336))
  expect(result.current).toBe(true)
  act(() => resize(390, 844))
  expect(result.current).toBe(false)
  act(() => {
    vi.stubGlobal('screen', { width: 626, height: 890 })
    resize(626, 500)
  })
  expect(result.current).toBe(false)
})

it('retains a focused draft on unfolding, and still blurs on a height-only keyboard dismissal', () => {
  const viewport = Object.assign(new EventTarget(), { height: 460 })
  vi.stubGlobal('visualViewport', viewport)
  resize(390, 460)
  const setSheet = vi.fn()
  function Composer() {
    const editor = useRef<HTMLDivElement>(null)
    const motion = useComposerMotion({ scope: 'one', invalid: false, sheet: false, editor, setSheet })
    return <div tabIndex={0} ref={editor} onFocus={motion.onFocus} onBlur={motion.onBlur}>草稿</div>
  }
  const input = render(<Composer />).getByText('草稿')
  act(() => input.focus())
  function viewportChange(w: number, h: number) {
    resize(w, h)
    viewport.height = h
    viewport.dispatchEvent(new Event('resize'))
  }
  act(() => viewportChange(874, 888))
  expect(document.activeElement).toBe(input)
  act(() => viewportChange(874, 430))
  act(() => viewportChange(874, 888))
  expect(document.activeElement).not.toBe(input)
  expect(input.textContent).toBe('草稿')
})

function rail() {
  const select = vi.fn()
  function Rail() {
    const slide = useRailSlide(true, select)
    return <nav {...slide}><span className="fold-lens" />{[0, 1, 2, 3].map(i =>
      <button key={i} onClick={() => select(i)}>{i}</button>
    )}</nav>
  }
  const view = render(<Rail />)
  const nav = view.getByRole('navigation')
  const buttons = view.getAllByRole('button')
  nav.getBoundingClientRect = () => new DOMRect(700, 300, 60, 210)
  buttons.forEach((button, i) => {
    button.setPointerCapture = vi.fn()
    button.getBoundingClientRect = () => new DOMRect(705, 305 + i * 50, 50, 50)
  })
  const point = (type: string, y: number, x = 730) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
    fireEvent(buttons[0], event)
  }
  return { select, buttons, nav, point }
}

it('tracks the lens without navigating through intermediate pages or replaying a click at the origin', () => {
  const { select, buttons, nav, point } = rail()
  point('pointerdown', 330)
  point('pointermove', 405)
  expect(nav.style.getPropertyValue('--rail-drag')).toBe('')
  expect(nav.querySelector<HTMLElement>('.fold-lens')?.style.getPropertyValue('--rail-drag')).toBe('1.5')
  expect(select).not.toHaveBeenCalled()
  point('pointerup', 480)
  fireEvent.click(buttons[0], { detail: 1 })
  expect(select.mock.calls).toEqual([[3]])
  expect(nav.hasAttribute('data-sliding')).toBe(false)
  point('pointerdown', 330)
  point('pointerup', 332)
  fireEvent.click(buttons[0], { detail: 1 })
  expect(select.mock.calls).toEqual([[3], [0]])
})

it.each(['pointercancel', 'lostpointercapture', 'resize', 'outside', 'horizontal'])('leaves the page intact after %s', reason => {
  const { point, select, nav, buttons } = rail()
  point('pointerdown', 330)
  if (reason !== 'horizontal') point('pointermove', 440)
  if (reason === 'resize') resize(390, 844)
  else if (reason === 'horizontal') point('pointerup', 332, 520)
  else if (reason === 'outside') point('pointerup', 440, 500)
  else point(reason, 440)
  point('pointerup', 440)
  fireEvent.click(buttons[0], { detail: 1 })
  expect(select).not.toHaveBeenCalled()
  expect(nav.style.getPropertyValue('--rail-drag')).toBe('')
  expect(nav.querySelector<HTMLElement>('.fold-lens')?.style.getPropertyValue('--rail-drag')).toBe('')
})

it('moves keyboard focus separately from activation', () => {
  const { select, buttons } = rail()
  buttons[0].focus()
  fireEvent.keyDown(buttons[0], { key: 'ArrowUp' })
  expect(document.activeElement).toBe(buttons[3])
  fireEvent.keyDown(buttons[3], { key: 'Home' })
  expect(document.activeElement).toBe(buttons[0])
  fireEvent.keyDown(buttons[0], { key: 'ArrowDown' })
  expect(document.activeElement).toBe(buttons[1])
  expect(select).not.toHaveBeenCalled()
  fireEvent.click(buttons[1], { detail: 0 })
  expect(select.mock.calls).toEqual([[1]])
})
