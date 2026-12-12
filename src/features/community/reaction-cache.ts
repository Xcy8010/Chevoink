import type { QueryClient, QueryKey } from '@tanstack/react-query'

// Invalidation alone does not interrupt a request after its last observer left.
// In particular, a late empty response must not make a newly changed list fresh.
export function refreshAfterWrite(client: QueryClient, queryKey: QueryKey) {
  void client.cancelQueries({ queryKey, fetchStatus: 'fetching' })
  return client.invalidateQueries({ queryKey })
}

// A reaction confirms only a few fields. Preserve the age and any outstanding
// invalidation of the full record, and replace reads started before the receipt.
export function patchReaction<T>(
  client: QueryClient,
  queryKey: QueryKey,
  update: (current: T) => T | undefined,
) {
  const state = client.getQueryState<T>(queryKey)
  if (!state) return
  const next = state.data === undefined ? undefined : update(state.data)
  if (state.data !== undefined && next === undefined) return

  const filter = { queryKey, exact: true }
  const refreshing = state.fetchStatus === 'fetching'
  if (refreshing) void client.cancelQueries(filter)
  if (next !== undefined) client.setQueryData(queryKey, next, { updatedAt: state.dataUpdatedAt })
  if (refreshing || state.isInvalidated) void client.invalidateQueries(filter)
}
