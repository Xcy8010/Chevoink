import { studioInert, useStudioDismiss } from './use-studio-presence'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, LoaderCircle, X } from 'lucide-react'

import Button from '@/components/ui/Button'
import { isMobileClientPlatform } from '@/lib/desktop-app'

import { coverDownloadError, downloadCoverAssetImage, mobileCoverSaveHint } from '../cover-image'
import { useDialogFocusTrap } from './use-dialog-focus-trap'

type ImageLightboxProps = {
  src: string
  alt?: string
  /** 下载时使用的文件名（不传则不显示下载按钮） */
  downloadName?: string
  onClose: () => void
  trapFocus?: boolean
}

/** 图片查看器：全屏放大预览封面图，支持下载，Esc / 点击遮罩关闭 */
export default function ImageLightbox({ src, alt, downloadName, onClose: finishClose, trapFocus = false }: ImageLightboxProps) {
  const { phase, dismiss: onClose } = useStudioDismiss(finishClose)
  const [downloading, setDownloading] = useState(false)
  const [downloadMessage, setDownloadMessage] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  useDialogFocusTrap({ panel, open: trapFocus, onClose })

  useEffect(() => {
    if (trapFocus) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose, trapFocus])

  const handleDownload = async () => {
    if (!downloadName || downloading) return
    setDownloading(true)
    setDownloadMessage('')
    try {
      await downloadCoverAssetImage(src, downloadName)
      if (isMobileClientPlatform()) setDownloadMessage(mobileCoverSaveHint)
    } catch {
      setDownloadMessage(isMobileClientPlatform() ? mobileCoverSaveHint : coverDownloadError)
    } finally {
      setDownloading(false)
    }
  }

  return createPortal(
    <div data-studio-surface="dialog" data-phase={phase} {...studioInert(phase === 'closing')}
      ref={panel}
      tabIndex={trapFocus ? -1 : undefined}
      className="studio-viewport-overlay studio-image-lightbox fixed inset-x-0 z-[140] grid gap-3 bg-[rgba(15,23,42,0.72)] py-4 backdrop-blur-[4px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
    >
      <div className="flex flex-wrap items-center justify-end gap-2" onClick={(event) => event.stopPropagation()}>
        {downloadMessage ? <span role="status" className="rounded-lg bg-[var(--surface-solid)] px-3 py-1.5 text-sm text-[var(--text-primary)]">{downloadMessage}</span> : null}
        {downloadName ? (
          <Button
            onClick={handleDownload}
            variant="secondary"
            size="sm"
            disabled={downloading}
            className="min-h-11 border border-[var(--border-subtle)]"
          >
            {downloading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            下载
          </Button>
        ) : null}
        <Button
          onClick={onClose}
          variant="secondary"
          size="sm"
          className="h-11 w-11 border border-[var(--border-subtle)] px-0"
          aria-label="关闭图片预览"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="relative min-h-0 min-w-0">
        <img data-studio-motion-panel
          src={src}
          alt={alt ?? '图片预览'}
          className="absolute inset-0 m-auto max-h-full max-w-full rounded-[18px] object-contain shadow-[0_24px_64px_rgba(0,0,0,0.45)]"
          onClick={(event) => event.stopPropagation()}
        />
      </div>
    </div>,
    document.body,
  )
}
