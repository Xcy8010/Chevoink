// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { writeInlineReviewDraft } from '../../src/features/studio/lib/inline-review-draft'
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
  expect(onAdd).toHaveBeenCalledWith({ text: '旧稿', startLine: 2, endLine: 2, removed: true, sourceSpans: [
    { side: 'before', startLine: 2, endLine: 2, startOffset: 3, endOffset: 5 },
  ] })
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
  expect(ui.container.querySelector('.vl-excerpt p')?.textContent).toBe('\u7a3f\n\u65b0\u7a3f')
  fireEvent.click(screen.getByText('复制所选文本'))
  expect(copyToClipboard).toHaveBeenCalledWith('稿\n新稿')
})

it('preserves the exact separate old and current ranges when quoting a mixed selection', () => {
  const ui = render(lines(review))
  const nodes = ui.container.querySelectorAll('.vl-text')
  const range = document.createRange()
  range.setStart(nodes[1].firstChild!, 1)
  range.setEnd(nodes[3].firstChild!, 0)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.click(screen.getAllByLabelText('第 2 行操作')[1])
  fireEvent.click(screen.getByText('添加到输入框'))
  expect(onAdd).toHaveBeenCalledExactlyOnceWith({ text: '稿\n新稿', startLine: 2, endLine: 2, removed: true, partial: true,
    sourceSpans: [
      { side: 'before', startLine: 2, endLine: 2, startOffset: 4, endOffset: 5 },
      { side: 'current', startLine: 2, endLine: 2, startOffset: 3, endOffset: 5 },
    ],
  })
  window.getSelection()!.removeAllRanges()
})

it('reads live textarea input and uses an active selection instead of any clicked line', () => {
  render(lines())
  const input = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.input(input, { target: { value: '甲\n乙\n丙' } })
  act(() => { input.focus(); input.setSelectionRange(0, 3) })
  fireEvent.click(screen.getByLabelText('第 2 行操作'))
  fireEvent.click(screen.getByText('添加到输入框'))
  expect(onAdd).toHaveBeenCalledWith({ text: '甲\n乙', startLine: 1, endLine: 2, removed: false, partial: true, sourceSpans: [
    { side: 'current', startLine: 1, endLine: 2, startOffset: 0, endOffset: 3 },
  ] })
  act(() => { input.setSelectionRange(3, 3) })
  fireEvent.click(screen.getByLabelText('第 3 行操作'))
  fireEvent.click(screen.getByText('添加到输入框'))
  expect(onAdd).toHaveBeenLastCalledWith({ text: '丙', startLine: 3, endLine: 3, removed: false, sourceSpans: [
    { side: 'current', startLine: 3, endLine: 3, startOffset: 4, endOffset: 5 },
  ] })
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

it.each(['chapter', 'plan'])('shows all actionable waiting changes instead of preferred latest history in %s', (kind) => {
  const history = { id: 'edit', before: '序章\n旧稿\n末行', after, preferred: true }
  const pending = { ...review, before: '', acceptUnit: vi.fn(), rejectUnit: vi.fn() }
  const actions = { review: pending, history, onAdd }
  const ui = render(kind === 'plan' ? <PlanMarkdownEditor documentId="outline" markdown={after} viewerActions={actions} /> : <ViewerLines value={after} actions={actions} className="font-serif"><textarea defaultValue={after}/></ViewerLines>)
  expect(ui.container.querySelector('.vl-diff-switch')).toBeNull()
  expect(ui.container.querySelectorAll('[data-kind="added"]')).toHaveLength(3)
  expect(ui.container.querySelectorAll('[data-kind="removed"]')).toHaveLength(0)
  expect(screen.queryByText('全部待审')).toBeNull()
  expect(screen.queryByText('本次修改')).toBeNull()
  expect(screen.queryByText('仅查看，不改变当前稿件')).toBeNull()
  fireEvent.click(screen.getByLabelText('采纳第 2 行对应修改'))
  expect(pending.acceptUnit).toHaveBeenCalledWith(1)
  fireEvent.click(screen.getByText('全部采纳'))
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

it('keeps a surviving top line and its intra-line offset after deciding a diff', () => {
  const unit = { ...review, before: 'head\nold1\nold2\nkeep\ntail', after: 'head\nnew1\nnew2\nkeep\ntail', acceptUnit: vi.fn(), rejectUnit: vi.fn() }
  const ui = render(<ViewerLines actions={{review:unit}} value={unit.after} className="font-serif"/>)
  const view = ui.container.querySelector<HTMLElement>('.vl-lines')!
  Object.defineProperty(view, 'clientHeight', { configurable: true, value: 60 })
  Object.defineProperty(view, 'scrollHeight', { configurable: true, get: () => view.children.length * 30 + 80 })
  const install = () => [...view.children].forEach((node, index) => {
    Object.defineProperty(node, 'offsetTop', { configurable: true, value: index * 30 })
    Object.defineProperty(node, 'offsetHeight', { configurable: true, value: 30 })
  })
  install()
  view.scrollTop = 5 * 30 + 7
  fireEvent.scroll(view)
  // A decision removes one preceding red row; the same text, not the same pixel
  // index or the next pending change, must retain its position.
  fireEvent.click(screen.getByLabelText('采纳第 2 行对应修改'))
  const originalOffset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
  const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable:true,get(){return [...(this.parentElement?.children ?? [])].indexOf(this)*30} })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable:true,get(){return 30} })
  try {
    // Own descriptors model reused DOM nodes at their new array positions.
    ui.rerender(<ViewerLines actions={{review:{...unit,before:'head\nnew1\nold2\nkeep\ntail'}}} value={unit.after} className="font-serif"/>)
    expect(view.scrollTop).toBe(4*30+7)
  } finally {
    if(originalOffset)Object.defineProperty(HTMLElement.prototype,'offsetTop',originalOffset)
    if(originalHeight)Object.defineProperty(HTMLElement.prototype,'offsetHeight',originalHeight)
  }
})

