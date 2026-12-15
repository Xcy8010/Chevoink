import { useLayoutEffect, useRef } from 'react'

const openDialogs: HTMLElement[] = []

export function useAdminDialog<T extends HTMLElement = HTMLDivElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useLayoutEffect(() => {
    if (!open || !ref.current) return
    const dialog = ref.current
    openDialogs.push(dialog)
    const previous = document.activeElement as HTMLElement | null
    const focusable = () => [...ref.current!.querySelectorAll<HTMLElement>('summary,a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]')].filter(element => !element.closest('[hidden],[inert]') && getComputedStyle(element).display !== 'none')
    ;(focusable()[0] ?? dialog).focus({ preventScroll: true })
    const keyboard = (event: KeyboardEvent) => {
      if (openDialogs.at(-1) !== dialog || event.defaultPrevented || event.isComposing) return
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); return }
      if (event.key !== 'Tab') return
      const items = focusable()
      const first = items[0], last = items.at(-1)
      if (!first) { event.preventDefault(); ref.current?.focus() }
      else if (event.shiftKey && (document.activeElement === first || !ref.current?.contains(document.activeElement))) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && (document.activeElement === last || !ref.current?.contains(document.activeElement))) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', keyboard)
    return () => {
      document.removeEventListener('keydown', keyboard)
      const top = openDialogs.at(-1) === dialog
      openDialogs.splice(openDialogs.indexOf(dialog), 1)
      if (top && previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [open])
  return ref
}
