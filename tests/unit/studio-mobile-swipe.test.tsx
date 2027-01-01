// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useStudioMobileSwipe } from '../../src/features/studio/components/use-studio-mobile-swipe'
import type { MobileView } from '../../src/features/studio/types'

let frames: Map<number, FrameRequestCallback>
let nextFrame: number
beforeEach(() => {
  frames = new Map()
  nextFrame = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function paint() {
  act(() => {
    const pending = [...frames.values()]
    frames.clear()
    pending.forEach(callback => callback(performance.now()))
  })
}

function pointer(element: HTMLElement, type: string, x: number, at: number, y = 30) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'touch' },
    isPrimary: { value: true },
    timeStamp: { value: at },
  })
  fireEvent(element, event)
}

function createSurface(view: MobileView = 'assistant', drawerOpen = false, enabled = true) {
  const renderWorkspace = vi.fn()
  const onDrawer = vi.fn()
  const onView = vi.fn()
  function Studio() {
    renderWorkspace()
    const swipe = useStudioMobileSwipe(enabled, view, drawerOpen, onDrawer, onView)
    return <div ref={swipe.root} data-testid="workspace" {...swipe.handlers}>
      <div className="studio-mobile-motion-main" data-testid="main">
        <div className="studio-mobile-tab-pages">
          <div className="studio-mobile-tab-page" data-page="assistant" data-testid="assistant"><div data-studio-ignore-swipe><button type="button" data-testid="welcome-card">创作提示</button></div></div>
          {swipe.showEditor && <div className="studio-mobile-tab-page" data-page="editor" data-testid="editor" />}
        </div>
      </div>
      <div className="studio-mobile-push-navigation"><div className="studio-mobile-drawer" data-testid="drawer" /></div>
    </div>
  }
  render(<Studio />)
  const workspace = screen.getByTestId('workspace')
  const capture = vi.fn()
  Object.assign(workspace, {
    setPointerCapture: capture,
    getBoundingClientRect: () => ({ left: 0, width: 400 }),
  })
  Object.defineProperty(workspace.querySelector('.studio-mobile-tab-pages'), 'clientWidth', { value: 400 })
  return { workspace, renderWorkspace, onDrawer, onView, capture }
}

it('cancels a drag if the viewport changes before release', () => {
  const { workspace, onView, onDrawer } = createSurface()
  const assistant = screen.getByTestId('assistant')
  pointer(assistant, 'pointerdown', 320, 10)
  pointer(assistant, 'pointermove', 100, 150)
  paint()
  expect(assistant.style.transform).not.toBe('')
  fireEvent(window, new Event('resize'))
  pointer(assistant, 'pointerup', 30, 160)
  paint()
  paint()
  expect(assistant.style.transform).toBe('')
  expect(workspace.dataset.swipeDragging).toBeUndefined()
  expect(onView).not.toHaveBeenCalled()
  expect(onDrawer).not.toHaveBeenCalled()
})

it('moves both pre-mounted tabs in one frame without rendering the workspace during the swipe', () => {
  const { workspace, renderWorkspace, onView, onDrawer, capture } = createSurface()
  const styleRead = vi.spyOn(window, 'getComputedStyle')
  const assistant = screen.getByTestId('assistant')
  const editor = screen.getByTestId('editor')
  pointer(assistant, 'pointerdown', 280, 10)
  pointer(assistant, 'pointermove', 240, 50)
  pointer(assistant, 'pointermove', 120, 130)
  expect(workspace.dataset.swipeDragging).toBe('tabs')
  expect(frames.size).toBe(1)
  expect(renderWorkspace).toHaveBeenCalledTimes(1)
  expect(styleRead).not.toHaveBeenCalled()
  expect(capture).toHaveBeenCalledExactlyOnceWith(1)
  expect(onView).not.toHaveBeenCalled()
  paint()
  expect(assistant.style.transform).toBe('translate3d(-160px, 0px, 0)')
  expect(editor.style.transform).toBe('translate3d(240px, 0px, 0)')
  pointer(assistant, 'pointerup', 120, 300)
  expect(workspace.dataset.swipeDestination).toBe('editor')
  expect(onView).not.toHaveBeenCalled()
  paint()
  expect(onView).not.toHaveBeenCalled()
  paint()
  expect(onView).toHaveBeenCalledExactlyOnceWith('editor')
  expect(onDrawer).not.toHaveBeenCalled()
  expect(workspace.dataset.swipeDragging).toBeUndefined()
  expect(assistant.style.transform).toBe('')
  expect(renderWorkspace).toHaveBeenCalledTimes(1)
})