it('opens only a current-side line for editing and commits the exact line', async () => {
  const editLine = vi.fn(async () => true)
  const unit = {...review,acceptUnit:vi.fn(),rejectUnit:vi.fn(),editLine}
  const ui = render(<ViewerLines value={after} actions={{review:unit}} className="font-serif" />)
  fireEvent.pointerUp(ui.container.querySelector('[data-kind="removed"] .vl-text')!)
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.pointerUp(ui.container.querySelector('[data-kind="added"] .vl-text')!)
  const input = screen.getByRole('textbox')
  fireEvent.change(input,{target:{value:'作者自行修改'}})
  fireEvent.blur(input)
  expect(editLine).toHaveBeenCalledWith(1,'新稿','作者自行修改')
})

it('deletes selected current text across paragraphs without deleting red history', () => {
  const editRange = vi.fn(async () => true)
  const unit = {...review,before:'旧甲\n旧乙\n后文',after:'新甲\n新乙\n后文',acceptUnit:vi.fn(),rejectUnit:vi.fn(),editLine:vi.fn(async()=>true),editRange}
  const ui = render(<ViewerLines value={unit.after} actions={{review:unit}} className="font-serif" />)
  const added = ui.container.querySelectorAll('[data-kind="added"] .vl-text')
  const range = document.createRange()
  range.setStart(added[0].firstChild!,1)
  range.setEnd(added[1].firstChild!,1)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.keyDown(window,{key:'Backspace'})
  expect(editRange).toHaveBeenCalledWith('新甲\n新乙\n后文','新乙\n后文',expect.objectContaining({replacement:''}))
  window.getSelection()!.removeAllRanges()
})

it('deletes a separating blank newline from the complete current document', () => {
  const editRange = vi.fn(async () => true)
  const unit = {...review,before:'a\nb',after:'a\n\n\nb',acceptUnit:vi.fn(),rejectUnit:vi.fn(),editLine:vi.fn(async()=>true),editRange}
  const ui = render(<ViewerLines value={unit.after} actions={{review:unit}} className="font-serif" />)
  const blank = [...ui.container.querySelectorAll('.vl-row:not([data-kind="removed"]) .vl-text')].find(node=>node.textContent==='\u200b')!
  fireEvent.pointerUp(blank)
  const input = screen.getByRole('textbox') as HTMLTextAreaElement
  expect(input.value).toBe('')
  input.setSelectionRange(0,0)
  fireEvent.keyDown(input,{key:'Backspace'})
  expect(editRange).toHaveBeenCalledWith('a\n\n\nb','a\n\nb',{start:1,end:2,replacement:''})
  expect(unit.reject).not.toHaveBeenCalled()
})

