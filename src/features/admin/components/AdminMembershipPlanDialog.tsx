import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import Button from '@/components/ui/Button'
import { planOrder, plans, type PlanId } from '../../../../shared/membership'
import type { AdminMembershipPlanChange, AdminMembershipPlanVersion } from '../../../../shared/contracts/admin-membership-plan'
import { useAdminDialog } from '../admin-dialog'
import { formatDateTime } from '../admin-shared'
import { adjustAdminUserPlan } from '../api'
import AdminDangerActionDialog from './AdminDangerActionDialog'

export default function AdminMembershipPlanDialog({ user, current, resetsAt, onClose, onApplied }: {
  user: { id: string; nickname: string }
  current: AdminMembershipPlanVersion
  resetsAt: string | null
  onClose: () => void
  onApplied: () => void
}) {
  const titleId = useId()
  const [plan, setPlan] = useState<PlanId | ''>('')
  const [cycle, setCycle] = useState<AdminMembershipPlanChange['cycle']>('keep')
  const [reason, setReason] = useState('')
  const [prepared, setPrepared] = useState<AdminMembershipPlanChange | null>(null)
  const dialogRef = useAdminDialog<HTMLElement>(!prepared, onClose)
  const ready = plan !== '' && reason.trim().length >= 2
  const termEffect = plan === 'free' ? '切换到 Free 后，付费会员有效期结束。'
    : cycle === 'keep' && current.subscriptionEndsAt ? '付费会员到期时间保持不变。'
      : '付费会员有效期从调整时起算。'
  const quotaEffect = cycle === 'keep'
    ? resetsAt ? '保留本期已用额度和原重置时间。' : '套餐额度仍在实际使用后开始计时。'
    : '清零本期套餐已用量，下次实际使用时开始计时。'

  if (prepared) return <AdminDangerActionDialog
    open title={`确认调整 ${user.nickname} 的套餐`}
    description={`${plans[current.plan].name} → ${plans[prepared.plan].name}，立即生效。${termEffect}${quotaEffect}`}
    confirmation="CHANGE_PLAN" onClose={onClose}
    onConfirm={async payload => {
      await adjustAdminUserPlan(user.id, { ...prepared, ...payload })
      onApplied()
    }}
  />

  return createPortal(<div className="admin-portal fixed inset-0 z-[160] flex items-center justify-center overflow-y-auto bg-black/35 p-4 backdrop-blur-[2px]">
    <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="admin-dialog-sheet my-auto w-full max-w-lg rounded-2xl border border-[var(--border-default)] bg-[var(--surface-default)] p-6 shadow-xl">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-semibold">调整套餐</h2>
          <p className="mt-1 break-words text-sm text-[var(--text-secondary)]">{user.nickname} · {plans[current.plan].name}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="关闭套餐调整" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-[var(--surface-muted)]"><X size={18} /></button>
      </div>
      <form className="mt-4 space-y-4" onSubmit={event => {
        event.preventDefault()
        if (ready && plan) setPrepared({ plan, cycle, current, reason: reason.trim(), requestKey: crypto.randomUUID() })
      }}>
        <dl className="grid grid-cols-2 gap-3 rounded-xl bg-[var(--surface-muted)] p-3 text-sm">
          <div><dt className="text-[var(--text-secondary)]">会员到期</dt><dd className="mt-1 font-medium">{current.subscriptionEndsAt ? formatDateTime(current.subscriptionEndsAt) : '无付费期限'}</dd></div>
          <div><dt className="text-[var(--text-secondary)]">额度重置</dt><dd className="mt-1 font-medium">{resetsAt ? formatDateTime(resetsAt) : '尚未开始计时'}</dd></div>
        </dl>
        <label className="block text-sm font-medium">目标套餐
          <select required value={plan} onChange={event => setPlan(event.target.value as PlanId | '')}
            className="mt-2 block min-h-11 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] px-3">
            <option value="">选择目标套餐</option>
            {planOrder.filter(id => id !== current.plan).map(id => <option key={id} value={id}>{plans[id].name}</option>)}
          </select>
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">时间周期</legend>
          <label className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-default)] px-3 text-sm">
            <input type="radio" name="membership-plan-cycle" checked={cycle === 'keep'} onChange={() => setCycle('keep')} />
            保留当前周期
          </label>
          <label className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-default)] px-3 text-sm">
            <input type="radio" name="membership-plan-cycle" checked={cycle === 'restart'} onChange={() => setCycle('restart')} />
            重开时间周期
          </label>
        </fieldset>
        {plan && <p className="text-sm leading-6 text-[var(--text-secondary)]" aria-live="polite">{termEffect}{quotaEffect}</p>}
        <label className="block text-sm font-medium">调整原因
          <textarea required minLength={2} maxLength={500} rows={2} value={reason} onChange={event => setReason(event.target.value)}
            className="mt-2 block w-full resize-y rounded-lg border border-[var(--border-strong)] bg-[var(--surface-default)] p-3 text-sm" />
        </label>
        <div className="flex justify-end gap-2 border-t border-[var(--border-default)] pt-4">
          <Button type="button" onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={!ready}>验证并确认</Button>
        </div>
      </form>
    </section>
  </div>, document.body)
}
