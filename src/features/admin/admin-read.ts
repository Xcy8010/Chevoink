import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient, QueryFunctionContext, QueryKey } from '@tanstack/react-query'
import { ApiClientError } from '@/app/api-client'

const sessionKey = ['admin', 'me'] as const

export function isAdminDenial(error: unknown): error is ApiClientError {
  return error != null && error instanceof ApiClientError && (error.status === 401 || error.status === 403)
}

// Preserve the configured transport retry policy without retrying a denial.
export function useAdminReadRetry() {
  const retry = useQueryClient().getDefaultOptions().queries?.retry
  return (count: number, error: Error) => {
    if (isAdminDenial(error)) return false
    if (typeof retry === 'function') return retry(count, error)
    if (typeof retry === 'number') return count < retry
    return retry === true
  }
}

// Only these lists use a trailing administrator id. Detail keys (including
// novels/:id) and unrelated capabilities have their own lifecycles.
function owner(key: QueryKey) {
  if (key[0] === 'governance' && key[1] === 'reconciliation') return key[2]
  if (key[0] !== 'admin') return
  switch (key[1]) {
    case 'novels': case 'comments': case 'yunshu-operations': return key[6]
    case 'posts': return key[5]
    case 'supplier-balances': return key[2]
    case 'operations': return key[4]
    case 'token-usage': case 'yunshu-model-usage': return key[3]
  }
}

function usesYunshuLogs(key: QueryKey) {
  return (key[0] === 'governance' && key[1] === 'reconciliation') ||
    (key[0] === 'admin' && (key[1] === 'yunshu-model-usage' || key[1] === 'yunshu-operations'))
}

// A gateway refusal is returned in an HTTP 200 response. It does not deny
// the administrator session, platform governance or independent balances.
export function revokeYunshuLogs({ client, queryKey, signal }: QueryFunctionContext, status: 401 | 403) {
  const id = owner(queryKey)
  if (!signal.aborted && typeof id === 'string' && usesYunshuLogs(queryKey)) {
    revoke(client, id, status, queryKey, 'yunshu')
  }
}

function revoke(client: QueryClient, id: string, status: number, source?: QueryKey, scope: 'admin' | 'yunshu' = 'admin') {
  const current = source && client.getQueryCache().find({ queryKey: source })
  const governanceOnly = scope === 'admin' && status === 403 && source?.[0] === 'governance'
  for (const query of client.getQueryCache().getAll()) {
    if (owner(query.queryKey) !== id || (governanceOnly && query.queryKey[0] !== 'governance')) continue
    if (scope === 'yunshu' && (query === current || !usesYunshuLogs(query.queryKey))) continue
    // Cancel before clearing: the normal cancellation path can restore prior data.
    if (query !== current) void query.cancel({ silent: true })
    if (query !== current && !query.getObserversCount()) {
      client.getQueryCache().remove(query)
    } else if (scope === 'yunshu') {
      const localFailure = status === 401 ? '云枢网关认证失败（401）。' : '云枢网关权限不足（403）。'
      query.setState({
        data: { localFailure, accessFailure: status }, dataUpdatedAt: 0, isInvalidated: true,
        status: 'success', error: null, fetchStatus: 'idle',
      })
    } else {
      query.setState({
        data: undefined, dataUpdatedAt: 0, isInvalidated: true,
        status: 'error', error: new ApiClientError('管理员访问受限', status),
        ...(query === current ? {} : { fetchStatus: 'idle' as const }),
      })
    }
  }
}

export async function readAdminSession<T extends { id: string }>(
  { client, signal }: QueryFunctionContext, read: () => Promise<T>,
) {
  const previous = client.getQueryData<T | null>(sessionKey)
  try {
    const next = await read()
    if (!signal.aborted && previous?.id && previous.id !== next.id) revoke(client, previous.id, 401)
    return next
  } catch (error) {
    if (signal.aborted || !isAdminDenial(error)) throw error
    if (previous?.id) revoke(client, previous.id, error.status)
    // Replace the cached identity so a later transport failure cannot restore it.
    return null
  }
}

export async function readAdminView<T>(
  { client, queryKey, signal }: QueryFunctionContext, read: (signal: AbortSignal) => Promise<T>,
) {
  const id = owner(queryKey)
  if (typeof id !== 'string' || !id) throw new ApiClientError('请重新登录管理后台', 401)
  try {
    return await read(signal)
  } catch (error) {
    if (!signal.aborted && isAdminDenial(error)) {
      revoke(client, id, error.status, queryKey)
      if (client.getQueryData<{ id: string }>(sessionKey)?.id === id) {
        void client.invalidateQueries({ queryKey: sessionKey, exact: true })
      }
    }
    throw error
  }
}
