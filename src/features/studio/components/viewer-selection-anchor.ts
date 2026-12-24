type AnchorRect = Pick<DOMRectReadOnly, 'left' | 'right' | 'top' | 'bottom'>

/** A handle belongs to the text endpoint, not the invisible editing input.
 * Do not pin a scrolled-out endpoint to the edge of the scrollport. */
export function visibleSelectionAnchor(caret: AnchorRect, viewport: AnchorRect, end: boolean, radius = 6) {
  const x = caret.left, y = end ? caret.bottom : caret.top
  if (caret.bottom <= caret.top || x < viewport.left + radius || x > viewport.right - radius ||
    y < viewport.top + radius || y > viewport.bottom - radius) return
  return { x: x - viewport.left, y: y - viewport.top }
}
