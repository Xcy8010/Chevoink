// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { applyChapterPosition, captureChapterPosition, useWritePosition, type WritePosition } from '../../src/features/studio/components/chapter-viewer-layout'
import { useStreamingAutoFollow } from '../../src/features/studio/components/useStreamingAutoFollow'
import { WritePreview } from '../../src/features/studio/components/WritePreview'

afterEach(() => { cleanup(); document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals() })

function metrics(node: HTMLElement, height = 1200, top = 0) {
  Object.defineProperties(node, {
    scrollHeight: { configurable: true, get: () => height },
    clientHeight: { configurable: true, get: () => 200 },
    scrollTop: { configurable: true, get: () => top, set: v => { top = Math.max(0, Math.min(v, height - 200)) } },
  })
  node.getBoundingClientRect = () => new DOMRect(0, 0, 400, 200)
  return node
}

function rows(view: HTMLElement, entries: { line: number; top: number; height: number; removed?: boolean }[], preview: boolean) {
  entries.forEach(({ line, top, height, removed }) => {
    const row = document.createElement('div')
    if (preview) row.dataset.writeLine = String(line)
    else {
      row.className = 'vl-row'; row.dataset.kind = removed ? 'removed' : 'unchanged'
      const num = document.createElement('span'); num.className = 'vl-number'; num.dataset.number = String(line); row.append(num)
    }
    row.getBoundingClientRect = () => new DOMRect(0, top - view.scrollTop, 400, height)
    view.append(row)
  })
  return view
}

it('keeps a manually read current-side line and its intra-line offset through a taller red-green review', () => {
  const preview = rows(metrics(document.createElement('div'), 1200, 145), [
    { line: 1, top: 0, height: 100 }, { line: 2, top: 100, height: 100 }, { line: 3, top: 200, height: 100 },
  ], true)
  const saved = captureChapterPosition(preview, 'chapter', false, 'preview', 3)
  expect(saved).toMatchObject({ line: 2, delta: 45, follow: false })
  const review = rows(metrics(document.createElement('div')), [
    { line: 1, top: 0, height: 100 }, { line: 2, top: 100, height: 80, removed: true },
    { line: 2, top: 180, height: 120 }, { line: 3, top: 300, height: 100 },
  ], false)
  applyChapterPosition(review, saved)
  expect(review.scrollTop).toBe(225)
  expect(captureChapterPosition(review, 'chapter', false, 'viewer')).toMatchObject({ line: 2, delta: 45 })
})

it('restores a following reader to the actual destination bottom even when pixel heights differ', () => {
  const preview = metrics(document.createElement('div'), 1200, 980)
  const saved = captureChapterPosition(preview, 'chapter', true, 'preview', 4)
  expect(saved.atBottom).toBe(false)
  const review = metrics(document.createElement('div'), 2000)
  applyChapterPosition(review, saved)
  expect(review.scrollTop).toBe(1800)
})

it('holds a receipt position until the matching chapter revision and actual review viewport are mounted', () => {
  const review = metrics(document.createElement('div'), 1500)
  const viewport = { current: null }, reviewViewport = { current: review }
  const position: WritePosition = { current: { chapterId: 'chapter', top: 110, atBottom: false, follow: false, revision: 4, source: 'preview' } }
  const hook = renderHook(({ revision }) => useWritePosition(position, 'chapter', viewport, reviewViewport, revision), { initialProps: { revision: 3 } })
  expect(position.current?.revision).toBe(4)
  expect(review.scrollTop).toBe(0)
  hook.rerender({ revision: 4 })
  expect(review.scrollTop).toBe(110)
  expect(position.current).toBeNull()
  expect(position.capture?.()).toMatchObject({ chapterId: 'chapter', top: 110, follow: false, source: 'viewer' })
})

it('seeds the new write scrollport synchronously and does not resume manually paused following on growth', () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  const node = metrics(document.createElement('div'))
  const { result, rerender } = renderHook(({ text }) => useStreamingAutoFollow<HTMLDivElement>(true, text, 'same'), { initialProps: { text: 'old' } })
  act(() => result.current.ref(node))
  act(() => result.current.seed(false, n => { n.scrollTop = 123 }))
  expect(node.scrollTop).toBe(123)
  rerender({ text: 'old and new' })
  act(() => vi.advanceTimersByTime(50))
  expect(node.scrollTop).toBe(123)
  act(() => result.current.seed(true, n => { n.scrollTop = n.scrollHeight }))
  expect(node.scrollTop).toBe(1000)
})

it.each(['work', 'mobile', 'ide'] as const)('preserves exact preview text including blank lines in %s', layout => {
  const source = 'existing\n\nfirst\n\nlast'
  const frame = { key: 'call', chapter: true, chapterId: 'chapter', title: 'draft', prefix: '', content: source, restored: true, saved: false }
  const view = render(<WritePreview frame={frame} layout={layout} close={vi.fn()} />)
  const manuscript = view.container.querySelector('section .overflow-y-auto')
  expect(manuscript?.textContent).toBe(source)
})

it('resumes a paused reader on a downward gesture already at the tail even without a scroll event', () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  const node = metrics(document.createElement('div'))
  const { result, rerender } = renderHook(({ text }) => useStreamingAutoFollow<HTMLDivElement>(true, text, 'same'), { initialProps: { text: 'old' } })
  act(() => result.current.ref(node))
  act(() => result.current.seed(false, n => { n.scrollTop = n.scrollHeight }))
  expect(result.current.following()).toBe(false)
  act(() => node.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 })))
  expect(result.current.following()).toBe(true)
  rerender({ text: 'old and new' })
  act(() => vi.advanceTimersByTime(50))
  expect(node.scrollTop).toBe(1000)
})

it('recognizes a long momentum scroll as one user gesture and resumes on reaching its tail', () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  const node = metrics(document.createElement('div'))
  const { result } = renderHook(() => useStreamingAutoFollow<HTMLDivElement>(true, 'old', 'same'))
  act(() => result.current.ref(node))
  act(() => result.current.seed(false, n => { n.scrollTop = 100 }))
  act(() => node.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 })))
  for (const top of [220, 400, 600, 800, 1000]) {
    act(() => vi.advanceTimersByTime(450))
    node.scrollTop = top
    act(() => result.current.onScroll())
  }
  expect(result.current.following()).toBe(true)
})
