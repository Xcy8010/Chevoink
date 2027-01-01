// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { chatFlow } from '@/features/ink-assistant/thread/chat-flow.js'
import { outgoingMotion } from '@/features/ink-assistant/thread/message-motion'

afterEach(() => vi.unstubAllGlobals())

function setup(height: number) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const sheet = document.createElement('div')
  sheet.innerHTML = '<div class="thread"><div class="history"><div class="paper"></div></div><footer></footer></div>'
  const log = sheet.querySelector<HTMLElement>('.history')!
  const paper = sheet.querySelector<HTMLElement>('.paper')!
  Object.defineProperties(log, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 520 },
  })
  function bubble(id: string) {
    const node = document.createElement('div')
    node.dataset.line = id + ':user'
    node.dataset.turn = id
    node.className = 'bubble user'
    node.animate = vi.fn(() => ({} as Animation))
    paper.append(node)
    return node
  }
  const flow = chatFlow({ sheet, log, paper })
  const motion = outgoingMotion(paper, log)
  const first = bubble('prior')
  log.scrollTop = height - log.clientHeight
  return { log, first, motion, flow, append() {
    height += 83
    const next = bubble('document')
    next.textContent = 'sample.txt'
    log.scrollTop = height - log.clientHeight
    return next
  } }
}

it.each([609, 1057])('keeps the actual send origin despite preview collapse at scrollHeight=%i', height => {
  const { log, first, motion, flow, append } = setup(height)
  const arrival = { id: 'document' }
  expect(flow.following()).toBe(true)
  motion.capture(arrival)
  // Browser clamps scrollTop with the preview removed. The first frame of
  // the footer animation restores the old height before the parent renders.
  log.scrollTop = Math.max(0, log.scrollTop - 224)
  expect(flow.following()).toBe(false)
  const play = motion.take(arrival)
  const next = append()
  play!()
  expect(first.animate).toHaveBeenCalledWith([{ transform: 'translateY(83px)' }, { transform: 'translateY(0)' }],
    expect.objectContaining({ composite: 'add' }))
  expect(next.animate).toHaveBeenCalledExactlyOnceWith(expect.any(Array), { id: 'ink-bubble-send', duration: 182 })
  expect(motion.take(arrival)).toBeUndefined()
  flow.dispose()
})

it('drops interrupted or superseded snapshots without pulling a reader to the bottom', () => {
  const { log, motion, flow, first } = setup(1057)
  const arrival = { id: 'document' }
  motion.capture(arrival)
  log.scrollTop = 130
  motion.cancel()
  expect(motion.take(arrival)).toBeUndefined()
  expect(log.scrollTop).toBe(130)
  motion.capture(arrival)
  motion.capture({ id: 'later' })
  expect(motion.take(arrival)).toBeUndefined()
  expect(first.animate).not.toHaveBeenCalled()
  flow.dispose()
})

it('repairs a clamped tail after a cover button is replaced at equal height without overriding manual scroll', () => {
  const { log, flow } = setup(832)
  flow.end()
  log.scrollTop = 258
  flow.end()
  expect(log.scrollTop).toBeGreaterThanOrEqual(312)
  log.scrollTop = 110
  flow.interrupt()
  flow.end()
  expect(log.scrollTop).toBe(110)
  flow.dispose()
})
