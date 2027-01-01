// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { watchAndroidLayoutMotion } from '@/components/layout/android-layout-motion'

let stop: (() => void) | undefined
afterEach(() => {
  stop?.()
  stop = undefined
  document.body.replaceChildren()
  delete document.documentElement.dataset.studioReducedMotion
  document.documentElement.removeAttribute('data-android-lite')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup(width = 800, height = 1280, agent = 'Android ChevoinkApp/1.0.23', studio = true) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const device = { width, height, orientation: Object.assign(new EventTarget(), { type: 'portrait-primary' }) }
  vi.stubGlobal('screen', device)
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('innerHeight', height)
  const reduced = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', (query: string) => query.includes('reduce') ? reduced : { matches: innerWidth < 768 })
  const frames = new Map<number, FrameRequestCallback>()
  let ticket = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++ticket, fn); return ticket })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  let now = 0
  const paint = () => {
    const callbacks = [...frames.values()]
    frames.clear()
    now += 16
    callbacks.forEach(fn => fn(now))
  }
  const shell = document.createElement('div')
  shell.dataset.appShell = ''
  const animate = vi.fn(() => ({ cancel: vi.fn(), pause: vi.fn(), play: vi.fn() }))
  Object.assign(shell, { animate, getBoundingClientRect: () => new DOMRect(0, 0, innerWidth, innerHeight) })
  Object.defineProperties(shell, {
    offsetWidth: { get: () => shell.getBoundingClientRect().width },
    offsetHeight: { get: () => shell.getBoundingClientRect().height },
  })
  document.body.append(shell)
  stop = watchAndroidLayoutMotion(shell, studio)
  function resize(w: number, h: number) {
    vi.stubGlobal('innerWidth', w)
    vi.stubGlobal('innerHeight', h)
    window.dispatchEvent(new Event('resize'))
  }
  function rotate() {
    device.orientation.type = device.orientation.type.startsWith('portrait') ? 'landscape-primary' : 'portrait-primary'
    ;[device.width, device.height] = [device.height, device.width]
    window.dispatchEvent(new Event('orientationchange'))
    device.orientation.dispatchEvent(new Event('change'))
  }
  return { animate, rotate, resize, paint, shell, reduced }
}

it.each([[800,1280],[390,844],[320,700]])('settles the complete %spx Android shell once after each real rotation', (w,h) => {
  const ui = setup(w,h)
  ui.paint()
  ui.resize(w, 240)
  ui.paint()
  ui.resize(w,h)
  ui.paint()
  ui.rotate()
  ui.paint()
  expect(ui.animate).not.toHaveBeenCalled()
  ui.resize(h,w)
  ui.resize(h,w-12)
  ui.paint()
  expect(ui.animate.mock.results[0].value.pause).toHaveBeenCalledOnce()
  expect(ui.animate.mock.results[0].value.play).not.toHaveBeenCalled()
  ui.paint()
  expect(ui.animate.mock.results[0].value.play).toHaveBeenCalledOnce()
  expect(ui.animate).toHaveBeenCalledTimes(1)
  expect(ui.animate).toHaveBeenCalledWith([expect.objectContaining({transform:expect.stringContaining('scale')}), {opacity:1, transform:'none'}],expect.objectContaining({id:'android-layout',duration:470,delay:90,fill:'backwards'}))
  ui.rotate()
  ui.paint(); ui.paint()
  expect(ui.animate).toHaveBeenCalledTimes(1)
  ui.resize(w,h)
  ui.paint(); ui.paint()
  expect(ui.animate).toHaveBeenCalledTimes(2)
  expect(ui.animate.mock.results[0].value.cancel).toHaveBeenCalledOnce()
})

it('avoids rescaling the whole WebView on a constrained Android device', () => {
  document.documentElement.setAttribute('data-android-lite', '')
  const ui = setup(712,800)
  ui.rotate()
  ui.resize(800,712)
  ui.paint(); ui.paint()
  expect(ui.animate).toHaveBeenCalledWith([{opacity:.64},{opacity:1}], expect.objectContaining({id:'android-layout'}))
})