it('pushes the workspace and drawer together with the existing lift while dragging', () => {
  const { workspace, renderWorkspace, onDrawer, onView } = createSurface()
  const assistant = screen.getByTestId('assistant')
  const main = screen.getByTestId('main')
  const drawer = screen.getByTestId('drawer')
  pointer(assistant, 'pointerdown', 25, 10)
  pointer(assistant, 'pointermove', 108, 110)
  pointer(assistant, 'pointermove', 189, 190)
  paint()
  expect(workspace.dataset.swipeDragging).toBe('drawer')
  expect(main.style.transform).toBe('translate3d(164px, -5px, 0)')
  expect(drawer.style.transform).toBe('translate3d(-164px, 0px, 0)')
  expect(renderWorkspace).toHaveBeenCalledTimes(1)
  expect(onDrawer).not.toHaveBeenCalled()
  pointer(assistant, 'pointerup', 189, 350)
  expect(workspace.dataset.swipeDestination).toBe('drawer-open')
  expect(onDrawer).not.toHaveBeenCalled()
  paint()
  paint()
  expect(onDrawer).toHaveBeenCalledExactlyOnceWith(true)
  expect(onView).not.toHaveBeenCalled()
})

it('uses the in-flight transform only when a new swipe takes over an unfinished transition', () => {
  const { workspace, onView } = createSurface()
  const assistant = screen.getByTestId('assistant')
  pointer(assistant, 'pointerdown', 280, 10)
  pointer(assistant, 'pointermove', 250, 80)
  paint()
  pointer(assistant, 'pointercancel', 250, 90)
  const styleRead = vi.spyOn(window, 'getComputedStyle').mockReturnValue({ transform: 'matrix(1,0,0,1,-20,0)' } as CSSStyleDeclaration)
  vi.stubGlobal('DOMMatrixReadOnly', class { m41 = -20 })
  pointer(assistant, 'pointerdown', 240, 100)
  pointer(assistant, 'pointermove', 200, 130)
  paint()
  expect(workspace.dataset.swipeDragging).toBe('tabs')
  expect(styleRead).toHaveBeenCalledExactlyOnceWith(assistant)
  expect(Number.parseFloat(assistant.style.transform.slice('translate3d('.length))).toBeCloseTo(-60)
  expect(onView).not.toHaveBeenCalled()
})

it('leaves the other platforms and a vertical drag alone', () => {
  const inactive = createSurface('assistant', false, false)
  expect(screen.queryByTestId('editor')).toBeNull()
  pointer(inactive.workspace, 'pointerdown', 280, 10)
  pointer(inactive.workspace, 'pointermove', 190, 100)
  expect(inactive.capture).not.toHaveBeenCalled()
  cleanup()
  const { workspace, capture, onDrawer, onView } = createSurface()
  pointer(workspace, 'pointerdown', 260, 10)
  pointer(workspace, 'pointermove', 220, 100, 100)
  pointer(workspace, 'pointerup', 220, 130, 100)
  expect(capture).not.toHaveBeenCalled()
  expect(onDrawer).not.toHaveBeenCalled()
  expect(onView).not.toHaveBeenCalled()
})


it('returns from the editor and closes the drawer with the original reverse thresholds', () => {
  const editorView = createSurface('editor')
  const editor = screen.getByTestId('editor')
  pointer(editor, 'pointerdown', 165, 10)
  pointer(editor, 'pointermove', 325, 150)
  paint()
  expect(Number.parseFloat(editor.style.transform.slice('translate3d('.length))).toBeCloseTo(160)
  pointer(editor, 'pointerup', 325, 280)
  paint()
  paint()
  expect(editorView.onView).toHaveBeenCalledExactlyOnceWith('assistant')
  expect(editorView.onDrawer).not.toHaveBeenCalled()
  cleanup()

  const navigation = createSurface('assistant', true)
  const drawer = screen.getByTestId('drawer')
  pointer(drawer, 'pointerdown', 280, 310)
  pointer(drawer, 'pointermove', 116, 450)
  paint()
  expect(drawer.style.transform).toBe('translate3d(-164px, 0px, 0)')
  pointer(drawer, 'pointerup', 116, 580)
  paint()
  paint()
  expect(navigation.onDrawer).toHaveBeenCalledExactlyOnceWith(false)
  expect(navigation.onView).not.toHaveBeenCalled()
})

it.each([-1, 1])('does not capture a welcome deck horizontal gesture (%s)', direction => {
  const { workspace, capture, onDrawer, onView } = createSurface()
  const card = screen.getByTestId('welcome-card')
  pointer(card, 'pointerdown', 200, 10)
  pointer(card, 'pointermove', 200 + direction * 60, 50)
  pointer(card, 'pointermove', 200 + direction * 125, 130)
  pointer(card, 'pointerup', 200 + direction * 125, 180)
  paint()
  paint()
  expect(workspace.dataset.swipeDragging).toBeUndefined()
  expect(capture).not.toHaveBeenCalled()
  expect(onDrawer).not.toHaveBeenCalled()
  expect(onView).not.toHaveBeenCalled()
})