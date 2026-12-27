import { createContext, useContext } from 'react'
import type { InkInbox, InkView } from '../../../shared/contracts/ink-assistant'
import type { InkIdentity, PetPreferences } from './ink-client'

export type InkSessionState = {
  owner: string
  identity?: InkIdentity
  failed: boolean
  unread: number
  full: boolean
  mini: boolean
  pet: PetPreferences
  setPet: (value: Partial<PetPreferences>) => void
  togglePet: () => void
  open: () => void
  changeMini: (open: boolean) => void
  leave: (keepMini?: boolean) => void
  viewed: (inbox: InkInbox) => void
  refresh: (broadcast?: boolean) => void
  updated: (view: InkView) => void
  novelId?: string
  binding: { current: { open: () => void; settings: () => void; sessionId?: string } | null }
}
export const InkContext = createContext<InkSessionState | null>(null)
export const useInk = () => useContext(InkContext)