it('waits out a partial first paint and a late visual viewport before animating the complete new layout', () => {
  const visual = Object.assign(new EventTarget(), { width: 800, height: 1280 })
  vi.stubGlobal('visualViewport', visual)
  const ui = setup()
  let box = new DOMRect(0,0,1280,328)
  ui.shell.getBoundingClientRect = () => box
  ui.rotate(); ui.resize(1280,800)
  for (let i = 0; i < 8; i++) ui.paint()
  box = new DOMRect(0,0,1280,800)
  ui.paint(); ui.paint()
  expect(ui.animate).not.toHaveBeenCalled()
  Object.assign(visual, { width: 1280, height: 800 })
  visual.dispatchEvent(new Event('resize'))
  ui.paint()
  expect(ui.animate.mock.results[0].value.play).not.toHaveBeenCalled()
  ui.paint()
  expect(ui.animate.mock.results[0].value.play).toHaveBeenCalledOnce()
  expect(ui.animate).toHaveBeenCalledWith([expect.objectContaining({transform:expect.stringContaining('scale')}),{opacity:1, transform:'none'}], expect.anything())
})

it('keeps the previous layout while the native surface is hidden during a rotation', () => {
  const ui = setup()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  ui.rotate(); ui.resize(1280,800); ui.paint(); ui.paint()
  expect(ui.animate).not.toHaveBeenCalled()
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  ui.paint(); ui.paint()
  expect(ui.animate).toHaveBeenCalledOnce()
})

it('cancels the held first frame if rotation is reversed before the next paint', () => {
  const ui = setup()
  ui.rotate(); ui.resize(1280,800); ui.paint()
  ui.rotate(); ui.resize(800,1280); ui.paint()
  const held = ui.animate.mock.results[0].value
  expect(held.pause).toHaveBeenCalledOnce()
  expect(held.play).not.toHaveBeenCalled()
  expect(held.cancel).toHaveBeenCalledOnce()
})

it('only measures after Studio has committed the new pocket state', () => {
  const ui = setup()
  ui.shell.setAttribute('data-studio-route','true')
  ui.rotate(); ui.resize(1280,800); ui.paint(); ui.paint()
  ui.rotate(); ui.resize(800,1280); ui.paint(); ui.paint()
  expect(ui.animate).toHaveBeenCalledOnce()
  document.documentElement.setAttribute('data-studio-pocket','')
  try {
    ui.paint(); ui.paint()
    expect(ui.animate).toHaveBeenCalledTimes(2)
  } finally { document.documentElement.removeAttribute('data-studio-pocket') }
})

it('does not replay a pending launch layout when native insets settle', () => {
  const ui = setup()
  const splash = document.createElement('div')
  splash.id = 'app-loading'
  document.body.append(splash)
  ui.rotate(); ui.resize(1280,800); ui.paint()
  splash.remove()
  ui.resize(1280,760); ui.paint()
  expect(ui.animate).not.toHaveBeenCalled()
})

it('respects device and app reduced motion and cancels queued work on unmount', () => {
  const ui = setup()
  ui.reduced.matches = true
  ui.rotate(); ui.resize(1280,800); ui.paint()
  ui.reduced.matches = false
  document.documentElement.dataset.studioReducedMotion = 'true'
  ui.rotate(); ui.resize(800,1280); ui.paint()
  delete document.documentElement.dataset.studioReducedMotion
  ui.rotate(); ui.resize(1280,800)
  stop?.(); stop = undefined
  ui.paint()
  expect(ui.animate).not.toHaveBeenCalled()
})

it('preserves input focus, selection and scroll, without transforming its fixed-position context', () => {
  const ui = setup()
  const editor = document.createElement('textarea')
  editor.value = 'synthetic'
  ui.shell.append(editor)
  editor.focus()
  editor.setSelectionRange(2,5)
  ui.shell.scrollTop = 145
  ui.rotate(); ui.resize(1280,800); ui.paint(); ui.paint()
  expect(ui.animate).toHaveBeenCalledWith([{opacity:.64},{opacity:1}],expect.anything())
  expect(document.activeElement).toBe(editor)
  expect([editor.selectionStart, editor.selectionEnd, ui.shell.scrollTop]).toEqual([2,5,145])
})

it('handles the site rail breakpoint and does not animate nested shells', () => {
  const ui = setup(800,1280,undefined,false)
  const inside = document.createElement('div')
  ui.shell.append(inside)
  expect(watchAndroidLayoutMotion(inside,false)).toBeUndefined()
  ui.resize(750,1280); ui.paint(); ui.paint()
  expect(ui.animate).toHaveBeenCalledOnce()
})

it.each(['Android Chrome/130', 'iPhone ChevoinkApp/1.0.23','ChevoinkDesktop/1.0.0'])('leaves %s alone', agent => {
  const ui = setup(800,1280,agent)
  ui.rotate(); ui.resize(1280,800); ui.paint()
  expect(ui.animate).not.toHaveBeenCalled()
})
