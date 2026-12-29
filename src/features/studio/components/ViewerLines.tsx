import { isHandheldUI } from '@/lib/handheld'
import { createPortal } from 'react-dom'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Check, X, Copy, Ellipsis, Plus } from 'lucide-react'
import { registerDesktopSave } from '@/lib/desktop-lifecycle'
import { readInlineReviewDraft, writeInlineReviewDraft, discardInlineReviewDraft, type InlineReviewDraft } from '../lib/inline-review-draft'
import { copyToClipboard } from '@/lib/clipboard'
import { alignedReviewRows, createReviewAlignment, editAlignedReview, editAlignedReviewSequence, resolveAlignedReview, validateReviewAlignment, type ReviewAlignment } from './review-alignment'
import { reviewDocumentEdits, reviewLineStarts, reviewRangeEdit, type ReviewTextEdit } from './review-text-selection'
import { buildDisplayDiff, buildParagraphReviewRows, resolveParagraphReview, editParagraphReview, removeInlineBoundary } from './diff'
import { restoreReviewPosition, type ReviewPosition } from './review-scroll-position'
import { visibleSelectionAnchor } from './viewer-selection-anchor'
import './viewer-lines.css'
import { useShortcuts, shortcutChord, shortcutLabel, shortcutAria, scopedShortcutEvent, type Command } from '../studio-shortcuts'

import type { QuoteSourceSpan } from '../types'

export type ViewerRange = { text: string; startLine: number; endLine: number; removed: boolean; partial?: boolean; sourceSpans?: QuoteSourceSpan[] }
export type ViewerReview = {
  before: string
  after: string
  busy: boolean
  accept: () => void
  reject: () => void
  acceptUnit?: (unitIndex: number) => void
  rejectUnit?: (unitIndex: number) => void
  editLine?: (line: number, expected: string, replacement: string) => Promise<boolean>
  editRange?: (expected: string, content: string, exact?: ReviewTextEdit | readonly ReviewTextEdit[]) => Promise<boolean>
  alignment?: ReviewAlignment
  undo?: () => Promise<boolean>
  redo?: () => Promise<boolean>
  canUndo?: boolean
  canRedo?: boolean
}
export type ViewerHistory = { id: string; before: string; after: string; preferred: boolean; dismiss?: () => void }
export type ViewerActions = {
  history?: ViewerHistory
  summary?: HTMLSpanElement | null
  hideDiff?: boolean
  hideBar?: boolean
  review?: ViewerReview
  onAdd?: (range: ViewerRange) => void
  disabled?: boolean
  recoveryScope?: string
  editHistory?: Pick<ViewerReview, 'undo' | 'redo' | 'canUndo' | 'canRedo'>
}

function makeRows(before: string | undefined, text: string, paragraphReview: boolean, alignment?: ReviewAlignment) {
  const source = before !== undefined && paragraphReview
    ? (validateReviewAlignment(alignment, before, text) ? alignedReviewRows(alignment) : buildParagraphReviewRows(before, text)).map(row => ({ ...row, hunkIndex: row.unitIndex }))
    : (before === undefined ? [{ kind: 'unchanged' as const, text, hunkIndex: null }] : buildDisplayDiff(before, text)).flatMap(({ kind, text: part, hunkIndex }) =>
      part.split('\n').map(line => ({ kind, text: line, hunkIndex, unitAnchor: false })))
  // An entirely deleted document still has a current insertion point. It is
  // not a change unit and does not count as a paragraph.
  if (paragraphReview && text === '' && source.every(row => row.kind === 'removed')) source.push({ kind: 'unchanged', text: '', hunkIndex: null, unitAnchor: false })
  let oldLine = 0, newLine = 0, oldParagraph = 0, newParagraph = 0
  return source.map(({ kind, text: line, hunkIndex, unitAnchor }) => {
    const hasText = Boolean(line.trim())
    if (kind !== 'added') {
      oldLine++
      if (hasText) oldParagraph++
    }
    if (kind !== 'removed') {
      newLine++
      if (hasText) newParagraph++
    }
    const number = kind === 'removed' ? oldLine : newLine
    const paragraph = hasText ? (kind === 'removed' ? oldParagraph : newParagraph) : null
    return { kind, line, hunkIndex, unitAnchor, number, paragraph, oldLine, newLine }
  })
}

type Row = ReturnType<typeof makeRows>[number]
type ScrollAnchor = { candidates: { index: number; delta: number }[]; bottom: boolean }

// Accept changes the old side; reject changes the new side. Map common lines
// independently in both versions instead of reusing stale visual row indexes.
function rowMapper(previous: Row[], next: Row[]) {
  const side = (rows: Row[], old: boolean) => rows.flatMap((row, index) =>
    (old ? row.kind !== 'added' : row.kind !== 'removed') ? [{ row, index }] : [])
  const mapping = (old: boolean) => {
    const from = side(previous, old), to = side(next, old)
    const before = from.map(item => item.row.line).join('\n'), after = to.map(item => item.row.line).join('\n')
    const result = new Map<number, number>()
    if (before === after) {
      from.forEach((item, index) => { if (to[index]) result.set(item.index, to[index].index) })
    } else {
      let a = 0, b = 0
      for (const row of buildParagraphReviewRows(before, after)) {
        if (row.kind === 'unchanged' && from[a] && to[b]) result.set(from[a].index, to[b].index)
        if (row.kind !== 'added') a++
        if (row.kind !== 'removed') b++
      }
    }
    return result
  }
  const after = mapping(false), before = mapping(true)
  return (index: number) => previous[index]?.kind === 'removed' ? before.get(index) : after.get(index) ?? before.get(index)
}

type Menu = { first: number; last: number; excerpt?: string; sourceSpans?: QuoteSourceSpan[]; index: number; left: number; top: number; above: boolean }

function quoteSpan(text: string, startOffset: number, endOffset: number): QuoteSourceSpan {
  return { side: 'current', startOffset, endOffset,
    startLine: text.slice(0, startOffset).split('\n').length,
    endLine: text.slice(0, Math.max(startOffset, endOffset - 1)).split('\n').length }
}
type DocumentInput = { before: string; after: string; text: string; start: number; end: number; caret: number; edits?: ReviewTextEdit[] }
type InlineInput = { index: number; line: number; original: string; text: string; caret: number; before: string; after: string }

type RowDispatch = { open: (index: number, button: HTMLElement, pointerClick: boolean) => void; wheel: (delta: number) => void; decide: (index: number, unit: number, accept: boolean) => void }
type ReviewRowProps = {
  row: Row; index: number; reviewing: boolean; editable: boolean; disabled?: boolean; menuOpen: boolean
  picked: boolean; flash?: string; unitAction: boolean; unitCurrent: boolean; canDecide: boolean
  editor?: ReactNode; dispatch: { current: RowDispatch }
}
// Keep the untouched rows stable during ordinary native textarea typing.
const ReviewRow = memo(function ReviewRow({ row, index, reviewing, editable, disabled, menuOpen, picked, flash, unitAction, unitCurrent, canDecide, editor, dispatch }: ReviewRowProps) {
  const { line, number, kind, hunkIndex } = row
  return <div className="vl-row" data-kind={kind} data-review-unit={hunkIndex ?? undefined} data-paragraph-flash={flash} data-row-index={index}
    data-unit-action={unitAction || undefined} data-unit-current={unitCurrent || undefined} data-active={menuOpen || undefined} data-picked={picked || undefined}>
    <div className="vl-number" data-number={number} onWheel={e => dispatch.current.wheel(e.deltaY)}>
      {!disabled && <button type="button" aria-label={'第 ' + number + ' 行操作'} aria-expanded={menuOpen}
        onMouseDown={e => e.preventDefault()} onClick={e => dispatch.current.open(index, e.currentTarget, e.detail > 0)}><Ellipsis size={17} /></button>}
    </div>
    <div className="vl-text" data-inline-editable={editable && kind !== 'removed' || undefined} aria-hidden={!reviewing}>{editor ?? (line || '\u200b')}
      {unitAction && hunkIndex !== null && !editor && <span className="vl-row-actions" role="group" aria-label={'第 ' + number + ' 行变更操作'}>
        <button type="button" className="vl-row-accept" title="采纳此段" aria-label={'采纳第 ' + number + ' 行对应修改'} disabled={!canDecide} onMouseDown={e => e.preventDefault()} onClick={() => dispatch.current.decide(index, hunkIndex, true)}><Check size={16} /></button>
        <button type="button" className="vl-row-reject" title="拒绝此段" aria-label={'拒绝第 ' + number + ' 行对应修改'} disabled={!canDecide} onMouseDown={e => e.preventDefault()} onClick={() => dispatch.current.decide(index, hunkIndex, false)}><X size={16} /></button>
      </span>}
    </div>
  </div>
}, (a, b) => a.row.line === b.row.line && a.row.number === b.row.number && a.row.kind === b.row.kind && a.row.hunkIndex === b.row.hunkIndex &&
  a.index === b.index && a.reviewing === b.reviewing && a.editable === b.editable && a.disabled === b.disabled && a.menuOpen === b.menuOpen &&
  a.picked === b.picked && a.flash === b.flash && a.unitAction === b.unitAction && a.unitCurrent === b.unitCurrent && a.canDecide === b.canDecide && a.editor === b.editor && a.dispatch === b.dispatch)

