import { planOrder, plans, type PlanId } from '../../../../shared/membership'

export function ModelPlanScopePicker({ label, value, onChange }: {
  label: string
  value: PlanId[] | null | undefined
  onChange: (value: PlanId[] | null) => void
}) {
  const all = !value?.length || value.length === planOrder.length
  function toggle(plan: PlanId, checked: boolean) {
    const next = new Set(all ? [] : value)
    if (checked) next.add(plan)
    else next.delete(plan)
    if (!next.size) return
    onChange(next.size < planOrder.length ? planOrder.filter(id => next.has(id)) : null)
  }

  return <fieldset className="min-w-0">
    <legend className="mb-2 text-sm font-medium">{label}</legend>
    <div className="flex flex-wrap gap-2 text-sm">
      <button type="button" aria-pressed={all} onClick={() => onChange(null)}
        className="rounded-lg border border-[var(--border-default)] px-2.5 py-1.5 aria-pressed:bg-[var(--surface-muted)]">
        全部套餐
      </button>
      {planOrder.map(plan => {
        const checked = !all && (value?.includes(plan) ?? false)
        return <label key={plan} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] px-2.5 py-1.5">
          <input type="checkbox" checked={checked} disabled={checked && value?.length === 1}
            onChange={event => toggle(plan, event.target.checked)} />
          {plans[plan].name}
        </label>
      })}
    </div>
  </fieldset>
}
