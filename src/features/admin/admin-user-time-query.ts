import { useEffect, useState } from 'react'
import {
  adminUserTimeFilterQuery, MAX_ADMIN_ACTIVE_DAYS, type AdminUserTimeFilters,
} from '../../../shared/contracts/admin-user-time-filters'
import { useAdminQueryState } from './admin-query-state'

export type AdminUserTimeDraft = { activeWithinDays: string; registeredSince: string; registeredBefore: string }
export const EMPTY_ADMIN_USER_TIME_DRAFT: AdminUserTimeDraft = { activeWithinDays: '', registeredSince: '', registeredBefore: '' }
export const ADMIN_USER_TIME_ERROR = `请输入 1 至 ${MAX_ADMIN_ACTIVE_DAYS} 的整数活跃天数，并确认注册起止日期有效。`

export function parseAdminUserTimeDraft(draft: AdminUserTimeDraft) {
  return adminUserTimeFilterQuery.safeParse(Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== '')))
}

export function adminUserTimeDraft(filters: AdminUserTimeFilters): AdminUserTimeDraft {
  return {
    activeWithinDays: filters.activeWithinDays === undefined ? '' : String(filters.activeWithinDays),
    registeredSince: filters.registeredSince ?? '',
    registeredBefore: filters.registeredBefore ?? '',
  }
}

export function useAdminUserTimeQuery() {
  const [activeWithinDays, setActiveWithinDays] = useAdminQueryState('activeWithinDays', '')
  const [registeredSince, setRegisteredSince] = useAdminQueryState('registeredSince', '')
  const [registeredBefore, setRegisteredBefore] = useAdminQueryState('registeredBefore', '')
  const [draft, setDraft] = useState({ activeWithinDays, registeredSince, registeredBefore })
  const applied = parseAdminUserTimeDraft({ activeWithinDays, registeredSince, registeredBefore })
  useEffect(() => {
    setDraft({ activeWithinDays, registeredSince, registeredBefore })
  }, [activeWithinDays, registeredSince, registeredBefore])

  function apply() {
    const result = parseAdminUserTimeDraft(draft)
    if (!result.success) return false
    setActiveWithinDays(result.data.activeWithinDays?.toString() ?? '')
    setRegisteredSince(result.data.registeredSince ?? '')
    setRegisteredBefore(result.data.registeredBefore ?? '')
    return true
  }
  function clear() {
    setDraft(EMPTY_ADMIN_USER_TIME_DRAFT)
    setActiveWithinDays('')
    setRegisteredSince('')
    setRegisteredBefore('')
  }
  return { draft, setDraft, applied, apply, clear, draftValid: parseAdminUserTimeDraft(draft).success }
}
