// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useReaderPager, type PagerLanding } from '@/features/reader/pager/useReaderPager'
import { useFoldScrollAnchor } from '@/hooks/useFoldScrollAnchor'

const { folded } = vi.hoisted(() => ({ folded: vi.fn(() => true) }))
vi.mock('@/lib/handheld', () => ({ isFoldLayout: folded }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const pages = (...offsets: number[]) => offsets.map((startCharOffset, index) => ({
  index, startCharOffset, blocks: [], showTitle: index === 0,
}))
const narrow = pages(0, 100, 200, 300, 400, 500, 600)
const wide = pages(0, 240, 480)

function pager(initial: PagerLanding) {
  const landingRef = { current: initial }
  const hook = renderHook(({ layout, chapterKey }) => useReaderPager({
    pages: layout, chapterKey, hasCover: true, landingRef,
    landingKey: chapterKey, onOverflowNext: vi.fn(), onOverflowPrev: vi.fn(),
  }), { initialProps: { layout: narrow, chapterKey: 'a' } })
  return {
    current: () => hook.result.current,
    resize: (layout: typeof narrow, chapterKey = 'a') => hook.rerender({ layout, chapterKey }),
    landingRef,
  }
}

it('keeps the original character through repeated reflows, then follows a manual page turn', () => {
  const { current, resize } = pager({ percent: 0.5 })
  expect(current().pageIndex).toBe(3)
  resize(wide)
  expect(current().pageIndex).toBe(1)
  resize(pages(0, 315, 500))
  expect(current().pageIndex).toBe(0)
  resize(narrow)
  expect(current().pageIndex).toBe(3)
  act(() => current().requestNext())
  resize(wide)
  resize(narrow)
  expect(current().pageIndex).toBe(4)
})

it('preserves the cover and consumes explicit chapter landings before restoring a previous offset', () => {
  const { current, resize, landingRef } = pager('cover')
  resize(wide)
  expect(current().isCoverPage).toBe(true)
  act(() => current().jumpTo(1))
  landingRef.current = 'last'
  resize(wide, 'b')
  expect(current().pageIndex).toBe(2)
  resize(narrow, 'b')
  expect(current().pageIndex).toBe(4)
  landingRef.current = 'first'
  resize(narrow, 'c')
  expect(current().pageIndex).toBe(0)
})

it('anchors a partially visible message only on a fold width change, keeping keyboard height changes separate', () => {
  vi.stubGlobal('navigator', { maxTouchPoints: 1 })
  let resize = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  const host = document.createElement('div')
  const row = document.createElement('div')
  row.dataset.messageId = 'm1'
  host.appendChild(row)
  document.body.appendChild(host)
  let width = 466
  let height = 600
  Object.defineProperties(host, {
    clientWidth: { get: () => width }, clientHeight: { get: () => height }, scrollHeight: { value: 3000 },
  })
  host.scrollTop = 500
  vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -50, 200, 200))
  const scrollRef = { current: host }
  const { result } = renderHook(() => useFoldScrollAnchor(scrollRef, 'conversation', '[data-message-id]'))
  height = 320
  resize()
  expect(host.scrollTop).toBe(500)
  expect(result.current()).toBe(false)
  width = 740
  vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, -150, 420, 100))
  host.dispatchEvent(new Event('scroll'))
  resize()
  expect(host.scrollTop).toBe(375)
  expect(result.current()).toBe(true)
})
