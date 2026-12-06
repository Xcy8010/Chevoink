import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import './credit-actions.css'

export default function CreditActions({
  subject,
  batch,
  children,
}: {
  subject: string
  batch?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    if (!open) return
    const button = anchor.current!
    const card = panel.current!
    // Keep the card in the row's theme and tab order, above the scrolling table.
    if (card.showPopover) {
      card.setAttribute('popover', 'manual')
      card.showPopover()
    }
    const position = () => {
      const rect = button.getBoundingClientRect()
      const width = document.documentElement.clientWidth
      const height = window.innerHeight
      if (rect.bottom < 0 || rect.top > height || rect.right < 0 || rect.left > width) return setOpen(false)
      const left = batch ? rect.left : rect.right - card.offsetWidth
      const top = rect.bottom + 6 + card.offsetHeight <= height - 8 ? rect.bottom + 6 : rect.top - card.offsetHeight - 6
      card.style.left = Math.max(8, Math.min(left, width - card.offsetWidth - 8)) + 'px'
      card.style.top = Math.max(8, top) + 'px'
    }
    position()
    const outside = (event: Event) => {
      if (!button.contains(event.target as Node) && !card.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        button.focus()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      if (card.isConnected && card.hidePopover) card.hidePopover()
    }
  }, [open, batch])
  return (
    <>
      <button
        type="button"
        className="credit-actions-trigger"
        ref={anchor}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {batch ? '批量操作' : '操作'}
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <div
          className="credit-actions-panel"
          role="group"
          aria-label={subject}
          id={id}
          ref={panel}
          onClick={(event) => {
            if ((event.target as Element).closest('button')) {
              anchor.current?.focus()
              setOpen(false)
            }
          }}
        >
          <strong>{subject}</strong>
          {children}
        </div>
      )}
    </>
  )
}
