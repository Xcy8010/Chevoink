import { useCallback, useLayoutEffect, useRef } from 'react'
import { readNextPromptText } from '../../../../shared/contracts/agent-next-prompt.js'
import { observeAgentNextPrompt, supplementAgentNextPrompt } from './agentApi'
import { isRunActive, useAgentStore } from './agentStore'

/** A live completion may request generation; reopened history only observes its existing work. */
export function useMissingNextPrompt(sessionId: string | null) {
  const attempt = useRef<{ runId: string; observer?: AbortController } | null>(null)
  const requestMissing = useCallback((runId: string, offered?: string, observeOnly = false) => {
    if (!sessionId || readNextPromptText(offered) || attempt.current?.runId === runId) return
    attempt.current?.observer?.abort()
    const observer = observeOnly ? new AbortController() : undefined
    const token = { runId, observer }
    attempt.current = token
    if (!observeOnly) useAgentStore.setState({ pendingNextPromptRunId: runId })
    const result = observer ? observeAgentNextPrompt(sessionId, runId, observer.signal) : supplementAgentNextPrompt(sessionId, runId)
    void result.then(({ nextPrompt }) => {
      if (!nextPrompt || attempt.current !== token) return
      const current = useAgentStore.getState()
      if (current.loadedSessionId !== sessionId || readNextPromptText(current.nextPrompt?.text)) return
      const lastMessage = current.messages.at(-1)
      const owner = current.phase === 'idle' ? lastMessage?.runTiming?.sourceRunId ?? lastMessage?.runId
        : current.phase === 'succeeded' ? current.runId : null
      if (owner === runId) useAgentStore.setState({ nextPrompt: { runId, text: nextPrompt } })
    }).catch(() => { /* Completion and the author's draft remain independent of the optional suggestion. */ })
      .finally(() => {
        if (attempt.current === token && useAgentStore.getState().pendingNextPromptRunId === runId) {
          useAgentStore.setState({ pendingNextPromptRunId: null })
        }
      })
  }, [sessionId])

  useLayoutEffect(() => {
    const observePending = (current: ReturnType<typeof useAgentStore.getState>) => {
      if (current.loadedSessionId === sessionId && current.pendingNextPromptRunId && !isRunActive(current.phase)) {
        requestMissing(current.pendingNextPromptRunId, current.nextPrompt?.text, true)
      }
    }
    const unsubscribe = useAgentStore.subscribe((current, previous) => {
      if (current.phase === 'succeeded' && isRunActive(previous.phase) && current.activeSessionId === sessionId
        && current.runId && current.runId === previous.runId && !current.runGoalId && !current.authorEnded) {
        requestMissing(current.runId, current.nextPrompt?.text, !previous.localAdmission)
      } else if (current.pendingNextPromptRunId !== previous.pendingNextPromptRunId) {
        if (!current.pendingNextPromptRunId) attempt.current?.observer?.abort()
        else observePending(current)
      }
    })
    observePending(useAgentStore.getState())
    return () => { unsubscribe(); attempt.current?.observer?.abort(); attempt.current = null }
  }, [sessionId, requestMissing])
  return requestMissing
}
