import { useEffect, useState, type ReactNode } from 'react'
import { createBrowserStartupPrompt, StartupPromptContext } from './startup-prompt'
import { isNativeApp } from '@/lib/native-app'

export default function StartupPromptProvider({ children }: { children: ReactNode }) {
  const [prompt] = useState(createBrowserStartupPrompt)
  useEffect(() => {
    function requestReleaseNotice(event: Event) {
      const active = document.activeElement
      const phase = prompt.store.getState().phase
      if (phase === 'checking' || phase === 'update' || document.hidden || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
        (active instanceof HTMLElement && (active.isContentEditable || active.matches('input, textarea, [role="textbox"]')))) {
        event.preventDefault()
      } else if (!event.defaultPrevented && phase === 'announcement') {
        // Keep a late startup announcement from opening over the release dialog.
        // An earlier announcement never consumes a future release notification.
        prompt.claim('announcement')
      }
    }
    document.addEventListener('chevoink:before-release-notice', requestReleaseNotice)
    prompt.start()
    const reconnect = () => { if (!document.hidden) prompt.retryFailedCheck() }
    let wasHidden = document.hidden
    const foreground = () => {
      const hidden = document.hidden
      if (wasHidden && !hidden) prompt.refreshMandatoryUpdate()
      wasHidden = hidden
    }
    if (isNativeApp()) {
      window.addEventListener('online', reconnect)
      document.addEventListener('visibilitychange', foreground)
    }
    return () => {
      document.removeEventListener('chevoink:before-release-notice', requestReleaseNotice)
      window.removeEventListener('online', reconnect)
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [prompt])
  return <StartupPromptContext.Provider value={prompt}>{children}</StartupPromptContext.Provider>
}
