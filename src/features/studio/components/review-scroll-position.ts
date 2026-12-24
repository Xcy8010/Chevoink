export type ReviewPosition = {
  content: string
  line: number
  delta: number
  bottom: boolean
}

/** Measure the textarea's actual line wrapping without moving its caret. */
export function restoreReviewPosition(input: HTMLTextAreaElement, position: ReviewPosition, viewport: HTMLElement = input) {
  if (position.bottom) { viewport.scrollTop = viewport.scrollHeight; return }
  const lines = input.value.replace(/\r\n/g, '\n').split('\n')
  const index = Math.max(0, Math.min(lines.length - 1, position.line - 1))
  const style = getComputedStyle(input)
  const mirror = document.createElement('div')
  const marker = document.createElement('span')
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', pointerEvents: 'none', top: '0', left: '0',
    width: input.clientWidth + 'px', boxSizing: 'border-box', margin: '0', border: '0',
    padding: style.padding, font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
    wordSpacing: style.wordSpacing, tabSize: style.tabSize, whiteSpace: 'pre-wrap',
    overflowWrap: style.overflowWrap, wordBreak: style.wordBreak, textIndent: style.textIndent,
  })
  mirror.append(document.createTextNode(index ? lines.slice(0, index).join('\n') + '\n' : ''))
  marker.textContent = lines[index] || '\u200b'
  mirror.append(marker)
  document.body.append(mirror)
  const bounds = marker.getBoundingClientRect(), origin = mirror.getBoundingClientRect()
  const offset = viewport === input ? 0 : input.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop
  const delta = Math.min(position.delta, Math.max(0, bounds.height - 1))
  viewport.scrollTop = offset + bounds.top - origin.top + delta
  mirror.remove()
}