it('provides an editable insertion point when the complete current document is empty', () => {
  const editLine = vi.fn(async () => true)
  const unit = {...review,before:'first\nsecond',after:'',acceptUnit:vi.fn(),rejectUnit:vi.fn(),editLine}
  const ui = render(<ViewerLines value="" actions={{review:unit}} className="font-serif" />)
  expect(ui.container.querySelectorAll('[data-kind="removed"]')).toHaveLength(2)
  expect(ui.container.querySelector('.vl-paragraph-nav')).toBeNull()
  const current = ui.container.querySelector('[data-kind="unchanged"] .vl-text')!
  fireEvent.pointerUp(current)
  const input = screen.getByRole('textbox')
  fireEvent.change(input,{target:{value:'replacement'}})
  fireEvent.blur(input)
  expect(editLine).toHaveBeenCalledWith(0,'','replacement')
})

it('rehydrates same-tab unsaved text only for the exact current review snapshot', async () => {
  const unit = {...review,acceptUnit:vi.fn(),rejectUnit:vi.fn(),editLine:vi.fn(async()=>false)}
  const scope='test-account-novel-document-recovery'
  const ui = render(<ViewerLines value={after} actions={{review:unit,recoveryScope:scope}} className="font-serif" />)
  fireEvent.pointerUp(ui.container.querySelector('[data-kind="added"] .vl-text')!)
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'unsaved'}})
  ui.unmount()
  const reopened=render(<ViewerLines value={after} actions={{review:unit,recoveryScope:scope}} className="font-serif" />)
  expect(screen.getByRole('textbox')).toHaveProperty('value','unsaved')
  expect(unit.editLine).not.toHaveBeenCalled()
  reopened.unmount()
  const changed={...unit, after: unit.after+'\nother'}
  const stale=render(<ViewerLines value={changed.after} actions={{review:changed,recoveryScope:scope}} className="font-serif" />)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(stale.container.querySelector('.vl-draft-recovery')).not.toBeNull()
  expect(unit.editLine).not.toHaveBeenCalled()
  stale.unmount()
  localStorage.clear(); sessionStorage.clear()
})

it('selects the entire current document from an inline editor, not only the edited paragraph or red history', () => {
  const unit = { ...review, before:'deleted one\nunchanged\ndeleted two', after:'current one\nunchanged\ncurrent two',acceptUnit:vi.fn(),rejectUnit:vi.fn(),
    editLine: vi.fn(async () => true), editRange: vi.fn(async () => true) }
  const ui = render(<ViewerLines actions={{review:unit}} value={unit.after} className="font-serif" />)
  fireEvent.pointerUp(ui.container.querySelector('.vl-row[data-kind="added"] .vl-text')!)
  fireEvent.keyDown(screen.getByLabelText('编辑第 1 行'), {key:'a',ctrlKey:true})
  const input = screen.getByLabelText('编辑整篇正文') as HTMLTextAreaElement
  expect(input.value).toBe(unit.after)
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe(unit.after.length)
  expect(input.value).not.toContain('deleted')
})

it('edits a selected current document with a single exact range save and ignores red history', async () => {
  vi.useFakeTimers()
  try {
    const unit = { ...review, before:'old\nunchanged', after:'new\nunchanged',acceptUnit:vi.fn(),rejectUnit:vi.fn(),
      editLine: vi.fn(async () => true), editRange: vi.fn(async () => true) }
    const ui = render(<ViewerLines actions={{review:unit}} value={unit.after} className="font-serif" />)
    fireEvent.pointerUp(ui.container.querySelector('.vl-row[data-kind="added"] .vl-text')!)
    fireEvent.keyDown(screen.getByLabelText('编辑第 1 行'), {key:'a',ctrlKey:true})
    const input = screen.getByLabelText('编辑整篇正文') as HTMLTextAreaElement
    fireEvent.change(input,{target:{value:'全文替换'}})
    await act(async()=>{ await vi.advanceTimersByTimeAsync(800) })
    expect(unit.editRange).toHaveBeenCalledOnce()
    expect(unit.editRange).toHaveBeenCalledWith(unit.after,'全文替换',{start:0,end:unit.after.length,replacement:'全文替换'})
  } finally { vi.useRealTimers() }
})

