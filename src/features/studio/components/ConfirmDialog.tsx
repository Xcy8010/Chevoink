import { StudioPresence } from './StudioPresence'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { createPortal } from 'react-dom'

import Button from '@/components/ui/Button'
import { cn } from '@/lib/utils'
import { useDialogFocusTrap } from './use-dialog-focus-trap'
import './compact-confirm.css'

type ConfirmDialogProps = {
  open: boolean
  title: string
  description: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'default' | 'danger'
  showIcon?: boolean
  compact?: boolean
  confirmDisabled?: boolean
  focusInput?: boolean
  busy?: boolean
  overlayClassName?: string
  onConfirm: () => void
  onCancel: () => void
  onDismiss?: () => void
  /** 描述下方的自定义内容（如回退影响预览清单） */
  children?: ReactNode
}

export default function ConfirmDialog(props: ConfirmDialogProps) {
  if (typeof document === 'undefined') return null
  return createPortal(<StudioPresence kind="dialog">{props.open && <ConfirmDialogSurface {...props} />}</StudioPresence>, document.body)
}

function ConfirmDialogSurface({
  open,
  title,
  description,
  confirmLabel = '确定',
  cancelLabel = '取消',
  tone = 'default',
  showIcon = true,
  compact = tone === 'danger',
  confirmDisabled = false,
  focusInput = false,
  busy = false,
  overlayClassName,
  onConfirm,
  onCancel,
  onDismiss = onCancel,
  children,
}: ConfirmDialogProps) {
  const panel = useRef<HTMLDivElement>(null)
  useDialogFocusTrap({ panel, open, focusPanelOnOpen: compact && !focusInput, onClose: () => { if (!busy) onDismiss() } })
  useLayoutEffect(() => { if (open && focusInput) panel.current?.querySelector('input')?.focus({ preventScroll: true }) }, [open, focusInput])
  return (
    <div data-workspace-confirm-dialog role="dialog" aria-modal="true" aria-label={title} className={cn('studio-workspace fixed inset-0 z-[120] flex items-center justify-center px-4 py-8', compact ? 'bg-black/35 backdrop-blur-[1px]' : 'bg-[rgba(15,23,42,0.28)] backdrop-blur-[2px]', overlayClassName)}>
      <div ref={panel} tabIndex={-1} data-studio-motion-panel className={compact ? 'studio-compact-confirm-panel scrollbar-none outline-none' : 'scrollbar-none max-h-[calc(100dvh-4rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-[28px] border border-[var(--border-subtle)] bg-[var(--surface-default)] p-5 shadow-[0_24px_64px_rgba(15,23,42,0.18)]'}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex items-start gap-3">
            {showIcon && !compact && <span
              className={
                tone === 'danger'
                  ? 'inline-flex h-10 w-10 items-center justify-center rounded-[16px] bg-[rgba(127,29,29,0.08)] text-[rgb(153,27,27)]'
                  : 'inline-flex h-10 w-10 items-center justify-center rounded-[16px] bg-[var(--surface-muted)] text-[var(--text-primary)]'
              }
            >
              <AlertTriangle className="h-5 w-5" />
            </span>}
            <div className="min-w-0">
              <h3 className={compact ? "studio-compact-confirm-title" : "text-base font-semibold text-[var(--text-primary)]"}>{title}</h3>
              <p className={compact ? "studio-compact-confirm-description" : "mt-2 text-sm leading-7 text-[var(--text-secondary)]"}>{description}</p>
            </div>
          </div>
          <Button
            onClick={onDismiss}
            disabled={busy}
            variant="ghost"
            size="sm"
            className="studio-compact-confirm-close h-9 w-9 shrink-0 px-0"
            aria-label="关闭确认弹窗"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {children}

        <div className={compact ? "studio-compact-confirm-footer" : "mt-6 flex items-center justify-end gap-2"}>
          <Button onClick={onCancel} variant={compact ? "secondary" : "ghost"} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            onClick={onConfirm}
            variant="secondary"
            disabled={busy || confirmDisabled}
            className={tone === 'danger' ? 'studio-compact-confirm-danger' : compact ? 'studio-compact-confirm-primary' : undefined}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}
