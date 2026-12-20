import { type ReactNode, useId, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'

export default function AdminFilters({
  children,
  active = false,
  initial = false,
}: {
  children: ReactNode
  active?: boolean
  initial?: boolean
}) {
  const [visible, setVisible] = useState(initial)
  const id = useId()
  return (
    <>
      <button
        className="wb-refine"
        aria-controls={id}
        aria-expanded={visible}
        type="button"
        onClick={() => setVisible(!visible)}
      >
        <SlidersHorizontal size={16} />
        筛选{active && <span aria-label="已设置" />}
      </button>
      <div id={id} hidden={!visible} className="wb-filters">
        {children}
      </div>
    </>
  )
}
