import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Copy, Ellipsis, Plus } from 'lucide-react'
import { copyToClipboard } from '@/lib/clipboard'
import { buildDisplayDiff } from './diff'
import './viewer-lines.css'

export type ViewerRange = { text: string; startLine: number; endLine: number; removed: boolean; partial?: boolean }
export type ViewerReview = {
  before: string
  after: string
  busy: boolean
  accept: () => void
  reject: () => void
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

function makeRows(before: string | undefined, text: string) {
  const segments = before === undefined ? [{ kind: 'unchanged' as const, text, hunkIndex: null }] : buildDisplayDiff(before, text)
  let oldLine = 0, newLine = 0, oldParagraph = 0, newParagraph = 0
  return segments.flatMap(({ kind, text: part, hunkIndex }) => {
    return part.split('\n').map(line => {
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
      return { kind, line, hunkIndex, number, paragraph, newLine }
    })
  })
}

type Menu = { first: number; last: number; excerpt?: string; index: number; left: number; top: number; above: boolean }

export default function ViewerLines({ value, actions, children, className }: {
  value: string; actions: ViewerActions; children: ReactNode; className: string
}) {
  const { onAdd, disabled } = actions
  const history = actions.hideDiff ? undefined : actions.history
  const [choice, setChoice] = useState<{ id: string; history: boolean }>()
  const viewingHistory = Boolean(history && (choice?.id === history.id ? choice.history : history.preferred))
  const pendingReview = actions.hideDiff ? undefined : actions.review
  const review = viewingHistory ? history : pendingReview
  const actionableReview = viewingHistory ? undefined : pendingReview
  const root = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [local, setLocal] = useState(value)
  useLayoutEffect(() => { setLocal(value) }, [value])
  const text = (review?.after ?? local).replace(/\r\n/g, '\n')
  const rows = useMemo(() => makeRows(review?.before, text), [review?.before, text])
  const changes = useMemo(() => rows.flatMap((row, i) =>
    row.hunkIndex !== null && row.hunkIndex !== rows[i - 1]?.hunkIndex ? [i] : []), [rows])
  const paragraphs = useMemo(() => rows.flatMap((row, i) =>
    row.kind !== 'removed' && row.paragraph !== null ? [i] : []), [rows])
  const [current, setCurrent] = useState(0)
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
    if (!input || !view) return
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
    if (!actionableReview || actions.hideBar || disabled || actionableReview.busy) return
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
  }, [actions.hideBar, disabled, actionableReview])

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
      if (jump.current !== view.scrollTop) setCurrent(low)
      jump.current = undefined
    }
    const row = rows[low]
    if (!row) return
    anchor.current = { line: row.newLine + Number(row.kind === 'removed'),
      delta: row.kind === 'removed' ? 0 : view.scrollTop - rowAt(low)!.offsetTop,
      bottom: view.scrollTop > 0 && view.scrollHeight - view.clientHeight - view.scrollTop <= 1 }
  }

  const selected = menu ? rows.slice(menu.first, menu.last + 1) : []
  const snippet = menu?.excerpt ?? selected.map(row => row.line).join('\n')
  function navigate(list: number[], dir: number) {
    const index = Math.max(0, list.filter(i => i <= current).length - 1)
    const target = list[(index + dir + list.length) % list.length]
    if (target === undefined) return
    setCurrent(target)
    const view = layer.current!
    view.scrollTop = rowAt(target)!.offsetTop - 10
    jump.current = view.scrollTop
    remember(view, true)
  }
  function counter(list: number[]) {
    return Math.max(1, list.filter(i => i <= current).length) + ' / ' + list.length
  }
  return <div className="vl-root" ref={root} data-menu-open={Boolean(menu)}
    onPointerUp={e => {
      if (!(e.target as Element).closest('button,.vl-menu')) setPicked(selectionRange()?.last)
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
      <div ref={layer} className={'vl-lines ' + className} onScroll={e => { if (review) remember(e.currentTarget) }}>
        {rows.map(({ line, number, kind }, index) => <div key={index} className="vl-row" data-kind={kind}
          data-active={menu?.index === index || undefined} data-picked={!menu && picked === index || undefined}>
          <div className="vl-number" data-number={number} onWheel={e => {
            const input = root.current?.querySelector('textarea')
            if (!review && input) input.scrollTop += e.deltaY
          }}>
            {!disabled && <button type="button" aria-label={'第 ' + number + ' 行操作'} aria-expanded={menu?.index === index}
              onMouseDown={e => e.preventDefault()} onClick={e => open(index, e.currentTarget)}><Ellipsis size={17} /></button>}
          </div>
          <div className="vl-text" aria-hidden={!review}>{line || '\u200b'}</div>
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
      {changes.length > 0 && <div>
        <button type="button" aria-label="上一处变更" onClick={() => navigate(changes, -1)}><ArrowUp /></button>
        {counter(changes)}
        <button type="button" aria-label="下一处变更" onClick={() => navigate(changes, 1)}><ArrowDown /></button>
      </div>}
      {actionableReview && <div>
        <button type="button" disabled={disabled || actionableReview.busy} onClick={actionableReview.reject}>拒绝<kbd>Ctrl+Backspace</kbd></button>
        <button type="button" disabled={disabled || actionableReview.busy} className="vl-accept" onClick={actionableReview.accept}>采纳<kbd>Ctrl+Enter</kbd></button>
      </div>}
      {paragraphs.length > 0 && <div>
        <button type="button" aria-label="上一段" onClick={() => navigate(paragraphs, -1)}><ChevronLeft /></button>
        段落 {counter(paragraphs)}
        <button type="button" aria-label="下一段" onClick={() => navigate(paragraphs, 1)}><ChevronRight /></button>
      </div>}
    </div>}
  </div>
}
