import type { ReactNode } from 'react'

export function AdminRowActions({ children, label = '行操作' }: { children: ReactNode; label?: string }) {
  return <div role="group" aria-label={label} className="admin-row-actions">{children}</div>
}
