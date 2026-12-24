import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Check, X, Copy, Ellipsis, Plus } from 'lucide-react'
import { copyToClipboard } from '@/lib/clipboard'
import { buildDisplayDiff, buildParagraphReviewRows } from './diff'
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
}

function makeRows(before: string | undefined, text: string, paragraphReview: boolean) {
  const source = before !== undefined && paragraphReview
    ? buildParagraphReviewRows(before, text).map(row => ({ ...row, hunkIndex: row.unitIndex }))
    : (before === undefined ? [{ kind: 'unchanged' as const, text, hunkIndex: null }] : buildDisplayDiff(before, text)).flatMap(({ kind, text: part, hunkIndex }) =>
      part.split('\n').map(line => ({ kind, text: line, hunkIndex, unitAnchor: false })))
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
    return { kind, line, hunkIndex, unitAnchor, number, paragraph, newLine }
  })
}

type Menu = { first: number; last: number; excerpt?: string; index: number; left: number; top: number; above: boolean }

export default function ViewerLines({ value, actions, children, className, onReviewScroll }: {
  value: string; actions: ViewerActions; children?: ReactNode; className: string; onReviewScroll?: (top: number) => void
}) {
  const { onAdd, disabled } = actions
  const bindings = useShortcuts()
  const tip = (id:Command) => bindings.key(id) ? <kbd>{shortcutLabel(bindings.key(id))}</kbd> : null
  const title = (label:string,id:Command) => bindings.key(id) ? label + "（" + shortcutLabel(bindings.key(id)) + "）" : label
  const history = actions.hideDiff ? undefined : actions.history
  const [choice, setChoice] = useState<{ id: string; history: boolean }>()
  const viewingHistory = Boolean(history && (choice?.id === history.id ? choice.history : history.preferred))
  const pendingReview = actions.hideDiff ? undefined : actions.review
  const review = viewingHistory ? history : pendingReview
  const actionableReview = viewingHistory ? undefined : pendingReview
  const paragraphReview = Boolean(actionableReview?.acceptUnit && actionableReview.rejectUnit)
  const root = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [local, setLocal] = useState(value)
  useLayoutEffect(() => { setLocal(value) }, [value])
  const text = (review?.after ?? local).replace(/\r\n/g, '\n')
  const rows = useMemo(() => makeRows(review?.before, text, paragraphReview), [review?.before, text, paragraphReview])
  const changes = useMemo(() => rows.flatMap((row, i) =>
    row.hunkIndex !== null && (paragraphReview ? row.unitAnchor : row.hunkIndex !== rows[i - 1]?.hunkIndex) ? [i] : []), [rows, paragraphReview])
  const paragraphs = useMemo(() => rows.flatMap((row, i) =>
    row.kind !== 'removed' && row.paragraph !== null ? [i] : []), [rows])
  const [current, setCurrent] = useState(0)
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
  const anchor = useRef<{ line: number; delta: number; bottom: boolean }>()
  const reviewing = Boolean(review)
  const rowAt = (i: number) => layer.current?.children[i] as HTMLElement | undefined

  // Keep the native editor mounted. Transfer the first surviving line, including
  // its wrapped-line offset, before the browser paints the accepted draft.
  useLayoutEffect(() => {
    const input = root.current?.querySelector('textarea')
    const view = layer.current
    if (!view) return
    if (!input) { setCurrent(0); setMenu(undefined); return }
    const saved = anchor.current
    if (reviewing) {
      view.scrollTop = input.scrollTop
    } else {
      if (saved) {
        const line = rowAt(saved.line - 1)
        input.scrollTop = saved.bottom || !line ? input.scrollHeight : line.offsetTop + saved.delta
      }
      view.scrollTop = input.scrollTop
      anchor.current = undefined
    }
    jump.current = undefined
    setCurrent(0)
    setMenu(undefined)
  }, [reviewing])
  useLayoutEffect(() => { setMenu(undefined); setPicked(undefined) }, [rows])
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
    const row = rows[low]
    if (!row) return
    anchor.current = { line: row.newLine + Number(row.kind === 'removed'),
      delta: row.kind === 'removed' ? 0 : view.scrollTop - rowAt(low)!.offsetTop,
      bottom: view.scrollTop > 0 && view.scrollHeight - view.clientHeight - view.scrollTop <= 1 }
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
  const canDecideUnit = Boolean(paragraphReview && activeUnit !== null && !disabled && !actionableReview?.busy)
  const canDecideAll = Boolean(actionableReview && !disabled && !actionableReview.busy)
  function decide(unit: number, accept: boolean) {
    if (!canDecideAll || !paragraphReview) return
    if (accept) actionableReview?.acceptUnit?.(unit)
    else actionableReview?.rejectUnit?.(unit)
  }
  useLayoutEffect(() => {
    if (!paragraphReview || !changes.length) return
    if (rows[current]?.hunkIndex === null || !rows[current]) {
      goTo(changes.find(index => index >= current) ?? changes.at(-1)!)
    }
    // Scroll and paragraph selection intentionally do not retrigger this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, paragraphReview])
  function reviewKey(e: ReactKeyboardEvent) {
    if (!review || actions.hideBar || menu || !scopedShortcutEvent(e.nativeEvent)) return
    const chord=shortcutChord(e.nativeEvent)
    if (!chord) return
    const id=(['reviewPrevChange','reviewNextChange','reviewPrevParagraph','reviewNextParagraph','reviewAccept','reviewReject','reviewAcceptAll','reviewRejectAll'] as const).find(id=>bindings.key(id)===chord)
    if (!id || (!id.startsWith('reviewPrev') && !id.startsWith('reviewNext') && (!paragraphReview || !canDecideAll))) return
    e.preventDefault(); e.stopPropagation()
    if(id==='reviewPrevChange'||id==='reviewNextChange') navigate(changes,id==='reviewPrevChange'?-1:1,'change')
    else if(id==='reviewPrevParagraph'||id==='reviewNextParagraph') navigate(paragraphs,id==='reviewPrevParagraph'?-1:1,'paragraph')
    else if(id==='reviewAcceptAll') actionableReview?.accept()
    else if(id==='reviewRejectAll') actionableReview?.reject()
    else if(canDecideUnit && activeUnit!==null) decide(activeUnit,id==='reviewAccept')

  }
  return <div className="vl-root" ref={root} tabIndex={review ? 0 : undefined} onKeyDown={reviewKey} data-paragraph-review={paragraphReview || undefined} data-menu-open={Boolean(menu)}
    onPointerUp={e => {
      if (!(e.target as Element).closest('button,.vl-menu')) {
        setPicked(selectionRange()?.last)
        const row = (e.target as Element).closest<HTMLElement>('[data-row-index]')
        if (review && row && !selectionRange()) { setCurrent(Number(row.dataset.rowIndex)); root.current?.focus({ preventScroll: true }) }
      }
    }}
    onKeyUp={e => { if (e.target instanceof HTMLTextAreaElement) setPicked(selectionRange()?.last) }} data-review={reviewing} onInput={e => {
    if (e.target instanceof HTMLTextAreaElement) { setLocal(e.target.value); setMenu(undefined) }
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
          <div className="vl-text" aria-hidden={!review}>{line || '\u200b'}
          {paragraphReview && unitAnchor && hunkIndex !== null && <span className="vl-row-actions" role="group" aria-label={'第 ' + number + ' 行变更操作'}>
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
    {notice && <span className="vl-notice" role="status">{notice}</span>}
    {review && !actions.hideBar && <div className="vl-bar">
      {changes.length > 0 && <div className="vl-change-nav">
        <button type="button" aria-label="上一处变更" title={title("上一处变更","reviewPrevChange")} aria-keyshortcuts={shortcutAria(bindings.key("reviewPrevChange"))} onClick={() => navigate(changes, -1, 'change')}><ArrowUp />{review && tip("reviewPrevChange")}</button>
        {counter(changes)}
        <button type="button" aria-label="下一处变更" title={title("下一处变更","reviewNextChange")} aria-keyshortcuts={shortcutAria(bindings.key("reviewNextChange"))} onClick={() => navigate(changes, 1, 'change')}><ArrowDown />{review && tip("reviewNextChange")}</button>
      </div>}
      {actionableReview && paragraphReview ? <>
        <div className="vl-unit-decisions">
          <button type="button" title={title("拒绝当前段","reviewReject")} aria-keyshortcuts={shortcutAria(bindings.key("reviewReject"))} aria-label="拒绝当前段" disabled={!canDecideUnit} onClick={() => activeUnit !== null && decide(activeUnit, false)}>拒绝{tip("reviewReject")}</button>
          <button type="button" title={title("采纳当前段","reviewAccept")} aria-keyshortcuts={shortcutAria(bindings.key("reviewAccept"))} aria-label="采纳当前段" disabled={!canDecideUnit} className="vl-accept" onClick={() => activeUnit !== null && decide(activeUnit, true)}>采纳{tip("reviewAccept")}</button>
        </div>
        <div className="vl-all-decisions">
          <button type="button" title={title("拒绝当前文档全部待审修改","reviewRejectAll")} aria-keyshortcuts={shortcutAria(bindings.key("reviewRejectAll"))} disabled={!canDecideAll} onClick={actionableReview.reject}>全部拒绝{tip("reviewRejectAll")}</button>
          <button type="button" title={title("采纳当前文档全部待审修改","reviewAcceptAll")} aria-keyshortcuts={shortcutAria(bindings.key("reviewAcceptAll"))} disabled={!canDecideAll} onClick={actionableReview.accept}>全部采纳{tip("reviewAcceptAll")}</button>
        </div>
      </> : actionableReview && <div>
        <button type="button" disabled={disabled || actionableReview.busy} onClick={actionableReview.reject}>拒绝<kbd>Ctrl+Backspace</kbd></button>
        <button type="button" disabled={disabled || actionableReview.busy} className="vl-accept" onClick={actionableReview.accept}>采纳<kbd>Ctrl+Enter</kbd></button>
      </div>}
      {paragraphs.length > 0 && <div className="vl-paragraph-nav">
        <button type="button" aria-label="上一段" title={title("上一段","reviewPrevParagraph")} aria-keyshortcuts={shortcutAria(bindings.key("reviewPrevParagraph"))} onClick={() => navigate(paragraphs, -1, 'paragraph')}><ChevronLeft />{review && tip("reviewPrevParagraph")}</button>
        段落 {counter(paragraphs)}
        <button type="button" aria-label="下一段" title={title("下一段","reviewNextParagraph")} aria-keyshortcuts={shortcutAria(bindings.key("reviewNextParagraph"))} onClick={() => navigate(paragraphs, 1, 'paragraph')}><ChevronRight />{review && tip("reviewNextParagraph")}</button>
      </div>}
    </div>}
  </div>
}
