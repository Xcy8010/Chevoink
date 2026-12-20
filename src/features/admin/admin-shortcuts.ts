import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/app/api-client'
import type { Preferences } from '../../../shared/contracts/admin-workbench.js'
export const shortcutUrl = '/api/admin/me/shortcuts'
export function useShortcuts(owner?: string) {
  return useQuery({
    queryKey: ['admin', 'shortcuts', owner],
    enabled: !!owner,
    queryFn: () => requestJson<Preferences>(shortcutUrl),
    refetchOnWindowFocus: 'always',
    retry: false,
  })
}
