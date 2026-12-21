import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

export default function StudioNovelSubmenu({ trigger, autoFocus = true, id, label, headingId, width, children }: {
  autoFocus?: boolean
  trigger: HTMLButtonElement | null
  id: string
  label?: string
  headingId?: string
  width: string
  children: ReactNode
}) {
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const card = panel.current
    if (!autoFocus) return
    const first = card?.querySelector<HTMLElement>('input, button')
    ;(first ?? card)?.focus({ preventScroll: true })
  }, [autoFocus])
  useLayoutEffect(() => {
    const card = panel.current
    const parent = card?.offsetParent
    const list = trigger?.closest<HTMLElement>('.studio-novel-actions')
    if (!card || !(parent instanceof HTMLElement) || !list || !trigger) return
    const place = () => {
      const rect = parent.getBoundingClientRect()
      const top = rect.top + parent.clientTop
      // Leave room for the submenu on small desktop windows.
      const overflow = rect.right + card.offsetWidth + 12 - window.innerWidth
      card.style.left = overflow > 0 ? Math.max(0,parent.clientWidth + 6 - overflow)+'px' : ''
      // offsetTop stays in menu coordinates while the popup is scaling in.
      const anchor = trigger.offsetParent === parent
        ? trigger.offsetTop - list.scrollTop
        : trigger.getBoundingClientRect().top - top
      const available = window.innerHeight - top - card.offsetHeight - 8
      card.style.top = Math.max(0, Math.min(anchor, available)) + 'px'
    }
    place()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null
    observer?.observe(card)
    list.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      list.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [trigger])

  return (
    <section id={id} role={label ? 'group' : 'region'} aria-label={label} aria-labelledby={headingId} ref={panel} tabIndex={-1}
      className={cn('studio-document-picker studio-floating-menu absolute [--studio-motion-origin:top_left] left-[calc(100%+6px)] top-0 flex flex-col rounded-xl border p-1.5 shadow-[var(--shadow-modal)] outline-none', width)}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
        if (!buttons.length) return
        event.preventDefault()
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : (index <= 0 ? buttons.length - 1 : index - 1)
        buttons[next]?.focus()
      }}>
      {children}
    </section>
  )
}
