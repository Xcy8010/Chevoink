import { useEffect, useLayoutEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { notify, setTaskView, type Notice } from '@/features/notifications/delivery'
import { fetchAgentSessionPendingQuestion, fetchSessionsRunStatus } from './agentApi'
import { useAgentStore } from './agentStore'

type Snapshot = Pick<ReturnType<typeof useAgentStore.getState>,
  'runId' | 'activeSessionId' | 'authorEnded' | 'phase' | 'pendingQuestion' | 'pendingApproval' | 'sessionSignals' | 'runningSessionIds'>

function terminal(session: string, runId: string, failed: boolean): Notice {
  // A retry may finish successfully using the interrupted run's ID.
  const kind = failed ? 'failed' : 'done'
  return { session, kind, id: kind + ':' + runId }
}

// A successful live run has no green badge while its session is selected.
// Observe its phase too, including when the whole browser is in background.
export function taskNotices(next: Snapshot, prev: Snapshot) {
  const results: Notice[] = []
  const attention: Array<{ session: string; runId: string }> = []
  const { runId, activeSessionId: session, phase } = next
  const live = session && runId && session === prev.activeSessionId && runId === prev.runId &&
    ['starting', 'running', 'awaiting_input', 'awaiting_approval'].includes(prev.phase)
  if (live && !next.authorEnded) {
    if (phase === 'succeeded' || phase === 'failed' || phase === 'cancelled') {
      results.push(terminal(session, runId, phase !== 'succeeded'))
    } else if (phase === 'awaiting_input' && (prev.phase !== phase || next.pendingQuestion?.callId !== prev.pendingQuestion?.callId)) {
      results.push({ session, kind: 'question', id: 'ask:' + runId + ':' + (next.pendingQuestion?.callId ?? 'input') })
    } else if (phase === 'awaiting_approval' && (prev.phase !== phase || next.pendingApproval?.callId !== prev.pendingApproval?.callId)) {
      results.push({ session, kind: 'approval', id: 'allow:' + runId + ':' + (next.pendingApproval?.callId ?? 'approval') })
    }
  }
  if (next.sessionSignals !== prev.sessionSignals) {
    for (const [id, signal] of Object.entries(next.sessionSignals)) {
      const old = prev.sessionSignals[id]
      if (!signal.runId || (old?.runId === signal.runId && old.kind === signal.kind)) continue
      if (session === id && runId === signal.runId && (next.authorEnded || results.some(event => event.session === id))) continue
      // Initial history hydration (including old red or yellow lights) is silent.
      if (!prev.runningSessionIds.has(id)) continue
      if (signal.kind === 'attention') attention.push({ session: id, runId: signal.runId })
      else results.push(terminal(id, signal.runId, signal.kind === 'failed'))
    }
  }
  return { results, attention }
}

// The store deliberately omits green dots on the selected session. Its
// accepted running -> finished edge can still arrive while the tab is hidden.
export function reconcileTaskNotifications(owner: string | undefined, statuses: Awaited<ReturnType<typeof fetchSessionsRunStatus>>['statuses']) {
  const before = useAgentStore.getState()
  before.syncRemoteRunStatuses(statuses)
  const current = useAgentStore.getState()
  if (!owner || before.runningSessionIds === current.runningSessionIds) return
  for (const [session, entry] of Object.entries(statuses)) {
    if (entry?.status !== 'completed' || entry.authorEnded || !before.runningSessionIds.has(session) ||
      current.runningSessionIds.has(session) ||
      (before.activeSessionId === session && before.runId === entry.runId && current.phase === 'succeeded') ||
      current.sessionSignals[session]?.kind === 'done') continue
    if (current.sessionTerminals[session]?.runId === entry.runId) {
      notify(owner, terminal(session, entry.runId, false))
    }
  }
}

export function useTaskNotifications(owner: string | undefined, session: string | null, settings: boolean, sidebar: boolean) {
  const running = useAgentStore(state => state.runningSessionIds)
  // The desktop sidebar already watches live tasks. Keep the same status
  // reconciliation on mobile and in Editor, where that sidebar isn't mounted.
  const ids = sidebar ? [] : Array.from(running).slice(0, 60)
  const remote = useQuery({
    queryKey: ['agent', 'sessions', 'run-status', owner, ids],
    enabled: !!owner && ids.length > 0,
    queryFn: () => fetchSessionsRunStatus(ids),
    refetchInterval: 10_000,
    refetchIntervalInBackground: true,
    gcTime: 0,
  })
  useEffect(() => {
    if (!sidebar && owner && remote.data) reconcileTaskNotifications(owner, remote.data.statuses)
  }, [owner, sidebar, remote.data])
  useLayoutEffect(() => {
    setTaskView(session, settings)
    return () => setTaskView(null, false)
  }, [session, settings])
  useEffect(() => {
    if (!owner) return
    const controller = new AbortController()
    const unsubscribe = useAgentStore.subscribe((next, prev) => {
      const { results, attention } = taskNotices(next, prev)
      results.forEach(event => notify(owner, event))
      for (const { session, runId } of attention) {
        const signal = next.sessionSignals[session]
        // A remote yellow light can represent either an approval or a question.
        void fetchAgentSessionPendingQuestion(session, controller.signal).then(({ question }) => {
          const current = useAgentStore.getState()
          if (controller.signal.aborted || current.sessionSignals[session] !== signal ||
            current.activeSessionId === session && current.runId === runId && (current.pendingQuestion || current.pendingApproval)) return
          if (question?.runId === runId && question.state === 'waiting') {
            notify(owner, { session, kind: 'question', id: 'ask:' + runId + ':' + question.callId })
          } else {
            notify(owner, { session, kind: 'approval', id: 'allow:' + runId + ':approval' })
          }
        }).catch(() => { /* Never infer permission to sound a different category on a failed read. */ })
      }
    })
    return () => { unsubscribe(); controller.abort() }
  }, [owner])
}
