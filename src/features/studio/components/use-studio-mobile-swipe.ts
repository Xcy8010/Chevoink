import { useCallback, useEffect, useRef, type PointerEvent } from 'react'
import type { MobileView } from '../types'
import { cancelPocketEntrance, gesturePath, inkSwipeBlocked, blockedPocketPath, type PocketPage, type PocketSwipeDirection } from './use-pocket-adjacent-swipe'

type Surface = 'drawer' | 'tabs' | 'siblings'
type PrimaryView = 'assistant' | 'editor'
type Destination = PocketPage | 'drawer-open' | 'drawer-closed'
type Pocket = { enabled: boolean; page: PocketPage; blocked: boolean; change: (page: PocketPage, direction: PocketSwipeDirection) => void }
type SwipeTarget = { element: HTMLElement; start: number; distance: number; lift: number }
type Swipe = {
  id: number; x: number; y: number; left: number; width: number; tabsWidth: number; tabExtent: number
  view: PocketPage; drawerOpen: boolean; reducedMotion: boolean; pixelRatio: number; surface?: Surface
  shell: HTMLDivElement; startTarget: HTMLElement; adjacent?: { left: PocketPage; right: PocketPage }
  extent: number; originProgress: number; progress: number; lastX: number; lastTime: number; velocity: number
  targets?: SwipeTarget[]
}
const settleMs = 290
const clamp = (value: number) => Math.min(1, Math.max(0, value))
const ignored = 'input:focus, textarea:focus, input[type="range"], select, [contenteditable]:focus-within, pre, [data-studio-ignore-swipe]'
const primary = (view: MobileView | PocketPage): view is PrimaryView => view === 'assistant' || view === 'editor'
const group = (page: PocketPage) => page === 'ink' ? 1 : page === 'tools' ? 2 : 0
const isPage = (value?: string): value is PocketPage => value === 'assistant' || value === 'editor' || value === 'ink' || value === 'tools'

function mark(element: HTMLDivElement, active: Swipe, name: string, value?: string) {
  for (const node of new Set([element, active.shell])) {
    if (value === undefined) node.removeAttribute(name)
    else node.setAttribute(name, value)
  }
}

