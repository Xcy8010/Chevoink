import { useState } from 'react'

import { useStartupPrompt, type UpdateOffer } from './startup-prompt'
import UpdatePrompt from './UpdatePrompt'

export default function StartupUpdatePrompt() {
  const { phase, available, claim, closeAutomaticUpdate } = useStartupPrompt()
  const [shown, setShown] = useState<UpdateOffer | null>(null)
  const offer = shown ?? (phase === 'update' ? available : null)
  if (!offer) return null

  return <UpdatePrompt offer={offer} onDismiss={() => { closeAutomaticUpdate(); setShown(null) }} onBeforeShow={() => {
    if (!claim('update')) return false
    setShown(offer)
    return true
  }} />
}
