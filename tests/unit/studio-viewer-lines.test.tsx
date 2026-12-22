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

it('shows a new plan only in source mode with no phantom deleted row', () => {
  const ui = render(<PlanMarkdownEditor documentId="outline" markdown={after} viewerActions={{ review: { ...review, before: '' }, onAdd }} />)
  expect(screen.queryByText('采纳')).toBeNull()
  fireEvent.click(screen.getByText('Markdown'))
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
