import { useLayoutEffect, useRef } from 'react'
import type { InkSurfaceHost } from '../ink-surface'
import { inkPresentation } from '../../../../../shared/ink-markup'
import { inkMessage } from '../ink-message'
import '../ink-surface.css'

// Read old transcripts as ordinary conversation. Even an issued legacy form
// is never mounted in chat or forwarded to a writing task.
export function InkMessagePreview({ markup }: { markup: string; host?: InkSurfaceHost }) {
  const parent = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const container = parent.current
    if (!container) return
    const { text } = inkPresentation(markup)
    container.replaceChildren(inkMessage(container.ownerDocument, text))
    return () => container.replaceChildren()
  }, [markup])
  return <div ref={parent} className="ink-preview-host min-w-0" />
}
