/** Reveal the live selection focus inside the input, without scrolling any ancestor
 * or replacing the selection (including backwards selections and IME ranges). */
export function revealComposerCaret(editor: HTMLDivElement) {
  if (document.activeElement !== editor || editor.clientHeight === 0 || editor.scrollHeight <= editor.clientHeight) return
  const selection = window.getSelection()
  const node = selection?.focusNode
  if (!node || !editor.contains(node)) return
  const range = document.createRange()
  range.setStart(node, selection.focusOffset)
  range.collapse(true)

  // A text-node endpoint after a final newline may still report the previous
  // line. The presentation-only BR is the actual empty-line caret position.
  const offset = selection.focusOffset
  const endsWithBreak = node.nodeType === Node.TEXT_NODE && node.textContent?.[offset - 1] === '\n'
  let rect = range.getBoundingClientRect?.()
  if (endsWithBreak || !rect?.height) {
    // Chromium reports a zero rectangle for a caret in newline-only text
    // nodes. Use the next glyph/BR, ignoring the empty nodes Range.insertNode
    // leaves behind. A hard newline before the focus is always on a new line.
    if (node.nodeType === Node.TEXT_NODE && offset < (node.textContent?.length ?? 0)) {
      range.setEnd(node, offset + 1)
      const next = range.getBoundingClientRect?.()
      if (next?.height) rect = next
    } else {
      let next = node === editor ? editor.childNodes[offset] : node.nextSibling
      while (next?.nodeType === Node.TEXT_NODE && !next.textContent) next = next.nextSibling
      if (next instanceof HTMLElement) rect = next.getBoundingClientRect()
      else if (next?.nodeType === Node.TEXT_NODE) {
        range.setStart(next, 0)
        range.setEnd(next, 1)
        const bounds = range.getBoundingClientRect?.()
        if (bounds?.height) rect = bounds
      }
    }
    if (!rect?.height && node.nodeType === Node.TEXT_NODE && offset > 0) {
      range.setStart(node, offset - 1)
      range.setEnd(node, offset)
      const previous = range.getBoundingClientRect?.()
      if (previous?.height) {
        const advance = endsWithBreak ? parseFloat(getComputedStyle(editor).lineHeight) || previous.height : 0
        rect = new DOMRect(previous.x, previous.y + advance, previous.width, previous.height)
      }
    }
  }
  if (!rect?.height) return
  const box = editor.getBoundingClientRect()
  const css = getComputedStyle(editor)
  const top = box.top + editor.clientTop + (parseFloat(css.paddingTop) || 0)
  const bottom = box.top + editor.clientTop + editor.clientHeight - (parseFloat(css.paddingBottom) || 0)
  if (rect.bottom > bottom) editor.scrollTop += rect.bottom - bottom
  else if (rect.top < top) editor.scrollTop += rect.top - top
}
