import { useSyncExternalStore } from 'react'
import { useShellStore } from '@/store/useShellStore'

const systemQuery = '(prefers-color-scheme: dark)'
const systemIsDark = () => Boolean(window.matchMedia?.(systemQuery).matches)
const light = () => false
const noSubscription = () => () => {}

function watchSystemTheme(update: () => void) {
  const media = window.matchMedia?.(systemQuery)
  media?.addEventListener?.('change', update)
  return () => media?.removeEventListener?.('change', update)
}

export function useTheme() {
  const preference = useShellStore(state => state.theme)
  const systemDark = useSyncExternalStore(
    preference === 'system' ? watchSystemTheme : noSubscription,
    preference === 'system' ? systemIsDark : light,
    light,
  )
  return preference === 'system' ? (systemDark ? 'dark' : 'light') : preference
}
