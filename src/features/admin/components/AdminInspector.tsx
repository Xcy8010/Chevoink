import { type ReactNode, useId } from 'react'
import { X } from 'lucide-react'
import { useAdminDialog } from '../admin-dialog'

export default function AdminInspector({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
}) {
  const id = useId()
  const panel = useAdminDialog<HTMLElement>(true, onClose)
  return (
    <div
      className="wb-shade"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        ref={panel}
        aria-labelledby={id}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        className={wide ? 'wb-drawer wb-inspector is-wide' : 'wb-drawer wb-inspector'}
      >
        <header>
          <h2 id={id}>{title}</h2>
          <button type="button" aria-label="关闭" onClick={onClose}>
            <X size={19} />
          </button>
        </header>
        <div className="wb-scroll">{children}</div>
      </section>
    </div>
  )
}
