import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

import { cn } from '@/lib/utils'
import { studioInert, useStudioDismiss } from '@/features/studio/components/use-studio-presence'
import '@/components/ui/modal.css'

type BottomSheetProps = {
  open: boolean
  onClose: () => void
  title?: string
  children: ReactNode
  /** 最大高度比例，默认 85dvh */
  maxHeight?: string
  /** 最小高度（内容少时抽屉也撑到这个高度，如章节评论至少半屏） */
  minHeight?: string
  /** 是否显示关闭按钮 */
  showClose?: boolean
}

/**
 * 手机端全屏底部抽屉。
 * - 从底部滑入，顶部带拖拽指示条
 * - 点击遮罩或按 Escape 关闭
 * - 平板/电脑端自动降级为居中模态
 */
export default function BottomSheet({ open, ...props }: BottomSheetProps) {
  return open ? <OpenBottomSheet {...props} /> : null
}

function OpenBottomSheet({
  onClose,
  title,
  children,
  maxHeight = '85dvh',
  minHeight,
  showClose = true,
}: Omit<BottomSheetProps, 'open'>) {
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const dragStateRef = useRef<{ startY: number; currentY: number } | null>(null)

  const { dismiss, phase } = useStudioDismiss(onClose)
  const requestClose = useCallback(() => {
    if (window.matchMedia?.('(min-width: 768px)').matches) dismiss()
    else onClose()
  }, [dismiss, onClose])

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) requestClose()
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [requestClose])

  useLayoutEffect(() => {
    const previousOverflow = document.body.style.overflow
    const trigger = document.activeElement
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  const handleDragStart = (clientY: number) => {
    dragStateRef.current = { startY: clientY, currentY: clientY }
  }

  const handleDragMove = (clientY: number) => {
    const state = dragStateRef.current
    if (!state || !sheetRef.current) return
    state.currentY = clientY
    const delta = Math.max(0, clientY - state.startY)
    sheetRef.current.style.transform = `translateY(${delta}px)`
  }

  const handleDragEnd = () => {
    const state = dragStateRef.current
    if (!state || !sheetRef.current) return
    const delta = state.currentY - state.startY
    sheetRef.current.style.transform = ''
    dragStateRef.current = null
    if (delta > 96) requestClose()
  }

  return (
    <div
      className="centered-overlay fixed inset-0 z-[70] md:px-6"
      data-phase={phase}
      {...studioInert(phase === 'closing')}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* 遮罩 */}
      <button
        type="button"
        aria-label="关闭"
        onClick={requestClose}
        className="centered-overlay-backdrop absolute inset-0 bg-black/40 animate-fade-in md:animate-none motion-reduce:animate-none"
      />

      {/* 手机端：底部抽屉（bottom 随软键盘上移，输入时整个抽屉被顶到键盘上方）；平板/电脑端：flex 居中模态（不用 translate 定位，避免被动画 transform 覆盖） */}
      <div
        ref={sheetRef}
        className={cn(
          'centered-overlay-panel animate-sheet-slide-up md:animate-none motion-reduce:animate-none absolute inset-x-0 bottom-[var(--keyboard-inset,0px)] flex flex-col overflow-hidden pb-[max(0px,calc(var(--bottom-bar-inset)-var(--keyboard-inset,0px)))] md:pb-0',
          'rounded-t-[var(--radius-xl)] border border-b-0 border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-[var(--shadow-modal)]',
          'md:relative md:inset-auto md:w-[min(560px,100%)]',
          'md:rounded-[var(--radius-xl)] md:border-b',
        )}
        style={{
          maxHeight: `min(${maxHeight}, var(--centered-overlay-height, calc(100dvh - var(--keyboard-inset, 0px))))`,
          // 软键盘弹起时最小高度同样收窄，避免抽屉比可视区还高
          ...(minHeight
            ? { minHeight: `min(${minHeight}, var(--centered-overlay-height, calc(100dvh - var(--keyboard-inset, 0px))))` }
            : {}),
        }}
      >
        {/* 拖拽指示条（仅手机端显示） */}
        <div
          className="flex cursor-grab items-center justify-center pb-1 pt-3 md:hidden touch-none"
          onTouchStart={(event) => handleDragStart(event.touches[0].clientY)}
          onTouchMove={(event) => handleDragMove(event.touches[0].clientY)}
          onTouchEnd={handleDragEnd}
        >
          <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
        </div>

        {title || showClose ? (
          <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3 md:px-5">
            <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-[var(--text-primary)]">
              {title}
            </h2>
            {showClose ? (
              <button
                type="button"
                onClick={requestClose}
                aria-label="关闭"
                className="touch-target inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </div>
  )
}
