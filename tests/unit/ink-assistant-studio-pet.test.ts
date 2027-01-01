// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { observeStudioPet, studioHeaderMotion, studioPetSlot } from '@/features/ink-assistant/motion/studio-pet'
import { touchPet } from '@/features/ink-assistant/motion/touch.js'
import type { Actor } from '@/features/ink-assistant/motion/player.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const petStyles = readFileSync(resolve(process.cwd(), 'src/features/ink-assistant/motion/workspace.css'), 'utf8')

afterEach(() => vi.unstubAllGlobals())

function pocket() {
  return Object.assign(new EventTarget(), { id: 'pocket', playState: 'running', pending: false })
}

it.each(['finish', 'cancel'])('waits for the outer Android rotation to %s before aligning the pet', event => {
  const shell = document.createElement('div')
  shell.dataset.appShell = ''
  const actions = shell.appendChild(document.createElement('div'))
  const rotation = Object.assign(pocket(), { id: 'android-layout', playState: 'paused' })
  Object.assign(shell, { getAnimations: () => [rotation] })
  const changed = vi.fn()
  const header = studioHeaderMotion(changed)
  expect(header.moving(actions)).toBe(true)
  rotation.playState = 'running'
  expect(header.moving(actions)).toBe(true)
  rotation.playState = event === 'finish' ? 'finished' : 'idle'
  rotation.dispatchEvent(new Event(event))
  expect(changed).toHaveBeenCalledOnce()
  expect(header.moving(actions)).toBe(false)
  const slot = studioPetSlot(new DOMRect(16, 37, 56, 56), new DOMRect(636, 127, 60, 174), 800, true)
  expect(slot?.top).toBe(37)
})

it('remeasures the 320px workspace when the tab animation finishes without a resize', () => {
  const pane = document.createElement('div')
  pane.className = 'studio-mobile-motion-main'
  const actions = pane.appendChild(document.createElement('div'))
  const motion = pocket()
  Object.assign(pane, { getAnimations: () => [motion] })
  const menu = new DOMRect(18, 15, 44, 44)
  let height = 43.56
  const bounds = () => new DOMRect(154, 15, 148, height)
  let slot: ReturnType<typeof studioPetSlot>
  const changed = vi.fn(() => {
    if (!header.moving(actions)) slot = studioPetSlot(menu, bounds(), 640)
  })
  const header = studioHeaderMotion(changed)
  expect(studioPetSlot(menu, bounds(), 640)).toBeUndefined()
  expect(header.moving(actions)).toBe(true)
  height = 43.99998474
  expect(header.moving(actions)).toBe(true)
  expect(studioPetSlot(menu, bounds(), 640)).toBeUndefined()
  height = 44
  motion.playState = 'finished'
  motion.dispatchEvent(new Event('finish'))
  motion.dispatchEvent(new Event('cancel'))
  expect(changed).toHaveBeenCalledOnce()
  expect(slot?.size).toBe(44)
  expect(header.moving(actions)).toBe(false)
})

it('tracks replacements, ignores stale ends and detaches on navigation or unmount', () => {
  const pane = document.createElement('div')
  pane.className = 'studio-mobile-motion-main'
  const changed = vi.fn()
  const header = studioHeaderMotion(changed)
  const old = pocket()
  let current = old
  Object.assign(pane, { getAnimations: () => [current] })
  expect(header.moving(pane)).toBe(true)
  current = pocket()
  expect(header.moving(pane)).toBe(true)
  old.dispatchEvent(new Event('cancel'))
  expect(changed).not.toHaveBeenCalled()
  current.playState = 'idle'
  current.dispatchEvent(new Event('cancel'))
  expect(changed).toHaveBeenCalledOnce()
  expect(header.moving(pane)).toBe(false)
  current = pocket()
  expect(header.moving(pane)).toBe(true)
  expect(header.moving(null)).toBe(false)
  current.dispatchEvent(new Event('finish'))
  expect(header.moving(pane)).toBe(true)
  header.clear()
  current.dispatchEvent(new Event('cancel'))
  expect(changed).toHaveBeenCalledOnce()
})

it('still yields to the Android tab transform but ignores unrelated or finished motion', () => {
  const tab = document.createElement('div')
  tab.className = 'studio-mobile-tab-page'
  tab.dataset.page = 'assistant'
  const actions = tab.appendChild(document.createElement('div'))
  const header = studioHeaderMotion(vi.fn())
  expect(header.moving(actions)).toBe(false)
  const slide = { transitionProperty: 'transform', playState: 'running' }
  Object.assign(tab, { getAnimations: () => [slide, { transitionProperty: 'opacity', playState: 'running' }] })
  expect(header.moving(actions)).toBe(true)
  slide.playState = 'finished'
  expect(header.moving(actions)).toBe(false)
})

