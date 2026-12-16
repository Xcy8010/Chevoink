import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CheckCircle2, Info, XCircle, X } from 'lucide-react'

import { useShellStore } from '@/store/useShellStore'
import { cn } from '@/lib/utils'
import { ToastContext, type ToastContextValue, type ToastTone } from './toast-context'

type ToastItem = {
  id: number
  tone: ToastTone
  message: string
  action?: ReactNode
}

const toneConfig = {
  success: { icon: CheckCircle2, className: 'text-[var(--color-success)]' },
  error: { icon: XCircle, className: 'text-[var(--color-error)]' },
  info: { icon: Info, className: 'text-[var(--text-secondary)]' },
} satisfies Record<ToastTone, { icon: typeof Info; className: string }>

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [dialogs, setDialogs] = useState<HTMLDialogElement[]>([])
  const idRef = useRef(0)
  const owner = useShellStore(state => state.sessionUser?.id)
  const lastOwner = useRef(owner)
  useLayoutEffect(() => {
    if (lastOwner.current === owner) return
    lastOwner.current = owner
    setToasts(items => items.filter(item => !item.action))
  }, [owner])
  const viewportRef = useRef<HTMLDivElement>(null)
  const dialog = dialogs.at(-1)
  const useTopLayer = Boolean(dialog && typeof HTMLElement.prototype.showPopover === 'function')

  const registerDialog = useCallback((dialog: HTMLDialogElement) => {
    setDialogs(current => [...current, dialog])
    return () => setDialogs(current => current.filter(item => item !== dialog))
  }, [])

  // Native modal dialogs sit above document z-index and make outside content
  // inert. Keep the single toast viewport inside the active account dialog.
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (useTopLayer && viewport) {
      viewport.setAttribute('popover', 'manual')
      viewport.showPopover()
    }
  }, [dialog, useTopLayer])

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id))
  }, [])

  const toast = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      idRef.current += 1
      const id = idRef.current
      setToasts(current => [...current.filter(item => item.action), ...current.filter(item => !item.action).slice(-2), { id, tone, message }])
      window.setTimeout(() => dismiss(id), 3000)
    },
    [dismiss],
  )

  const value = useMemo<ToastContextValue>(
    () => ({
      toast,
      pinSuccess: (message, action) => {
        const id = ++idRef.current
        setToasts(current => [...current, { id, tone: 'success', message, action }])
      },
      success: (message: string) => toast(message, 'success'),
      error: (message: string) => toast(message, 'error'),
      info: (message: string) => toast(message, 'info'),
      registerDialog,
    }),
    [toast, registerDialog],
  )

  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div ref={viewportRef}
          className={cn('pointer-events-none inset-x-0 bottom-auto z-[150] m-0 flex w-full max-w-none flex-col items-center gap-2 border-0 bg-transparent px-4 py-0',
            dialog && !useTopLayer ? 'absolute top-3' : 'fixed top-[calc(var(--safe-top)+12px)]')}>
          <div className={toasts.some(item => item.action)
            ? 'pointer-events-auto -my-3 flex max-h-[60dvh] max-w-full flex-col items-center gap-2 overflow-y-auto overscroll-contain px-1 py-3'
            : 'contents'}>
          {toasts.map((item) => {
            const config = toneConfig[item.tone]
            const Icon = config.icon
            return (
              <div
                key={item.id}
                role="status"
                className={cn(
                  'animate-toast-slide-down pointer-events-auto flex shrink-0 max-w-[min(420px,100%)] items-center gap-2 rounded-[var(--radius-pill)] border px-4 py-2.5 text-sm font-medium shadow-[var(--shadow-elevated)]',
                  'border-[var(--border-subtle)] bg-[var(--studio-card-bg)] text-[var(--text-primary)] dark:text-white',
                )}
              >
                <Icon className={cn('h-4 w-4 shrink-0', config.className)} />
                <span className={item.action ? "min-w-0 break-words" : "line-clamp-2"}>{item.message}</span>
                {item.action && <>
                  <span className="shrink-0">{item.action}</span>
                  <button type="button" aria-label="关闭提示" className="shrink-0 rounded-full p-1 hover:bg-[var(--surface-muted)]"
                    onClick={() => dismiss(item.id)}><X size={16} /></button>
                </>}
              </div>
            )
          })}
          </div>
        </div>,
        dialog ?? document.body,
      )}
    </ToastContext.Provider>
  )
}
