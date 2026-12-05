import { planFamily, planOrder, type PlanId } from '../../../shared/membership'

export function planOptions(current: PlanId | null, expanded: boolean, selected?: PlanId) {
  const active = current ?? 'free'
  const rank = planOrder.indexOf(active)
  const next = planOrder.at(rank + 1)
  const family = planFamily(active)
  const all = ['free', 'plus', 'pro', 'ultra'] as const
  const visible = expanded
    ? [...all]
    : all.slice(all.indexOf(family), family === 'free' ? 3 : undefined)
  // A visitor coming from the Ultra tile can see it without expanding the page.
  if (!expanded && family === 'free' && selected === 'ultra') visible[2] = 'ultra'
  const groups = visible.map(item => planOrder.filter(id => planFamily(id) === item))
  return { next, groups }
}
