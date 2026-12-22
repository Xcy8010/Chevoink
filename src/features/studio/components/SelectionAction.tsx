import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Plus } from 'lucide-react'

/** Listen only inside the mounted conversation or document. A scope change
 * unmounts the action together with its captured text. */
export default function SelectionAction({ selector, onAdd }: {
  selector: string
  onAdd: (text: string) => void
}) {
  const marker = useRef<HTMLSpanElement>(null)
  const [pick, setPick] = useState<{ text: string; x: number; y: number }>()
  useEffect(() => {
    const root = marker.current?.parentElement
    if (!root) return
    const clear = () => setPick(undefined)
    const update = () => {
      const selection = window.getSelection()
      if (!selection?.rangeCount || selection.isCollapsed) return clear()
      const range = selection.getRangeAt(0)
      const closest = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(selector)
      const source = closest(range.startContainer)
      if (!source || !root.contains(source) || !source.contains(range.endContainer)) return clear()
      const text = selection.toString()
      if (!text.trim()) return clear()
      const rect = range.getBoundingClientRect()
      const bounds = root.getBoundingClientRect()
      if (rect.bottom < bounds.top || rect.top > bounds.bottom) return clear()
      const x = Math.max(76, Math.min(window.innerWidth - 76, rect.left + rect.width / 2))
      setPick({ text, x, y: rect.top > 48 ? rect.top - 43 : rect.bottom + 5 })
    }
    const scroll = (event: Event) => {
      const anchor = window.getSelection()?.anchorNode
      if (!anchor || !root.contains(anchor)) return
      if (event.target instanceof Node && event.target.contains(anchor)) update()
    }
    const outside = (e: Event) => {
      if (!(e.target instanceof Element && e.target.closest('[data-selection-add]'))) clear()
    }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') clear() }
    root.addEventListener('mouseup', update)
    root.addEventListener('keyup', update)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', clear)
    return () => {
      root.removeEventListener('mouseup', update)
      root.removeEventListener('keyup', update)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', clear)
    }
  }, [selector])
  return <>
    <span hidden ref={marker} />
    {pick && createPortal(<button type="button" data-selection-add
      className="studio-workspace studio-popover-glass fixed z-[210] inline-flex -translate-x-1/2 items-center gap-1 rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-sm text-[var(--text-primary)] shadow-lg"
      style={{ left: pick.x, top: pick.y }} onMouseDown={e => e.preventDefault()}
      onClick={() => { onAdd(pick.text); setPick(undefined); window.getSelection()?.removeAllRanges() }}>
      <Plus size={15} />添加到输入框
    </button>, document.body)}
  </>
}
