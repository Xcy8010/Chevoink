import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, FileText, Upload, X } from 'lucide-react'
import { studioInert, useStudioDismiss } from './use-studio-presence'
import './compact-confirm.css'

export function LibraryDialog({ title, busy, onClose, onBack, children, locked, compactConfirm = false }: {
  title: string; busy?: boolean; locked?: boolean; compactConfirm?: boolean; onBack?: () => void; onClose: () => void; children: (close: () => void) => ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const { phase, dismiss } = useStudioDismiss(onClose)
  useEffect(() => {
    const node = ref.current!
    const previous = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    node.showModal()
    return () => {
      node.close()
      document.body.style.overflow = overflow
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])
  const backOrClose = onBack ?? (locked ? onClose : dismiss)
  return createPortal(<dialog ref={ref} data-studio-surface="dialog" data-phase={phase} {...studioInert(phase === 'closing')}
    data-native-back-dismiss aria-label={title} className={compactConfirm ? "studio-workspace studio-library studio-native-compact-confirm" : "studio-workspace studio-library"}
    onCancel={event => { event.preventDefault(); if (!busy) backOrClose() }}
    onClick={event => {
      if (busy || event.target !== event.currentTarget) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) backOrClose()
    }}>
    <header>
      {onBack && !compactConfirm && <button type="button" aria-label="返回" disabled={busy} onClick={onBack} className="-ml-2 flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--surface-muted)]"><ArrowLeft size={18}/></button>}
      <h2 className="min-w-0 flex-1 truncate">{title}</h2>
      {!locked && <button type="button" disabled={busy} onClick={dismiss} aria-label={'关闭' + title} className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--surface-muted)]"><X size={19}/></button>}
    </header>
    <div key={onBack ? 'preview' : 'editor'} className="studio-library-body scrollbar-none">{children(dismiss)}</div>
  </dialog>, document.body)
}

export function LibraryFile({ label, filename, onSelect, disabled, compact }: { compact?: boolean; label: string; filename?: string; onSelect: (file: File) => void; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  return <>
    <input hidden ref={ref} type="file" accept=".md,.markdown,.txt" disabled={disabled} onChange={event => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file) onSelect(file)
    }}/>
    <button type="button" className="studio-library-drop" data-compact={Boolean(compact && filename)} data-dragging={dragging} disabled={disabled} onClick={() => ref.current?.click()}
      onDragOver={event => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)}
      onDrop={event => {
        event.preventDefault()
        event.stopPropagation()
        setDragging(false)
        const file = event.dataTransfer.files[0]
        if (file && !disabled) onSelect(file)
      }}>
      {filename ? <FileText className="shrink-0" size={compact ? 17 : 24}/> : <Upload size={24} strokeWidth={1.6}/>}
      <span className="max-w-full truncate font-medium">{filename || label}</span>
      <span className="shrink-0 text-xs text-[var(--text-secondary)]">{filename ? '重新选择' : compact ? 'SKILL.md、Markdown 或 TXT' : 'Markdown 或 TXT'}</span>
    </button>
  </>
}
