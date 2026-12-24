import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Ellipsis, MessageSquareText, Pencil, Trash2, X } from 'lucide-react'
import type { ComposerReference } from '../agentStore'
import { formatReferenceLineLabel } from '../composer-content'

type Props = {
  excerpts: ComposerReference[]
  locked: boolean
  onChange: (items: ComposerReference[]) => void
  children: ReactNode
}

export default function ComposerTray({ excerpts, locked, onChange, children }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<string>()
  const [edit, setEdit] = useState<{ id: string; text: string }>()
  const count = excerpts.length
  const editing = Boolean(edit)
  useEffect(() => {
    if (open && active) root.current?.querySelector('[data-active-excerpt]')?.scrollIntoView?.({ block: 'nearest' })
  }, [open, active])
  useEffect(() => {
    const row = strip.current
    if (row) row.scrollLeft = row.scrollWidth
    if (!count || locked) { setOpen(false); setEdit(undefined) }
  }, [count, locked])
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) { setOpen(false); setEdit(undefined) }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (!editing) setOpen(false)
      setEdit(undefined)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape)
    }
  }, [open, editing])
  function remove(id: string) {
    if (edit?.id === id) setEdit(undefined)
    onChange(excerpts.filter(item => item.id !== id))
  }
  const icon = 'inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-black/10 hover:text-[var(--text-primary)] dark:hover:bg-white/10'
  return <div ref={root} className="relative mb-1 flex min-w-0 items-center gap-1 [--tray-size:40px]" data-composer-tray>
    <div ref={strip} onWheel={event => {
      const row = event.currentTarget
      if (!event.deltaX && row.scrollWidth > row.clientWidth) row.scrollLeft += event.deltaY
    }} className="scrollbar-none flex min-w-0 items-center gap-2 overflow-x-auto overscroll-x-contain px-2 py-2">
      {children}
      {excerpts.map(item => <div key={item.id} className="group relative h-[var(--tray-size)] min-w-[80px] max-w-[min(16rem,85%)]">
        <button type="button" disabled={locked} onClick={() => { setActive(item.id); setOpen(true) }}
          title={item.kind === 'agent' ? item.name : item.name + ' · 第 ' + formatReferenceLineLabel(item) + ' 行'}
          className="flex h-full w-full items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-3 text-sm font-medium text-[var(--text-primary)] hover:brightness-95 dark:bg-[#2e2e2e]">
          <MessageSquareText className="size-4 shrink-0 text-[var(--text-secondary)]" />
          <span className="truncate">{item.text}</span>
        </button>
        <button type="button" disabled={locked} aria-label={'移除选文 ' + item.name} onClick={() => remove(item.id)}
          className="absolute -right-1.5 -top-1.5 inline-flex size-5 items-center justify-center rounded-full bg-neutral-400 text-neutral-900 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
          <X size={13} />
        </button>
      </div>)}
    </div>
    {count > 0 && <button type="button" aria-label="管理所选文本" aria-expanded={open} disabled={locked}
      className={icon} onClick={() => { setActive(undefined); setOpen(!open); setEdit(undefined) }}><Ellipsis size={19} /></button>}
    {open && count > 0 && !locked && <div role="region" aria-label="所选文本"
      className="absolute bottom-full left-0 z-50 mb-1 flex max-h-[min(24rem,40dvh)] w-[min(100%,28rem)] flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-default)] px-3 text-sm text-[var(--text-primary)] shadow-xl dark:bg-[#2c2c2e]">
      <div className="min-h-0 divide-y divide-[var(--border-subtle)] overflow-y-auto overscroll-contain">
        {excerpts.map((item, i) => <div key={item.id} data-active-excerpt={item.id === active || undefined} className="flex items-start gap-2 py-3">
          <span className="min-w-5 text-right text-[var(--text-secondary)]">{i + 1}.</span>
          <div className="min-w-0 flex-1">
            <div title={item.name} className="mb-1 truncate text-xs text-[var(--text-secondary)]">所选文本 · {item.name}{item.kind !== 'agent' && ' · ' + formatReferenceLineLabel(item)}</div>
            {edit?.id === item.id ? <textarea autoFocus aria-label="编辑所选文本" value={edit.text} rows={4}
              onChange={e => setEdit({ id: item.id, text: e.target.value })}
              className="block w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-transparent p-2" />
              : <p className="whitespace-pre-wrap break-words leading-5">{item.text}</p>}
          </div>
          <div className="flex">
            {edit?.id === item.id ? <>
              <button type="button" aria-label="保存选文" className={icon} disabled={!edit.text.trim()} onClick={() => {
                onChange(excerpts.map(ref => ref.id === item.id && ref.text !== edit.text ? { ...ref, text: edit.text, excerptEdited: true } : ref))
                setEdit(undefined)
              }}><Check size={16} /></button>
              <button type="button" aria-label="取消编辑选文" className={icon} onClick={() => setEdit(undefined)}><X size={16} /></button>
            </> : <>
              <button type="button" aria-label={'编辑选文 ' + (i + 1)} className={icon} onClick={() => setEdit({ id: item.id, text: item.text })}><Pencil size={15} /></button>
              <button type="button" aria-label={'删除选文 ' + (i + 1)} className={icon} onClick={() => remove(item.id)}><Trash2 size={15} /></button>
            </>}
          </div>
        </div>)}
      </div>
      <div className="flex justify-end border-t border-[var(--border-subtle)] py-2">
        <button type="button" className="rounded-lg px-2 py-1 hover:bg-black/10 dark:hover:bg-white/10" onClick={() => onChange([])}>全部移除</button>
      </div>
    </div>}
  </div>
}
