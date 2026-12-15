import { useId, useLayoutEffect, useRef, useState } from 'react'

export function useAdminPopover(alignLeft = false) {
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
      const left = alignLeft ? rect.left : rect.right - card.offsetWidth
      const top = rect.bottom + 6 + card.offsetHeight <= height - 8 ? rect.bottom + 6 : rect.top - card.offsetHeight - 6
      card.style.left = Math.max(8, Math.min(left, width - card.offsetWidth - 8)) + 'px'
      card.style.top = Math.max(8, top) + 'px'
    }
    position()
    const first = card.querySelector<HTMLElement>('input[type=checkbox]')
      ?? card.querySelector<HTMLElement>('button:not([disabled]),a[href]')
    first?.focus({ preventScroll: true })
    const outside = (event: Event) => {
      if (!button.contains(event.target as Node) && !card.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        button.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape, true)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      if (card.isConnected && card.hidePopover) card.hidePopover()
    }
  }, [open, alignLeft])
  return { open, setOpen, anchor, panel, id }
}
