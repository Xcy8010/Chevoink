import type { ReactNode } from 'react'
import { useAdminPopover } from './use-admin-popover'
import { ChevronDown } from 'lucide-react'
import './credit-actions.css'

export function AdminActions({
  label,
  persist = false,
  subject,
  batch,
  children,
}: {
  label?: string
  persist?: boolean
  subject: string
  batch?: boolean
  children: ReactNode
}) {
  const { open, setOpen, anchor, panel, id } = useAdminPopover(batch)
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
        {label ?? (batch ? '批量操作' : '操作')}
        <ChevronDown size={14} aria-hidden />
      </button>
      {(open || persist) && (
        <div
          hidden={!open}
          className="credit-actions-panel"
          role="group"
          aria-label={subject}
          id={id}
          ref={panel}
          onClick={(event) => {
            if (event.currentTarget.contains(event.target as Node) && (event.target as Element).closest('button,a')) {
              anchor.current?.focus({ preventScroll: true })
              setOpen(false)
            }
          }}
        >
          {open && <strong>{subject}</strong>}
          {children}
        </div>
      )}
    </>
  )
}

export default AdminActions
