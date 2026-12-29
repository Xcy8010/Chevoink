import { useSyncExternalStore } from 'react'
import { isMobileClientPlatform } from './desktop-app'

const query = '(max-width:767px)'
export const isPhoneViewport = () => typeof window !== 'undefined' && (window.matchMedia?.(query).matches ?? window.innerWidth < 768)
export const isHandheldUI = () => isMobileClientPlatform() || isPhoneViewport()

export function subscribePhone(listener: () => void) {
  const media = window.matchMedia?.(query)
  media?.addEventListener?.('change', listener)
  return () => media?.removeEventListener?.('change', listener)
}

export function usePocketViewport() {
  return useSyncExternalStore(subscribePhone, isPhoneViewport, () => false)
}
