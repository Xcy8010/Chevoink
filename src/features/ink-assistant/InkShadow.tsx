import { useLayoutEffect, useRef, useState, type PropsWithChildren } from 'react'
import { createPortal } from 'react-dom'
import { isPhoneViewport, subscribeStudioViewport } from '@/lib/handheld'
import { isWindowsDesktopApp } from '@/lib/desktop-app'

// Keep the chat's typography and button resets local. Install the rules
// with the first visible frame, including when a cached video is ready.
export function InkShadow({ id, css, docked, children }: PropsWithChildren<{ id: string; css: string; docked?: boolean }>) {
  const host = useRef<HTMLDivElement>(null)
  const [root, setRoot] = useState<ShadowRoot | null>(null)
  useLayoutEffect(() => {
    const node = host.current!
    setRoot(node.shadowRoot ?? node.attachShadow({ mode: 'open' }))
    // Shadow styles must not use Chromium-only :host-context. Mirror the
    // presentation bit onto the host, also retaining narrow standalone chats.
    const source = document.documentElement
    const sync = () => node.toggleAttribute('data-studio-pocket', source.hasAttribute('data-studio-pocket') || isPhoneViewport())
    const observer = new MutationObserver(sync)
    observer.observe(source, { attributes: true, attributeFilter: ['data-studio-pocket'] })
    const release = subscribeStudioViewport(sync)
    sync()
    return () => { observer.disconnect(); release() }
  }, [])
  return <div id={id} ref={host} data-ink-ui={isWindowsDesktopApp() ? 'windows' : 'studio'} data-docked={docked ? '' : undefined}>
    {/* Keep sizing rules installed through child layout cleanups that read
        the departing portrait. React removes portal siblings in tree order. */}
    {root && createPortal(<>{children}<style>{css}</style></>, root)}
  </div>
}