export function useStudioMobileSwipe(
  enabled: boolean,
  view: MobileView,
  drawerOpen: boolean,
  onDrawer: (open: boolean) => void,
  onView: (view: PrimaryView) => void,
  pocket?: Pocket,
) {
  const root = useRef<HTMLDivElement>(null)
  const workspace = useRef<HTMLDivElement>(null)
  const swipe = useRef<Swipe | null>(null)
  const frame = useRef<number>()
  const settle = useRef<number>()
  const releaseFrame = useRef<number>()
  const page = pocket?.enabled ? pocket.page : view
  const destinations = useRef({ onDrawer, onView, pocket })
  destinations.current = { onDrawer, onView, pocket }
  const onScreen = useRef({ view, page, drawerOpen })
  const settlingUntil = useRef({ drawer: 0, tabs: 0, siblings: 0 })
  useEffect(() => {
    const now = performance.now()
    if (onScreen.current.view !== view) settlingUntil.current.tabs = now + settleMs
    if (onScreen.current.page !== page) settlingUntil.current.siblings = now + settleMs
    if (onScreen.current.drawerOpen !== drawerOpen) settlingUntil.current.drawer = now + settleMs
    onScreen.current = { view, page, drawerOpen }
    for (const element of [root.current, workspace.current]) {
      const destination = element?.dataset.swipeDestination
      if (destination === page || destination === (drawerOpen ? 'drawer-open' : 'drawer-closed')) element?.removeAttribute('data-swipe-destination')
    }
  }, [drawerOpen, view, page])
  useEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    if (releaseFrame.current !== undefined) cancelAnimationFrame(releaseFrame.current)
    window.clearTimeout(settle.current)
  }, [])

  function paint(active: Swipe) {
    if (swipe.current !== active) return
    for (const { element, start, distance, lift } of active.targets ?? []) {
      // Preserve the physical touch sample for release. Snap only the painted
      // page planes so text isn't filtered at fractional device pixels.
      const x = start + distance * active.progress
      const painted = active.pixelRatio && distance === -active.extent ? Math.round(x * active.pixelRatio) / active.pixelRatio : x
      element.style.transform = `translate3d(${painted}px, ${lift * active.progress}px, 0)`
    }
  }
  function captureTargets(element: HTMLDivElement, active: Swipe) {
    const drawer = active.surface === 'drawer'
    const extent = active.extent
    if (active.surface === 'siblings') {
      const ink = active.shell.querySelector<HTMLElement>('#ink-studio-outlet')
      const pair = active.adjacent!.left === 'editor'
        ? [element.querySelector<HTMLElement>('.studio-mobile-motion-main'), ink]
        : [ink, active.shell.querySelector<HTMLElement>('.ink-tools[data-mode=tools]')]
      return pair.flatMap((target, index) => target ?
        [{ element: target, start: index * extent, distance: -extent, lift: 0 }] : [])
    }
    if (drawer && !primary(active.view)) {
      const pane = active.view === 'ink' ? active.shell.querySelector<HTMLElement>('#ink-studio-outlet')
        : active.shell.querySelector<HTMLElement>('.ink-tools[data-mode=tools]')
      const nav = element.querySelector<HTMLElement>('.studio-mobile-push-navigation > .studio-mobile-drawer')
      const targets: SwipeTarget[] = []
      if (pane) targets.push({ element: pane, start: 0, distance: extent, lift: active.reducedMotion ? 0 : -10 })
      if (nav) targets.push({ element: nav, start: -extent, distance: extent, lift: 0 })
      return targets
    }
    const targets = Array.from(element.querySelectorAll<HTMLElement>(drawer
      ? '.studio-mobile-motion-main, .studio-mobile-push-navigation > .studio-mobile-drawer'
      : '.studio-mobile-tab-page'))
    return targets.map(target => {
      if (target.classList.contains('studio-mobile-motion-main')) {
        return { element: target, start: 0, distance: extent, lift: active.reducedMotion ? 0 : -10 }
      }
      if (target.classList.contains('studio-mobile-drawer')) {
        return { element: target, start: -extent, distance: extent, lift: 0 }
      }
      return { element: target, start: target.dataset.page === 'editor' ? extent : 0, distance: -extent, lift: 0 }
    })
  }
  const reset = useCallback((element: HTMLDivElement) => {
    const active = swipe.current
    swipe.current = null
    if (!active?.surface) return
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
    mark(element, active, 'data-swipe-dragging')
    for (const target of active.targets ?? []) target.element.style.removeProperty('transform')
    settlingUntil.current[active.surface] = performance.now() + settleMs
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => mark(element, active, 'data-swipe-moving'), settleMs)
  }, [])

  useEffect(() => {
    if (!enabled) return
    // A fold or rotation invalidates both the origin and travel distance.
    function onResize() {
      const active = swipe.current
      if (active) reset(root.current ?? active.shell)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [enabled, reset])

  function down(event: PointerEvent<HTMLDivElement>) {
    if (!enabled || event.pointerType !== 'touch' || !isPage(page)) return
    const shell = event.currentTarget
    const element = root.current ?? shell
    if (!event.isPrimary) { reset(element); return }
    const destination = shell.dataset.swipeDestination ?? element.dataset.swipeDestination
    const current = isPage(destination) ? destination : page
    const target = event.target
    if (!(target instanceof Element) || !shell.contains(target)) return
    // The original primary surface is unchanged. Only sibling pages need a
    // composed path through the companion's own shadow root.
    const path = gesturePath(event.nativeEvent)
    const opened = destination === 'drawer-open' || (destination !== 'drawer-closed' && drawerOpen)
    if (primary(current) || opened) {
      if (!element.contains(target) || target.closest(ignored)) return
      const dialog = target.closest('[role="dialog"], dialog[open]')
      if (dialog && dialog.id !== 'studio-mobile-navigation') return
    } else {
      if (!pocket?.enabled || pocket.blocked) return
      const surface = path.find(node => current === 'ink' ? node.id === 'ink-studio-outlet' : node.matches('.ink-tools[data-mode=tools]'))
      if (!surface || blockedPocketPath(path, surface) || (current === 'ink' && inkSwipeBlocked(surface))) return
      if (document.querySelector('dialog[open],.pocket-backdrop,.ink-prefbar,[data-picking]')) return
    }
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return
    const rect = element.getBoundingClientRect()
    const tabExtent = element.querySelector('.studio-mobile-tab-pages')?.clientWidth || rect.width
    swipe.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, width: rect.width,
      tabsWidth: element.querySelector('[data-studio-tab-body]')?.clientWidth || tabExtent,
      tabExtent, pixelRatio: pocket?.enabled ? window.devicePixelRatio : 0,
      view: current, drawerOpen: opened, shell, startTarget: path[0] ?? element,
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      extent: rect.width, originProgress: 0, progress: 0, lastX: event.clientX, lastTime: event.timeStamp, velocity: 0,
    }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const active = swipe.current
    if (!active || active.id !== event.pointerId) return
    const dx = event.clientX - active.x
    const dy = event.clientY - active.y
    const element = root.current ?? event.currentTarget
    if (!active.surface) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return
      if (Math.abs(dx) < Math.abs(dy) * 1.25 || active.startTarget.closest("[data-sorting=true]")) { reset(element); return }
      const fromLeftQuarter = active.x - active.left < active.width / 4
      if (active.drawerOpen ? dx < 0 : dx > 0 && (active.view === 'assistant' || fromLeftQuarter)) {
        active.surface = 'drawer'
        active.extent = (destinations.current.pocket?.enabled && element.querySelector<HTMLElement>(".studio-mobile-push-navigation > .studio-mobile-drawer")?.getBoundingClientRect().width) || Math.min(360, active.width * .82)
      } else if (!active.drawerOpen && (active.view === 'assistant' ? dx < 0 : active.view === 'editor' && dx > 0)) {
        active.surface = 'tabs'
        active.extent = active.tabExtent
      } else if (!active.drawerOpen && destinations.current.pocket?.enabled && !destinations.current.pocket.blocked) {
        // Use the same progress and release engine for the two adjacent pairs.
        // Unfocused editor text remains eligible under the original primary rules.
        const pair = active.view === 'editor' && dx < 0 || active.view === 'ink' && dx > 0
          ? { left: 'editor' as const, right: 'ink' as const }
          : active.view === 'ink' && dx < 0 || active.view === 'tools' && dx > 0
            ? { left: 'ink' as const, right: 'tools' as const } : undefined
        if (!pair || document.activeElement?.matches('input,textarea,[contenteditable]:not([contenteditable=false])') || active.startTarget.closest('[data-sorting=true]') || window.getSelection()?.isCollapsed === false) { reset(element); return }
        active.surface = 'siblings'
        active.adjacent = pair
        active.extent = active.width
      } else { reset(element); return }
      const drawer = active.surface === 'drawer'
      active.targets = captureTargets(element, active)
      if (destinations.current.pocket?.enabled) cancelPocketEntrance(active.shell)
      active.originProgress = Number(drawer ? active.drawerOpen : active.surface === 'siblings' ? active.view === active.adjacent!.right : active.view === 'editor')
      // Read the interpolated transform only when interrupting an in-flight settle.
      if (!active.reducedMotion && performance.now() < settlingUntil.current[active.surface]) {
        const moving = active.surface === 'siblings' ? active.targets[0] : active.targets.find(target => drawer
          ? !target.element.classList.contains('studio-mobile-drawer') : target.element.dataset.page === 'assistant')
        const transform = moving ? getComputedStyle(moving.element).transform : 'none'
        if (transform && transform !== 'none') {
          const x = new DOMMatrixReadOnly(transform).m41
          active.originProgress = clamp((drawer ? x : active.surface === 'siblings' ? moving!.start - x : -x) / active.extent)
        } else if (moving) active.originProgress = 0
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      window.clearTimeout(settle.current)
      // Ink ↔ More never exposes the primary deck. Keep its inner pages
      // undisturbed instead of preparing an editor reveal on every swipe.
      mark(element, active, 'data-swipe-moving', active.adjacent?.left === 'ink' ? 'tools' : active.surface)
      mark(element, active, 'data-swipe-dragging', active.surface)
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
      frame.current = requestAnimationFrame(() => { frame.current = undefined; paint(active) })
    }
  }
  function up(event: PointerEvent<HTMLDivElement>) {
    const active = swipe.current
    if (!active || active.id !== event.pointerId) return
    const element = root.current ?? event.currentTarget
    // Android can coalesce the last motion sample into pointerup itself.
    // Use the physical endpoint for the decision; never jump the painted
    // plane to that sample before the compositor settles from its last frame.
    if (active.surface === 'siblings' || active.surface === 'drawer' && !primary(active.view) || active.surface === 'tabs' && destinations.current.pocket?.enabled) {
      const dx = event.clientX - active.x
      active.progress = clamp(active.originProgress + (active.surface === "drawer" ? dx : -dx) / active.extent)
    }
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
      const pair = active.adjacent ?? { left: 'assistant' as const, right: 'editor' as const }
      const threshold = .32 * active.tabsWidth / active.extent
      const right = fling ? velocity < 0 : active.progress >= (active.view === pair.right ? 1 - threshold : threshold)
      next = right ? pair.right : pair.left
      if (next === active.view) return
    }
    const commit = () => {
      releaseFrame.current = undefined
      if (!active.reducedMotion && active.shell.dataset.swipeDestination !== next) return
      if (next === 'drawer-open' || next === 'drawer-closed') destinations.current.onDrawer(next === 'drawer-open')
      else if (active.surface === 'siblings') destinations.current.pocket?.change(next, group(next) > group(active.view) ? 1 : -1)
      else if (primary(next)) destinations.current.onView(next)
    }
    if (releaseFrame.current !== undefined) cancelAnimationFrame(releaseFrame.current)
    if (active.reducedMotion) { commit(); return }
    // Preserve the original compositor-first release before router work.
    mark(element, active, 'data-swipe-destination', next)
    releaseFrame.current = requestAnimationFrame(() => { releaseFrame.current = requestAnimationFrame(commit) })
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (swipe.current?.id === event.pointerId) reset(root.current ?? event.currentTarget)
  }
  return {
    root, workspace, showEditor: view === 'editor' || enabled && primary(view),
    handlers: {
      onPointerDownCapture: down, onPointerMoveCapture: move, onPointerUpCapture: up,
      onPointerCancelCapture: cancel,
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => { if (event.target === event.currentTarget) cancel(event) },
    },
  }
}
