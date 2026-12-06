import { MAX_ADMIN_ACTIVE_DAYS } from '../../../../shared/contracts/admin-user-time-filters'
import type { AdminUserTimeDraft } from '../admin-user-time-query'

const inputClass = 'h-11 w-full min-w-0 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] px-3 text-sm text-[var(--text-primary)]'

export default function AdminUserTimeFields({ value, onChange, fieldClass = inputClass }: {
  value: AdminUserTimeDraft
  onChange: (value: AdminUserTimeDraft) => void
  fieldClass?: string
}) {
  return <div className="grid min-w-0 gap-2 sm:grid-cols-3">
    <label className="grid min-w-0 gap-1 text-sm">最近活跃天数
      <input type="number" min={1} max={MAX_ADMIN_ACTIVE_DAYS} step={1} className={fieldClass} placeholder="不限"
        value={value.activeWithinDays} onChange={event => onChange({ ...value, activeWithinDays: event.target.value })} />
    </label>
    <label className="grid min-w-0 gap-1 text-sm">注册开始日期（北京时间）
      <input type="date" className={fieldClass} max={value.registeredBefore || undefined}
        value={value.registeredSince} onChange={event => onChange({ ...value, registeredSince: event.target.value })} />
    </label>
    <label className="grid min-w-0 gap-1 text-sm">注册结束日期（含当日）
      <input type="date" className={fieldClass} min={value.registeredSince || undefined}
        value={value.registeredBefore} onChange={event => onChange({ ...value, registeredBefore: event.target.value })} />
    </label>
  </div>
}
