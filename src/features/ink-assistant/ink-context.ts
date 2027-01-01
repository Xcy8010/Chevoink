import { createContext, useContext } from 'react'
import type { InkInbox, InkSituation, InkView } from '../../../shared/contracts/ink-assistant'
import type { InkIdentity, PetPreferences } from './ink-client'
import type { PortraitScope } from './motion/portrait-journey'
import type { DraftScope } from './thread/use-ink-draft'

export type InkSessionState = {
  owner: string
  identity?: InkIdentity
  failed: boolean
  unread: number
  full: boolean
  mini: boolean
  pet: PetPreferences
  portrait: PortraitScope
  draft: DraftScope
  setPet: (value: Partial<PetPreferences>) => void
  togglePet: () => void
  open: () => void
  changeMini: (open: boolean) => void
  leave: (keepMini?: boolean) => void
  viewed: (inbox: InkInbox) => void
  refresh: (broadcast?: boolean) => void
  resetComplete?: () => void
  updated: (view: InkView) => void
  novelId?: string
  situation?: () => InkSituation
  binding: { current: { open: () => void; settings: () => void; sessionId?: string; chapter?: InkSituation['chapter']; setting?: string
    follow?: (path: string, sessionId?: string) => 'blocked' | 'selected' | undefined } | null }
}
export const InkContext = createContext<InkSessionState | null>(null)
export const useInk = () => useContext(InkContext)
