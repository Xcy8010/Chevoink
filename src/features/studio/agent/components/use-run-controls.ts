import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import type { AgentQuestionDecision, PendingAgentQuestion } from '../../../../../shared/contracts/agent-events.js'
import { AGENT_RECONNECT_STOP_MESSAGE } from '../../../../../shared/agent-reconnect.js'
import { interruptionNeedsStatusCheck, isCustomModelInterruption } from '../../../../../shared/agent-interruption.js'
import { AgentApiError, continueAgentLoopRun, resolveAgentApproval, resolveAgentQuestion, stopAgentLoopRun, type ContinueAgentLoopRunModel } from '../agentApi'
import { isRunActive, useAgentStore, type AgentRunPhase, type PendingApproval, type PendingQuestion } from '../agentStore'

export type ContinueModelIntent = { runId: string; model: ContinueAgentLoopRunModel }

/** Commands are bound to a view epoch: late responses must never affect another task. */
export function useRunControls({ runId, resumeableRunId, sessionId, authorId, phase, pendingApproval, pendingQuestion,
  connect, setActionError, selectedModelRef, refreshPendingQuestion, clearPendingQuestion, refreshHistory, onCreditExhausted, onResumedAttempt }: {
  runId: string | null
  resumeableRunId: string | null
  sessionId: string | null
  authorId?: string | null
  phase: AgentRunPhase
  pendingApproval: PendingApproval | null
  pendingQuestion: PendingQuestion | PendingAgentQuestion | null
  connect: (runId: string, sinceSeq?: number, connectionStopToken?: string, observerIndependent?: true) => void
  setActionError: (error: string | null) => void
  refreshPendingQuestion?: () => void
  refreshHistory?: () => void
  onCreditExhausted?: () => void
  onResumedAttempt?: (previousRunId: string, resumedRunId: string, eventStartSeq?: number) => void
  clearPendingQuestion?: (requestId: string) => void
  /** An author-initiated model choice is bound to its original run. */
  selectedModelRef?: MutableRefObject<ContinueModelIntent | null>
}) {
  const epoch = useRef(0)
  const pending = useRef(new Set<string>())
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null)
  const [continuingRunId, setContinuingRunId] = useState<string | null>(null)
  const waitingRunId = pendingQuestion && 'runId' in pendingQuestion && pendingQuestion.state === 'waiting' ? pendingQuestion.runId : null
  const stoppableRunId = isRunActive(phase) ? runId ?? waitingRunId : waitingRunId
  useLayoutEffect(() => {
    const owner = ++epoch.current
    pending.current = new Set()
    setStoppingRunId(null)
    setContinuingRunId(null)
    return () => { epoch.current = owner + 1 }
  }, [sessionId, runId, resumeableRunId, authorId])
  useEffect(() => {
    if (stoppingRunId !== stoppableRunId) setStoppingRunId(null)
  }, [stoppableRunId, stoppingRunId])

  const command = useCallback(async <T,>(key: string, request: () => Promise<T>, success: (value: T) => void, fallback?: string, failed?: (error: unknown) => boolean | void) => {
    const owner = epoch.current
    const locks = pending.current
    if (locks.has(key)) return
    locks.add(key)
    try {
      const result = await request()
      if (owner === epoch.current) success(result)
      return result
    } catch (error) {
      if (owner !== epoch.current) return
      if (failed?.(error)) return
      if (fallback === undefined) throw error
      setActionError(error instanceof Error ? error.message : fallback)
    } finally {
      locks.delete(key)
    }
  }, [setActionError])

  const handleStop = useCallback(async () => {
    if (!stoppableRunId || stoppingRunId === stoppableRunId) return
    setStoppingRunId(stoppableRunId)
    await command(`stop:${stoppableRunId}`, () => stopAgentLoopRun(stoppableRunId), () => {
      refreshPendingQuestion?.()
      refreshHistory?.()
    }, '停止失败，请稍后再试。', () => setStoppingRunId(null))
  }, [stoppableRunId, stoppingRunId, command, refreshPendingQuestion, refreshHistory])

  const handleContinue = useCallback(async () => {
    const target = runId ?? resumeableRunId
    if (!target) return
    setActionError(null)
    const intent = selectedModelRef?.current
    await command(`continue:${target}`, () => {
      setContinuingRunId(target)
      return continueAgentLoopRun(target, intent?.runId === target ? intent.model : null)
    }, (result) => {
      if (selectedModelRef && intent?.runId === target && selectedModelRef.current === intent) selectedModelRef.current = null
      setContinuingRunId(null)
      onResumedAttempt?.(target, result.runId, result.eventStartSeq)
      useAgentStore.getState().resumeRun(result.runId, sessionId, result.runGoalId, result.eventStartSeq ?? { explicitResume: true })
      connect(result.runId, result.eventStartSeq ?? 0, result.connectionStopToken, result.observerIndependent)
    }, '重试请求未能提交，请稍后再试。', error => {
      setContinuingRunId(null)
      if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) {
        // The request might already have reached the server. Reconcile rather
        // than submitting a second continuation on a lost response.
        refreshHistory?.()
        setActionError(AGENT_RECONNECT_STOP_MESSAGE)
        return true
      }
      if (error instanceof AgentApiError && error.code) {
        const code = error.code === 'AI_PROVIDER_SERVICE_UNAVAILABLE' ? 'provider_service_receipt_pending' : error.code
        if (isCustomModelInterruption(code) && selectedModelRef && selectedModelRef.current === intent) selectedModelRef.current = null
        if (interruptionNeedsStatusCheck(code) || isCustomModelInterruption(code)) {
          useAgentStore.getState().noteResumeableRun(target, { code, message: error.message, at: new Date().toISOString() })
          return true
        }
      }
      if (onCreditExhausted && error instanceof AgentApiError && error.code === 'CREDITS_EXHAUSTED') {
        onCreditExhausted()
        return true
      }
      if (refreshHistory && error instanceof AgentApiError
        && ['STALE_RESUME_TARGET', 'RUN_NOT_PAUSED', 'RUN_IN_PROGRESS', 'RUN_AUTHOR_ENDED', 'RUNTIME_LEASE_BUSY'].includes(error.code ?? '')) {
        refreshHistory()
        return true
      }
    })
  }, [runId, resumeableRunId, sessionId, connect, command, setActionError, selectedModelRef, refreshHistory, onCreditExhausted, onResumedAttempt])

  const handleResolveApproval = useCallback(async (approved: boolean, alwaysAllow: boolean) => {
    if (!runId || !pendingApproval) return
    await command(`approval:${runId}:${pendingApproval.callId}`, () => resolveAgentApproval(runId, {
      callId: pendingApproval.callId, approvalId: pendingApproval.approvalId, approved, alwaysAllow,
    }), () => {}, '提交失败，请稍后再试。')
  }, [runId, pendingApproval, command])

  const handleResolveQuestion = useCallback(async (decision: AgentQuestionDecision) => {
    if (!pendingQuestion) return false
    const authoritative = 'runId' in pendingQuestion
    const target = authoritative ? pendingQuestion.runId : runId
    if (!target) return false
    const result = await command(`question:${target}:${pendingQuestion.requestId ?? pendingQuestion.callId}`, () => resolveAgentQuestion(target, {
      requestId: pendingQuestion.requestId, callId: pendingQuestion.callId, ...decision,
    }), ({ resolved, runId: resumedRunId, messageId, observerIndependent }) => {
      if (!resolved || !authoritative) return
      clearPendingQuestion?.(pendingQuestion.requestId)
      const live = useAgentStore.getState()
      if (resumedRunId && messageId && pendingQuestion.state === 'completed' && 'answer' in decision) {
        live.beginRun(resumedRunId, decision.answer, sessionId, undefined, null, messageId, runId)
        const admitted = useAgentStore.getState()
        if (admitted.runId === resumedRunId && isRunActive(admitted.phase)) connect(resumedRunId, 0, undefined, observerIndependent)
        return
      }
      if (!resumedRunId || live.runId === resumedRunId && isRunActive(live.phase)) return
      if (pendingQuestion.state === 'stopped') live.resumeRun(resumedRunId, sessionId, null, undefined, target)
      else live.resumeRun(resumedRunId, sessionId)
      connect(resumedRunId, 0, undefined, observerIndependent)
    })
    return result?.resolved === true
  }, [runId, sessionId, pendingQuestion, command, clearPendingQuestion, connect])

  return { stoppingRunId, continuingRunId,
    handleStop, handleContinue, handleResolveApproval, handleResolveQuestion }
}
