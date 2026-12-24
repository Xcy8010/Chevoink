// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ViewerLines, { type ViewerReview } from '../../src/features/studio/components/ViewerLines'
import PlanMarkdownEditor from '../../src/features/studio/components/PlanMarkdownEditor'
import { copyToClipboard } from '../../src/lib/clipboard'

vi.mock('../../src/lib/clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

const after = '序章\n新稿\n末行'
const review = { before: '序章\n旧稿\n末行', after, accept: vi.fn(), reject: vi.fn(), busy: false }
const onAdd = vi.fn()
function lines(pending?: ViewerReview) {
  return <ViewerLines actions={{ review: pending, onAdd }} value={after} className="font-serif">
    <textarea defaultValue={after} />
  </ViewerLines>
}

it('keeps old and new line numbers and quotes removed text without an edit target', () => {
  const ui = render(lines(review))
  const buttons = screen.getAllByLabelText('第 2 行操作')
  expect(buttons).toHaveLength(2)
  fireEvent.click(buttons[0])
  expect(ui.container.querySelector('.vl-excerpt')?.textContent).toContain('删除前 · 第 2 段 · 第 2 行旧稿')
  fireEvent.click(screen.getByText('添加到输入框'))
  expect(onAdd).toHaveBeenCalledWith({ text: '旧稿', startLine: 2, endLine: 2, removed: true })
  const original = ui.container.querySelector('textarea')
  fireEvent.click(screen.getByText('采纳'))
  expect(review.accept).toHaveBeenCalledOnce()
  ui.rerender(lines())
  expect(ui.container.querySelector('textarea')).toBe(original)
  expect(screen.queryByText('拒绝')).toBeNull()
  expect(screen.getAllByLabelText('第 2 行操作')).toHaveLength(1)
})

it('copies exact endpoints without numbers or the next unselected line', () => {
  const ui = render(lines(review))
  const nodes = ui.container.querySelectorAll('.vl-text')
  const range = document.createRange()
  range.setStart(nodes[1].firstChild!, 1)
  range.setEnd(nodes[3].firstChild!, 0)
  window.getSelection()!.addRange(range)
  fireEvent.click(screen.getAllByLabelText('第 2 行操作')[1])
  expect(ui.container.querySelectorAll('.vl-excerpt p')).toHaveLength(2)
  fireEvent.click(screen.getByText('复制所选文本'))
  expect(copyToClipboard).toHaveBeenCalledWith('稿\n新稿')
})

it('reads live textarea input and ignores selections outside the clicked line', () => {
  render(lines())
  const input = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.input(input, { target: { value: '甲\n乙\n丙' } })
  input.setSelectionRange(0, 3)
  fireEvent.click(screen.getByLabelText('第 2 行操作'))
  fireEvent.click(screen.getByText('添加到输入框'))
  expect(onAdd).toHaveBeenCalledWith({ text: '甲\n乙', startLine: 1, endLine: 2, removed: false, partial: true })
  fireEvent.click(screen.getByLabelText('第 3 行操作'))
  fireEvent.click(screen.getByText('添加到输入框'))
  expect(onAdd).toHaveBeenLastCalledWith({ text: '丙', startLine: 3, endLine: 3, removed: false })
})

it('opens pending plan diff by default without a phantom deleted row', () => {
  const ui = render(<PlanMarkdownEditor documentId="outline" markdown={after} viewerActions={{ review: { ...review, before: '' }, onAdd }} />)
  expect(ui.container.querySelectorAll('[data-kind="added"]')).toHaveLength(3)
  expect(ui.container.querySelectorAll('[data-kind="removed"]')).toHaveLength(0)
  fireEvent.click(screen.getByText('拒绝'))
  expect(review.reject).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('预览'))
  expect(screen.queryByLabelText('第 1 行操作')).toBeNull()
})

it('counts nonblank paragraphs separately for the original and revised text', () => {
  const ui = render(lines({ ...review, before: '序章\n\n旧一\n旧二\n末行' }))
  const open = (kind: string, index: number) => {
    fireEvent.click(ui.container.querySelectorAll('[data-kind="' + kind + '"] button')[index])
    return ui.container.querySelector('.vl-excerpt span')?.textContent
  }
  expect(open('removed', 0)).toBe('删除前 · 第 2 行')
  expect(open('removed', 2)).toBe('删除前 · 第 3 段 · 第 4 行')
  expect(open('added', 0)).toBe('第 2 段 · 第 2 行')
  expect(open('unchanged', 1)).toBe('第 3 段 · 第 3 行')
})

it('shows real latest deletion while cumulative review stays on its original baseline', () => {
  const history = { id: 'edit', before: '序章\n旧稿\n末行', after, preferred: true }
  const pending = { ...review, before: '' }
  const ui = render(<ViewerLines value={after} actions={{ review: pending, history, onAdd }} className="font-serif"><textarea defaultValue={after}/></ViewerLines>)
  expect(ui.container.querySelector('[data-kind="removed"] .vl-text')?.textContent).toBe('旧稿')
  expect(screen.queryByText('采纳')).toBeNull()
  expect(screen.getByText('仅查看，不改变当前稿件')).toBeTruthy()
  fireEvent.click(screen.getByText('全部待审'))
  expect(ui.container.querySelectorAll('[data-kind="removed"]')).toHaveLength(0)
  fireEvent.click(screen.getByText('采纳'))
  expect(pending.accept).toHaveBeenCalledOnce()
})

