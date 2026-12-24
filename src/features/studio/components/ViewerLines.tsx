import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Check, X, Copy, Ellipsis, Plus } from 'lucide-react'
import { registerDesktopSave } from '@/lib/desktop-lifecycle'
import { readInlineReviewDraft, writeInlineReviewDraft, discardInlineReviewDraft, type InlineReviewDraft } from '../lib/inline-review-draft'
import { copyToClipboard } from '@/lib/clipboard'
import { alignedReviewRows, resolveAlignedReview, validateReviewAlignment, type ReviewAlignment } from './review-alignment'
import { buildDisplayDiff, buildParagraphReviewRows, resolveParagraphReview, editParagraphReview, removeInlineBoundary } from './diff'
import { restoreReviewPosition, type ReviewPosition } from './review-scroll-position'
import './viewer-lines.css'
import { useShortcuts, shortcutChord, shortcutLabel, shortcutAria, scopedShortcutEvent, type Command } from '../studio-shortcuts'

export type ViewerRange = { text: string; startLine: number; endLine: number; removed: boolean; partial?: boolean }
export type ViewerReview = {
  before: string
  after: string
  busy: boolean
  accept: () => void
  reject: () => void
  acceptUnit?: (unitIndex: number) => void
  rejectUnit?: (unitIndex: number) => void
  editLine?: (line: number, expected: string, replacement: string) => Promise<boolean>
  editRange?: (expected: string, content: string, exact?: { start: number; end: number; replacement: string }) => Promise<boolean>
  alignment?: ReviewAlignment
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

type Menu = { first: number; last: number; excerpt?: string; index: number; left: number; top: number; above: boolean }

export default function ViewerLines({ value, actions, children, className, onReviewScroll, onReviewPosition }: {
  value: string; actions: ViewerActions; children?: ReactNode; className: string; onReviewScroll?: (top: number) => void; onReviewPosition?: (position: ReviewPosition) => void
}) {
  const { onAdd, disabled, recoveryScope } = actions
  const bindings = useShortcuts()
  const tip = (id:Command) => bindings.key(id) ? <kbd>{shortcutLabel(bindings.key(id))}</kbd> : null
  const title = (label:string,id:Command) => bindings.key(id) ? label + "（" + shortcutLabel(bindings.key(id)) + "）" : label
  const [plainFocused, setPlainFocused] = useState(false)
  const history = actions.hideDiff || plainFocused ? undefined : actions.history
  const [choice, setChoice] = useState<{ id: string; history: boolean }>()
  const viewingHistory = Boolean(history && (choice?.id === history.id ? choice.history : history.preferred))
  const pendingReview = actions.hideDiff || plainFocused ? undefined : actions.review
  const review = viewingHistory ? history : pendingReview
  const actionableReview = viewingHistory ? undefined : pendingReview
  const paragraphReview = Boolean(actionableReview?.acceptUnit && actionableReview.rejectUnit)
  const root = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [local, setLocal] = useState(value)
  const lastValue = useRef(value)
  const currentValue = lastValue.current === value ? local : value
  useLayoutEffect(() => { lastValue.current = value; setLocal(value) }, [value])
  const text = (review?.after ?? currentValue).replace(/\r\n/g, '\n')
  const rows = useMemo(() => makeRows(review?.before, text, paragraphReview, actionableReview?.alignment), [review?.before, text, paragraphReview, actionableReview?.alignment])
  const changes = useMemo(() => rows.flatMap((row, i) =>
    row.hunkIndex !== null && (paragraphReview ? row.unitAnchor : row.hunkIndex !== rows[i - 1]?.hunkIndex) ? [i] : []), [rows, paragraphReview])
  const paragraphs = useMemo(() => rows.flatMap((row, i) =>
    row.kind !== 'removed' && row.paragraph !== null ? [i] : []), [rows])
  const [current, setCurrent] = useState(0)
  const [editing, setEditing] = useState<{ index: number; line: number; original: string; text: string; caret: number; before: string; after: string }>()
  const inlineEditor = useRef<HTMLTextAreaElement>(null)
  const storedDraft = useRef<{ scope: string; draft: InlineReviewDraft }>()
  const [recoverableDraft, setRecoverableDraft] = useState<InlineReviewDraft>()
  const pendingSave = useRef<Promise<boolean>>()
  const desktopSave = useRef<() => Promise<boolean>>(async () => true)
  useEffect(() => registerDesktopSave(() => desktopSave.current()), [])
  const editingBusy = useRef(false)
  const pendingCaret = useRef<{ content: string; caret: number }>()
  const [savingInline, setSavingInline] = useState(false)
  const queuedDecision = useRef<{ rows: Row[]; row?: number; accept: boolean; expectedAfter: string }>()
  const composing = useRef(false)
  const editCancelled = useRef(false)
  const inlineAuthor = useRef<ViewerReview['editLine']>()
  useLayoutEffect(() => {
    const node = inlineEditor.current
    if (node && editing) { node.focus({ preventScroll: true }); node.setSelectionRange(editing.caret, editing.caret) }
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
  const [picked, setPicked] = useState<number>()
  const [notice, setNotice] = useState('')
  const anchor = useRef<ScrollAnchor>()
  const previousRows = useRef<{ rows: Row[]; reviewing: boolean }>()
  const finalContent = useRef<string>()
  const reviewing = Boolean(review)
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
    const input = root.current?.querySelector('textarea')
    if (!review && input && input.selectionStart !== input.selectionEnd) {
      const first = input.value.slice(0, input.selectionStart).split('\n').length - 1
      const last = input.value.slice(0, input.selectionEnd - 1).split('\n').length - 1
      return { first, last, excerpt: input.value.slice(input.selectionStart, input.selectionEnd) }
    }
    const selection = window.getSelection()
    if (!review || !selection?.rangeCount || selection.isCollapsed || !layer.current?.contains(selection.anchorNode)
      || !layer.current.contains(selection.focusNode)) return
    const range = selection.getRangeAt(0)
    const parts: string[] = []
    let first = -1, last = -1
    layer.current.querySelectorAll('.vl-text').forEach((node, i) => {
      if (!range.intersectsNode(node)) return
      const part = document.createRange()
      part.selectNodeContents(node)
      if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset)
      if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset)
      const content = part.toString()
      if (!content) return
      if (first < 0) first = i
      last = i
      parts.push(rows[i].line ? content : '')
    })
    if (first >= 0) return { first, last, excerpt: parts.join('\n') }
  }

  function open(index: number, button: HTMLElement) {
    if (menu?.index === index) { setMenu(undefined); return }
    const box = root.current!
    const range = selectionRange()
    const pick = range && index >= range.first && index <= range.last ? range : { first: index, last: index }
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
    if (!recoveryScope || editing || savingInline || storedDraft.current) return
    const recovered = readInlineReviewDraft(recoveryScope)
    if (!recovered) { setRecoverableDraft(undefined); return }
    const { draft } = recovered
    const committed = editParagraphReview(draft.before, draft.after, draft.line, draft.original, draft.text)
    if (committed && (actionableReview?.after ?? currentValue) === committed.after) { discardInlineReviewDraft(recoveryScope, draft); setRecoverableDraft(undefined); return }
    if (recovered.sameTab && restoreInput(recovered.draft)) return
    setRecoverableDraft(recovered.draft)
    // Restoration is tied only to the exact approved before/after snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recoveryScope, rows, actionableReview, editing, savingInline])
  function startEditing(index: number, clientX: number, clientY: number) {
    const row = rows[index]
    if (!canEdit || editing || row.kind === 'removed' || !actionableReview?.editLine) return
    const range = document.caretRangeFromPoint?.(clientX, clientY)
    const text = rowAt(index)?.querySelector('.vl-text')?.firstChild
    const caret = range && range.startContainer === text ? Math.min(row.line.length, range.startOffset) : row.line.length
    inlineAuthor.current = actionableReview.editLine
    editCancelled.current = false
    setEditing({ index, line: row.newLine - 1, original: row.line, text: row.line, caret, before: actionableReview.before, after: actionableReview.after })
  }
  async function commitEditing() {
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
      setNotice('保存未完成，输入仍保留。请重试或复制后取消。')
      return false
    } catch { setNotice('保存未完成，输入仍保留。请重试。'); return false }
    finally { pendingSave.current = undefined; editingBusy.current = false; setSavingInline(false) }
  }
  desktopSave.current = async () => composing.current ? false : pendingSave.current ? await pendingSave.current : editing ? await commitEditing() : true
  async function deleteBoundary(backward: boolean) {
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
    if (!actionableReview?.editRange || !canEdit || editing || editingBusy.current || start === end && !replacement) return false
    const expected = actionableReview.after
    const next = expected.slice(0, start) + replacement + expected.slice(end)
    if (layer.current) anchor.current = capture(layer.current)
    editingBusy.current = true
    setSavingInline(true)
    try {
      if (await actionableReview.editRange(expected, next, { start, end, replacement })) {
        window.getSelection()?.removeAllRanges()
        setPicked(undefined)
        return true
      }
      setNotice('正文已变化，未覆盖原文。请查看最新版本后重试。')
      return false
    } finally { editingBusy.current = false; setSavingInline(false) }
  }

  function selectedAuthorOffsets() {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount || !layer.current?.contains(selection.anchorNode) ||
      !layer.current.contains(selection.focusNode)) return
    const range = selection.getRangeAt(0)
    const starts = [0]
    for (const match of actionableReview?.after.matchAll(/\r?\n/g) ?? []) starts.push(match.index! + match[0].length)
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
    if (start !== undefined && end !== undefined && end > start) return { start, end }
  }

  useEffect(() => {
    if (!canEdit || !actionableReview?.editRange || editing) return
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
  }, [rows, actionableReview, canEdit, editing])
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
    if (!queued || editing || savingInline || actionableReview?.busy) return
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
  }, [rows, actionableReview, editing, savingInline])
  function reviewKey(e: ReactKeyboardEvent) {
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
  return <div className="vl-root" ref={root} tabIndex={review ? 0 : undefined} onKeyDown={reviewKey} data-paragraph-review={paragraphReview || undefined} data-menu-open={Boolean(menu)} aria-busy={savingInline || actionableReview?.busy || undefined}
    onFocusCapture={event => { if (event.target instanceof HTMLTextAreaElement && !review && event.target !== inlineEditor.current) setPlainFocused(true) }}
    onBlurCapture={event => { if (event.target instanceof HTMLTextAreaElement && event.target !== inlineEditor.current) setPlainFocused(false) }}
    onPointerUp={e => {
      if (!(e.target as Element).closest('button,.vl-menu')) {
        setPicked(selectionRange()?.last)
        const row = (e.target as Element).closest<HTMLElement>('[data-row-index]')
        if (review && row && !selectionRange() && !(e.target as Element).closest('textarea')) {
          const index = Number(row.dataset.rowIndex)
          setCurrent(index)
          if (canEdit && (e.target as Element).closest('.vl-text') && rows[index]?.kind !== 'removed') startEditing(index, e.clientX, e.clientY)
          else root.current?.focus({ preventScroll: true })
        }
      }
    }}
    onKeyUp={e => { if (e.target instanceof HTMLTextAreaElement) setPicked(selectionRange()?.last) }} data-review={reviewing} onInput={e => {
    if (e.target instanceof HTMLTextAreaElement && e.target !== inlineEditor.current) { setLocal(e.target.value); setMenu(undefined) }
  }} onScrollCapture={e => {
    if (e.target === layer.current || e.target instanceof HTMLTextAreaElement) setMenu(undefined)
    if (e.target instanceof HTMLTextAreaElement && layer.current && !review) layer.current.scrollTop = e.target.scrollTop
  }}>
    {review && actions.summary && createPortal(<>
      <span>+{rows.filter(row => row.kind === 'added').length}</span>
      <span>-{rows.filter(row => row.kind === 'removed').length}</span>
    </>, actions.summary)}
    {history && <div className="vl-diff-switch" role="group" aria-label="变更查看方式">
      <button type="button" aria-pressed={!viewingHistory} onClick={() => { setChoice({ id: history.id, history: false }); if (!pendingReview) history.dismiss?.() }}>{pendingReview ? '全部待审' : '当前正文'}</button>
      <button type="button" aria-pressed={viewingHistory} onClick={() => setChoice({ id: history.id, history: true })}>本次修改</button>
      {viewingHistory && <span>仅查看，不改变当前稿件</span>}
    </div>}
    <div className="vl-body">
      {children}
      <div ref={layer} className={'vl-lines ' + className} data-mobile-manuscript={onReviewScroll ? true : undefined} onScroll={e => { if (review) { remember(e.currentTarget); onReviewScroll?.(e.currentTarget.scrollTop) } }}>
        {rows.map(({ line, number, kind, hunkIndex, unitAnchor }, index) => <div key={index} className="vl-row" data-kind={kind} data-review-unit={hunkIndex ?? undefined} data-paragraph-flash={pulse && (pulse.unit !== undefined ? hunkIndex === pulse.unit : pulse.row === index) ? pulse.turn % 2 ? "odd" : "even" : undefined} data-row-index={index} data-unit-action={paragraphReview && unitAnchor && hunkIndex !== null || undefined} data-unit-current={paragraphReview && activeUnit !== null && hunkIndex === activeUnit || undefined}
          data-active={menu?.index === index || undefined} data-picked={!menu && picked === index || undefined}>
          <div className="vl-number" data-number={number} onWheel={e => {
            const input = root.current?.querySelector('textarea')
            if (!review && input) input.scrollTop += e.deltaY
          }}>
            {!disabled && <button type="button" aria-label={'第 ' + number + ' 行操作'} aria-expanded={menu?.index === index}
              onMouseDown={e => e.preventDefault()} onClick={e => open(index, e.currentTarget)}><Ellipsis size={17} /></button>}
          </div>
          <div className="vl-text" data-inline-editable={canEdit && kind !== 'removed' || undefined} aria-hidden={!review}>{editing?.index === index ? <textarea
            ref={inlineEditor} aria-label={'编辑第 ' + number + ' 行'} className="vl-inline-editor" value={editing.text} readOnly={savingInline} aria-busy={savingInline || undefined}
            onChange={event => { const next = { ...editing, text: event.target.value, caret: event.target.selectionStart }; preserveInput(next); setEditing(next) }}
            onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
            onBlur={() => void commitEditing()} onKeyDown={event => {
              if (event.nativeEvent.isComposing || composing.current) return
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); editCancelled.current = true; clearSavedInput(); setEditing(undefined); root.current?.focus({ preventScroll: true }) }
              else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void commitEditing() }
              else if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.currentTarget.selectionStart === event.currentTarget.selectionEnd && ((event.key === 'Backspace' && event.currentTarget.selectionStart === 0) || (event.key === 'Delete' && event.currentTarget.selectionEnd === editing.text.length))) {
                event.preventDefault(); event.stopPropagation(); void deleteBoundary(event.key === 'Backspace')
              }
            }} /> : line || '\u200b'}
          {paragraphReview && unitAnchor && hunkIndex !== null && editing?.index !== index && <span className="vl-row-actions" role="group" aria-label={'第 ' + number + ' 行变更操作'}>
            <button type="button" className="vl-row-accept" title="采纳此段" aria-label={'采纳第 ' + number + ' 行对应修改'} disabled={!canDecideAll} onMouseDown={e => e.preventDefault()} onClick={() => { setCurrent(index); decide(hunkIndex, true) }}><Check size={16} /></button>
            <button type="button" className="vl-row-reject" title="拒绝此段" aria-label={'拒绝第 ' + number + ' 行对应修改'} disabled={!canDecideAll} onMouseDown={e => e.preventDefault()} onClick={() => { setCurrent(index); decide(hunkIndex, false) }}><X size={16} /></button>
          </span>}
          </div>
        </div>)}
      </div>
    </div>
    {menu && selected.length > 0 && !disabled && <div className="vl-menu studio-popover-glass" style={{
      top: menu.top, left: menu.left, transform: menu.above ? 'translateY(-100%)' : undefined,
      maxHeight: menu.above ? menu.top : `calc(100% - ${menu.top}px)`,
    }} onMouseDown={e => e.preventDefault()}>
      <div className="vl-excerpt">
        {selected.map((row, i) => <div key={i}>
          <span>{row.kind === 'removed' ? '删除前 · ' : ''}{row.paragraph !== null && `第 ${row.paragraph} 段 · `}第 {row.number} 行</span>
          <p>{row.line.trim() ? row.line : '空行'}</p>
        </div>)}
      </div>
      <hr />
      <button type="button" disabled={viewingHistory || !snippet.trim() || !onAdd} onClick={() => {
        onAdd?.({ text: snippet, startLine: selected[0].number, endLine: Math.max(selected[0].number, selected.at(-1)!.number),
          removed: selected.some(row => row.kind === 'removed'), ...(menu.excerpt ? { partial: true } : {}) })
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
        <button type="button" aria-label="上一处变更" title={title("上一处变更","reviewPrevChange")} aria-keyshortcuts={shortcutAria(bindings.key("reviewPrevChange"))} onClick={() => navigate(changes, -1, 'change')}><ArrowUp />{review && tip("reviewPrevChange")}</button>
        {counter(changes)}
        <button type="button" aria-label="下一处变更" title={title("下一处变更","reviewNextChange")} aria-keyshortcuts={shortcutAria(bindings.key("reviewNextChange"))} onClick={() => navigate(changes, 1, 'change')}><ArrowDown />{review && tip("reviewNextChange")}</button>
      </div>}
      {actionableReview && paragraphReview ? <>
        <div className="vl-unit-decisions">
          <button type="button" title={title("拒绝当前段","reviewReject")} aria-keyshortcuts={shortcutAria(bindings.key("reviewReject"))} aria-label="拒绝当前段" disabled={!canDecideUnit} onMouseDown={e => e.preventDefault()} onClick={() => activeUnit !== null && decide(activeUnit, false)}>拒绝{tip("reviewReject")}</button>
          <button type="button" title={title("采纳当前段","reviewAccept")} aria-keyshortcuts={shortcutAria(bindings.key("reviewAccept"))} aria-label="采纳当前段" disabled={!canDecideUnit} className="vl-accept" onMouseDown={e => e.preventDefault()} onClick={() => activeUnit !== null && decide(activeUnit, true)}>采纳{tip("reviewAccept")}</button>
        </div>
        <div className="vl-all-decisions">
          <button type="button" title={title("拒绝当前文档全部待审修改","reviewRejectAll")} aria-keyshortcuts={shortcutAria(bindings.key("reviewRejectAll"))} disabled={!canDecideAll} onMouseDown={e => e.preventDefault()} onClick={() => decideAll(false)}>全部拒绝{tip("reviewRejectAll")}</button>
          <button type="button" title={title("采纳当前文档全部待审修改","reviewAcceptAll")} aria-keyshortcuts={shortcutAria(bindings.key("reviewAcceptAll"))} disabled={!canDecideAll} onMouseDown={e => e.preventDefault()} onClick={() => decideAll(true)}>全部采纳{tip("reviewAcceptAll")}</button>
        </div>
      </> : actionableReview && <div>
        <button type="button" disabled={disabled || actionableReview.busy} onMouseDown={e => e.preventDefault()} onClick={() => decideAll(false)}>拒绝<kbd>Ctrl+Backspace</kbd></button>
        <button type="button" disabled={disabled || actionableReview.busy} className="vl-accept" onMouseDown={e => e.preventDefault()} onClick={() => decideAll(true)}>采纳<kbd>Ctrl+Enter</kbd></button>
      </div>}
      {paragraphs.length > 0 && <div className="vl-paragraph-nav">
        <button type="button" aria-label="上一段" title={title("上一段","reviewPrevParagraph")} aria-keyshortcuts={shortcutAria(bindings.key("reviewPrevParagraph"))} onClick={() => navigate(paragraphs, -1, 'paragraph')}><ChevronLeft />{review && tip("reviewPrevParagraph")}</button>
        段落 {counter(paragraphs)}
        <button type="button" aria-label="下一段" title={title("下一段","reviewNextParagraph")} aria-keyshortcuts={shortcutAria(bindings.key("reviewNextParagraph"))} onClick={() => navigate(paragraphs, 1, 'paragraph')}><ChevronRight />{review && tip("reviewNextParagraph")}</button>
      </div>}
    </div>}
  </div>
}
