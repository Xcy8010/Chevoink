import { useLayoutEffect, useRef, useState, type PropsWithChildren } from 'react'
import { createPortal } from 'react-dom'
import { isFoldLayout, isNativeAndroidTablet, isPhoneViewport, subscribeStudioViewport } from '@/lib/handheld'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { isNativeApp, restoreNativeSystemBarsToTheme } from '@/lib/native-app'
import { watchFoldInkKeyboard } from './thread/fold-keyboard'

// Keep the chat's typography and button resets local. Install the rules
// with the first visible frame, including when a cached video is ready.
export function InkShadow({ id, css, docked, parked, children }: PropsWithChildren<{ id: string; css: string; docked?: boolean; parked?: boolean }>) {
  const host = useRef<HTMLDivElement>(null)
  const [root, setRoot] = useState<ShadowRoot | null>(null)
  useLayoutEffect(() => {
    const node = host.current!
    setRoot(node.shadowRoot ?? node.attachShadow({ mode: 'open' }))
    // Shadow styles must not use Chromium-only :host-context. Mirror the
    // presentation bit onto the host, also retaining narrow standalone chats.
    const source = document.documentElement
    const sync = () => {
      node.toggleAttribute('data-studio-pocket', source.hasAttribute('data-studio-pocket') || isPhoneViewport())
      node.toggleAttribute('data-ink-fold', isFoldLayout())
      node.toggleAttribute('data-ink-tablet-portrait', isNativeAndroidTablet() &&
        (window.screen.orientation?.type?.startsWith('portrait') ?? window.screen.height >= window.screen.width))
    }
    const observer = new MutationObserver(sync)
    observer.observe(source, { attributes: true, attributeFilter: ['data-studio-pocket'] })
    const release = subscribeStudioViewport(sync)
    sync()
    return () => { observer.disconnect(); release() }
  }, [])
  useLayoutEffect(() => {
    if (root && docked && !parked) return watchFoldInkKeyboard(root)
  }, [root, docked, parked])
  // Only docked Android surfaces can own a native screen edge. Observe the
  // actual sheet/inspector/page state, not the streaming message subtree.
  useLayoutEffect(() => {
    if (!root || !docked || parked || !isNativeApp() || !/Android/i.test(navigator.userAgent)) return
    let frame = 0
    const refresh = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; restoreNativeSystemBarsToTheme() })
    }
    const observer = new MutationObserver(records => {
      if (records.some(record => record.target === root)) bind()
      refresh()
    })
    function bind() {
      observer.disconnect()
      observer.observe(root!, { childList: true })
      for (const surface of root!.querySelectorAll('.sheet,.drawer,.event-stage')) {
        observer.observe(surface, { attributes: true, attributeFilter: ['class', 'data-detail', 'data-ink-phone', 'aria-hidden', 'hidden'] })
      }
    }
    const settled = (event: Event) => {
      if (event.target instanceof Element && event.target.matches('.sheet,.drawer,.event-stage,.event-detail,.event-home,.photo-room,dialog')) refresh()
    }
    const events = ['transitionend', 'animationend', 'toggle', 'close']
    bind()
    events.forEach(event => root.addEventListener(event, settled, true))
    refresh()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      events.forEach(event => root.removeEventListener(event, settled, true))
      queueMicrotask(() => restoreNativeSystemBarsToTheme())
    }
  }, [root, docked, parked])
  return <div id={id} ref={host} data-ink-ui={isWindowsDesktopApp() ? 'windows' : 'studio'} data-docked={docked ? '' : undefined}>
    {/* Keep sizing rules installed through child layout cleanups that read
        the departing portrait. React removes portal siblings in tree order. */}
    {root && createPortal(<>{children}<style>{css}</style></>, root)}
  </div>
}
