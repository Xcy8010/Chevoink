// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchFoldInkKeyboard } from '@/features/ink-assistant/thread/fold-keyboard'

const signals = vi.hoisted(() => ({
  fold: true,
  publish: (_: { imeVisible?: boolean }) => {},
  unsubscribe: vi.fn(),
}))
vi.mock('@/lib/handheld', () => ({ isFoldLayout: () => signals.fold }))
vi.mock('@/lib/native-app', () => ({
  subscribeNativeInsetUpdates: (listener: typeof signals.publish) => {
    signals.publish = listener
    return signals.unsubscribe
  },
}))

let root: ShadowRoot
let field: HTMLTextAreaElement
let viewport: EventTarget & { height: number }
let stop: () => void
const ime = (imeVisible: boolean) => signals.publish({ imeVisible })
const flush = () => vi.advanceTimersByTime(25)
function resize(height: number) {
  viewport.height = height
  viewport.dispatchEvent(new Event('resize'))
}

beforeEach(() => {
  vi.useFakeTimers()
  signals.fold = true
  signals.unsubscribe.mockClear()
  vi.stubGlobal('innerWidth', 466)
  vi.stubGlobal('screen', { width: 466, height: 678 })
  viewport = Object.assign(new EventTarget(), { height: 678 })
  vi.stubGlobal('visualViewport', viewport)
  root = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' })
  root.innerHTML = '<div class="composeLine"><textarea></textarea><div tabindex="0" class="ink-rich"></div></div><input>'
  field = root.querySelector('textarea')!
  field.value = '尚未发送'
  field.focus()
  stop = watchFoldInkKeyboard(root)
})

afterEach(() => {
  stop()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('returns the rail on Back only after the editor owned a visible native IME', () => {
  ime(false)
  resize(410)
  resize(678)
  flush()
  expect(root.activeElement).toBe(field)
  ime(true)
  ime(true)
  ime(false)
  flush()
  expect(root.activeElement).toBeNull()
  expect(field.value).toBe('尚未发送')
})

it('does not blur the editor on rotation or a switch between displays', () => {
  ime(true)
  vi.stubGlobal('innerWidth', 784)
  vi.stubGlobal('screen', { width: 784, height: 870 })
  ime(false)
  flush()
  expect(root.activeElement).toBe(field)
})

it('ignores an interrupted close and does not steal focus from a new control', () => {
  ime(true)
  ime(false)
  ime(true)
  flush()
  expect(root.activeElement).toBe(field)
  ime(false)
  const other = root.querySelector<HTMLInputElement>('input')!
  other.focus()
  flush()
  expect(root.activeElement).toBe(other)
})

it('keeps the existing phone and desktop behavior', () => {
  signals.fold = false
  ime(true)
  ime(false)
  flush()
  expect(root.activeElement).toBe(field)
})

it('handles the rich editor when the browser exposes only viewport changes', () => {
  const rich = root.querySelector<HTMLElement>('.ink-rich')!
  rich.focus()
  resize(398)
  resize(428)
  flush()
  expect(root.activeElement).toBe(rich)
  resize(678)
  flush()
  expect(root.activeElement).toBeNull()
})

it('cancels a pending dismissal when the panel is parked', () => {
  ime(true)
  ime(false)
  stop()
  expect(signals.unsubscribe).toHaveBeenCalledTimes(1)
  flush()
  expect(root.activeElement).toBe(field)
})