export default function ViewerLines({ value, actions, children, className, onReviewScroll, onReviewPosition, reviewViewportRef }: {
  value: string; actions: ViewerActions; children?: ReactNode; className: string; onReviewScroll?: (top: number) => void; onReviewPosition?: (position: ReviewPosition) => void; reviewViewportRef?: MutableRefObject<HTMLDivElement | null>
}) {
  const { onAdd, disabled, recoveryScope } = actions
  const bindings = useShortcuts()
  const tip = (id:Command) => !isHandheldUI() && bindings.key(id) ? <kbd>{shortcutLabel(bindings.key(id))}</kbd> : null
  const title = (label:string,id:Command) => !isHandheldUI() && bindings.key(id) ? label + "（" + shortcutLabel(bindings.key(id)) + "）" : label
  const [plainFocused, setPlainFocused] = useState(false)
  const pendingReview = actions.hideDiff || plainFocused ? undefined : actions.review
  // A pending document always shows the full actionable accumulated review.
  // Explicit historical receipts remain read-only when no review is pending.
  const history = actions.hideDiff || plainFocused || pendingReview ? undefined : actions.history
  const [dismissedHistory, setDismissedHistory] = useState<string>()
  const viewingHistory = Boolean(history && history.id !== dismissedHistory && history.preferred)
  const review = pendingReview ?? (viewingHistory ? history : undefined)
  const actionableReview = pendingReview
  const paragraphReview = Boolean(actionableReview?.acceptUnit && actionableReview.rejectUnit)
  const root = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  // Text selection has priority over the row hover wash. Keep this on the
  // viewer DOM rather than re-rendering every row as the range moves.
  function syncTextSelection() {
    const viewer = root.current
    if (!viewer) return
    const input = document.activeElement
    const nativeRange = input instanceof HTMLTextAreaElement && viewer.contains(input) && input.selectionStart !== input.selectionEnd
    const selection = window.getSelection()
    const visibleRange = Boolean(selection && !selection.isCollapsed && selection.anchorNode && selection.focusNode
      && layer.current?.contains(selection.anchorNode) && layer.current.contains(selection.focusNode))
    viewer.toggleAttribute('data-text-selected', nativeRange || visibleRange)
  }
  useLayoutEffect(() => {
    syncTextSelection()
    document.addEventListener('selectionchange', syncTextSelection)
    document.addEventListener('focusin', syncTextSelection)
    return () => {
      document.removeEventListener('selectionchange', syncTextSelection)
      document.removeEventListener('focusin', syncTextSelection)
    }
  }, [])
  const [local, setLocal] = useState(value)
  const lastValue = useRef(value)
  const currentValue = lastValue.current === value ? local : value
  useLayoutEffect(() => { lastValue.current = value; setLocal(value) }, [value])
  const [documentInput, setDocumentInput] = useState<DocumentInput>()
  const documentInputRef = useRef<DocumentInput>()
  const documentProxy = useRef<HTMLTextAreaElement>(null)
  const initialProxyValue = useRef('')
  const proxyEditBefore = useRef<{ value: string; start: number; end: number }>()
  const highlight = useRef<Highlight>()
  const highlightedEndpoints = useRef<{ first: Node; last: Node; start: number; end: number }>()
  const selectionFrame = useRef<number>()
  const scheduleSelectionPaintRef = useRef<() => void>(() => undefined)
  const selectionStartHandle = useRef<HTMLSpanElement>(null)
  const selectionEndHandle = useRef<HTMLSpanElement>(null)
  const selectionHandleDrag = useRef<{ pointerId: number; other: number }>()
  const previewFrame = useRef<number>()
  const proxyCommitTimer = useRef<number>()
  const documentDirty = Boolean(documentInput && documentInput.text !== documentInput.after.replace(/\r\n/g, '\n'))
  const baseAlignment = useMemo(() => actionableReview && (validateReviewAlignment(actionableReview.alignment, actionableReview.before, actionableReview.after)
    ? actionableReview.alignment : createReviewAlignment(buildParagraphReviewRows(actionableReview.before, actionableReview.after))), [actionableReview])
  const documentPreview = useMemo(() => {
    if (!documentDirty || !documentInput || !actionableReview || !baseAlignment || actionableReview.after !== documentInput.after || actionableReview.before !== documentInput.before) return undefined
    const edit = reviewDocumentEdits(documentInput.after, documentInput.text, documentInput.edits, documentInput)
    return edit ? (edit.edits.length === 1 ? editAlignedReview(baseAlignment, documentInput.after, edit.content, [], edit.edits[0])
      : editAlignedReviewSequence(baseAlignment, documentInput.after, edit.content, edit.edits)) : undefined
  }, [documentDirty, documentInput, actionableReview, baseAlignment])
  const text = (documentPreview?.after ?? review?.after ?? currentValue).replace(/\r\n/g, '\n')
  const rows = useMemo(() => makeRows(documentPreview?.before ?? review?.before, text, paragraphReview, documentPreview?.alignment ?? actionableReview?.alignment),
    [documentPreview, review?.before, text, paragraphReview, actionableReview?.alignment])
  // Current-side line positions are stable until the displayed text/rows change.
  const currentLineStarts = useMemo(() => reviewLineStarts(text), [text])
  const currentRowIndices = useMemo(() => rows.flatMap((row, index) => row.kind === 'removed' ? [] : [index]), [rows])
  const changes = useMemo(() => rows.flatMap((row, i) =>
    row.hunkIndex !== null && (paragraphReview ? row.unitAnchor : row.hunkIndex !== rows[i - 1]?.hunkIndex) ? [i] : []), [rows, paragraphReview])
  const paragraphs = useMemo(() => rows.flatMap((row, i) =>
    row.kind !== 'removed' && row.paragraph !== null ? [i] : []), [rows])
  const [current, setCurrent] = useState(0)
  const [editing, setEditingState] = useState<InlineInput>()
  const editingRef = useRef<InlineInput>()
  function setEditing(next: InlineInput | undefined) { editingRef.current = next; setEditingState(next) }
  const inlineEditor = useRef<HTMLTextAreaElement>(null)
  const storedDraft = useRef<{ scope: string; draft: InlineReviewDraft }>()
  const [recoverableDraft, setRecoverableDraft] = useState<InlineReviewDraft>()
  const pendingSave = useRef<Promise<boolean>>()
  const desktopSave = useRef<() => Promise<boolean>>(async () => true)
  useEffect(() => registerDesktopSave(() => desktopSave.current()), [])
  const editingBusy = useRef(false)
  const pendingCaret = useRef<{ content: string; caret: number }>()
  const pendingSelection = useRef<{ anchor: number; focus: number }>()
  const queuedHistory = useRef<{ redo: boolean; after: string }>()
  const documentSelection = useRef<{ anchor: number; focus: number }>()
  const nativeInlineChanged = useRef(false)
  const inlinePointer = useRef<{ x: number; y: number }>()
  const focusAfterTouch = useRef(false)
  const nativeDocumentChanged = useRef(false)
  const transferredInline = useRef<{ original: string; text: string; undone: boolean }>()
  const [savingInline, setSavingInline] = useState(false)
  const queuedDecision = useRef<{ rows: Row[]; row?: number; accept: boolean; expectedAfter: string }>()
  const composing = useRef(false)
  const editCancelled = useRef(false)
  const inlineAuthor = useRef<ViewerReview['editLine']>()
  useLayoutEffect(() => {
    const node = inlineEditor.current
    if (node && editing) {
      node.focus({ preventScroll: true }); node.setSelectionRange(editing.caret, editing.caret)
      if (focusAfterTouch.current) {
        focusAfterTouch.current = false
        requestAnimationFrame(() => {
          if (inlineEditor.current === node && (document.activeElement === document.body || document.activeElement === root.current)) node.focus({ preventScroll: true })
        })
      }
    }
    // Only an explicit click starts an editor; typing must not move its caret.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.index])
  const [pulse, setPulse] = useState<{ row: number; unit?: number; turn: number }>()
  useEffect(() => {
    if (!pulse) return
    const reduced = document.documentElement.dataset.studioReducedMotion === 'true' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(() => setPulse(undefined), reduced ? 500 : 1650)
    return () => window.clearTimeout(timer)
  }, [pulse])
  const jump = useRef<number>()
  const [menu, setMenu] = useState<Menu>()
  const menuPointerSelection = useRef<{ index: number; range: ReturnType<typeof selectionRange> }>()
  const [picked, setPicked] = useState<number>()
  const [notice, setNotice] = useState('')
  const anchor = useRef<ScrollAnchor>()
  const previousRows = useRef<{ rows: Row[]; reviewing: boolean }>()
  const finalContent = useRef<string>()
  const reviewing = Boolean(review)
  useLayoutEffect(() => {
    if (!reviewViewportRef) return
    const node = reviewing ? layer.current : null
    reviewViewportRef.current = node
    return () => { if (reviewViewportRef.current === node) reviewViewportRef.current = null }
  }, [reviewing, reviewViewportRef])
  const rowAt = (i: number) => layer.current?.children[i] as HTMLElement | undefined

  function capture(view: HTMLElement): ScrollAnchor {
    const top = view.scrollTop
    let low = 0, high = rows.length - 1
    while (low < high) {
      const mid = (low + high) >> 1
      const element = rowAt(mid)!
      if (element.offsetTop + element.offsetHeight <= top) low = mid + 1
      else high = mid
    }
    const candidates: ScrollAnchor['candidates'] = []
    for (let i = low; i < rows.length; i++) {
      const node = rowAt(i)
      if (!node) break
      if (i > low && node.offsetTop > top + view.clientHeight) break
      candidates.push({ index: i, delta: top - node.offsetTop })
    }
    return { candidates, bottom: top > 0 && view.scrollHeight - view.clientHeight - top <= 1 }
  }

  function mappedAnchor(saved: ScrollAnchor, from: Row[], to: Row[], map = rowMapper(from, to)) {
    for (const item of saved.candidates) {
      const index = map(item.index)
      if (index !== undefined) return { index, delta: item.delta }
    }
    const first = saved.candidates[0]?.index ?? 0
    for (let distance = 1; distance < from.length; distance++) {
      for (const neighbor of [first + distance, first - distance]) {
        const index = map(neighbor)
        if (index !== undefined) return { index, delta: 0 }
      }
    }
    return { index: Math.min(first, Math.max(0, to.length - 1)), delta: 0 }
  }

  function publishFinalPosition(saved: ScrollAnchor) {
    if (!onReviewPosition || finalContent.current === undefined) return
    const content = finalContent.current
    const target = mappedAnchor(saved, rows, makeRows(undefined, content.replace(/\r\n/g, '\n'), false))
    onReviewPosition({ content, line: target.index + 1, delta: target.delta, bottom: saved.bottom })
  }

  // A changed diff is not a request to navigate to another pending unit.
  useLayoutEffect(() => {
    const view = layer.current, input = root.current?.querySelector('textarea')
    if (!view) return
    const previous = previousRows.current
    previousRows.current = { rows, reviewing }
    if (previous?.rows === rows && previous.reviewing === reviewing) return
    const saved = anchor.current
    if (previous?.reviewing && saved) {
      const map = rowMapper(previous.rows, rows)
      const target = mappedAnchor(saved, previous.rows, rows, map)
      const node = rowAt(target.index)
      if (reviewing) {
        view.scrollTop = saved.bottom ? view.scrollHeight : (node?.offsetTop ?? 0) + target.delta
        jump.current = view.scrollTop
        anchor.current = capture(view)
        setCurrent(map(current) ?? target.index)
      } else if (input) {
        restoreReviewPosition(input, { content: text, line: target.index + 1, delta: target.delta, bottom: saved.bottom })
        view.scrollTop = input.scrollTop
        anchor.current = undefined
        setCurrent(target.index)
      }
      finalContent.current = undefined
    } else if (reviewing && !previous?.reviewing) {
      if (input) view.scrollTop = input.scrollTop
      if (paragraphReview && changes.length && !view.scrollTop) goTo(changes[0])
      else { anchor.current = capture(view); setCurrent(anchor.current.candidates[0]?.index ?? 0) }
    } else if (!reviewing && input) {
      view.scrollTop = input.scrollTop
    }
    setMenu(undefined); setPicked(undefined); setPulse(undefined)
    // Current selection/scroll changes must not trigger another restoration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, reviewing])
  useEffect(() => {
    if (!menu) return
    const close = (event: Event) => {
      if (!(event.target instanceof Element && root.current?.contains(event.target) && event.target.closest('.vl-menu,.vl-number button'))) setMenu(undefined)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(undefined) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', close)
    }
  }, [menu])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 1800)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (!actionableReview || paragraphReview || actions.hideBar || disabled || actionableReview.busy) return
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.repeat || e.isComposing || e.defaultPrevented || e.altKey || e.shiftKey
        || document.querySelector('[aria-modal="true"], [data-composer-tray] [role="region"]') || !root.current?.getClientRects().length
        || (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('textarea,input,select')))) return
      if (e.key !== 'Enter' && e.key !== 'Backspace') return
      e.preventDefault()
      if (e.key === 'Enter') actionableReview.accept()
      else actionableReview.reject()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [actions.hideBar, disabled, actionableReview, paragraphReview])

  function selectionRange() {
    const proxy = documentProxy.current, active = documentInputRef.current
    if (active && proxy && proxy.selectionStart !== proxy.selectionEnd) {
      const starts = reviewLineStarts(active.text)
      const first = rows.findIndex(row => row.kind !== 'removed' && (starts[row.newLine] ?? active.text.length + 1) > proxy.selectionStart)
      let last = rows.length - 1
      while (last >= 0 && (rows[last].kind === 'removed' || (starts[rows[last].newLine - 1] ?? 0) >= proxy.selectionEnd)) last--
      if (first >= 0 && last >= first) return { first, last, excerpt: active.text.slice(proxy.selectionStart, proxy.selectionEnd),
        sourceSpans: [quoteSpan(active.text, proxy.selectionStart, proxy.selectionEnd)] }
    }
    const inline = inlineEditor.current, draft = editingRef.current
    if (inline && draft && inline.selectionStart !== inline.selectionEnd && document.activeElement === inline) {
      const current = draft.after.replace(/\r\n/g, '\n')
      const offset = reviewLineStarts(current)[draft.line] ?? 0
      const latest = current.slice(0, offset) + inline.value + current.slice(offset + draft.original.length)
      return { first: draft.index, last: draft.index, excerpt: inline.value.slice(inline.selectionStart, inline.selectionEnd),
        sourceSpans: [quoteSpan(latest, offset + inline.selectionStart, offset + inline.selectionEnd)] }
    }
    const input = root.current?.querySelector('textarea')
    if (!review && input && document.activeElement === input && input.selectionStart !== input.selectionEnd) {
      const first = input.value.slice(0, input.selectionStart).split('\n').length - 1
      const last = input.value.slice(0, input.selectionEnd - 1).split('\n').length - 1
      return { first, last, excerpt: input.value.slice(input.selectionStart, input.selectionEnd),
        sourceSpans: [quoteSpan(input.value, input.selectionStart, input.selectionEnd)] }
    }
    const selection = window.getSelection()
    if (!review || !selection?.rangeCount || selection.isCollapsed || !layer.current?.contains(selection.anchorNode)
      || !layer.current.contains(selection.focusNode)) return
    const range = selection.getRangeAt(0)
    const parts: string[] = [], sourceSpans: QuoteSourceSpan[] = []
    const position = quoteRowPosition()
    let first = -1, last = -1
    layer.current.querySelectorAll('.vl-text').forEach((node, i) => {
      // Match the original text node only, not accept/reject controls or
      // line-number labels. Blank rows retain their selected line break.
      const body = node.firstChild
      if (!body || body.nodeType !== Node.TEXT_NODE || !range.intersectsNode(body)) return
      const part = document.createRange()
      part.selectNodeContents(body)
      if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset)
      if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset)
      const content = part.toString()
      if (!content) return
      if (first < 0) first = i
      last = i
      parts.push(rows[i].line ? content : '')
      appendQuoteSpan(sourceSpans, position(rows[i], part.startOffset, part.endOffset))
    })
    if (first >= 0) return { first, last, excerpt: parts.join('\n'), sourceSpans }
  }

  function quoteRowPosition() {
    const oldStarts = reviewLineStarts((documentPreview?.before ?? review?.before ?? '').replace(/\r\n/g, '\n'))
    const newStarts = reviewLineStarts(text)
    return (row: Row, localStart: number, localEnd: number): QuoteSourceSpan => {
      const removed = row.kind === 'removed'
      const line = removed ? row.oldLine : row.newLine
      const offset = (removed ? oldStarts : newStarts)[line - 1] ?? 0
      return { side: removed ? 'before' : 'current', startLine: line, endLine: line,
        startOffset: offset + Math.min(row.line.length, localStart), endOffset: offset + Math.min(row.line.length, localEnd) }
    }
  }

  function appendQuoteSpan(spans: QuoteSourceSpan[], next: QuoteSourceSpan) {
    const last = spans.at(-1)
    if (last && last.side === next.side && next.startLine === last.endLine + 1)
      spans[spans.length - 1] = { ...last, endLine: next.endLine, endOffset: next.endOffset }
    else spans.push(next)
  }

  function quotedMenuRange(menu: Menu, selected: Row[], snippet: string): ViewerRange {
    const sourceSpans = menu.sourceSpans ?? []
    if (!menu.sourceSpans) {
      const position = quoteRowPosition()
      for (const row of selected) appendQuoteSpan(sourceSpans, position(row, 0, row.line.length))
    }
    const first = sourceSpans[0], last = sourceSpans.at(-1)!
    return { text: snippet, startLine: first.startLine, endLine: Math.max(first.startLine, last.endLine),
      removed: sourceSpans.some(span => span.side === 'before'), ...(menu.excerpt !== undefined ? { partial: true } : {}), sourceSpans }
  }

  function open(index: number, button: HTMLElement, pointerClick: boolean) {
    const captured = menuPointerSelection.current
    menuPointerSelection.current = undefined
    if (menu?.index === index) { setMenu(undefined); return }
    const box = root.current!
    // A real selection belongs to the viewer, not to the last hovered row.
    // Capture on pointer-down to retain it if a touch click changes focus.
    const range = pointerClick && captured?.index === index ? captured.range ?? selectionRange() : selectionRange()
    const pick = range ?? { first: index, last: index }
    const rect = button.getBoundingClientRect(), parent = box.getBoundingClientRect()
    const below = rect.bottom - parent.top + 4
    const above = below + 270 > parent.height && rect.top - parent.top > parent.height - below
    setMenu({ ...pick, index, left: Math.max(4, rect.left - parent.left - 8), above,
      top: above ? rect.top - parent.top - 5 : below })
  }

  function remember(view: HTMLElement, navigating = false) {
    let low = 0, high = rows.length - 1
    while (low < high) {
      const mid = (low + high) >> 1
      const el = rowAt(mid)!
      if (el.offsetTop + el.offsetHeight <= view.scrollTop) low = mid + 1
      else high = mid
    }
    // A navigation target has a small inset above it. A sliver of the
    // preceding (possibly removed) row must not replace that anchor.
    if (low + 1 < rows.length && rowAt(low + 1)!.offsetTop - view.scrollTop <= 10) low++
    if (!navigating) {
      if (jump.current !== view.scrollTop) { setCurrent(low); jump.current = undefined }
    }
    anchor.current = capture(view)
    publishFinalPosition(anchor.current)
  }

  const selected = menu ? rows.slice(menu.first, menu.last + 1) : []
  const snippet = menu?.excerpt ?? selected.map(row => row.line).join('\n')
  function goTo(target: number, revealTarget = target) {
    if (rows[target] === undefined || !layer.current || !rowAt(revealTarget)) return
    setCurrent(target)
    const view = layer.current
    view.scrollTop = rowAt(revealTarget)!.offsetTop - 10
    jump.current = view.scrollTop
    remember(view, true)
  }
  function navigate(list: number[], dir: number, flash: 'paragraph' | 'change' | false = false) {
    if (!list.length) return
    const index = list.indexOf(current)
    const target = index >= 0 ? list[(index + dir + list.length) % list.length]
      : dir > 0 ? (list.find(i => i > current) ?? list[0])
        : (list.filter(i => i < current).at(-1) ?? list.at(-1)!)
    const unit = flash === 'change' ? rows[target]?.hunkIndex ?? undefined : undefined
    const revealTarget = unit === undefined ? target : rows.findIndex(row => row.hunkIndex === unit)
    goTo(target, revealTarget)
    if (flash) setPulse(previous => ({ row: target, unit, turn: (previous?.turn ?? 0) + 1 }))
  }
  function counter(list: number[]) {
    return (list.length ? Math.max(1, list.filter(i => i <= current).length) : 0) + ' / ' + list.length
  }
  const activeUnit = rows[current]?.hunkIndex ?? null
  const canDecideUnit = Boolean(paragraphReview && activeUnit !== null && !disabled && !actionableReview?.busy && !savingInline)
  const canDecideAll = Boolean(actionableReview && !disabled && !actionableReview.busy && !savingInline)
  const canEdit = Boolean(paragraphReview && actionableReview?.editLine && !disabled && !actionableReview.busy && !savingInline)
  function clearSavedInput() {
    const stored = storedDraft.current
    if (stored) discardInlineReviewDraft(stored.scope, stored.draft)
    storedDraft.current = undefined
    setRecoverableDraft(undefined)
  }
  function preserveInput(next: NonNullable<typeof editing>) {
    if (!recoveryScope) return
    if (next.text === next.original) { clearSavedInput(); return }
    const { before, after, line, original, text, caret } = next
    const slot = storedDraft.current?.scope === recoveryScope ? storedDraft.current.draft.slot : undefined
    storedDraft.current = { scope: recoveryScope, draft: writeInlineReviewDraft(recoveryScope, { before, after, line, original, text, caret }, slot) }
  }
  function restoreInput(draft: InlineReviewDraft) {
    if (!recoveryScope || !canEdit || !actionableReview || draft.before !== actionableReview.before || draft.after !== actionableReview.after) return false
    if (draft.document) {
      const fallback = reviewRangeEdit(draft.after.replace(/\r\n/g, '\n'), draft.text, draft.span)
      const edits = draft.edits ?? [fallback]
      if (!reviewDocumentEdits(draft.after, draft.text, edits)) return false
      const next = { before: draft.before, after: draft.after, text: draft.text, start: fallback.start, end: fallback.end, caret: Math.min(draft.caret, draft.text.length), edits }
      storedDraft.current = { scope: recoveryScope, draft }
      nativeDocumentChanged.current = true
      initialProxyValue.current = next.text
      documentInputRef.current = next
      documentSelection.current = { anchor: next.caret, focus: next.caret }
      setDocumentInput(next); setRecoverableDraft(undefined)
      return true
    }
    const index = rows.findIndex(row => row.kind !== 'removed' && row.newLine === draft.line + 1 && row.line === draft.original)
    if (index < 0) return false
    storedDraft.current = { scope: recoveryScope, draft }
    inlineAuthor.current = actionableReview.editLine
    editCancelled.current = false
    setCurrent(index)
    setEditing({ ...draft, index, caret: Math.min(draft.caret, draft.text.length) })
    setRecoverableDraft(undefined)
    if (layer.current && rowAt(index)) layer.current.scrollTop = Math.max(0, rowAt(index)!.offsetTop - 30)
    return true
  }
  useEffect(() => {
    if (!recoveryScope || editing || documentInput || savingInline || storedDraft.current) return
    const recovered = readInlineReviewDraft(recoveryScope)
    if (!recovered) { setRecoverableDraft(undefined); return }
    const { draft } = recovered
    const committed = draft.document ? { after: reviewDocumentEdits(draft.after, draft.text, draft.edits, draft.span)?.content } : editParagraphReview(draft.before, draft.after, draft.line, draft.original, draft.text)
    if (committed && (actionableReview?.after ?? currentValue) === committed.after) { discardInlineReviewDraft(recoveryScope, draft); setRecoverableDraft(undefined); return }
    if (recovered.sameTab && restoreInput(recovered.draft)) return
    setRecoverableDraft(recovered.draft)
    // Restoration is tied only to the exact approved before/after snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recoveryScope, rows, actionableReview, editing, documentInput, savingInline])
  function startEditing(index: number, clientX: number, clientY: number) {
    const row = rows[index]
    if (!canEdit || editing || documentInputRef.current || row.kind === 'removed' || !actionableReview?.editLine) return
    const range = document.caretRangeFromPoint?.(clientX, clientY)
    const text = rowAt(index)?.querySelector('.vl-text')?.firstChild
    const caret = range && range.startContainer === text ? Math.min(row.line.length, range.startOffset) : row.line.length
    inlineAuthor.current = actionableReview.editLine
    editCancelled.current = false
    nativeInlineChanged.current = false
    setEditing({ index, line: row.newLine - 1, original: row.line, text: row.line, caret, before: actionableReview.before, after: actionableReview.after })
  }
  async function commitEditing() {
    const editing = editingRef.current
    if (!editing || editCancelled.current || composing.current || editingBusy.current) return false
    if (editing.text === editing.original) { clearSavedInput(); setEditing(undefined); return true }
    if (!inlineAuthor.current) return false
    editingBusy.current = true
    setSavingInline(true)
    if (layer.current) { anchor.current = capture(layer.current); const next = editParagraphReview(editing.before, editing.after, editing.line, editing.original, editing.text); if (next?.before === next?.after) { finalContent.current = next?.after; publishFinalPosition(anchor.current) } }
    try {
      const save = inlineAuthor.current(editing.line, editing.original, editing.text)
      pendingSave.current = save
      if (await save) { clearSavedInput(); setEditing(undefined); return true }
      queuedHistory.current = undefined
      setNotice('保存未完成，输入仍保留。请重试或复制后取消。')
      return false
    } catch { setNotice('保存未完成，输入仍保留。请重试。'); return false }
    finally { pendingSave.current = undefined; editingBusy.current = false; setSavingInline(false) }
  }
  desktopSave.current = async () => composing.current ? false : pendingSave.current ? await pendingSave.current : documentInputRef.current ? await commitDocumentInput() : editing ? await commitEditing() : true
  async function deleteBoundary(backward: boolean) {
    const editing = editingRef.current
    if (!editing || !actionableReview?.editRange || editingBusy.current || composing.current) return
    const next = removeInlineBoundary(editing.after, editing.line, editing.original, editing.text, backward)
    if (!next) return
    editingBusy.current = true
    setSavingInline(true)
    if (layer.current) anchor.current = capture(layer.current)
    pendingCaret.current = next
    try {
      const save = actionableReview.editRange(editing.after, next.content, next.exact)
      pendingSave.current = save
      if (await save) { clearSavedInput(); setEditing(undefined); return }
      pendingCaret.current = undefined
      setNotice('保存未完成，输入仍保留。请重试。')
    } catch { pendingCaret.current = undefined; setNotice('保存未完成，输入仍保留。请重试。') }
    finally { pendingSave.current = undefined; editingBusy.current = false; setSavingInline(false) }
  }
  useLayoutEffect(() => {
    const target = pendingCaret.current
    if (!target || editing || savingInline) return
    if ((actionableReview?.after ?? currentValue) !== target.content) return
    pendingCaret.current = undefined
    if (!actionableReview) {
      const input = root.current?.querySelector<HTMLTextAreaElement>('.vl-body > textarea')
      if (input) { input.focus({ preventScroll: true }); input.setSelectionRange(target.caret, target.caret) }
      return
    }
    const prefix = target.content.slice(0, target.caret)
    const line = prefix.split(/\r?\n/).length - 1
    const index = rows.findIndex(row => row.kind !== 'removed' && row.newLine === line + 1)
    if (index < 0) return
    inlineAuthor.current = actionableReview.editLine
    editCancelled.current = false
    setCurrent(index)
    setEditing({ index, line, original: rows[index].line, text: rows[index].line, caret: prefix.length - (prefix.lastIndexOf('\n') + 1), before: actionableReview.before, after: actionableReview.after })
  }, [rows, actionableReview, currentValue, editing, savingInline])
  async function editSelectedText(start: number, end: number, replacement: string) {
    if (!actionableReview?.editRange || !canEdit || editing || documentInputRef.current || editingBusy.current || start === end && !replacement) return false
    const expected = actionableReview.after
    const next = expected.slice(0, start) + replacement + expected.slice(end)
    if (layer.current) anchor.current = capture(layer.current)
    editingBusy.current = true
    setSavingInline(true)
    try {
      if (await actionableReview.editRange(expected, next, { start, end, replacement })) {
        pendingCaret.current = { content: next, caret: start + replacement.length }
        window.getSelection()?.removeAllRanges()
        setPicked(undefined)
        return true
      }
      setNotice('正文已变化，未覆盖原文。请查看最新版本后重试。')
      return false
    } finally { editingBusy.current = false; setSavingInline(false) }
  }


  function clearSelectionPaint() {
    if (highlight.current && typeof CSS !== 'undefined' && CSS.highlights?.get('studio-document-selection') === highlight.current) CSS.highlights.delete('studio-document-selection')
    highlight.current = undefined
    highlightedEndpoints.current = undefined
  }
  useEffect(() => () => {
    if (highlight.current && typeof CSS !== 'undefined' && CSS.highlights?.get('studio-document-selection') === highlight.current) CSS.highlights.delete('studio-document-selection')
    if (selectionFrame.current !== undefined) cancelAnimationFrame(selectionFrame.current)
    if (previewFrame.current !== undefined) cancelAnimationFrame(previewFrame.current)
    if (proxyCommitTimer.current !== undefined) window.clearTimeout(proxyCommitTimer.current)
  }, [])

  function sourcePoint(offset: number) {
    let line = 0, hi = currentLineStarts.length
    while (line + 1 < hi) {
      const mid = (line + hi) >> 1
      if (currentLineStarts[mid] <= offset) line = mid
      else hi = mid
    }
    const index = currentRowIndices[line]
    const node = index !== undefined ? rowAt(index)?.querySelector('.vl-text')?.firstChild : undefined
    if (!node || node.nodeType !== Node.TEXT_NODE) return
    return { node, offset: Math.min(rows[index].line.length, Math.max(0, offset - currentLineStarts[line])), index }
  }
  function hideSelectionHandles() {
    if (selectionStartHandle.current) selectionStartHandle.current.hidden = true
    if (selectionEndHandle.current) selectionEndHandle.current.hidden = true
  }

  function paintSelectionHandle(handle: HTMLSpanElement | null, point: ReturnType<typeof sourcePoint>, end: boolean) {
    const view = layer.current
    if (!handle || !view) return
    const element = point && rowAt(point.index)
    if (!point || !element || element.offsetTop + element.offsetHeight < view.scrollTop || element.offsetTop > view.scrollTop + view.clientHeight) {
      handle.hidden = true; return
    }
    const range = document.createRange(); range.setStart(point.node, point.offset); range.collapse(true)
    const box = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : undefined
    const bounds = view.getBoundingClientRect()
    const location = box && visibleSelectionAnchor(box, { left: bounds.left, top: bounds.top, right: bounds.left + view.clientWidth, bottom: bounds.top + view.clientHeight }, end)
    if (!location) { handle.hidden = true; return }
    handle.style.left = (location.x + view.scrollLeft) + 'px'
    handle.style.top = (location.y + view.scrollTop) + 'px'
    handle.hidden = false
  }

  function paintDocumentSelection() {
    const proxy = documentProxy.current, active = documentInputRef.current
    if (!proxy || !active || proxy.value !== active.text || text !== active.text) { hideSelectionHandles(); return }
    const start = proxy.selectionStart, end = proxy.selectionEnd
    proxy.dataset.rangeSelected = String(start !== end && !composing.current)
    syncTextSelection()
    documentSelection.current = proxy.selectionDirection === 'backward' ? { anchor: end, focus: start } : { anchor: start, focus: end }
    const first = sourcePoint(start), last = start === end ? first : sourcePoint(end)
    if (typeof Highlight !== 'undefined' && typeof CSS !== 'undefined' && CSS.highlights) {
      // Register one document range at once, including offscreen text. The
      // highlight style applies only to current-side text (never red rows,
      // numbers or controls). Scrolling only relocates the two handles; it
      // must not discard and repopulate the highlighted selection.
      if (first && last && start !== end) {
        const previous = highlightedEndpoints.current
        if (previous?.first !== first.node || previous.last !== last.node || previous.start !== first.offset
          || previous.end !== last.offset || CSS.highlights.get('studio-document-selection') !== highlight.current) {
          const range = document.createRange()
          range.setStart(first.node, first.offset); range.setEnd(last.node, last.offset)
          const selection = new Highlight(range)
          highlight.current = selection
          highlightedEndpoints.current = { first: first.node, last: last.node, start: first.offset, end: last.offset }
          CSS.highlights.set('studio-document-selection', selection)
        }
        paintSelectionHandle(selectionStartHandle.current, first, false)
        paintSelectionHandle(selectionEndHandle.current, last, true)
      } else {
        clearSelectionPaint()
        hideSelectionHandles()
      }
      // Never clear native Selection after focusing the proxy: Chromium also
      // collapses the actual textarea selection, which breaks Ctrl+A/copy.
    } else {
      clearSelectionPaint()
      hideSelectionHandles()
      if (first && last && start !== end) {
        const range = document.createRange(); range.setStart(first.node, first.offset); range.setEnd(last.node, last.offset)
        const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range)
      }
    }
    const caret = root.current?.querySelector<HTMLElement>('.vl-document-caret')
    const point = start === end ? first : undefined
    if (caret && layer.current && point) {
      const range = document.createRange(); range.setStart(point.node, point.offset); range.collapse(true)
      const box = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : undefined
      const view = layer.current.getBoundingClientRect()
      if (box && box.height && box.bottom > view.top && box.top < view.bottom) {
        caret.style.left = (box.left - view.left + layer.current.scrollLeft) + 'px'
        caret.style.top = (box.top - view.top + layer.current.scrollTop) + 'px'
        caret.style.height = box.height + 'px'; caret.hidden = false
      } else caret.hidden = true
    } else if (caret) caret.hidden = true
  }
  function scheduleSelectionPaint() {
    if (selectionFrame.current !== undefined) cancelAnimationFrame(selectionFrame.current)
    selectionFrame.current = requestAnimationFrame(() => { selectionFrame.current = undefined; paintDocumentSelection() })
  }
  scheduleSelectionPaintRef.current = scheduleSelectionPaint
  function setDocumentRange(anchorOffset: number, focusOffset: number) {
    const proxy = documentProxy.current
    if (!proxy) return
    const start = Math.min(anchorOffset, focusOffset), end = Math.max(anchorOffset, focusOffset), direction = anchorOffset > focusOffset ? 'backward' : 'forward'
    proxy.dataset.rangeSelected = String(start !== end && !composing.current)
    if (proxy.selectionStart !== start || proxy.selectionEnd !== end || proxy.selectionDirection !== direction) proxy.setSelectionRange(start, end, direction)
    documentSelection.current = { anchor: anchorOffset, focus: focusOffset }
    paintDocumentSelection()
  }
  function beginSelectionHandle(event: ReactPointerEvent<HTMLSpanElement>, end: boolean) {
    const proxy = documentProxy.current
    if (!proxy || event.button !== 0 || proxy.selectionStart === proxy.selectionEnd) return
    event.preventDefault(); event.stopPropagation()
    selectionHandleDrag.current = { pointerId: event.pointerId, other: end ? proxy.selectionStart : proxy.selectionEnd }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveSelectionHandle(event: ReactPointerEvent<HTMLSpanElement>) {
    const drag = selectionHandleDrag.current, active = documentInputRef.current, view = layer.current
    if (!drag || drag.pointerId !== event.pointerId || !active || !view) return
    event.preventDefault(); event.stopPropagation()
    const bounds = view.getBoundingClientRect()
    const x = Math.max(bounds.left + 1, Math.min(bounds.left + view.clientWidth - 1, event.clientX))
    const y = Math.max(bounds.top + 1, Math.min(bounds.top + view.clientHeight - 1, event.clientY))
    const handles = [selectionStartHandle.current, selectionEndHandle.current]
    handles.forEach(handle => { if (handle) handle.style.pointerEvents = 'none' })
    let position: { node: Node; offset: number } | undefined
    try {
      const range = document.caretRangeFromPoint?.(x, y)
      if (range) position = { node: range.startContainer, offset: range.startOffset }
      else {
        const caret = (document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }).caretPositionFromPoint?.(x, y)
        if (caret) position = { node: caret.offsetNode, offset: caret.offset }
      }
    } finally { handles.forEach(handle => { if (handle) handle.style.pointerEvents = '' }) }
    if (!position) return
    const node = position.node
    const row = node.parentElement?.closest<HTMLElement>('[data-row-index]')
    const index = Number(row?.dataset.rowIndex)
    const selectedRow = rows[index]
    if (!row || !view.contains(row) || !selectedRow || selectedRow.kind === 'removed' || row.querySelector('.vl-text')?.firstChild !== node) return
    const offset = (reviewLineStarts(active.text)[selectedRow.newLine - 1] ?? 0) + Math.min(selectedRow.line.length, position.offset)
    if (offset === drag.other) return
    setDocumentRange(drag.other, offset)
  }

  function endSelectionHandle(event: ReactPointerEvent<HTMLSpanElement>) {
    if (selectionHandleDrag.current?.pointerId !== event.pointerId) return
    event.stopPropagation()
    selectionHandleDrag.current = undefined
  }

  function activateDocumentSelection(anchorOffset: number, focusOffset: number) {
    if (!canEdit || !actionableReview?.editRange || editingBusy.current) return false
    const source = actionableReview.after
    if (documentInputRef.current) { setDocumentRange(anchorOffset, focusOffset); return true }
    const normalized = source.replace(/\r\n/g, '\n')
    anchorOffset = Math.min(normalized.length, source.slice(0, anchorOffset).replace(/\r\n/g, '\n').length)
    focusOffset = Math.min(normalized.length, source.slice(0, focusOffset).replace(/\r\n/g, '\n').length)
    const active = { before: actionableReview.before, after: source, text: normalized, start: Math.min(anchorOffset, focusOffset), end: Math.max(anchorOffset, focusOffset), caret: focusOffset }
    if (typeof Highlight !== 'undefined') window.getSelection()?.removeAllRanges()
    documentSelection.current = { anchor: anchorOffset, focus: focusOffset }
    nativeDocumentChanged.current = false
    initialProxyValue.current = active.text
    documentInputRef.current = active; setDocumentInput(active)
    return true
  }
  function requestDocumentSelection(anchorOffset: number, focusOffset: number, knownLatest?: string) {
    const editing = editingRef.current
    if (!editing) return activateDocumentSelection(anchorOffset, focusOffset)
    if (composing.current || editingBusy.current || !canEdit || !actionableReview?.editRange) return false
    if (editing.text === editing.original) {
      clearSavedInput()
      setEditing(undefined)
      return activateDocumentSelection(anchorOffset, focusOffset)
    }
    const latest = knownLatest ?? editParagraphReview(editing.before, editing.after, editing.line, editing.original, editing.text)?.after
    if (editing.text !== editing.original && anchorOffset === 0 && latest !== undefined && focusOffset === latest.length) {
      // Ctrl+A includes characters still in the native inline draft immediately;
      // no network round-trip is required merely to select/copy them.
      const text = latest.replace(/\r\n/g, '\n')
      const previous = editing.after.replace(/\r\n/g, '\n')
      const start = reviewLineStarts(previous)[editing.line] ?? 0
      const next = { before: editing.before, after: editing.after, text, start, end: start + editing.original.length, caret: text.length, edits: [{ start, end: start + editing.original.length, replacement: editing.text }] }
      if (recoveryScope) {
        const slot = storedDraft.current?.scope === recoveryScope ? storedDraft.current.draft.slot : undefined
        storedDraft.current = { scope: recoveryScope, draft: writeInlineReviewDraft(recoveryScope, { before: next.before, after: next.after,
          line: 0, original: next.after, text, caret: text.length, document: true, span: { start: next.start, end: next.end }, edits: next.edits }, slot) }
      }
      editCancelled.current = true; setEditing(undefined)
      nativeDocumentChanged.current = true
      transferredInline.current = { original: previous, text, undone: false }
      documentSelection.current = { anchor: 0, focus: text.length }
      initialProxyValue.current = next.text
      documentInputRef.current = next; setDocumentInput(next)
      return true
    }
    pendingSelection.current = { anchor: anchorOffset, focus: focusOffset }
    void commitEditing().then(ok => { if (!ok) pendingSelection.current = undefined })
    return true
  }
  const documentSelecting = Boolean(documentInput)
  useLayoutEffect(() => {
    if (!documentSelecting || !documentProxy.current) return
    const selection = documentSelection.current
    documentProxy.current.focus({ preventScroll: true })
    if (selection) setDocumentRange(selection.anchor, selection.focus)
    // Only opening the selection sets native focus and range.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentSelecting])
  useLayoutEffect(() => {
    if (documentInput) scheduleSelectionPaint()
    // Redrawn rows need fresh range endpoints, not the prior DOM nodes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, documentInput])
  useLayoutEffect(() => {
    if (!documentSelecting || !layer.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => scheduleSelectionPaintRef.current())
    observer.observe(layer.current)
    return () => observer.disconnect()
  }, [documentSelecting])
  useLayoutEffect(() => {
    const selected = pendingSelection.current
    if (!selected || editing || savingInline || !actionableReview) return
    pendingSelection.current = undefined
    activateDocumentSelection(Math.min(selected.anchor, actionableReview.after.length), Math.min(selected.focus, actionableReview.after.length))
    // The selection is queued after exact inline save completes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, savingInline, actionableReview])

  function closeDocumentInput() {
    clearSelectionPaint()
    if (previewFrame.current !== undefined) { cancelAnimationFrame(previewFrame.current); previewFrame.current = undefined }
    if (proxyCommitTimer.current !== undefined) { window.clearTimeout(proxyCommitTimer.current); proxyCommitTimer.current = undefined }
    documentInputRef.current = undefined; documentSelection.current = undefined; transferredInline.current = undefined; proxyEditBefore.current = undefined; setDocumentInput(undefined)
    window.getSelection()?.removeAllRanges()
  }
  function captureProxyEditRange(input: HTMLTextAreaElement) {
    const active = documentInputRef.current
    if (active) proxyEditBefore.current = { value: input.value, start: input.selectionStart, end: input.selectionEnd }
  }
  function updateDocumentInput(input: HTMLTextAreaElement) {
    const previous = documentInputRef.current
    if (!previous) return
    const captured = proxyEditBefore.current
    proxyEditBefore.current = undefined
    let selection = captured?.value === previous.text ? captured : undefined
    // Native Backspace/Delete with a collapsed selection removes characters
    // around the caret (including multi-unit graphemes). Verify that exact
    // deletion instead of choosing the wrong duplicate via a text-only diff.
    const removed = previous.text.length - input.value.length
    if (removed > 0 && (!selection || selection.start === selection.end)) {
      const caret = input.selectionStart
      if (previous.text.slice(0, caret) + previous.text.slice(caret + removed) === input.value)
        selection = { value: previous.text, start: caret, end: caret + removed }
    }
    const inserted = input.value.length - previous.text.length
    if (inserted > 0 && (!selection || selection.start === selection.end)) {
      const start = input.selectionStart - inserted
      if (start >= 0 && previous.text.slice(0, start) + input.value.slice(start, start + inserted) + previous.text.slice(start) === input.value)
        selection = { value: previous.text, start, end: start }
    }
    const step = reviewRangeEdit(previous.text, input.value, selection)
    const prior = previous.edits ?? (previous.text === previous.after.replace(/\r\n/g, '\n') ? [] :
      [reviewRangeEdit(previous.after.replace(/\r\n/g, '\n'), previous.text, previous)])
    const edits = previous.text === input.value ? prior : [...prior, step]
    const next = { ...previous, text: input.value, caret: input.selectionEnd, edits }
    nativeDocumentChanged.current = true
    documentInputRef.current = next
    if (recoveryScope && next.text !== next.after.replace(/\r\n/g, '\n')) {
      const slot = storedDraft.current?.scope === recoveryScope ? storedDraft.current.draft.slot : undefined
      storedDraft.current = { scope: recoveryScope, draft: writeInlineReviewDraft(recoveryScope, { before: next.before, after: next.after,
        line: 0, original: next.after, text: next.text, caret: next.caret, document: true, span: { start: next.start, end: next.end }, edits: next.edits }, slot) }
    } else if (next.text === next.after.replace(/\r\n/g, '\n')) clearSavedInput()
    if (previewFrame.current === undefined) previewFrame.current = requestAnimationFrame(() => { previewFrame.current = undefined; setDocumentInput(documentInputRef.current) })
    scheduleDocumentCommit()
  }
  const documentCommitRef = useRef<() => Promise<boolean>>(async () => false)
  documentCommitRef.current = () => commitDocumentInput(true)
  function scheduleDocumentCommit() {
    if (proxyCommitTimer.current !== undefined) window.clearTimeout(proxyCommitTimer.current)
    if (!composing.current) proxyCommitTimer.current = window.setTimeout(() => { proxyCommitTimer.current = undefined; void documentCommitRef.current() }, 650)
  }
  async function commitDocumentInput(restoreCaret = false) {
    const active = documentInputRef.current
    if (!active || composing.current || editingBusy.current) return false
    if (active.text === active.after.replace(/\r\n/g, '\n')) { if (!restoreCaret) closeDocumentInput(); return true }
    if (!actionableReview?.editRange || actionableReview.after !== active.after || actionableReview.before !== active.before) {
      setNotice('正文已变化，未覆盖原文。输入仍保留。'); return false
    }
    editingBusy.current = true; setSavingInline(true)
    if (layer.current) anchor.current = capture(layer.current)
    try {
      const edit = reviewDocumentEdits(active.after, active.text, active.edits, active)
      if (!edit) { setNotice('输入仍保留。请复制后重试。'); return false }
      const save = actionableReview.editRange(active.after, edit.content, edit.edits.length === 1 ? edit.edits[0] : edit.edits)
      pendingSave.current = save
      if (!await save) { queuedHistory.current = undefined; setNotice('保存未完成，输入仍保留。请重试。'); return false }
      if (restoreCaret) pendingCaret.current = { content: edit.content, caret: active.caret }
      clearSavedInput(); closeDocumentInput(); return true
    } catch { queuedHistory.current = undefined; setNotice('保存未完成，输入仍保留。请重试。'); return false }
    finally { pendingSave.current = undefined; editingBusy.current = false; setSavingInline(false) }
  }
  function selectAllDocument() {
    if (documentInputRef.current) { setDocumentRange(0, documentInputRef.current.text.length); return true }
    const editing = editingRef.current
    if (!editing || editing.text === editing.original) {
      const source = editing?.after ?? actionableReview?.after
      return source !== undefined && requestDocumentSelection(0, source.length)
    }
    // The inline textarea owns exactly one current-side line. Splice that
    // live change into the normalized source without diffing the chapter.
    const previous = editing.after.replace(/\r\n/g, '\n')
    const starts = reviewLineStarts(previous)
    const begin = starts[editing.line], end = (starts[editing.line + 1] ?? previous.length + 1) - 1
    const latest = begin !== undefined && previous.slice(begin, end) === editing.original
      ? previous.slice(0, begin) + editing.text + previous.slice(end)
      : editParagraphReview(editing.before, editing.after, editing.line, editing.original, editing.text)?.after
    return latest !== undefined && requestDocumentSelection(0, latest.length, latest)
  }
  function finishInlineDrag(clientX: number, clientY: number) {
    const editing = editingRef.current
    const initial = inlinePointer.current
    inlinePointer.current = undefined
    const input = inlineEditor.current
    if (!initial || !editing || !input || Math.hypot(clientX - initial.x, clientY - initial.y) < 5) return false
    const target = document.elementFromPoint?.(clientX, clientY)?.closest<HTMLElement>('[data-row-index]')
    const index = Number(target?.dataset.rowIndex)
    if (!Number.isInteger(index) || index === editing.index || !rows[index] || rows[index].kind === 'removed') return false
    const actual = editParagraphReview(editing.before, editing.after, editing.line, editing.original, editing.text)?.after
    if (actual === undefined) return false
    const starts = reviewLineStarts(actual)
    const anchorLocal = input.selectionDirection === 'backward' ? input.selectionEnd : input.selectionStart
    const anchor = (starts[editing.line] ?? 0) + anchorLocal
    const addedLines = editing.text.split('\n').length - 1
    const line = rows[index].newLine - 1 + (index > editing.index ? addedLines : 0)
    const range = document.caretRangeFromPoint?.(clientX, clientY)
    const textNode = rowAt(index)?.querySelector('.vl-text')?.firstChild
    const local = range && range.startContainer === textNode ? Math.min(rows[index].line.length, range.startOffset) : 0
    return requestDocumentSelection(anchor, (starts[line] ?? 0) + local)
  }
  function shiftInlineRange(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    const editing = editingRef.current
    if (!editing || !event.shiftKey || event.altKey || event.nativeEvent.isComposing || composing.current) return false
    const input = event.currentTarget, start = input.selectionStart, end = input.selectionEnd
    const anchorLocal = input.selectionDirection === 'backward' ? end : start
    const focusLocal = input.selectionDirection === 'backward' ? start : end
    const expected = editParagraphReview(editing.before, editing.after, editing.line, editing.original, editing.text)?.after
    if (expected === undefined) return false
    const offset = reviewLineStarts(expected)[editing.line] ?? 0
    let focus: number | undefined
    if (event.ctrlKey || event.metaKey) {
      if (event.key === 'Home') focus = 0
      else if (event.key === 'End') focus = expected.length
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowUp') && focusLocal === 0 && offset > 0) focus = offset - 1
    else if ((event.key === 'ArrowRight' || event.key === 'ArrowDown') && focusLocal === input.value.length && offset + focusLocal < expected.length) focus = offset + focusLocal + 1
    if (focus === undefined) return false
    if (!requestDocumentSelection(offset + anchorLocal, focus)) return false
    event.preventDefault(); event.stopPropagation(); return true
  }
  function historyShortcut(event: ReactKeyboardEvent) {
    const editing = editingRef.current
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.nativeEvent.isComposing || composing.current || event.keyCode === 229 || event.repeat) return false
    const key = event.key.toLowerCase(), redo = key === 'y' || (key === 'z' && event.shiftKey)
    if (key !== 'z' && key !== 'y') return false
    const transfer = transferredInline.current, proxy = documentProxy.current
    if (transfer && proxy && event.target === proxy && !editingBusy.current &&
      (redo && transfer.undone && proxy.value === transfer.original || !redo && !transfer.undone && proxy.value === transfer.text)) {
      event.preventDefault(); event.stopPropagation()
      proxy.value = redo ? transfer.text : transfer.original
      transfer.undone = !redo
      proxy.setSelectionRange(0, proxy.value.length)
      updateDocumentInput(proxy); return true
    }
    const h = actionableReview ?? actions.editHistory
    const callback = redo ? h?.redo : h?.undo
    if (editingBusy.current && !redo) {
      const active = documentInputRef.current
      const after = active ? reviewDocumentEdits(active.after, active.text, active.edits, active)?.content : editing ? editParagraphReview(editing.before, editing.after, editing.line, editing.original, editing.text)?.after : undefined
      if (after !== undefined) { event.preventDefault(); event.stopPropagation(); queuedHistory.current = { redo, after }; return true }
    }
    if (!(redo ? h?.canRedo : h?.canUndo) || !callback || editingBusy.current || disabled || actionableReview?.busy) return false
    const input = event.target instanceof HTMLTextAreaElement ? event.target : undefined
    if (input === inlineEditor.current && editing && (editing.text !== editing.original || redo && nativeInlineChanged.current)) return false
    if (input === documentProxy.current && documentInputRef.current && (documentInputRef.current.text !== documentInputRef.current.after.replace(/\r\n/g, '\n') || redo && nativeDocumentChanged.current)) return false
    if (input && input !== inlineEditor.current && input !== documentProxy.current && input.value !== value.replace(/\r\n/g, '\n')) return false
    event.preventDefault(); event.stopPropagation()
    if (editing) { editCancelled.current = true; setEditing(undefined) }
    if (documentInputRef.current) closeDocumentInput()
    if (!review && input && input !== inlineEditor.current && input !== documentProxy.current) { setPlainFocused(false); input.blur() }
    if (root.current?.tabIndex === 0) root.current.focus({ preventScroll: true })
    if (review && layer.current) anchor.current = capture(layer.current)
    void callback().then(ok => {
      if (ok && root.current && (document.activeElement === root.current || document.activeElement === document.body)) {
        const input = root.current.querySelector<HTMLTextAreaElement>('.vl-body > textarea:not(.vl-document-proxy)')
        if (input && !root.current.dataset.review?.includes('true')) input.focus({ preventScroll: true })
      }
    })
    return true
  }

  useEffect(() => {
    const queued = queuedHistory.current
    if (!queued || savingInline || documentInput || actionableReview?.busy) return
    const latest = actionableReview?.after ?? currentValue
    if (latest !== queued.after) { queuedHistory.current = undefined; return }
    const h = actionableReview ?? actions.editHistory
    const callback = queued.redo ? h?.redo : h?.undo
    if (!callback || !(queued.redo ? h?.canRedo : h?.canUndo)) return
    queuedHistory.current = undefined; pendingCaret.current = undefined
    if (editing) { editCancelled.current = true; setEditing(undefined) }
    root.current?.focus({ preventScroll: true })
    void callback()
    // A key pressed while saving applies only after that exact receipt.
  }, [savingInline, documentInput, actionableReview, actions.editHistory, currentValue, editing])

  function selectedAuthorOffsets() {
    if (documentInputRef.current && documentProxy.current && documentProxy.current.selectionStart !== documentProxy.current.selectionEnd) return { start: documentProxy.current.selectionStart, end: documentProxy.current.selectionEnd }
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount || !layer.current?.contains(selection.anchorNode) ||
      !layer.current.contains(selection.focusNode)) return
    const range = selection.getRangeAt(0)
    const starts = reviewLineStarts(actionableReview?.after ?? '')
    let start: number | undefined, end: number | undefined
    for (const [i, row] of rows.entries()) {
      if (row.kind === 'removed') continue
      const offset = starts[row.newLine - 1] ?? 0
      const node = rowAt(i)?.querySelector('.vl-text')?.firstChild
      if (node && node.nodeType === Node.TEXT_NODE && range.intersectsNode(node)) {
        const first = range.startContainer === node ? Math.min(row.line.length, range.startOffset) : 0
        const last = range.endContainer === node ? Math.min(row.line.length, range.endOffset) : row.line.length
        if (start === undefined) start = offset + first
        end = offset + last
      }
    }
    if (start !== undefined && end !== undefined && end > start) return { start, end, backward: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset }
  }

  useEffect(() => {
    if (!canEdit || !actionableReview?.editRange || editing || documentInput) return
    function deleteSelection(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
        !['Backspace', 'Delete'].includes(event.key) || document.querySelector('[aria-modal="true"]') ||
        (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('textarea,input,select')))) return
      const range = selectedAuthorOffsets()
      if (!range) return
      event.preventDefault(); event.stopPropagation()
      void editSelectedText(range.start, range.end, '')
    }
    window.addEventListener('keydown', deleteSelection)
    return () => window.removeEventListener('keydown', deleteSelection)
    // The row mapping and callback are bound to the exact current review.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, actionableReview, canEdit, editing, documentInput])
  function prepareDecision(accept: boolean, unit?: number) {
    if (!actionableReview || !layer.current) return
    anchor.current = capture(layer.current)
    if (unit === undefined) finalContent.current = accept ? actionableReview.after : actionableReview.before
    else {
      const decision = accept ? 'accept' : 'reject'
      const next = validateReviewAlignment(actionableReview.alignment, actionableReview.before, actionableReview.after) ? resolveAlignedReview(actionableReview.alignment, unit, decision) : resolveParagraphReview(actionableReview.before, actionableReview.after, unit, decision)
      finalContent.current = next && next.before === next.after ? next.after : undefined
    }
    publishFinalPosition(anchor.current)
  }
  function queueAfterAuthorSave(accept: boolean, unit?: number) {
    const editing = editingRef.current
    const document = documentInputRef.current
    if (document) {
      if (editingBusy.current || composing.current) return true
      if (document.text === document.after.replace(/\r\n/g, '\n')) { closeDocumentInput(); return false }
      const row = unit === undefined ? undefined : rows.findIndex(item => item.hunkIndex === unit && item.unitAnchor)
      const resolved = reviewDocumentEdits(document.after, document.text, document.edits, document)
      if (!resolved) { setNotice('输入仍保留。请复制后重试。'); return true }
      queuedDecision.current = { rows, row, accept, expectedAfter: resolved.content }
      void commitDocumentInput().then(ok => { if (!ok) queuedDecision.current = undefined })
      return true
    }
    if (!editing) return false
    if (editingBusy.current) return true
    if (editing.text === editing.original) { clearSavedInput(); setEditing(undefined); return false }
    const next = editParagraphReview(editing.before, editing.after, editing.line, editing.original, editing.text)
    if (!next || composing.current) return true
    const row = unit === undefined ? undefined : rows.findIndex(item => item.hunkIndex === unit && item.unitAnchor)
    queuedDecision.current = { rows, row, accept, expectedAfter: next.after }
    void commitEditing().then(ok => { if (!ok) queuedDecision.current = undefined })
    return true
  }
  function decide(unit: number, accept: boolean) {
    if (!canDecideAll || !paragraphReview) return
    if (queueAfterAuthorSave(accept, unit)) return
    prepareDecision(accept, unit)
    if (accept) actionableReview?.acceptUnit?.(unit)
    else actionableReview?.rejectUnit?.(unit)
  }
  function decideAll(accept: boolean) {
    if (!canDecideAll) return
    if (queueAfterAuthorSave(accept)) return
    prepareDecision(accept)
    if (accept) actionableReview?.accept()
    else actionableReview?.reject()
  }
  useEffect(() => {
    const queued = queuedDecision.current
    if (!queued || editing || documentInput || savingInline || actionableReview?.busy) return
    queuedDecision.current = undefined
    if (!actionableReview) return
    if (actionableReview.after !== queued.expectedAfter) {
      setNotice('内容已变化，请重新选择需要处理的段落。')
      return
    }
    if (queued.row === undefined) { decideAll(queued.accept); return }
    const index = rowMapper(queued.rows, rows)(queued.row)
    const unit = index === undefined ? null : rows[index]?.hunkIndex
    if (unit === null || unit === undefined) return
    decide(unit, queued.accept)
    // Only complete the queued decision against the newly confirmed version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, actionableReview, editing, documentInput, savingInline])
  function reviewKey(e: ReactKeyboardEvent) {
    if (historyShortcut(e)) return
    if (review && canEdit && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a' && !e.nativeEvent.isComposing && !composing.current) {
      if (selectAllDocument()) { e.preventDefault(); e.stopPropagation(); return }
    }
    if (!review || actions.hideBar || menu || !scopedShortcutEvent(e.nativeEvent)) return
    const chord=shortcutChord(e.nativeEvent)
    if (!chord) return
    const id=(['reviewPrevChange','reviewNextChange','reviewPrevParagraph','reviewNextParagraph','reviewAccept','reviewReject','reviewAcceptAll','reviewRejectAll'] as const).find(id=>bindings.key(id)===chord)
    if (!id || (!id.startsWith('reviewPrev') && !id.startsWith('reviewNext') && (!paragraphReview || !canDecideAll))) return
    e.preventDefault(); e.stopPropagation()
    if(id==='reviewPrevChange'||id==='reviewNextChange') navigate(changes,id==='reviewPrevChange'?-1:1,'change')
    else if(id==='reviewPrevParagraph'||id==='reviewNextParagraph') navigate(paragraphs,id==='reviewPrevParagraph'?-1:1,'paragraph')
    else if(id==='reviewAcceptAll') decideAll(true)
    else if(id==='reviewRejectAll') decideAll(false)
    else if(canDecideUnit && activeUnit!==null) decide(activeUnit,id==='reviewAccept')

  }
  const rowDispatch = useRef<RowDispatch>({ open, wheel: () => undefined, decide: () => undefined })
  rowDispatch.current = {
    open,
    wheel: delta => { const input = root.current?.querySelector('textarea'); if (!review && input) input.scrollTop += delta },
    decide: (index, unit, accept) => { setCurrent(index); decide(unit, accept) },
  }
  return <div className="vl-root" ref={root} tabIndex={review ? 0 : undefined} onKeyDown={reviewKey} data-paragraph-review={paragraphReview || undefined} data-menu-open={Boolean(menu)} data-row-picked={picked !== undefined || undefined} data-menu-selection={menu?.excerpt !== undefined || undefined} aria-busy={savingInline || actionableReview?.busy || undefined}
    onFocusCapture={event => { if (event.target instanceof HTMLTextAreaElement && !review && event.target !== inlineEditor.current) setPlainFocused(true) }}
    onBlurCapture={event => { if (event.target instanceof HTMLTextAreaElement && event.target !== inlineEditor.current) setPlainFocused(false) }}
    onSelectCapture={syncTextSelection}
    onPointerDownCapture={e => {
      menuPointerSelection.current = undefined
      const button = (e.target as Element).closest('.vl-number button')
      const index = Number(button?.closest<HTMLElement>('.vl-row')?.dataset.rowIndex)
      if (e.button === 0 && button && Number.isInteger(index)) menuPointerSelection.current = { index, range: selectionRange() }
    }}
    onPointerCancelCapture={() => { menuPointerSelection.current = undefined }}
    onPointerOver={e => {
      syncTextSelection()
      const target = e.target as Element, row = target.closest<HTMLElement>('.vl-row')
      if (row && root.current) {
        root.current.dataset.rowHover = 'true'
        if (target.closest('.vl-number')) row.dataset.numberHover = 'true'
      }
    }}
    onPointerOut={e => {
      const target = e.target as Element, next = e.relatedTarget instanceof Element ? e.relatedTarget : null
      const row = target.closest<HTMLElement>('.vl-row')
      if (row && (next?.closest('.vl-row') !== row || !next?.closest('.vl-number'))) delete row.dataset.numberHover
      if (root.current && (!next || !root.current.contains(next) || !next.closest('.vl-row'))) delete root.current.dataset.rowHover
    }}
    onPointerUp={e => {
      if (finishInlineDrag(e.clientX, e.clientY)) return
      if (!(e.target as Element).closest('button,.vl-menu,.vl-document-proxy')) {
        const selection = selectedAuthorOffsets()
        if (review && canEdit && selection && !editing && !documentInputRef.current) {
          activateDocumentSelection('backward' in selection && selection.backward ? selection.end : selection.start, 'backward' in selection && selection.backward ? selection.start : selection.end)
          return
        }
        setPicked(selectionRange()?.last)
        const row = (e.target as Element).closest<HTMLElement>('[data-row-index]')
        if (review && row && !selectionRange() && !(e.target as Element).closest('textarea')) {
          const index = Number(row.dataset.rowIndex)
          setCurrent(index)
          if (canEdit && (e.target as Element).closest('.vl-text') && rows[index]?.kind !== 'removed') { focusAfterTouch.current = e.pointerType === 'touch'; startEditing(index, e.clientX, e.clientY) }
          else root.current?.focus({ preventScroll: true })
        }
      }
    }}
    onKeyUp={e => { if (e.target instanceof HTMLTextAreaElement) setPicked(selectionRange()?.last) }} data-review={reviewing} onInput={e => {
    if (e.target instanceof HTMLTextAreaElement && e.target !== inlineEditor.current && e.target !== documentProxy.current) { setLocal(e.target.value); setMenu(undefined) }
  }} onScrollCapture={e => {
    if (e.target === layer.current || e.target instanceof HTMLTextAreaElement) setMenu(undefined)
    if (e.target instanceof HTMLTextAreaElement && e.target !== documentProxy.current && layer.current && !review) layer.current.scrollTop = e.target.scrollTop
  }}>
    {review && actions.summary && createPortal(<>
      <span>+{rows.filter(row => row.kind === 'added').length}</span>
      <span>-{rows.filter(row => row.kind === 'removed').length}</span>
    </>, actions.summary)}
    {viewingHistory && history && <div className="vl-diff-switch">
      <button type="button" onClick={() => { setDismissedHistory(history.id); history.dismiss?.() }}>当前正文</button>
      <span>仅查看，不改变当前稿件</span>
    </div>}
    <div className="vl-body">
      {children}
      <div ref={layer} className={'vl-lines ' + className} data-mobile-manuscript={onReviewScroll ? true : undefined} onScroll={e => { if (review) { remember(e.currentTarget); onReviewScroll?.(e.currentTarget.scrollTop); if (documentInputRef.current) scheduleSelectionPaint() } }}>
        {rows.map((row, index) => <ReviewRow key={index} row={row} index={index} reviewing={reviewing} editable={canEdit} disabled={disabled}
          menuOpen={menu?.index === index} picked={!menu && picked === index}
          flash={pulse && (pulse.unit !== undefined ? row.hunkIndex === pulse.unit : pulse.row === index) ? pulse.turn % 2 ? "odd" : "even" : undefined}
          unitAction={paragraphReview && row.unitAnchor && row.hunkIndex !== null} unitCurrent={paragraphReview && activeUnit !== null && row.hunkIndex === activeUnit}
          canDecide={canDecideAll} dispatch={rowDispatch}
          editor={editing?.index === index ? <textarea
            ref={inlineEditor} aria-label={'编辑第 ' + row.number + ' 行'} className="vl-inline-editor" defaultValue={editing.text} readOnly={savingInline} aria-busy={savingInline || undefined}
            onPointerDown={event => { inlinePointer.current = { x: event.clientX, y: event.clientY } }}
            onChange={event => { nativeInlineChanged.current = true; const next = { ...(editingRef.current ?? editing), text: event.target.value, caret: event.target.selectionStart }; editingRef.current = next; preserveInput(next) }}
            onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
            onBlur={() => void commitEditing()} onKeyDown={event => {
              if (event.nativeEvent.isComposing || composing.current) return
              if (shiftInlineRange(event)) return
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); editCancelled.current = true; clearSavedInput(); setEditing(undefined); root.current?.focus({ preventScroll: true }) }
              else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void commitEditing() }
              else if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.currentTarget.selectionStart === event.currentTarget.selectionEnd && ((event.key === 'Backspace' && event.currentTarget.selectionStart === 0) || (event.key === 'Delete' && event.currentTarget.selectionEnd === event.currentTarget.value.length))) {
                event.preventDefault(); event.stopPropagation(); void deleteBoundary(event.key === 'Backspace')
              }
            }} /> : undefined} />)}
        {documentInput && <>
          <span className="vl-document-caret" aria-hidden="true" hidden />
          <span ref={selectionStartHandle} className="vl-selection-anchor" data-edge="start" aria-hidden="true" hidden
            onPointerDown={event => beginSelectionHandle(event, false)} onPointerMove={moveSelectionHandle} onPointerUp={endSelectionHandle}
            onPointerCancel={endSelectionHandle} onLostPointerCapture={endSelectionHandle} />
          <span ref={selectionEndHandle} className="vl-selection-anchor" data-edge="end" aria-hidden="true" hidden
            onPointerDown={event => beginSelectionHandle(event, true)} onPointerMove={moveSelectionHandle} onPointerUp={endSelectionHandle}
            onPointerCancel={endSelectionHandle} onLostPointerCapture={endSelectionHandle} />
        </>}
      </div>
      {documentInput && <textarea ref={documentProxy} className="vl-document-proxy" aria-label="编辑整篇正文" tabIndex={-1} wrap="off" defaultValue={initialProxyValue.current} readOnly={savingInline}
        onBeforeInput={event => captureProxyEditRange(event.currentTarget)} onPaste={event => captureProxyEditRange(event.currentTarget)} onCut={event => captureProxyEditRange(event.currentTarget)}
        onChange={event => updateDocumentInput(event.currentTarget)} onSelect={scheduleSelectionPaint}
        onCompositionStart={event => { composing.current = true; event.currentTarget.dataset.rangeSelected = 'false' }} onCompositionEnd={() => { composing.current = false; scheduleSelectionPaint(); scheduleDocumentCommit() }}
        onBlur={() => { if (!editingBusy.current) void commitDocumentInput() }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || composing.current) return
          if (event.key === 'Backspace' || event.key === 'Delete') captureProxyEditRange(event.currentTarget)
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); clearSavedInput(); closeDocumentInput(); root.current?.focus({ preventScroll: true }) }
          else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void commitDocumentInput(true) }
        }} />}
    </div>
    {menu && selected.length > 0 && !disabled && <div className="vl-menu studio-popover-glass" style={{
      top: menu.top, left: menu.left, transform: menu.above ? 'translateY(-100%)' : undefined,
      maxHeight: menu.above ? menu.top : `calc(100% - ${menu.top}px)`,
    }} onMouseDown={e => e.preventDefault()}>
      <div className="vl-excerpt">
        {menu.excerpt !== undefined ? <div>
          <span>{menu.sourceSpans?.map(span => (span.side === 'before' ? '删除前 · ' : '') + '第 ' + span.startLine + (span.startLine !== span.endLine ? '-' + span.endLine : '') + ' 行').join(' · ')}</span>
          <p>{snippet}</p>
        </div> : selected.map((row, i) => <div key={i}>
          <span>{row.kind === 'removed' ? '删除前 · ' : ''}{row.paragraph !== null && `第 ${row.paragraph} 段 · `}第 {row.number} 行</span>
          <p>{row.line.trim() ? row.line : '空行'}</p>
        </div>)}
      </div>
      <hr />
      <button type="button" disabled={viewingHistory || !snippet.trim() || !onAdd} onClick={() => {
        onAdd?.(quotedMenuRange(menu, selected, snippet))
        setMenu(undefined)
      }}><Plus size={17} />添加到输入框</button>
      <hr />
      <button type="button" onClick={async () => {
        setMenu(undefined)
        setNotice(await copyToClipboard(snippet) ? '已复制' : '复制失败，请手动复制')
      }}><Copy size={16} />{menu.excerpt ? '复制所选文本' : '复制行'}</button>
    </div>}
    {recoverableDraft && !editing && <div className="vl-draft-recovery" role="status">
      <span>有一份尚未保存的输入。</span>
      {canEdit && actionableReview?.before === recoverableDraft.before && actionableReview.after === recoverableDraft.after && <button type="button" onClick={() => restoreInput(recoverableDraft)}>恢复输入</button>}
      <button type="button" onClick={async () => { setNotice(await copyToClipboard(recoverableDraft.text) ? '未保存输入已复制' : '暂时无法复制，请重试') }}>复制输入</button>
      <button type="button" onClick={() => { if (recoveryScope) discardInlineReviewDraft(recoveryScope, recoverableDraft); setRecoverableDraft(undefined) }}>丢弃</button>
    </div>}
    {(savingInline || notice) && <span className="vl-notice" role="status">{savingInline ? "正在保存修改…" : notice}</span>}
    {review && !actions.hideBar && <div className="vl-bar">
      {changes.length > 0 && <div className="vl-change-nav">
        <button type="button" aria-label="上一处变更" title={title("上一处变更","reviewPrevChange")} aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(bindings.key("reviewPrevChange"))} onClick={() => navigate(changes, -1, 'change')}><ArrowUp />{review && tip("reviewPrevChange")}</button>
        {counter(changes)}
        <button type="button" aria-label="下一处变更" title={title("下一处变更","reviewNextChange")} aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(bindings.key("reviewNextChange"))} onClick={() => navigate(changes, 1, 'change')}><ArrowDown />{review && tip("reviewNextChange")}</button>
      </div>}
      {actionableReview && paragraphReview ? <>
        <div className="vl-unit-decisions">
          <button type="button" title={title("拒绝当前段","reviewReject")} aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(bindings.key("reviewReject"))} aria-label="拒绝当前段" disabled={!canDecideUnit} onMouseDown={e => e.preventDefault()} onClick={() => activeUnit !== null && decide(activeUnit, false)}>拒绝{tip("reviewReject")}</button>
          <button type="button" title={title("采纳当前段","reviewAccept")} aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(bindings.key("reviewAccept"))} aria-label="采纳当前段" disabled={!canDecideUnit} className="vl-accept" onMouseDown={e => e.preventDefault()} onClick={() => activeUnit !== null && decide(activeUnit, true)}>采纳{tip("reviewAccept")}</button>
        </div>
        <div className="vl-all-decisions">
          <button type="button" title={title("拒绝当前文档全部待审修改","reviewRejectAll")} aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(bindings.key("reviewRejectAll"))} disabled={!canDecideAll} onMouseDown={e => e.preventDefault()} onClick={() => decideAll(false)}>全部拒绝{tip("reviewRejectAll")}</button>
          <button type="button" title={title("采纳当前文档全部待审修改","reviewAcceptAll")} aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(bindings.key("reviewAcceptAll"))} disabled={!canDecideAll} onMouseDown={e => e.preventDefault()} onClick={() => decideAll(true)}>全部采纳{tip("reviewAcceptAll")}</button>
        </div>
      </> : actionableReview && <div>
        <button type="button" disabled={disabled || actionableReview.busy} onMouseDown={e => e.preventDefault()} onClick={() => decideAll(false)}>拒绝{!isHandheldUI() && <kbd>Ctrl+Backspace</kbd>}</button>
        <button type="button" disabled={disabled || actionableReview.busy} className="vl-accept" onMouseDown={e => e.preventDefault()} onClick={() => decideAll(true)}>采纳{!isHandheldUI() && <kbd>Ctrl+Enter</kbd>}</button>
      </div>}
      {paragraphs.length > 0 && <div className="vl-paragraph-nav">
        <button type="button" aria-label="上一段" title={title("上一段","reviewPrevParagraph")} aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(bindings.key("reviewPrevParagraph"))} onClick={() => navigate(paragraphs, -1, 'paragraph')}><ChevronLeft />{review && tip("reviewPrevParagraph")}</button>
        段落 {counter(paragraphs)}
        <button type="button" aria-label="下一段" title={title("下一段","reviewNextParagraph")} aria-keyshortcuts={isHandheldUI()?undefined:shortcutAria(bindings.key("reviewNextParagraph"))} onClick={() => navigate(paragraphs, 1, 'paragraph')}><ChevronRight />{review && tip("reviewNextParagraph")}</button>
      </div>}
    </div>}
  </div>
}
