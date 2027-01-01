import { Ellipsis } from 'lucide-react'
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type Page = 'assistant' | 'editor' | 'tools'
type Placement = { host: HTMLDivElement | null; page: Page }
const FoldActionsContext = createContext<Placement | null>(null)

// Preserve the real buttons and their menu anchors, including during a swipe.
export function FoldAction({ page, children, enabled = true }: {
  page: Page; children: ReactNode; enabled?: boolean
}) {
  const rail = useContext(FoldActionsContext)
  if (!enabled || !rail || rail.page !== page) return <>{children}</>
  return rail.host ? createPortal(children, rail.host) : null
}

// Every page owns its toolbar, outside its scroller but inside its moving
// surface. Keep the provider mounted when folding to preserve editor state.
export function FoldActions({ page, enabled, active, children }: {
  page: Page; enabled: boolean; active: boolean; children: ReactNode
}) {
  const [host, mount] = useState<HTMLDivElement | null>(null)
  return <FoldActionsContext.Provider value={enabled ? { host, page } : null}>
    {enabled && <PageTools page={page} active={active} mount={mount} />}
    {children}
  </FoldActionsContext.Provider>
}

function PageTools({ page, active, mount }: {
  page: Page; active: boolean; mount: (el: HTMLDivElement | null) => void
}) {
  const space = useRef<HTMLSpanElement>(null)
  const group = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [compact, setCompact] = useState(false)
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    if (!active) setOpen(false)
  }, [active])

  useLayoutEffect(() => {
    const available = space.current
    const list = group.current?.querySelector<HTMLElement>('.fold-action-list')
    if (!available || !list || !window.ResizeObserver) return
    // Insets can move the tab bar without resizing the window. Measure
    // the actual free space independently from the collapsed state.
    const measure = () => {
      const padding = list.parentElement?.hasAttribute('data-short') ? 0 : 10
      const short = list.offsetHeight + padding > available.offsetHeight
      setCompact(short)
      if (!short) setOpen(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(available)
    observer.observe(list)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!group.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return <div ref={group} className="fold-studio-actions" role="group" aria-label="当前页面工具"
    data-short={compact || undefined} data-fold-tools={page} data-studio-ignore-swipe="">
    <span ref={space} className="fold-action-space" aria-hidden="true" />
    {compact && <button ref={trigger} type="button" aria-label="页面工具" aria-expanded={open}
      onClick={() => setOpen(value => !value)}><Ellipsis /></button>}
    <div ref={mount} className="fold-action-list" data-agent-mobile-header={page === 'assistant' || undefined}
      {...(compact && !open ? { inert: '' as const } : {})} />
  </div>
}
