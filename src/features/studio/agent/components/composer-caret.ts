import { editorSelection } from '../../composer-atoms'

/** Reveal the live selection focus inside the input, without scrolling any ancestor
 * or replacing the selection (including backwards selections and IME ranges). */
export function revealComposerCaret(editor: HTMLDivElement | HTMLTextAreaElement) {
  if (!editor.matches(':focus') || editor.clientHeight === 0 || editor.scrollHeight <= editor.clientHeight) return
  if (editor instanceof HTMLTextAreaElement) {
    const focus = editor.selectionDirection === 'backward' ? editor.selectionStart : editor.selectionEnd
    const {top,line,padding} = measureTextField(editor, editor.clientWidth, focus)
    const bottom = top + line
    if (bottom > editor.scrollTop + editor.clientHeight - padding.bottom) editor.scrollTop = bottom + padding.bottom - editor.clientHeight
    else if (top < editor.scrollTop + padding.top) editor.scrollTop = top - padding.top
    return
  }
  const selection = editorSelection(editor)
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

// Textarea selections aren't document Ranges, especially across ShadowRoot
// boundaries. Measure the same wrapped lines without resizing the live input.
export function measureTextField(field: HTMLTextAreaElement, width: number, focus?: number) {
  const style = getComputedStyle(field)
  const line = parseFloat(style.lineHeight) || 22
  const padding = { top:parseFloat(style.paddingTop)||0, bottom:parseFloat(style.paddingBottom)||0 }
  // An empty field occupies one line. Keyboard frames need neither an
  // inserted mirror nor a synchronous layout to measure the sentinel.
  if (!field.value && focus === undefined && style.lineHeight.endsWith('px')) {
    return { height: Math.round(line + padding.top + padding.bottom), top: padding.top, line, padding }
  }
  const ruler = document.createElement('div')
  ruler.setAttribute('aria-hidden','true')
  ruler.style.cssText = 'position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none;box-sizing:border-box;white-space:pre-wrap;overflow-wrap:break-word;overflow:hidden'
  Object.assign(ruler.style, {
    width:width+'px', font:style.font, lineHeight:style.lineHeight, letterSpacing:style.letterSpacing,
    wordSpacing:style.wordSpacing, wordBreak:style.wordBreak, tabSize:style.tabSize, direction:style.direction,
    padding:style.padding,
  })
  // The sentinel gives a trailing blank line a measurable glyph.
  const text = document.createTextNode(field.value+'\u200b')
  ruler.append(text)
  // Keep shadow editors' probes out of the host document. Appending to
  // body invalidates ancestor selectors for the entire conversation.
  const root = field.getRootNode()
  const container = root instanceof ShadowRoot ? root : document.body
  container.append(ruler)
  let top = padding.top
  if (focus !== undefined) {
    const range = document.createRange()
    range.setStart(text,focus)
    range.setEnd(text,focus+1)
    const rect = range.getBoundingClientRect?.()
    if (rect?.height) top += Math.round((rect.top-ruler.getBoundingClientRect().top-padding.top)/line)*line
  }
  const height = ruler.offsetHeight
  ruler.remove()
  return { height, top, line, padding }
}