it('includes an uncommitted native paragraph edit immediately when selecting all without a save round-trip', () => {
  const unit = { ...review, before:'old\nsecond', after:'new\nsecond',acceptUnit:vi.fn(),rejectUnit:vi.fn(),
    editLine: vi.fn(async () => true), editRange: vi.fn(async () => true) }
  const ui = render(<ViewerLines actions={{review:unit}} value={unit.after} className="font-serif" />)
  fireEvent.pointerUp(ui.container.querySelector('.vl-row[data-kind="added"] .vl-text')!)
  const native = screen.getByLabelText('编辑第 1 行') as HTMLTextAreaElement
  fireEvent.change(native,{target:{value:'new author text'}})
  fireEvent.keyDown(native,{key:'a',ctrlKey:true})
  const input = screen.getByLabelText('编辑整篇正文') as HTMLTextAreaElement
  expect(input.value).toBe('new author text\nsecond')
  expect(input.selectionEnd).toBe(input.value.length)
  expect(unit.editLine).not.toHaveBeenCalled()
  expect(unit.editRange).not.toHaveBeenCalled()
})

it('restores an exact multi-location document draft without absorbing an untouched review paragraph', async () => {
  const unit = { ...review, before:'A\nB\nC', after:'X\nY\nZ', acceptUnit:vi.fn(),rejectUnit:vi.fn(),editLine:vi.fn(async()=>true),editRange:vi.fn(async()=>true) }
  const scope = 'reload-isolated-sequence'
  const edits = [{start:1,end:1,replacement:'!'},{start:6,end:6,replacement:'?'}]
  writeInlineReviewDraft(scope,{before:unit.before,after:unit.after,original:unit.after,text:'X!\nY\nZ?',caret:7,line:0,document:true,edits})
  const ui = render(<ViewerLines value={unit.after} className="font-serif" actions={{review:unit,recoveryScope:scope}}/>)
  const input = await screen.findByLabelText('编辑整篇正文')
  const removed = [...ui.container.querySelectorAll('.vl-row[data-kind="removed"] .vl-text')].map(r=>r.firstChild?.textContent)
  expect(removed).toContain('B')
  expect(removed).not.toContain('Y')
  fireEvent.keyDown(input,{key:'Enter',ctrlKey:true})
  await act(async()=>{})
  expect(unit.editRange).toHaveBeenCalledWith(unit.after,'X!\nY\nZ?',edits)
})

it('restores a legacy document draft using the minimum changed range instead of all paragraphs', async () => {
  const unit = { ...review, before:'A\nB\nC', after:'X\nY\nZ', acceptUnit:vi.fn(),rejectUnit:vi.fn(),editLine:vi.fn(async()=>true),editRange:vi.fn(async()=>true) }
  const scope = 'reload-isolated-legacy'
  writeInlineReviewDraft(scope,{before:unit.before,after:unit.after,original:unit.after,text:'X!\nY\nZ',caret:2,line:0,document:true})
  const ui = render(<ViewerLines value={unit.after} className="font-serif" actions={{review:unit,recoveryScope:scope}}/>)
  const input = await screen.findByLabelText('编辑整篇正文')
  const removed = [...ui.container.querySelectorAll('.vl-row[data-kind="removed"] .vl-text')].map(r=>r.firstChild?.textContent)
  expect(removed).toContain('B')
  expect(removed).not.toContain('Y')
  fireEvent.keyDown(input,{key:'Enter',ctrlKey:true})
  await act(async()=>{})
  expect(unit.editRange).toHaveBeenCalledWith(unit.after,'X!\nY\nZ',{start:1,end:1,replacement:'!'})
})


it('suppresses the whole-row wash during native text selection without losing the line menu', () => {
  const ui = render(lines())
  const root = ui.container.querySelector<HTMLElement>('.vl-root')!
  const number = root.querySelector<HTMLElement>('.vl-number')!
  const input = screen.getByRole('textbox') as HTMLTextAreaElement
  act(() => { input.focus(); input.setSelectionRange(0, 3) })
  fireEvent(document, new Event('selectionchange'))
  fireEvent.pointerOver(number)
  expect(root.hasAttribute('data-text-selected')).toBe(true)
  expect(number.parentElement?.dataset.numberHover).toBe('true')
  expect(input.selectionEnd).toBe(3)
  fireEvent.click(number.querySelector('button')!)
  expect(root.querySelector('.vl-menu')).not.toBeNull()
  act(() => { input.setSelectionRange(1, 1) })
  fireEvent(document, new Event('selectionchange'))
  expect(root.hasAttribute('data-text-selected')).toBe(false)
})

