// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { motionSchedule } from '@/features/ink-assistant/motion/schedule.js'
import { player, repertoire } from '@/features/ink-assistant/motion/player.js'
import { skinIds } from '@/features/ink-assistant/motion/skins'
import { behavior } from '@/features/ink-assistant/motion/behavior.js'

it('allows the end of a playlist to land before starting an overdue walk', () => {
  vi.useFakeTimers()
  const actor = { attentive: true, action: 'idle', act: vi.fn(), base: vi.fn() }
  const mind = behavior(actor as unknown as Parameters<typeof behavior>[0], {
    canWalk: () => true, quiet: () => false, blocked: () => false, chat: () => false,
  })
  try {
    vi.advanceTimersByTime(41000)
    actor.attentive = false
    vi.advanceTimersByTime(700)
    expect(actor.act).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(actor.act).toHaveBeenCalledWith('walk')
  } finally {
    mind.dispose()
    vi.useRealTimers()
  }
})

vi.mock('@/features/ink-assistant/motion/walk.js', () => ({
  walkLayer: () => ({ reset() {}, render() {} }), preloadTurn() {},
}))
vi.mock('@/features/ink-assistant/motion/touch.js', () => ({
  headResponse: () => ({
    live: false, start() { this.live = true }, rub() {},
    release() { this.live = false }, stop() { this.live = false },
  }),
}))
vi.mock('@/features/ink-assistant/motion/gaze.js', () => ({
  observeGaze: () => ({ enable() {}, refresh() {} }),
}))

const families = [
  ['wave', 'salute'], ['pat', 'shy', 'peek'], ['whale', 'bubble'], ['spin', 'dance'],
  ['wish', 'sparkle'], ['letter', 'present', 'snack'], ['stretch'], ['write', 'think'],
]
const props = ['whale', 'bubble', 'wish', 'sparkle', 'letter', 'present', 'snack']
function replay(driver: string, scene: string, seed: number) {
  let time = 0
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32)
  const plan = motionSchedule(driver, random, () => time)
  const actions: string[] = []
  for (let step = 0; step < 500 && actions.length < 50; step++) {
    time += 10000
    const next = scene === 'menu' ? plan.perform() : plan.idle(scene, 10)
    if (!next) continue
    plan.playing(next)
    actions.push(next)
  }
  return actions
}

it.each(Object.keys(skinIds))('%s varies the opening and keeps related poses apart across real idle loops', driver => {
  const intros = new Set<string>()
  for (const seed of [1, 2, 9837, 42161, 3276513, 981728, 9917683, 77823]) {
    for (const scene of ['pet', 'chat', 'menu', 'preview']) {
      const actions = replay(driver, scene, seed)
      expect(actions).toHaveLength(50)
      const groups = actions.map(action => families.findIndex(f => f.includes(action)))
      expect(groups.every((group, i) => group >= 0 && !groups.slice(Math.max(0, i-2), i).includes(group))).toBe(true)
      if (scene === 'chat') {
        expect(actions.some(action => props.includes(action))).toBe(false)
      } else {
        expect(actions.slice(0, 2)).toContain(driver === 'ink' ? 'snack' : 'whale')
      }
      if (scene === 'menu') {
        expect(new Set(actions).size).toBe(17)
        expect(actions.every((action, i) => !actions.slice(Math.max(0, i-6), i).includes(action))).toBe(true)
      } else {
        expect(actions.some(action => ['pat', 'think', 'write', 'walk', 'doze', 'dream', 'wake'].includes(action))).toBe(false)
      }
      if (scene === 'pet') {
        intros.add(actions.slice(0, 2).join('/'))
        expect(actions.every((action, i) => !props.includes(action) ||
          !actions.slice(Math.max(0, i-2), i).some(a => props.includes(a)))).toBe(true)
      }
    }
  }
  expect(intros.size).toBeGreaterThan(1)
  expect(replay(driver, 'pet', 23456)).toEqual(replay(driver, 'pet', 23456))
})

it('can open Qivi’s manual performances with its letter and Earth orbit without starting them in chat', () => {
  const plan = motionSchedule('qivi', () => .3, () => 0)
  expect(plan.perform()).toBe('letter')
  plan.playing('letter')
  expect(plan.perform()).toBe('whale')
  expect(replay('qivi', 'chat', 9).some(action => ['letter', 'whale'].includes(action))).toBe(false)
})

it('reacts only after a pause in substantive work, once, and limits rapid follow-ups', () => {
  let clock = 0
  const plan = motionSchedule('whale', () => .9, () => clock)
  const finish = (pose: string, ms: number) => {
    plan.base('idle', pose)
    plan.playing(pose)
    clock += ms
    plan.base(pose, 'idle')
    clock += 10000
    return plan.idle('chat', 10)
  }
  expect(finish('write', 3100)).toBeUndefined()
  expect(finish('think', 600)).toBeUndefined()
  const wave = finish('think', 900)
  expect(['wave', 'salute', 'shy']).toContain(wave)
  plan.playing(wave)
  expect(finish('think', 1000)).toBeUndefined()
  clock += 30000
  expect(['stretch', 'peek', 'shy']).toContain(finish('write', 9000))
  plan.reset()
  plan.playing('pat')
  plan.patted()
  expect(['wave', 'salute', 'stretch']).toContain(plan.idle('pet', 10))
  expect(plan.idle('chat', 10)).toBeUndefined()
})

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(10)
  vi.spyOn(Math, 'random').mockReturnValue(0)
})
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })

function mounted() {
  const host = document.createElement('span')
  document.body.append(host)
  const actor = player(host, undefined, undefined, skinIds.whale)
  actor.pause(false)
  async function end() {
    await Promise.resolve()
    const front = host.querySelector('video.front')!
    front.dispatchEvent(new Event('ended'))
    await Promise.resolve()
  }
  return { actor, host, end }
}

it('preserves requested clips, typing, thought, slumber and an uninterrupted explicit tour', async () => {
  const { actor, end } = mounted()
  actor.act('show')
  for (const action of repertoire) {
    expect(actor.attentive).toBe(true)
    expect(actor.action).toBe(['doze', 'dream'].includes(action) ? 'sleep' : action)
    await end()
  }
  expect(actor.action).toBe('idle')
  expect(actor.attentive).toBe(false)
  await end()
  expect(actor.action).toBe('whale')
  actor.base('write')
  expect(actor.action).toBe('write')
  actor.base('think')
  expect(actor.action).toBe('think')
  actor.base('idle')
  actor.act('sleep')
  await end()
  expect(actor.action).toBe('sleep')
  actor.act('wake')
  await end()
  expect(actor.action).toBe('idle')
  actor.dispose()
})

it('leaves attention and quiet idle alone, accepts explicit requests and never displaces a stroke', async () => {
  const { actor, host, end } = mounted()
  host.dataset.motion = 'look'
  await end()
  expect(actor.action).toBe('idle')
  delete host.dataset.motion
  actor.calm(true)
  for (let i = 0; i < 10; i++) await end()
  expect(actor.action).toBe('idle')
  actor.perform()
  expect(actor.action).toBe('whale')
  actor.perform()
  expect(actor.action).not.toBe('whale')
  actor.stroke(.45)
  actor.perform()
  expect(actor.action).toBe('pat')
  actor.endStroke()
  await end()
  expect(actor.action).toBe('idle')
  actor.calm(false)
  actor.pause(true)
  actor.perform()
  expect(actor.action).toBe('idle')
  actor.select(0)
  actor.pause(false)
  await end()
  expect(actor.action).toBe('snack')
  actor.dispose()
})
