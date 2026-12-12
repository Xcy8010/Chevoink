import { CircleGauge, Newspaper, ReceiptText, UserRound } from 'lucide-react'

export type AccountNavId = 'profile' | 'usage' | 'posts' | 'billing'

export const SIDEBAR_NAV: { id: AccountNavId; label: string; href: string; icon: typeof UserRound }[] = [
  { id: 'profile', label: '个人信息', href: '/account/profile', icon: UserRound },
  { id: 'usage', label: '用量明细', href: '/account/usage', icon: CircleGauge },
  { id: 'posts', label: '我的发布', href: '/account/posts', icon: Newspaper },
  { id: 'billing', label: '我的账单', href: '/account/billing', icon: ReceiptText },
]

export const SIDEBAR_COLLAPSE_KEY = 'chevoink:account-sidebar-collapsed'

export function readAccountSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1'
  } catch {
    return false
  }
}
