type ConnectionObservation = { token: string; pending: boolean } | { observerIndependent: true }
const tabObservations = new Map<string, ConnectionObservation>()

export function connectionObservation(runId: string, value?: ConnectionObservation | null): ConnectionObservation | undefined {
  const key = 'chevoink:agent-connection:' + runId
  if (value !== undefined) {
    if (value) tabObservations.set(runId, value)
    else tabObservations.delete(runId)
  }
  try {
    if (value === null) sessionStorage.removeItem(key)
    else if (value) sessionStorage.setItem(key, JSON.stringify(value))
    else {
      const raw = sessionStorage.getItem(key)
      const saved = raw && JSON.parse(raw)
      if (saved?.observerIndependent === true) return { observerIndependent: true }
      if (saved && typeof saved.token === 'string' && typeof saved.pending === 'boolean') return saved
    }
  } catch { /* Keep this tab's active observation policy if storage is unavailable. */ }
  return tabObservations.get(runId)
}

export function rememberStartedConnection<T extends { runId: string; connectionStopToken?: string; observerIndependent?: true }>(result: T): T {
  if (result.observerIndependent) connectionObservation(result.runId, { observerIndependent: true })
  else if (result.connectionStopToken) connectionObservation(result.runId, { token: result.connectionStopToken, pending: false })
  return result
}
