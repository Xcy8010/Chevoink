type ConnectionOwner = { token: string; pending: boolean }
const tabOwners = new Map<string, ConnectionOwner>()
export function connectionOwner(runId: string, value?: ConnectionOwner | null): ConnectionOwner | undefined {
  const key = `chevoink:agent-connection:${runId}`
  if (value !== undefined) {
    if (value) tabOwners.set(runId, value)
    else tabOwners.delete(runId)
  }
  try {
    if (value === null) sessionStorage.removeItem(key)
    else if (value) sessionStorage.setItem(key, JSON.stringify(value))
    else {
      const raw = sessionStorage.getItem(key)
      const saved = raw && JSON.parse(raw)
      if (saved && typeof saved.token === 'string' && typeof saved.pending === 'boolean') return saved
    }
  } catch { /* Keep this tab's active grant if storage is unavailable. */ }
  return tabOwners.get(runId)
}

export function rememberStartedConnection<T extends { runId: string; connectionStopToken?: string }>(result: T): T {
  if (result.connectionStopToken) connectionOwner(result.runId, { token: result.connectionStopToken, pending: false })
  return result
}
