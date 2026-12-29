import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/app/api-client'
import type { AdminInkQuotas } from '../../../../shared/contracts/admin-ink'
import { useAdminSession } from '../admin-shared'

// Cost access is checked against the active release on each request. A previous
// success must not remain visible during revalidation or after a denial.
export function useInkRead<T>(path: string | null) {
  const { admin, denied } = useAdminSession()
  const enabled = !!admin?.id && !denied && !!path
  const query = useQuery({
    queryKey: ['admin', 'ink', admin?.id, path],
    enabled, retry: false, gcTime: 0, staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always',
    queryFn: ({ signal }) => requestJson<T>('/api/admin/ink/' + path, { signal, cache: 'no-store' }),
  })
  return {
    data: enabled && query.isSuccess && query.fetchStatus === 'idle' && !query.isPlaceholderData ? query.data : undefined,
    error: enabled && !query.isFetching ? query.error : null,
    refresh: () => { if (enabled) void query.refetch({ cancelRefetch: false }) },
    loading: query.isFetching,
  }
}

// Credit ordering differs from the independent quota list. Join a single
// bounded lookup by ID. Missing records never inherit a neighbouring balance.
export function usePageQuotas(ids: string[]) {
  const query = useInkRead<AdminInkQuotas>(ids.length
    ? 'quotas?' + new URLSearchParams({ userIds: ids.join(','), page: '1', pageSize: '20' })
    : null)
  return { ...query, byOwner: new Map(query.data?.items.map(row => [row.user.id, row])) }
}