it('does not paint a hover wash over a native diff range, and restores it on deselection', () => {
  const ui = render(lines(review))
  const root = ui.container.querySelector<HTMLElement>('.vl-root')!
  const text = root.querySelectorAll('.vl-text')
  const range = document.createRange()
  range.setStart(text[0].firstChild!, 1)
  range.setEnd(text[2].firstChild!, 1)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent(document, new Event('selectionchange'))
  fireEvent.pointerOver(root.querySelector('.vl-number')!)
  expect(root.hasAttribute('data-text-selected')).toBe(true)
  expect(window.getSelection()!.isCollapsed).toBe(false)
  window.getSelection()!.removeAllRanges()
  fireEvent(document, new Event('selectionchange'))
  expect(root.hasAttribute('data-text-selected')).toBe(false)
})


it('does not suppress viewer row hover when the user selects text in the Agent composer', () => {
  const ui = render(<><textarea aria-label="composer" defaultValue="draft" />{lines()}</>)
  const root = ui.container.querySelector<HTMLElement>('.vl-root')!
  const input = root.querySelector('textarea')!
  const composer = screen.getByLabelText('composer') as HTMLTextAreaElement
  act(() => { input.focus(); input.setSelectionRange(0, 3) })
  fireEvent(document, new Event('selectionchange'))
  expect(root.hasAttribute('data-text-selected')).toBe(true)
  act(() => { composer.focus(); composer.setSelectionRange(0, 5) })
  fireEvent(document, new Event('selectionchange'))
  fireEvent.pointerOver(root.querySelector('.vl-number')!)
  expect(root.hasAttribute('data-text-selected')).toBe(false)
  expect(root.querySelector('.vl-row')?.getAttribute('data-number-hover')).toBe('true')
})


it('quotes exactly the selected range in the menu even if the clicked line extends past it', () => {
  const ui = render(lines())
  const root = ui.container.querySelector<HTMLElement>('.vl-root')!
  const input = root.querySelector('textarea')!
  act(() => { input.focus(); input.setSelectionRange(1, 4) })
  const button = root.querySelectorAll<HTMLButtonElement>('.vl-number button')[2]
  fireEvent(button, new MouseEvent('pointerdown', { button: 0, bubbles: true }))
  // Mobile focus changes can collapse a native selection before click.
  act(() => { input.setSelectionRange(4, 4); input.blur() })
  fireEvent.click(button, { detail: 1 })
  expect(root.getAttribute('data-menu-selection')).toBe('true')
  expect(root.querySelector('.vl-excerpt p')?.textContent).toBe(after.slice(1, 4))
  fireEvent.click(screen.getByText('\u6dfb\u52a0\u5230\u8f93\u5165\u6846'))
  expect(onAdd).toHaveBeenCalledExactlyOnceWith({ text: after.slice(1, 4), startLine: 1, endLine: 2, removed: false, partial: true,
    sourceSpans: [{ side: 'current', startLine: 1, endLine: 2, startOffset: 1, endOffset: 4 }] })
})

it('uses the inline textarea range after a native single-line selection in a Diff', () => {
  const unit = { ...review, before: 'old text\nnext', after: 'new text\nnext', acceptUnit: vi.fn(), rejectUnit: vi.fn(),
    editLine: vi.fn(async () => true), editRange: vi.fn(async () => true) }
  const ui = render(<ViewerLines value={unit.after} actions={{review:unit, onAdd}} className="font-serif" />)
  const root = ui.container.querySelector<HTMLElement>('.vl-root')!
  const row = root.querySelector('.vl-row[data-kind=added]')!
  fireEvent.pointerUp(row.querySelector('.vl-text')!)
  const input = row.querySelector('textarea')!
  act(() => { input.focus(); input.setSelectionRange(1, 4) })
  fireEvent.click(row.querySelector('.vl-number button')!)
  expect(root.querySelector('.vl-excerpt p')?.textContent).toBe('ew ')
  fireEvent.click(screen.getByText('\u6dfb\u52a0\u5230\u8f93\u5165\u6846'))
  expect(onAdd).toHaveBeenCalledExactlyOnceWith({text:'ew ', startLine:1, endLine:1, removed:false, partial:true,
    sourceSpans:[{side:'current',startLine:1,endLine:1,startOffset:1,endOffset:4}]})
  expect(unit.editLine).not.toHaveBeenCalled()
})
