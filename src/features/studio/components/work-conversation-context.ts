import { createContext, useCallback, useContext, useState } from 'react'

export type ConversationLoadPhase = 'ready' | 'pending' | 'skeleton'

export type WorkConversation = {
  collapsed: boolean
  expand: () => void
  activityDock?: 'expanded' | 'collapsed'
  setConversationLoadPhase?: (phase: ConversationLoadPhase) => void
}

export const defaultWorkConversation: WorkConversation = { collapsed: false, expand: () => {} }
export const WorkConversationContext = createContext(defaultWorkConversation)
export const useWorkConversation = () => useContext(WorkConversationContext)

/** Moving the portal container lets both layouts share one mounted conversation. */
export function useDesktopConversationHost() {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const attach = useCallback((slot: HTMLDivElement | null) => {
    if (!slot) return
    if (host) slot.appendChild(host)
    else {
      const container = document.createElement('div')
      container.className = 'h-full min-h-0'
      slot.appendChild(container)
      setHost(container)
    }
  }, [host])
  return { host, attach }
}
