import { createContext } from 'react'
import { useShellStore } from '@/store/useShellStore'
import type { User } from '../../../shared/contracts'

export const STUDIO_PHONE_REQUEST = 'chevoink:studio-phone-verification'
export const StudioAccountDialogContext = createContext(false)

export function studioPhoneRequired(user: User | null | undefined) {
  if (!user || user.studioPhoneVerificationExempt === true) return false
  if (typeof user.phoneVerified === 'boolean') return !user.phoneVerified
  return user.studioPhoneVerificationRequired ?? user.emailAuthEnabled === true
}

export function requestStudioPhoneVerification() {
  const { authStatus, sessionUser } = useShellStore.getState()
  if (authStatus !== 'authenticated' || !studioPhoneRequired(sessionUser)) return false
  window.dispatchEvent(new Event(STUDIO_PHONE_REQUEST))
  return true
}
