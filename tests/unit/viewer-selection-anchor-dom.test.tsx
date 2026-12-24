// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import ViewerLines from '../../src/features/studio/components/ViewerLines'

it('clips real diff endpoints during scroll without changing the editable document range', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('Highlight', class { constructor(..._ranges: Range[]) { void _ranges } })
  vi.stubGlobal('CSS', { highlights: new Map() })
  const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  const after = 'new first\nsecond\nlast'
  const ui = render(<ViewerLines actions={{ review: {
    before: 'old first\nsecond\nlast', after, busy: false, accept: vi.fn(), reject: vi.fn(),
    acceptUnit: vi.fn(), rejectUnit: vi.fn(), editRange: vi.fn(async () => true), editLine: vi.fn(async () => true),
  } }} value={after} className="font-serif" />)
  try {
    const view = ui.container.querySelector<HTMLElement>('.vl-lines')!
    const rows = [...view.querySelectorAll<HTMLElement>('.vl-row')]
    Object.defineProperty(view, 'clientWidth', { configurable: true, value: 400 })
    Object.defineProperty(view, 'clientHeight', { configurable: true, value: 200 })
    view.getBoundingClientRect = () => new DOMRect(100, 80, 400, 200)
    rows.forEach((row, i) => {
      Object.defineProperty(row, 'offsetTop', { configurable: true, value: i * 30 })
      Object.defineProperty(row, 'offsetHeight', { configurable: true, value: 30 })
    })
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: function (this: Range) {
      const row = this.startContainer.parentElement?.closest<HTMLElement>('.vl-row')
      if (!row) return new DOMRect()
      const index = Number(row.dataset.rowIndex)
      return new DOMRect(140 + this.startOffset * 10, 90 + index * 30 - view.scrollTop, 0, 20)
    } })
    view.scrollTop = 0
    fireEvent.pointerUp(ui.container.querySelector('.vl-row[data-kind="added"] .vl-text')!)
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'a', ctrlKey: true })
    const proxy = ui.container.querySelector<HTMLTextAreaElement>('.vl-document-proxy')!
    expect(proxy).not.toBeNull()
    const start = view.querySelector<HTMLSpanElement>('.vl-selection-anchor[data-edge=start]')!
    const end = view.querySelector<HTMLSpanElement>('.vl-selection-anchor[data-edge=end]')!
    await act(async () => { await vi.advanceTimersByTimeAsync(25) })
    expect(proxy.dataset.rangeSelected).toBe('true')
    expect(start.hidden).toBe(false)
    expect(end.hidden).toBe(false)
    expect(proxy.selectionStart).toBe(0)
    expect(proxy.selectionEnd).toBe(after.length)
    expect(document.activeElement).toBe(proxy)
    const scroll = async (top: number) => {
      view.scrollTop = top; fireEvent.scroll(view)
      await act(async () => { await vi.advanceTimersByTimeAsync(25) })
    }
    await scroll(60)
    expect(start.hidden).toBe(true)
    expect(end.hidden).toBe(false)
    await scroll(300)
    expect(start.hidden).toBe(true)
    expect(end.hidden).toBe(true)
    await scroll(0)
    expect(start.hidden).toBe(false)
    expect(end.hidden).toBe(false)
    expect(proxy.selectionStart).toBe(0)
    expect(proxy.selectionEnd).toBe(after.length)
    expect(document.activeElement).toBe(proxy)
  } finally {
    cleanup()
    if (rangeRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect)
    else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    vi.unstubAllGlobals();vi.useRealTimers()
  }
})

it('registers the entire current document in a single stable highlight before any scrolling', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('Highlight', class extends Set<Range> {
    constructor(...ranges: Range[]) { super(ranges) }
  })
  vi.stubGlobal('CSS', { highlights: new Map() })
  const before = Array.from({ length: 80 }, (_, index) => 'old paragraph ' + index).join('\n')
  const after = Array.from({ length: 80 }, (_, index) => 'new paragraph ' + index).join('\n')
  const editRange = vi.fn(async () => true), editLine = vi.fn(async () => true)
  const ui = render(<ViewerLines value={after} className="font-serif" actions={{ review: {
    before, after, busy: false, accept: vi.fn(), reject: vi.fn(), acceptUnit: vi.fn(),
    rejectUnit: vi.fn(), editRange, editLine,
  } }} />)
  try {
    const root = ui.container.querySelector<HTMLElement>('.vl-root')!
    const view = root.querySelector<HTMLElement>('.vl-lines')!
    Object.defineProperty(view, 'clientHeight', { configurable: true, value: 200 })
    Object.defineProperty(view, 'clientWidth', { configurable: true, value: 400 })
    const rows = [...view.querySelectorAll<HTMLElement>('.vl-row')]
    rows.forEach((row, index) => {
      Object.defineProperty(row, 'offsetTop', { configurable: true, value: index * 30 })
      Object.defineProperty(row, 'offsetHeight', { configurable: true, value: 30 })
    })
    const current = [...view.querySelectorAll<HTMLElement>('.vl-row:not([data-kind=removed]) > .vl-text')]
    fireEvent.keyDown(root, { key: 'a', ctrlKey: true })
    const proxy = root.querySelector<HTMLTextAreaElement>('.vl-document-proxy')!
    const selected = CSS.highlights.get('studio-document-selection')
    const ranges = [...(selected as unknown as Set<Range>)]
    expect(ranges).toHaveLength(1)
    expect(ranges[0].startContainer).toBe(current[0].firstChild)
    expect(ranges[0].endContainer).toBe(current.at(-1)!.firstChild)
    expect(ranges[0].intersectsNode(current[40].firstChild!)).toBe(true)
    expect(proxy.selectionStart).toBe(0)
    expect(proxy.selectionEnd).toBe(after.length)
    expect(root.hasAttribute('data-text-selected')).toBe(true)
    fireEvent.pointerOver(root.querySelector('.vl-number')!)
    expect(root.hasAttribute('data-text-selected')).toBe(true)
    view.scrollTop = 2200
    fireEvent.scroll(view)
    await act(async () => { await vi.advanceTimersByTimeAsync(25) })
    expect(CSS.highlights.get('studio-document-selection')).toBe(selected)
    expect(proxy.selectionEnd).toBe(after.length)
    expect(document.activeElement).toBe(proxy)
    fireEvent.keyDown(proxy, { key: 'a', ctrlKey: true })
    expect(CSS.highlights.get('studio-document-selection')).toBe(selected)
    expect(editLine).not.toHaveBeenCalled()
    expect(editRange).not.toHaveBeenCalled()
    fireEvent.keyDown(proxy, { key: 'Escape' })
    expect(CSS.highlights.has('studio-document-selection')).toBe(false)
    expect(root.hasAttribute('data-text-selected')).toBe(false)
  } finally {
    cleanup()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
