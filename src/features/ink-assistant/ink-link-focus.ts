import { createContext, useCallback, useRef } from 'react'

export type SettingsFocus = 'memory' | 'permissions' | 'global-models'
export const StudioSettingsFocus = createContext<SettingsFocus | undefined>(undefined)

// A page or lazy setting may mount after the route. Focus exactly once per
// destination and never activate a button, checkbox or editable field.
export function useLinkFocus<T extends HTMLElement>(entry?: string) {
  const pending = useRef(0)
  return useCallback((target: T | null) => {
    const ticket = ++pending.current
    if (!target || !entry) return
    const reveal = () => {
      if (!target.isConnected || ticket !== pending.current) return
      target.focus({ preventScroll: true })
      target.scrollIntoView?.({ block: 'start', behavior: 'instant' })
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(reveal)
    else queueMicrotask(reveal)
  }, [entry])
}
