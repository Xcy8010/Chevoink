import { AdminChoiceFilter } from './AdminMultiFilter'
import { planOrder, plans } from '../../../../shared/membership'
import type { AdminMembershipTag } from '../../../../shared/contracts/admin'

export function MembershipTag({
  membership,
  detail = false,
}: {
  membership?: AdminMembershipTag
  detail?: boolean
}) {
  if (!membership) return null
  return (
    <span className="ml-2 inline-flex flex-wrap gap-2 text-xs font-normal text-[var(--text-secondary)]">
      <span>
        {plans[membership.plan].name}
        {detail && membership.remainingDays != null ? ' · 剩余 ' + membership.remainingDays + ' 天' : ''}
      </span>
      {detail && membership.betaDays != null && (
        <span title="从注册至正式版切换前，按北京时间自然日计">公测用户 · 参与 {membership.betaDays} 天</span>
      )}
    </span>
  )
}

export function PlanFilter({ value, onChange }: { value: string; onChange: (plan: string) => void }) {
  return (
    <AdminChoiceFilter label="套餐" value={value} options={planOrder.map(id => [id, plans[id].name])} onChange={choice => onChange(choice)} />
  )
}
