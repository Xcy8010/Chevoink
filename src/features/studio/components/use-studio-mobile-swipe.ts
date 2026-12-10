import { useEffect, useRef, type PointerEvent } from 'react'
import type { MobileView } from '../types'

type Surface = 'drawer' | 'tabs'
type PrimaryView = 'assistant' | 'editor'
type Destination = PrimaryView | 'drawer-open' | 'drawer-closed'
type SwipeTarget = { element: HTMLElement; start: number; distance: number; lift: number }

type Swipe = {
  id: number
  x: number
  y: number
  left: number
  width: number
  tabsWidth: number
  view: PrimaryView
  drawerOpen: boolean
  reducedMotion: boolean
  surface?: Surface
  extent: number
  originProgress: number
  progress: number
  lastX: number
  lastTime: number
  velocity: number
  targets?: SwipeTarget[]
}

const settleMs = 290
const clamp = (value: number) => Math.min(1, Math.max(0, value))
const ignored = 'input:focus, textarea:focus, input[type="range"], select, [contenteditable]:focus-within, pre, [data-studio-ignore-swipe]'
const primary = (view: MobileView): view is PrimaryView => view === 'assistant' || view === 'editor'

export function useStudioMobileSwipe(
  enabled: boolean,
  view: MobileView,
  drawerOpen: boolean,
  onDrawer: (open: boolean) => void,
  onView: (view: PrimaryView) => void,
) {
  const root = useRef<HTMLDivElement>(null)
  const swipe = useRef<Swipe | null>(null)
  const frame = useRef<number>()
  const settle = useRef<number>()
  const releaseFrame = useRef<number>()
  const destinations = useRef({ onDrawer, onView })
  destinations.current = { onDrawer, onView }
  const onScreen = useRef({ view, drawerOpen })
  const settlingUntil = useRef({ drawer: 0, tabs: 0 })
  useEffect(() => {
    const now = performance.now()
    if (onScreen.current.view !== view) settlingUntil.current.tabs = now + settleMs
    if (onScreen.current.drawerOpen !== drawerOpen) settlingUntil.current.drawer = now + settleMs
    onScreen.current = { view, drawerOpen }
    const element = root.current
    const destination = element?.dataset.swipeDestination
    if (destination === view || destination === (drawerOpen ? 'drawer-open' : 'drawer-closed')) {
      element?.removeAttribute('data-swipe-destination')
    }
  }, [drawerOpen, view])

  useEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    if (releaseFrame.current !== undefined) cancelAnimationFrame(releaseFrame.current)
    window.clearTimeout(settle.current)
  }, [])

  function paint(active: Swipe) {
    if (swipe.current !== active) return
    for (const { element, start, distance, lift } of active.targets ?? []) {
      element.style.transform = `translate3d(${start + distance * active.progress}px, ${lift * active.progress}px, 0)`
    }
  }

  function captureTargets(element: HTMLDivElement, active: Swipe) {
    const drawer = active.surface === 'drawer'
    const targets = Array.from(element.querySelectorAll<HTMLElement>(drawer
      ? '.studio-mobile-motion-main, .studio-mobile-push-navigation > .studio-mobile-drawer'
      : '.studio-mobile-tab-page, .studio-mobile-tab-indicator'))
    const extent = active.extent
    return targets.map(target => {
      if (target.classList.contains('studio-mobile-motion-main')) {
        return { element: target, start: 0, distance: extent, lift: active.reducedMotion ? 0 : -10 }
      }
      if (target.classList.contains('studio-mobile-drawer')) {
        return { element: target, start: -extent, distance: extent, lift: 0 }
      }
      if (target.dataset.page) {
        return { element: target, start: target.dataset.page === 'editor' ? extent : 0, distance: -extent, lift: 0 }
      }
      return { element: target, start: 0, distance: 84, lift: 0 }
    })
  }

  function reset(element: HTMLDivElement) {
    const active = swipe.current
    swipe.current = null
    if (!active?.surface) return
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
    element.removeAttribute('data-swipe-dragging')
    for (const target of active.targets ?? []) target.element.style.removeProperty('transform')
    settlingUntil.current[active.surface] = performance.now() + settleMs
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => element.removeAttribute('data-swipe-moving'), settleMs)
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (!enabled || event.pointerType !== 'touch' || !primary(view)) return
    const element = event.currentTarget
    if (!event.isPrimary) {
      reset(element)
      return
    }
    const target = event.target
    if (!(target instanceof Element) || !element.contains(target) || target.closest(ignored)) return
    const dialog = target.closest('[role="dialog"], dialog[open]')
    if (dialog && dialog.id !== 'studio-mobile-navigation') return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return
    const rect = element.getBoundingClientRect()
    swipe.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, width: rect.width,
      tabsWidth: element.querySelector('.studio-mobile-tab-pages')?.clientWidth || rect.width,
      view: element.dataset.swipeDestination === 'editor' || element.dataset.swipeDestination === 'assistant' ? element.dataset.swipeDestination : view,
      drawerOpen: element.dataset.swipeDestination === 'drawer-open' || (element.dataset.swipeDestination !== 'drawer-closed' && drawerOpen),
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      extent: rect.width, originProgress: 0, progress: 0, lastX: event.clientX, lastTime: event.timeStamp, velocity: 0,
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = swipe.current
    if (!active || active.id !== event.pointerId) return
    const dx = event.clientX - active.x
    const dy = event.clientY - active.y
    const element = event.currentTarget
    if (!active.surface) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return
      if (Math.abs(dx) < Math.abs(dy) * 1.25) {
        reset(element)
        return
      }
      const fromLeftQuarter = active.x - active.left < active.width / 4
      if (active.drawerOpen ? dx < 0 : dx > 0 && (active.view === 'assistant' || fromLeftQuarter)) {
        active.surface = 'drawer'
        active.extent = Math.min(360, active.width * .82)
      } else if (!active.drawerOpen && (active.view === 'assistant' ? dx < 0 : dx > 0)) {
        active.surface = 'tabs'
        active.extent = active.tabsWidth
      } else {
        reset(element)
        return
      }
      const drawer = active.surface === 'drawer'
      active.targets = captureTargets(element, active)
      active.originProgress = Number(drawer ? active.drawerOpen : active.view === 'editor')
      // Read the interpolated transform only when interrupting an in-flight settle.
      if (!active.reducedMotion && performance.now() < settlingUntil.current[active.surface]) {
        const moving = active.targets.find(target => drawer
          ? target.element.classList.contains('studio-mobile-motion-main') : target.element.dataset.page === 'assistant')
        const transform = moving ? getComputedStyle(moving.element).transform : 'none'
        if (transform && transform !== 'none') {
          const x = new DOMMatrixReadOnly(transform).m41
          active.originProgress = clamp((drawer ? x : -x) / active.extent)
        } else if (moving) active.originProgress = 0
      }
      // Once the direction owns the gesture, keep receiving events over either pane.
      element.setPointerCapture(event.pointerId)
      window.clearTimeout(settle.current)
      element.setAttribute('data-swipe-moving', active.surface)
      element.setAttribute('data-swipe-dragging', active.surface)
    }
    const deltaTime = event.timeStamp - active.lastTime
    if (deltaTime > 0) {
      active.velocity = (event.clientX - active.lastX) / deltaTime
      active.lastX = event.clientX
      active.lastTime = event.timeStamp
    }
    active.progress = active.surface === 'drawer'
      ? clamp(active.originProgress + dx / active.extent)
      : clamp(active.originProgress - dx / active.extent)
    if (frame.current === undefined) {
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined
        paint(active)
      })
    }
  }

  function up(event: PointerEvent<HTMLDivElement>) {
    const active = swipe.current
    if (!active || active.id !== event.pointerId) return
    const element = event.currentTarget
    reset(element)
    if (!active.surface) return
    const velocity = event.timeStamp - active.lastTime < 100 ? active.velocity : 0
    const fling = Math.abs(event.clientX - active.x) >= 30 && Math.abs(velocity) > .45
    let next: Destination
    if (active.surface === 'drawer') {
      const open = fling ? velocity > 0 : active.progress >= (active.drawerOpen ? .68 : .32)
      if (open === active.drawerOpen) return
      next = open ? 'drawer-open' : 'drawer-closed'
    } else {
      const editor = fling ? velocity < 0 : active.progress >= (active.view === 'editor' ? .68 : .32)
      next = editor ? 'editor' : 'assistant'
      if (next === active.view) return
    }
    const commit = () => {
      releaseFrame.current = undefined
      if (next === 'drawer-open' || next === 'drawer-closed') destinations.current.onDrawer(next === 'drawer-open')
      else destinations.current.onView(next)
    }
    if (releaseFrame.current !== undefined) cancelAnimationFrame(releaseFrame.current)
    if (active.reducedMotion) { commit(); return }
    // Start the compositor transition before router, editor and navigation work
    // from the React commit can compete for the first animation frame.
    element.dataset.swipeDestination = next
    releaseFrame.current = requestAnimationFrame(() => {
      releaseFrame.current = requestAnimationFrame(commit)
    })
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (swipe.current?.id === event.pointerId) reset(event.currentTarget)
  }

  return {
    // Both panes exist before pointer capture; dragging never schedules a workspace render.
    root, showEditor: view === 'editor' || enabled && primary(view),
    handlers: {
      onPointerDownCapture: down, onPointerMoveCapture: move, onPointerUpCapture: up,
      onPointerCancelCapture: cancel,
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) cancel(event)
      },
    },
  }
}