it('shows exact prior receipt read-only without an active review and returns to the current draft', () => {
  const dismiss = vi.fn()
  const ui = render(<ViewerLines value={after} actions={{ history: { id: 'old', before: '旧稿', after: '', preferred: true, dismiss }, onAdd }} className="font-serif"><textarea defaultValue={after}/></ViewerLines>)
  expect(ui.container.querySelector('[data-kind="removed"] .vl-text')?.textContent).toBe('旧稿')
  expect(ui.container.querySelectorAll('[data-kind="added"]')).toHaveLength(0)
  expect(screen.queryByText('拒绝')).toBeNull()
  fireEvent.click(screen.getByText('当前正文'))
  expect(dismiss).toHaveBeenCalledOnce()
  expect(ui.container.querySelectorAll('[data-kind="removed"]')).toHaveLength(0)
})

it('shows a plan text replacement by default and retains user-chosen rich preview', () => {
  const ui = render(<PlanMarkdownEditor documentId="outline" markdown={after} viewerActions={{ review, onAdd }} />)
  expect(ui.container.querySelector('[data-kind="removed"] .vl-text')?.textContent).toBe('旧稿')
  expect(ui.container.querySelector('[data-kind="added"] .vl-text')?.textContent).toBe('新稿')
  fireEvent.click(screen.getByText('预览'))
  expect(ui.container.querySelector('[data-plan-reading-preview]')).toBeTruthy()
  ui.rerender(<PlanMarkdownEditor documentId="outline" markdown={after} viewerActions={{ review: {...review}, onAdd }} />)
  expect(ui.container.querySelector('[data-mode="preview"]')).toBeTruthy()
})


it('provides isolated paragraph, all, hover and scoped keyboard decision controls', () => {
  const unit = { ...review, before: 'head\nold1\nold2\nend', after: 'head\nnew1\nnew2\nend', acceptUnit: vi.fn(), rejectUnit: vi.fn() }
  const ui = render(<ViewerLines actions={{review:unit}} value={unit.after} className="font-serif" />)
  expect(ui.container.querySelectorAll('.vl-row-actions')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button',{name:'采纳当前段'}))
  expect(unit.acceptUnit).toHaveBeenCalledWith(0)
  fireEvent.click(screen.getByLabelText('拒绝第 3 行对应修改'))
  expect(unit.rejectUnit).toHaveBeenCalledWith(1)
  fireEvent.click(screen.getByText('全部采纳'))
  expect(unit.accept).toHaveBeenCalledOnce()
  const root = ui.container.querySelector('.vl-root')!
  fireEvent.keyDown(root,{key:'R',altKey:true,shiftKey:true})
  expect(unit.reject).toHaveBeenCalledOnce()
  fireEvent.keyDown(document.body,{key:'a',altKey:true})
  expect(unit.acceptUnit).toHaveBeenCalledTimes(1)
})

it('flashes only the latest paragraph on rapid left/right navigation', () => {
  vi.useFakeTimers()
  try {
    const unit = { ...review, before:'a\nold1\nold2\nz',after:'a\nnew1\nnew2\nz',acceptUnit:vi.fn(),rejectUnit:vi.fn() }
    const ui = render(<ViewerLines actions={{review:unit}} value={unit.after} className="font-serif"/>)
    fireEvent.click(screen.getByLabelText('下一段'))
    const first = ui.container.querySelector('[data-paragraph-flash]')
    expect(first).not.toBeNull()
    fireEvent.click(screen.getByLabelText('下一段'))
    expect(ui.container.querySelectorAll('[data-paragraph-flash]')).toHaveLength(1)
    expect(ui.container.querySelector('[data-paragraph-flash]')).not.toBe(first)
    fireEvent.click(screen.getByLabelText('上一段'))
    expect(ui.container.querySelectorAll('[data-paragraph-flash]')).toHaveLength(1)
  } finally { vi.useRealTimers() }
})


it('interleaves change and paragraph navigation while pulsing only the latest logical target', () => {
  const unit = { ...review, before:'a\nold1\nold2\nremove\nz',after:'a\nnew1\nnew2\nz',acceptUnit:vi.fn(),rejectUnit:vi.fn() }
  const ui = render(<ViewerLines actions={{review:unit}} value={unit.after} className="font-serif"/>)
  fireEvent.click(screen.getByLabelText('下一处变更'))
  const selected = [...ui.container.querySelectorAll('[data-paragraph-flash]')]
  expect(selected).toHaveLength(2)
  expect(new Set(selected.map(x=>x.getAttribute('data-review-unit'))).size).toBe(1)
  fireEvent.click(screen.getByLabelText('下一处变更'))
  expect(ui.container.querySelectorAll('[data-paragraph-flash]')).toHaveLength(1)
  expect(ui.container.querySelector('[data-paragraph-flash]')?.getAttribute('data-kind')).toBe('removed')
  fireEvent.click(screen.getByLabelText('下一段'))
  expect(ui.container.querySelectorAll('[data-paragraph-flash]')).toHaveLength(1)
  const root = ui.container.querySelector('.vl-root')!
  fireEvent.keyDown(root,{key:'ArrowDown',ctrlKey:true})
  const all = [...ui.container.querySelectorAll('[data-paragraph-flash]')]
  expect(new Set(all.map(x=>x.getAttribute('data-review-unit'))).size).toBe(1)
})
