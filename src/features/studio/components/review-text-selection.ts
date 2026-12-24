/** Current-side source offsets, never visual red/history rows. */
export function reviewLineStarts(text: string) {
  return [0, ...Array.from(text.matchAll(/\r?\n/g), match => match.index! + match[0].length)]
}
export function reviewRangeEdit(previous: string, next: string, selection?: { start: number; end: number }) {
  // Prefer the user's exact selected range (important for duplicate paragraphs).
  if (selection && Number.isInteger(selection.start) && Number.isInteger(selection.end) && selection.start >= 0 && selection.end >= selection.start && selection.end <= previous.length) {
    const suffix = previous.slice(selection.end)
    const end = next.length - suffix.length
    if (end >= selection.start && next.startsWith(previous.slice(0, selection.start)) && next.endsWith(suffix))
      return { start: selection.start, end: selection.end, replacement: next.slice(selection.start, end) }
  }
  let start = 0, suffix = 0
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++
  while (suffix < previous.length - start && suffix < next.length - start &&
    previous[previous.length - suffix - 1] === next[next.length - suffix - 1]) suffix++
  return { start, end: previous.length - suffix, replacement: next.slice(start, next.length - suffix) }
}


/** The native textarea normalizes CRLF. Map its exact edit back to the
 * authoritative source instead of rewriting all untouched line endings. */
export function reviewDocumentEdit(previous: string, value: string, selection?: { start: number; end: number }) {
  const normalized = previous.replace(/\r\n/g, '\n')
  const edit = reviewRangeEdit(normalized, value, selection)
  const raw = (offset: number) => {
    let result = offset
    for (const match of previous.matchAll(/\r\n/g)) {
      if (match.index! >= result) break
      result++
    }
    return result
  }
  const start = raw(edit.start), end = raw(edit.end)
  const exact = { start, end, replacement: edit.replacement }
  return { content: previous.slice(0, start) + exact.replacement + previous.slice(end), exact }
}

export type ReviewTextEdit = { start: number; end: number; replacement: string }
/** Each edit is recorded against the immediately preceding native textarea
 * value. Convert to authoritative offsets one step at a time, validating the
 * final document before the single CAS write. */
export function reviewDocumentEdits(previous: string, value: string, edits?: readonly ReviewTextEdit[], selection?: { start: number; end: number }) {
  if (edits !== undefined && (!Array.isArray(edits) || edits.length === 0 && previous.replace(/\r\n/g, '\n') !== value)) return null
  if (!edits?.length) {
    const edit = reviewDocumentEdit(previous, value, selection)
    return { content: edit.content, edits: [edit.exact] }
  }
  let raw = previous
  let normalized = previous.replace(/\r\n/g, '\n')
  const exact: ReviewTextEdit[] = []
  for (const part of edits) {
    if (!part || !Number.isInteger(part.start) || !Number.isInteger(part.end) || part.start < 0 || part.end < part.start ||
      part.end > normalized.length || typeof part.replacement !== 'string') return null
    const next = normalized.slice(0, part.start) + part.replacement + normalized.slice(part.end)
    const update = reviewDocumentEdit(raw, next, part)
    raw = update.content
    normalized = next
    exact.push(update.exact)
  }
  return normalized === value ? { content: raw, edits: exact } : null
}
