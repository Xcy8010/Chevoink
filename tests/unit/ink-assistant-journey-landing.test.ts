// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { portraitJourney, type PortraitScope } from '../../src/features/ink-assistant/motion/portrait-journey'

vi.mock('../../src/features/ink-assistant/motion/player.js', () => ({
  player: () => ({ pause: vi.fn(), resume: vi.fn(), dispose: vi.fn() }),
}))

type Flight = { playState: AnimationPlayState; cancel: () => void; onfinish?: () => void; oncancel?: () => void }
const original = HTMLElement.prototype.animate
let flights: Flight[]
let scope: PortraitScope

function slot(name: string) {
  const target = document.createElement('span')
  target.className = name
  target.getBoundingClientRect = () => new DOMRect(name === 'landing' ? 20 : 320, 40, 72, 72)
  document.body.append(target)
  return target
}

beforeEach(() => {
  scope = { owner: 'viewer', look: 'ink', present: true }
  flights = []
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  HTMLElement.prototype.animate = () => {
    const motion: Flight = { playState: 'running', cancel: vi.fn() }
    flights.push(motion)
    return motion as unknown as Animation
  }
})

afterEach(() => {
  scope.current?.dispose()
  HTMLElement.prototype.animate = original
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function openDrawer() {
  const journey = portraitJourney(scope)
  const title = slot('landing')
  const drawer = { page: 'full', target: slot('profilepic') } as const
  const leaveTitle = journey.visit({ page: 'full', target: title })
  journey.paint.getBoundingClientRect = title.getBoundingClientRect
  leaveTitle()
  const leaveDrawer = journey.visit(drawer)
  return { journey, title, drawer, leaveDrawer }
}

it('lands on the profile when the browser cancels the flight, preserving the live player', () => {
  const { journey, drawer } = openDrawer()
  const moveBefore = vi.fn((node: Node) => drawer.target.append(node))
  Object.defineProperty(drawer.target, 'moveBefore', { value: moveBefore })
  vi.mocked(journey.actor.resume).mockClear()
  flights[0].oncancel?.()
  flights[0].onfinish?.()
  expect(drawer.target.firstChild).toBe(journey.paint)
  expect(moveBefore).toHaveBeenCalledOnce()
  expect(journey.actor.resume).not.toHaveBeenCalled()
})

it('ignores both immediate and delayed cancellation of a superseded flight', () => {
  const { journey, title, drawer, leaveDrawer } = openDrawer()
  const first = flights[0]
  const cancel = first.oncancel
  first.cancel = () => cancel?.()
  leaveDrawer()
  journey.visit({ page: 'full', target: title })
  cancel?.()
  first.onfinish?.()
  expect(journey.paint.parentElement?.className).toBe('carrier')
  expect(drawer.target.childElementCount).toBe(0)
  flights[1].onfinish?.()
  expect(title.firstChild).toBe(journey.paint)
})

it.each(['idle', 'finished'] as const)('settles a repeated visit before the queued %s event', state => {
  const { journey, drawer, leaveDrawer } = openDrawer()
  flights[0].playState = state
  journey.visit(drawer)
  expect(drawer.target.firstChild).toBe(journey.paint)
  leaveDrawer()
  expect(drawer.target.firstChild).toBe(journey.paint)
  expect(flights).toHaveLength(1)
})
