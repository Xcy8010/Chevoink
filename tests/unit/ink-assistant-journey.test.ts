// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { player } from '../../src/features/ink-assistant/motion/player.js'
import { dismissSheet, portraitJourney, type PortraitScope } from '../../src/features/ink-assistant/motion/portrait-journey'

vi.mock('../../src/features/ink-assistant/motion/player.js', () => ({
  player: vi.fn(() => ({ pause: vi.fn(), resume: vi.fn(), dispose: vi.fn() })),
}))

function anchor(left: number, top: number, size: number) {
  const host = document.createElement('div')
  document.body.append(host)
  const target = document.createElement('span')
  host.attachShadow({ mode: 'open' }).append(target)
  target.getBoundingClientRect = () => new DOMRect(left, top, size, size)
  return target
}

type Motion = { node: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions; cancel: () => void; onfinish?: () => void }
let animations: Motion[]
let preference: EventTarget & { matches: boolean }
let scope: PortraitScope
const original = HTMLElement.prototype.animate

beforeEach(() => {
  animations = []
  preference = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => preference)
  scope = { owner: 'demo', epoch: 3, present: true, look: 'ink' }
  HTMLElement.prototype.animate = function (frames, options) {
    const animation = { node: this, frames: frames as Keyframe[], options: options as KeyframeAnimationOptions, cancel: vi.fn() }
    animations.push(animation)
    return animation as unknown as Animation
  }
})
afterEach(() => {
  scope.current?.dispose()
  HTMLElement.prototype.animate = original
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('travelling companion', () => {
  it.each([['ink', 0], ['qivi', 9], ['fish', 3], ['whale', 4], ['dragonGirl', 5], ['dragonBoy', 6], ['catGirl', 7], ['catBoy', 8]] as const)('keeps the %s appearance on its own player', (look, skin) => {
    scope.look = look
    const journey = portraitJourney(scope)
    expect(player).toHaveBeenLastCalledWith(journey.paint, undefined, expect.any(Function), skin)
  })

  it('keeps the player across roots, including Strict Mode replay and a reversed flight', () => {
    const journey = portraitJourney(scope)
    const pet = anchor(310, 270, 150)
    const title = anchor(60, 20, 50)
    const sheet = document.createElement('section')
    const leave = journey.visit({ page: 'pet', target: pet })
    expect(animations).toHaveLength(0)
    expect(journey.paint.parentNode).toBe(pet)
    journey.paint.getBoundingClientRect = pet.getBoundingClientRect
    leave()
    pet.remove()
    expect(journey.paint.isConnected).toBe(true)
    const mini = { page: 'mini', target: title, sheet } as const
    journey.visit(mini)()
    const leaveMini = journey.visit({ ...mini })
    expect(animations).toHaveLength(2)
    const [incoming, opening] = animations
    expect(incoming.options.duration).toBe(530)
    expect(incoming.frames[0].transform).toBe('translate(300px,300px) scale(3)')
    expect(incoming.frames[1]).toMatchObject({ offset: .43, transform: expect.stringContaining('rotate(7deg)') })
    expect(opening.options).toMatchObject({ delay: 40, duration: 320 })
    expect(incoming.node.contains(journey.paint)).toBe(true)
    expect(incoming.node.contains(sheet)).toBe(false)
    const back = anchor(400, 350, 150)
    journey.paint.getBoundingClientRect = () => new DOMRect(175, 125, 100, 100)
    leaveMini()
    const release = journey.visit({ page: 'pet', target: back })
    const reverse = animations[2]
    expect(reverse.options.duration).toBe(420)
    expect(reverse.frames[0].transform).toContain('translate(-250px,-250px)')
    incoming.onfinish?.()
    expect(reverse.node.contains(journey.paint)).toBe(true)
    reverse.onfinish?.()
    expect(back.firstChild).toBe(journey.paint)
    expect(portraitJourney(scope)).toBe(journey)
    release()
  })

  it('uses the final drawer geometry and immediately settles if motion is disabled mid-flight', () => {
    const journey = portraitJourney(scope)
    const title = anchor(600, 50, 70)
    const profile = anchor(1280, 50, 84)
    const leave = journey.visit({ page: 'full', target: title })
    journey.paint.getBoundingClientRect = title.getBoundingClientRect
    leave()
    journey.visit({ page: 'full', target: profile, destination: new DOMRect(940, 50, 84, 84) })
    expect(animations[0].options.duration).toBe(405)
    expect(animations[0].frames[0].transform).toContain('translate(-347px,-7px)')
    preference.matches = true
    preference.dispatchEvent(new Event('change'))
    expect(animations[0].cancel).toHaveBeenCalled()
    expect(profile.firstChild).toBe(journey.paint)
    expect(journey.actor.pause).toHaveBeenLastCalledWith(true)
    const closed = vi.fn()
    dismissSheet(document.createElement('section'), closed)
    expect(closed).toHaveBeenCalledOnce()
    expect(animations).toHaveLength(1)
  })

  it.each([0, 720])('discards an unusable %ipx source instead of animating a media frame', size => {
    const journey = portraitJourney(scope)
    const pet = anchor(80, 90, size)
    const destination = anchor(48, 72, 55)
    const leave = journey.visit({ page: 'pet', target: pet })
    journey.paint.getBoundingClientRect = pet.getBoundingClientRect
    leave()
    journey.visit({ page: 'mini', target: destination })
    expect(destination.firstChild).toBe(journey.paint)
    expect(animations).toHaveLength(0)
  })

  it('never lets a late finish reattach the previous account after disposal', () => {
    const journey = portraitJourney(scope)
    const pet = anchor(180, 360, 154)
    const title = anchor(250, 30, 70)
    const leave = journey.visit({ page: 'pet', target: pet })
    journey.paint.getBoundingClientRect = pet.getBoundingClientRect
    leave()
    journey.visit({ page: 'full', target: title })
    journey.dispose()
    scope.current = undefined
    animations[0].onfinish?.()
    expect(journey.actor.dispose).toHaveBeenCalledOnce()
    expect(journey.paint.isConnected).toBe(false)
    expect(title.childElementCount).toBe(0)
  })

  it('makes the real closing sheet inert and cancels its callback on reopen', () => {
    const sheet = document.createElement('section')
    const closed = vi.fn()
    const cancel = dismissSheet(sheet, closed)
    expect(sheet.inert).toBe(true)
    expect(animations[0].options.duration).toBe(196)
    cancel?.()
    animations[0].onfinish?.()
    expect(closed).not.toHaveBeenCalled()
    expect(sheet.inert).toBe(false)
  })
})
