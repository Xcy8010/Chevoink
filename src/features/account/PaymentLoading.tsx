import type { ReactNode } from 'react'

export function PaymentLoading({ children }: { children: ReactNode }) {
  return <span role="status">{children}<span className="payment-dots" aria-hidden="true">
    <i /><i /><i />
  </span></span>
}
