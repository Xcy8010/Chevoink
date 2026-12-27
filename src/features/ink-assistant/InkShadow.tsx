import { useLayoutEffect, useRef, useState, type PropsWithChildren } from 'react'
import { createPortal } from 'react-dom'
import { isWindowsDesktopApp } from '@/lib/desktop-app'

// Keep the chat's typography and button resets local. Install the rules
// with the first visible frame, including when a cached video is ready.
export function InkShadow({ id, css, docked, children }: PropsWithChildren<{ id: string; css: string; docked?: boolean }>) {
  const host = useRef<HTMLDivElement>(null)
  const [root, setRoot] = useState<ShadowRoot | null>(null)
  useLayoutEffect(() => {
    const node = host.current!
    setRoot(node.shadowRoot ?? node.attachShadow({ mode: 'open' }))
  }, [])
  return <div id={id} ref={host} data-ink-ui={isWindowsDesktopApp() ? 'windows' : 'studio'} data-docked={docked ? '' : undefined}>
    {root && createPortal(<><style>{css}</style>{children}</>, root)}
  </div>
}
