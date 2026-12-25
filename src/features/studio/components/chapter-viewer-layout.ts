import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import { restoreReviewPosition } from './review-scroll-position'

export const chapterBodyClass = 'font-serif text-[15px] font-normal leading-8 text-[var(--text-primary)]'
export type ChapterPosition = {
  chapterId: string; top: number; atBottom: boolean
  follow?: boolean; line?: number; delta?: number; revision?: number
  source?: 'viewer' | 'preview'
}
export type WritePosition = MutableRefObject<ChapterPosition | null> & { capture?: () => ChapterPosition | undefined }

function manuscriptRows(view: HTMLElement) {
  return Array.from(view.querySelectorAll<HTMLElement>('[data-write-line], .vl-row:not([data-kind="removed"])'))
}
function rowNumber(row: HTMLElement) {
  return Number(row.dataset.writeLine ?? row.querySelector<HTMLElement>('.vl-number')?.dataset.number)
}
function rowAnchor(view: HTMLElement, rows = manuscriptRows(view)) {
  if (!rows.length) return undefined
  const top = view.getBoundingClientRect().top
  let low = 0, high = rows.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (rows[mid].getBoundingClientRect().bottom <= top) low = mid + 1
    else high = mid
  }
  const row = rows[low], line = rowNumber(row)
  return Number.isFinite(line) && line > 0 ? { line, delta: top - row.getBoundingClientRect().top } : undefined
}
function textareaIn(view: HTMLElement) {
  return view instanceof HTMLTextAreaElement ? view : view.querySelector<HTMLTextAreaElement>('textarea')
}

/** The plain textarea's wrap geometry is needed only when transferring a manually
 * scrolled viewport. The Work viewer already has an aligned line mirror. */
function textMirror(element: HTMLElement, content: string) {
  const style = getComputedStyle(element), mirror = document.createElement('div')
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', pointerEvents: 'none', top: '0', left: '0',
    width: element.clientWidth + 'px', boxSizing: 'border-box', margin: '0', border: '0',
    padding: style.padding, font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
    wordSpacing: style.wordSpacing, tabSize: style.tabSize, whiteSpace: 'pre-wrap',
    overflowWrap: style.overflowWrap, wordBreak: style.wordBreak, textIndent: style.textIndent,
  })
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const rows = lines.map((line, i) => {
    const marker = document.createElement('span')
    marker.dataset.writeLine = String(i + 1)
    marker.textContent = line || '\u200b'
    mirror.append(marker)
    if (i < lines.length - 1) mirror.append(document.createTextNode('\n'))
    return marker
  })
  document.body.append(mirror)
  return { mirror, rows }
}

function textAnchor(view: HTMLElement, element: HTMLElement, content: string) {
  const { mirror, rows } = textMirror(element, content)
  const offset = view === element ? 0 : element.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop
  const top = mirror.getBoundingClientRect().top + view.scrollTop - offset
  let low = 0, high = rows.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (rows[mid].getBoundingClientRect().bottom <= top) low = mid + 1
    else high = mid
  }
  const result = { line: low + 1, delta: top - rows[low].getBoundingClientRect().top }
  mirror.remove()
  return result
}

function textareaAnchor(view: HTMLElement, input: HTMLTextAreaElement) {
  const workMirror = input.closest('.vl-root')?.querySelector<HTMLElement>('.vl-lines')
  if (workMirror && view === input && Math.abs(workMirror.scrollTop - input.scrollTop) <= 1) {
    const anchor = rowAnchor(workMirror)
    if (anchor) return anchor
  }
  return textAnchor(view, input, input.value)
}

export function captureChapterPosition(view: HTMLElement, chapterId: string, follow: boolean, source: 'viewer' | 'preview', revision?: number): ChapterPosition {
  const atBottom = view.scrollHeight - view.clientHeight - view.scrollTop <= 12
  const input = textareaIn(view)
  const anchor = follow ? undefined : rowAnchor(view) ?? (input ? textareaAnchor(view, input) : textAnchor(view, view, view.textContent ?? ''))
  return { chapterId, top: view.scrollTop, atBottom, follow, source, revision, ...anchor }
}

/** Apply against current-side line geometry (not red-row count or old pixel
 * height). A tail-following reader stays at the tail in every layout. */
export function applyChapterPosition(view: HTMLElement, saved: ChapterPosition) {
  if (saved.follow ?? saved.atBottom) { view.scrollTop = view.scrollHeight; return }
  if (saved.line !== undefined) {
    const rows = manuscriptRows(view)
    if (rows.length) {
      const target = rows.find(row => rowNumber(row) === saved.line) ?? rows.at(-1)!
      view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top
        + Math.min(saved.delta ?? 0, Math.max(0, target.getBoundingClientRect().height - 1))
      return
    }
    const input = textareaIn(view)
    if (input) {
      restoreReviewPosition(input, { content: input.value, line: saved.line, delta: saved.delta ?? 0, bottom: false }, view)
      return
    }
    // The compact writing preview intentionally renders settled prose as a
    // single text node. Measure only at a handoff, never on streaming frames.
    const { mirror, rows: measuredRows } = textMirror(view, view.textContent ?? '')
    const target = measuredRows[Math.max(0, Math.min(measuredRows.length - 1, saved.line - 1))]
    if (target) view.scrollTop = target.getBoundingClientRect().top - mirror.getBoundingClientRect().top
      + Math.min(saved.delta ?? 0, Math.max(0, target.getBoundingClientRect().height - 1))
    mirror.remove()
    return
  }
  view.scrollTop = saved.top
}

/** Register the visible committed manuscript as an ingress source, and consume
 * the matching preview handoff only when the destination is mounted. */
export function useWritePosition(position: WritePosition | undefined, chapterId: string | undefined, viewport: RefObject<HTMLElement>,
  reviewViewport?: RefObject<HTMLElement>, revision?: number) {
  const intent = useRef<{ chapterId?: string; node?: HTMLElement; top: number; follow: boolean }>({ top: 0, follow: true })
  useLayoutEffect(() => {
    if (!position || !chapterId) return
    const input = viewport.current
    const node = reviewViewport?.current ?? input?.closest('.vl-root[data-review=true]')?.querySelector<HTMLElement>('.vl-lines') ?? input
    const saved = position.current
    if (saved && saved.source !== 'viewer' && saved.chapterId !== chapterId) position.current = null
    if (!node) return
    if (intent.current.chapterId !== chapterId || intent.current.node !== node) {
      const sameChapter = intent.current.chapterId === chapterId
      intent.current = { chapterId, node, top: node.scrollTop, follow: sameChapter
        ? intent.current.follow : node.scrollTop === 0 || node.scrollHeight - node.clientHeight - node.scrollTop <= 12 }
    }
    if (saved && saved.source !== 'viewer' && saved.chapterId === chapterId
      && (saved.revision === undefined || revision === undefined || revision >= saved.revision)) {
      if (node !== document.activeElement) {
        applyChapterPosition(node, saved)
        intent.current = { chapterId, node, top: node.scrollTop, follow: saved.follow ?? saved.atBottom }
      }
      position.current = null
    }
    const update = () => {
      if (node.scrollTop === intent.current.top) return
      intent.current = { chapterId, node, top: node.scrollTop, follow: node.scrollHeight - node.clientHeight - node.scrollTop <= 12 }
    }
    const capture = () => {
      update()
      return captureChapterPosition(node, chapterId, intent.current.follow, 'viewer', revision)
    }
    position.capture = capture
    node.addEventListener('scroll', update, { passive: true })
    return () => { node.removeEventListener('scroll', update); if (position.capture === capture) position.capture = undefined }
  })
}
