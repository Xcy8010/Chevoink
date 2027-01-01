// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { usePocketNavigation } from '@/features/studio/use-pocket-navigation'

vi.mock('@/lib/handheld', () => ({ usePocketViewport: () => true, useFoldLayout: () => false, isFoldLayout: () => false, isStudioMediumWindow: () => false, subscribeStudioViewport: () => () => {} }))
vi.mock('@/features/studio/mobile/use-android-studio-surface', () => ({ useAndroidStudioSurface: vi.fn() }))
const wrap = ({ children }: PropsWithChildren) => <MemoryRouter>{children}</MemoryRouter>

function touch(name: string, x: number, y: number, target: Element = document.body) {
  const event = new Event(name, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', { value: name === 'touchend' || name === 'touchcancel' ? [] : [{ identifier: 1, clientX: x, clientY: y }] })
  target.dispatchEvent(event)
  return event
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('does not install a blocking touchmove listener for ordinary workspace scrolling', () => {
  const add = vi.spyOn(window, 'addEventListener')
  const menu = vi.fn()
  renderHook(() => usePocketNavigation({ view: 'assistant', select: vi.fn(), drawer: false, menu, settings: false }), { wrapper: wrap })
  const blockingMoves = () => add.mock.calls.filter(([type, , options]) => type === 'touchmove' && typeof options === 'object' && options.passive === false)
  expect(blockingMoves()).toHaveLength(0)
  touch('touchstart', 190, 300)
  touch('touchmove', 190, 230)
  touch('touchend', 190, 230)
  expect(blockingMoves()).toHaveLength(0)
  const workspace = document.createElement('div')
  workspace.className = 'studio-mobile-motion'
  document.body.append(workspace)
  touch('touchstart', 5, 300)
  expect(blockingMoves()).toHaveLength(0)
  expect(menu).not.toHaveBeenCalled()
})

it('installs blocking moves only for an eligible drawer edge and removes on rejection, release and unmount', () => {
  const add = vi.spyOn(window, 'addEventListener')
  const remove = vi.spyOn(window, 'removeEventListener')
  const menu = vi.fn()
  const h = renderHook(() => usePocketNavigation({ view: 'assistant', select: vi.fn(), drawer: false, menu, settings: false }), { wrapper: wrap })
  const blockingMoves = () => add.mock.calls.filter(([type, , options]) => type === 'touchmove' && typeof options === 'object' && options.passive === false)
  touch('touchstart', 5, 300)
  expect(blockingMoves()).toHaveLength(1)
  const callback = blockingMoves()[0][1]
  touch('touchmove', 5, 240)
  expect(remove).toHaveBeenCalledWith('touchmove', callback, true)
  expect(menu).not.toHaveBeenCalled()
  touch('touchstart', 5, 300)
  expect(blockingMoves()).toHaveLength(2)
  const moving = touch('touchmove', 220, 300)
  expect(moving.defaultPrevented).toBe(true)
  expect(menu).toHaveBeenCalledWith(true)
  touch('touchend', 220, 300)
  expect(remove.mock.calls.filter(args => args[0] === 'touchmove')).toHaveLength(2)
  touch('touchstart', 5, 300)
  expect(blockingMoves()).toHaveLength(3)
  h.unmount()
  expect(remove.mock.calls.filter(args => args[0] === 'touchmove')).toHaveLength(3)
})
it('leaves a native push drawer to its own pointer handler but supports the body-portaled overlay over 小墨', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const add = vi.spyOn(window, 'addEventListener')
  const menu = vi.fn()
  renderHook(() => usePocketNavigation({ view: 'assistant', select: vi.fn(), drawer: true, menu, settings: false,
    ink: { full: true, open: vi.fn(), leave: vi.fn(), unread: 0 } }), { wrapper: wrap })
  const native = document.createElement('div')
  native.className = 'studio-mobile-motion'
  const push = native.appendChild(document.createElement('div'))
  push.id = 'studio-mobile-navigation'
  document.body.append(native)
  const blockingMoves = () => add.mock.calls.filter(([type, , options]) => type === 'touchmove' && typeof options === 'object' && options.passive === false)
  touch('touchstart', 300, 250, push)
  expect(blockingMoves()).toHaveLength(0)
  push.remove()
  const portal = document.createElement('div')
  portal.className = 'studio-mobile-navigation'
  portal.dataset.state = 'open'
  const overlay = portal.appendChild(document.createElement('div'))
  overlay.id = 'studio-mobile-navigation'
  overlay.dataset.quick = 'yes'
  const animation = { finished: new Promise<void>(() => {}), cancel: vi.fn() }
  Object.assign(overlay,{ getAnimations: () => [], animate: vi.fn(() => animation) })
  document.body.append(portal)
  touch('touchstart', 350, 250, overlay)
  expect(blockingMoves()).toHaveLength(1)
  expect(touch('touchmove', 160, 250, overlay).defaultPrevented).toBe(true)
  touch('touchcancel', 160, 250, overlay)
  expect(menu).toHaveBeenLastCalledWith(true)
  touch('touchstart', 350, 250, overlay)
  expect(touch('touchmove', 30, 250, overlay).defaultPrevented).toBe(true)
  touch('touchend', 30, 250, overlay)
  expect(menu).toHaveBeenLastCalledWith(false)
  expect(menu).toHaveBeenCalledTimes(2)
})

it('allows the existing 更多 edge gesture on the native sibling tool overlay', () => {
  const add = vi.spyOn(window, 'addEventListener')
  const menu = vi.fn()
  renderHook(() => usePocketNavigation({ view: 'assistant', select: vi.fn(), drawer: false, menu, settings: false }), { wrapper: wrap })
  const native = document.createElement('div')
  native.className = 'studio-mobile-motion'
  document.body.append(native)
  const tools = document.createElement('section')
  tools.className = 'ink-tools'
  document.body.append(tools)
  touch('touchstart', 4, 400, native)
  expect(add.mock.calls.filter(([type, , options]) => type === 'touchmove' && typeof options === 'object' && options.passive === false)).toHaveLength(0)
  touch('touchstart', 4, 400, tools)
  expect(add.mock.calls.filter(([type, , options]) => type === 'touchmove' && typeof options === 'object' && options.passive === false)).toHaveLength(1)
  expect(touch('touchmove', 300, 400, tools).defaultPrevented).toBe(true)
  expect(menu).toHaveBeenCalledWith(true)
  touch('touchend', 300, 400, tools)
})