it.each([
  [320, 18, 15, 44, 154],
  [390, 23, 48, 54, 201],
  [430, 48, 24, 56, 220],
])('uses only the actual empty header interval at %ipx', (width, inset, y, size, start) => {
  const menu = new DOMRect(inset, y, size, size)
  const actions = new DOMRect(start, y, width - start - inset, size)
  const slot = studioPetSlot(menu, actions, 640)!
  expect(slot.size).toBe(size)
  expect(slot.left).toBeGreaterThan(menu.right)
  expect(slot.right).toBeGreaterThanOrEqual(slot.left)
  expect(slot.right + slot.size).toBeLessThan(actions.left)
  expect(slot.top).toBe(y)
  expect(slot.top + slot.size).toBeLessThanOrEqual(menu.bottom)
})

it('yields when safe insets, keyboard or detached controls leave no hit area', () => {
  const actions = new DOMRect(154, 48, 148, 44)
  expect(studioPetSlot(new DOMRect(56, 48, 44, 44), actions, 640)).toBeUndefined()
  expect(studioPetSlot(new DOMRect(18, 48, 44, 44), actions, 90)).toBeUndefined()
  expect(studioPetSlot(new DOMRect(18, 48, 44, 44), new DOMRect(), 640)).toBeUndefined()
  expect(studioPetSlot(new DOMRect(18, 120, 44, 44), actions, 640)).toBeUndefined()
})

it('updates a stationary phone on safe area and keyboard changes, and detaches on exit', async () => {
  const disconnect = vi.fn()
  const observe = vi.fn()
  vi.stubGlobal('ResizeObserver', class { disconnect = disconnect; observe = observe })
  const viewport = new EventTarget()
  vi.stubGlobal('visualViewport', viewport)
  const frame = document.createElement('div')
  const change = vi.fn()
  const stop = observeStudioPet(frame, change)
  expect(observe).toHaveBeenCalledWith(frame)
  document.documentElement.style.setProperty('--safe-top', '48px')
  await Promise.resolve()
  viewport.dispatchEvent(new Event('resize'))
  expect(change).toHaveBeenCalledTimes(2)
  const panel = document.createElement('div')
  panel.className = 'studio-mobile-tab-page'
  panel.dataset.page = 'assistant'
  document.body.append(panel)
  const settled = () => panel.dispatchEvent(Object.assign(new Event('transitionend'), { propertyName: 'transform' }))
  settled()
  expect(change).toHaveBeenCalledTimes(3)
  stop()
  settled()
  panel.remove()
  document.documentElement.style.removeProperty('--safe-top')
  await Promise.resolve()
  viewport.dispatchEvent(new Event('resize'))
  expect(change).toHaveBeenCalledTimes(3)
  expect(disconnect).toHaveBeenCalledOnce()
})


it('scopes Android long-press decoration suppression to the real pet, not text or keyboard focus', () => {
  const rules = petStyles.match(/#buddy\[data-native-android\],#buddy\[data-native-android\] \*\s*\{([^}]+)\}/)?.[1]
  expect(rules).toBeDefined()
  expect(rules).toContain('-webkit-tap-highlight-color:transparent')
  expect(rules).toContain('-webkit-user-select:none')
  expect(rules).toContain('-webkit-touch-callout:none')
  expect(rules).toContain('-webkit-user-drag:none')
  expect(rules).not.toContain('outline:')
  expect(rules).not.toContain('pointer-events:')
  expect(petStyles).toContain('button:focus-visible')
})

it.each(['touch', 'mouse'])('keeps the existing %s pet drag, tap and keyboard activation', pointerType => {
  const el = document.createElement('button')
  Object.assign(el, { getBoundingClientRect: () => new DOMRect(0, 0, 100, 100), setPointerCapture: vi.fn() })
  const actor = { head: .6, primeStroke: vi.fn(), endStroke: vi.fn(), stroke: vi.fn() } as unknown as Actor
  const chat = vi.fn(), move = vi.fn(), finish = vi.fn()
  const release = touchPet(el, actor, { chat, move, finish })
  function pointer(type: string, x: number, time: number, buttons = 1) {
    const e = new MouseEvent(type, { clientX: x, clientY: 86, button: 0, buttons, bubbles: true, cancelable: true })
    Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: pointerType }, isPrimary: { value: true }, timeStamp: { value: time } })
    el.dispatchEvent(e)
  }
  try {
    pointer('pointerdown', 30, 0)
    pointer('pointermove', 70, 40)
    expect(el.dataset.contact).toBe('drag')
    expect(move).toHaveBeenCalledOnce()
    pointer('pointerup', 70, 100, 0)
    expect(finish).toHaveBeenCalledOnce()
    expect(chat).not.toHaveBeenCalled()
    pointer('pointerdown', 30, 200)
    pointer('pointerup', 30, 250, 0)
    expect(chat).toHaveBeenCalledOnce()
    el.dispatchEvent(new MouseEvent('click', { detail: 0 }))
    expect(chat).toHaveBeenCalledTimes(2)
  } finally { release() }
})
