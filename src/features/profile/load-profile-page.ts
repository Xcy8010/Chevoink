import { loadWithNetworkRetry } from '@/app/resource-load'
export const loadProfilePage = () => import('@/pages/ProfilePage')

export function preloadProfilePage() {
  void loadWithNetworkRetry(loadProfilePage).catch(() => undefined)
}
