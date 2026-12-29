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
  const inShadow = !!dialog && typeof ShadowRoot !== 'undefined' && dialog.getRootNode() instanceof ShadowRoot
  const useTopLayer = Boolean(dialog && toasts.length && typeof HTMLElement.prototype.showPopover === 'function')

  const registerDialog = useCallback((dialog: HTMLDialogElement) => {
    setDialogs(current => [...current, dialog])
    return () => setDialogs(current => current.filter(item => item !== dialog))
  }, [])

  // Native modal dialogs sit above document z-index and make outside content
  // inert. Keep the single toast viewport inside the active account dialog.
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!useTopLayer || !viewport?.isConnected) return
    viewport.setAttribute('popover', 'manual')
    viewport.showPopover()
    return () => {
      if (viewport.isConnected) viewport.hidePopover()
      viewport.removeAttribute('popover')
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
      {toasts.length > 0 && createPortal(
        <div ref={viewportRef}
          className={cn('pointer-events-none inset-x-0 bottom-auto z-[150] m-0 flex w-full max-w-none flex-col items-center gap-2 border-0 bg-transparent px-4 py-0',
            dialog && !useTopLayer ? 'absolute top-3' : 'fixed top-[calc(var(--safe-top)+12px)]')}
          // The project utility stylesheet cannot cross a companion ShadowRoot.
          // Mirror the existing viewport's sizing and pointer behavior there.
          style={inShadow ? { position: useTopLayer ? 'fixed' : 'absolute', top: 'calc(var(--safe-top, 0px) + 12px)',
            left: 0, right: 0, bottom: 'auto', margin: 0, width: '100%', maxWidth: 'none', display: 'flex',
            flexDirection: 'column', alignItems: 'center', gap: 8, padding: '0 16px', border: 0,
            background: 'transparent', pointerEvents: 'none', boxSizing: 'border-box', zIndex: 150 } : undefined}>
          <div className={toasts.some(item => item.action)
            ? 'pointer-events-auto -my-3 flex max-h-[60dvh] max-w-full flex-col items-center gap-2 overflow-y-auto overscroll-contain px-1 py-3'
            : 'contents'}
            style={inShadow ? toasts.some(item => item.action)
              ? { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, maxHeight: '60dvh',
                  maxWidth: '100%', overflowY: 'auto', overscrollBehavior: 'contain', padding: '12px 4px', margin: '-12px 0', pointerEvents: 'none' }
              : { display: 'contents' } : undefined}>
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
                style={inShadow ? { display: 'flex', flexShrink: 0, maxWidth: 'min(420px,100%)', alignItems: 'center',
                  gap: 8, borderRadius: 'var(--radius-pill, 999px)', border: '1px solid var(--border-subtle, var(--line))',
                  background: 'var(--studio-card-bg, var(--float))', color: 'var(--text-primary, var(--text))',
                  padding: '10px 16px', fontSize: 14, lineHeight: '20px', fontWeight: 500,
                  boxShadow: 'var(--shadow-elevated)', pointerEvents: item.action ? 'auto' : 'none' } : undefined}
              >
                <Icon className={cn('h-4 w-4 shrink-0', config.className)}
                  style={inShadow ? { width: 16, height: 16, flexShrink: 0,
                    color: item.tone === 'success' ? 'var(--color-success, #22a06b)' : item.tone === 'error' ? 'var(--color-error, #e45756)' : 'var(--text-secondary, var(--sub))' } : undefined}/>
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
