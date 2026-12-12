import { useEffect, useState, type ReactNode } from 'react'
import { createBrowserStartupPrompt, StartupPromptContext } from './startup-prompt'

export default function StartupPromptProvider({ children }: { children: ReactNode }) {
  const [prompt] = useState(createBrowserStartupPrompt)
  useEffect(() => {
    function requestReleaseNotice(event: Event) {
      const active = document.activeElement
      if (document.hidden || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
        (active instanceof HTMLElement && (active.isContentEditable || active.matches('input, textarea, [role="textbox"]'))) ||
        !prompt.claim('announcement')) event.preventDefault()
    }
    document.addEventListener('chevoink:before-release-notice', requestReleaseNotice)
    prompt.start()
    return () => document.removeEventListener('chevoink:before-release-notice', requestReleaseNotice)
  }, [prompt])
  return <StartupPromptContext.Provider value={prompt}>{children}</StartupPromptContext.Provider>
}
