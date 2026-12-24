// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { revealComposerCaret } from '../../src/features/studio/agent/components/composer-caret'

function setup(trailing = false) {
  const outer = document.createElement('section')
  const editor = document.createElement('div')
  editor.tabIndex = 0
  editor.style.padding = '4px 0'
  const text = document.createTextNode(trailing ? 'a\n' : 'abc')
  editor.append(text)
  const tail = document.createElement('br')
  if (trailing) { tail.dataset.caretTail = ''; editor.append(tail) }
  outer.append(editor)
  document.body.append(outer)
  outer.scrollTop = 23
  editor.focus()
  Object.defineProperties(editor, { clientHeight: { value: 100 }, scrollHeight: { value: 300 } })
  editor.getBoundingClientRect = () => new DOMRect(0, 50, 200, 100)
  editor.scrollTop = 80
  const selection = window.getSelection()!
  selection.setBaseAndExtent(text, 0, text, text.length)
  let rect = new DOMRect(0, 150, 0, 20)
  const createRange = document.createRange.bind(document)
  vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), { getBoundingClientRect: () => rect }))
  return { editor, outer, tail, selection, text, setRect: (r: DOMRect) => { rect = r } }
}

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren() })

it('reveals the focus vertically without changing the selection or outer scroll', () => {
  const { editor, outer, selection, text, setRect } = setup()
  revealComposerCaret(editor)
  expect(editor.scrollTop).toBe(104)
  expect(outer.scrollTop).toBe(23)
  expect(selection.anchorOffset).toBe(0)
  expect(selection.focusOffset).toBe(text.length)
  selection.setBaseAndExtent(text, text.length, text, 0)
  setRect(new DOMRect(0, 40, 0, 20))
  revealComposerCaret(editor)
  expect(editor.scrollTop).toBe(90)
  expect(selection.anchorOffset).toBe(text.length)
  expect(selection.focusOffset).toBe(0)
  setRect(new DOMRect(0, 95, 0, 20))
  revealComposerCaret(editor)
  expect(editor.scrollTop).toBe(90)
})

it('uses the actual trailing blank line and ignores unfocused editors', () => {
  const { editor, outer, tail, setRect } = setup(true)
  editor.insertBefore(document.createTextNode(''), tail)
  editor.insertBefore(document.createTextNode(''), tail)
  setRect(new DOMRect(0, 0, 0, 0))
  tail.getBoundingClientRect = () => new DOMRect(0, 156, 0, 20)
  revealComposerCaret(editor)
  expect(editor.scrollTop).toBe(110)
  editor.blur()
  revealComposerCaret(editor)
  expect(editor.scrollTop).toBe(110)
  expect(outer.scrollTop).toBe(23)
})
