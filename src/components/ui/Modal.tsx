import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type RefObject } from 'react'

import { studioInert, useStudioPresence } from '@/features/studio/components/use-studio-presence'
import { cn } from '@/lib/utils'
import './modal.css'

type ModalProps = Omit<ComponentPropsWithoutRef<'dialog'>, 'open'> & {
  open: boolean
  initialFocus?: string
  returnFocus?: RefObject<HTMLElement>
}

export default function Modal({ open, initialFocus, returnFocus, className, children, ...props }: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const { rendered, phase } = useStudioPresence(open ? true : null)
  const visible = rendered === true

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!visible || !dialog) return
    const trigger = returnFocus?.current ?? document.activeElement
    dialog.showModal()
    if (initialFocus) dialog.querySelector<HTMLElement>(initialFocus)?.focus({ preventScroll: true })
    return () => {
      dialog.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [visible, initialFocus, returnFocus])

  if (!visible) return null
  return <dialog {...props} {...studioInert(phase === 'closing')} ref={dialogRef}
    className={cn('centered-modal', className)} data-studio-surface="dialog" data-phase={phase}>
    {children}
  </dialog>
}
