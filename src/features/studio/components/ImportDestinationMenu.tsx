import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Upload } from 'lucide-react'
import { cn } from '@/lib/utils'

export type ImportDestination = 'current' | 'new'

export function ImportDestinationChoices({ className, onChoose, hint }: {
  hint?: (destination:ImportDestination)=>ReactNode
  className: string
  onChoose: (destination: ImportDestination) => void
}) {
  return <>
    <button type="button" className={className} onClick={() => onChoose('current')}>在当前作品内导入{hint?.('current')}</button>
    <button type="button" className={className} onClick={() => onChoose('new')}>创建新作品并导入{hint?.('new')}</button>
  </>
}

export default function ImportDestinationMenu({ className, onChoose, disabled }: {
  className: string
  onChoose: (destination: ImportDestination) => void
  disabled?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const choices = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (expanded) choices.current?.scrollIntoView?.({ block: 'nearest' })
  }, [expanded])
  const toggle = () => setExpanded(!expanded)
  const choose = (destination: ImportDestination) => {
    setExpanded(false)
    onChoose(destination)
  }
  return <>
    <button ref={trigger} type="button" className={cn(className, 'min-h-11')} disabled={disabled}
      aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={toggle}
      onKeyDown={event => {
        if (event.key === 'ArrowRight' && !expanded) { event.preventDefault(); toggle() }
        if (event.key === 'ArrowLeft' && expanded) { event.preventDefault(); toggle() }
      }}>
      <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />一键导入
      <ChevronRight aria-hidden="true" className={cn('ml-auto h-3.5 w-3.5 text-[var(--text-tertiary)] motion-safe:transition-transform', expanded && 'rotate-90')} />
    </button>
    {expanded && <div ref={choices} id={id} role="group" aria-label="导入位置" className="ml-4 border-l border-[var(--border-subtle)] pl-1"
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        setExpanded(false)
        trigger.current?.focus()
      }}>
      <ImportDestinationChoices className={className} onChoose={choose} />
    </div>}
  </>
}
