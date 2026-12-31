import { useShellStore } from '@/store/useShellStore'

type ConnectionObservation = { token: string; pending: boolean } | { observerIndependent: true }
const tabObservations = new Map<string, ConnectionObservation>()
const handoffKey = 'chevoink:agent-reload'
let initialized = false

// sessionStorage is copied into newly opened windows. Keep a live tab's
// stop grants in memory and hand them off only as that document leaves.
function restoreOnReload() {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  window.addEventListener('pagehide', event => {
    if (event.persisted || !tabObservations.size) return
    const owner = useShellStore.getState().sessionUser?.id
    if (!owner) return
    try {
      sessionStorage.setItem(handoffKey, JSON.stringify({ owner, runs: [...tabObservations] }))
    } catch { /* Storage restrictions leave a reloaded tab as an observer. */ }
  })
  try {
    const raw = sessionStorage.getItem(handoffKey)
    if (!raw) return
    sessionStorage.removeItem(handoffKey)
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (navigation?.type !== 'reload') return
    const saved = JSON.parse(raw)
    if (!saved?.owner || saved.owner !== useShellStore.getState().sessionUser?.id || !Array.isArray(saved.runs)) return
    for (const pair of saved.runs) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue
      const [runId, value] = pair
      if (value?.observerIndependent === true) tabObservations.set(runId, { observerIndependent: true })
      else if (typeof value?.token === 'string' && typeof value.pending === 'boolean') {
        tabObservations.set(runId, { token: value.token, pending: value.pending })
      }
    }
  } catch { /* No verified handoff. */ }
}

export function clearConnectionObservations() {
  tabObservations.clear()
  try { sessionStorage.removeItem(handoffKey) } catch { /* Storage unavailable. */ }
}

export function connectionObservation(runId: string, value?: ConnectionObservation | null): ConnectionObservation | undefined {
  restoreOnReload()
  if (value !== undefined) {
    if (value) tabObservations.set(runId, value)
    else tabObservations.delete(runId)
  }
  if (tabObservations.size > 256) tabObservations.delete(tabObservations.keys().next().value!)
  return tabObservations.get(runId)
}

export function rememberStartedConnection<T extends { runId: string; connectionStopToken?: string; observerIndependent?: true }>(result: T): T {
  if (result.observerIndependent) connectionObservation(result.runId, { observerIndependent: true })
  else if (result.connectionStopToken) connectionObservation(result.runId, { token: result.connectionStopToken, pending: false })
  return result
}
