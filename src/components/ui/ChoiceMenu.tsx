import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { studioInert, useStudioPresence } from '@/features/studio/components/use-studio-presence'
import { cn } from '@/lib/utils'
import './choice-menu.css'

type Choice<T extends string> = { value: T; label: string; icon?: ReactNode }

export default function ChoiceMenu<T extends string>({ label, value, options, onChange, disabled, className, trigger }: {
  label: string
  value: T
  options: readonly Choice<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  className?: string
  trigger?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const { rendered, phase } = useStudioPresence(open ? true : null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()
  const selected = options.find(option => option.value === value)
  useLayoutEffect(() => {
    const popup = menu.current
    const anchor = button.current
    if (!open || !popup || !anchor) return
    // Keep the menu in its owning dialog while escaping scroll-container clipping.
    if (popup.showPopover) {
      popup.setAttribute('popover', 'manual')
      popup.showPopover()
    }
    const position = () => {
      const rect = anchor.getBoundingClientRect()
      const below = window.innerHeight - rect.bottom - 12
      const above = rect.top - 12
      const upward = below < popup.scrollHeight && above > below
      popup.style.maxHeight = Math.min(320, Math.max(above, below)) + 'px'
      popup.style.left = Math.max(8, Math.min(window.innerWidth - popup.offsetWidth - 8, rect.right - popup.offsetWidth)) + 'px'
      popup.style.top = (upward ? rect.top - popup.offsetHeight - 5 : rect.bottom + 5) + 'px'
    }
    const outside = (event: Event) => {
      if (!popup.contains(event.target as Node) && !anchor.contains(event.target as Node)) setOpen(false)
    }
    position()
    const current = popup.querySelector<HTMLButtonElement>('[aria-checked=true]') ?? popup.querySelector('button')
    current?.focus({ preventScroll: true })
    current?.scrollIntoView?.({ block: 'nearest' })
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [open])
  function close() {
    setOpen(false)
    button.current?.focus({ preventScroll: true })
  }
  return <div className={cn('choice-menu', className)} onKeyDown={event => {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    if (!open || !menu.current) { setOpen(true); return }
    const items = Array.from(menu.current.querySelectorAll('button'))
    const next = items.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowUp' ? -1 : 1)
    items[(next + items.length) % items.length]?.focus()
  }}>
    <button type="button" ref={button} aria-label={label} title={label} aria-haspopup="menu"
      disabled={disabled || !options.length} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)}>
      {trigger ?? <><span className="truncate">{selected?.label ?? label}</span><ChevronDown size={15} /></>}
    </button>
    {rendered && <div id={id} ref={menu} data-studio-surface="menu" data-phase={phase} {...studioInert(!open)} role="menu" aria-label={label} className="choice-options">
      {options.map(option => <button key={option.value} type="button" role="menuitemradio" tabIndex={-1}
        aria-checked={option.value === value} onClick={() => { close(); onChange(option.value) }}>
        {option.icon}{option.label}{option.value === value && <Check className="ml-auto" size={16} />}
      </button>)}
    </div>}
  </div>
}
