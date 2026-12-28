import { useEffect, useState } from 'react'
import type { InkInbox, InkTurn } from '../../../../shared/contracts/ink-assistant'

// The command response can reach the chat before the refreshed page does.
// Only the unpersisted question may supersede the server's active picker.
export function coverQuestionForDraft(snapshot: string | undefined, provisional?: Pick<InkTurn, 'id' | 'reply'>) {
  return provisional?.reply.component?.kind === 'books' ? provisional.id : snapshot
}

// Both greetings are committed together. Reveal each delivery only once,
// and never acknowledge the second one while the dots are still on screen.
export function useMessageSequence(history: InkTurn[], inbox?: InkInbox, outgoing?: { id: string; until: number }) {
  const only = history.length === 1 ? history[0] : undefined
  const greeting = only?.reply.component?.kind === 'greeting' && inbox?.received === 2 ? only : undefined
  const [opened, setOpened] = useState<{ id: string; step: number }>()
  const step = greeting ? Math.max(inbox!.seen, opened?.id === greeting.id ? opened.step : 0) : 2
  const intro = step < 2 ? greeting?.id : undefined
  useEffect(() => {
    if (!intro) return
    const id = intro
    let timer: number
    function resume() {
      window.clearTimeout(timer)
      if (!document.hidden) timer = window.setTimeout(() => {
        setOpened({ id, step: step + 1 })
      }, step ? 1150 : 640)
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [intro, step])

  // Let an outgoing bubble settle before appending a fast local answer.
  // This changes presentation only. Dispatch and persistence never wait.
  const arrival = step === 1 ? intro : outgoing?.id
  const until = step === 1 ? undefined : outgoing?.until
  const [settled, setSettled] = useState('')
  useEffect(() => {
    if (!arrival) return
    const timer = window.setTimeout(() => setSettled(arrival), until ? Math.max(0, until - Date.now()) : 350)
    return () => window.clearTimeout(timer)
  }, [arrival, until])
  if (intro && greeting && inbox) {
    const staged = { ...greeting, pending: true, acknowledgement: step ? greeting.acknowledgement : undefined }
    return { turns: [staged], displayed: { ...inbox, received: step }, opening: true,
      composing: step === 1 && settled !== intro ? intro : undefined }
  }
  const last = history.at(-1)
  if (last && last.id === outgoing?.id && settled !== outgoing.id && outgoing.until > Date.now() && last.message) {
    const sent = { ...last, pending: true, acknowledgement: undefined }
    return { turns: [...history.slice(0, -1), sent], composing: last.id }
  }
  return { turns: history, displayed: inbox }
}
