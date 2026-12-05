import { useQuery } from '@tanstack/react-query'
import { fetchCreditSummary } from '@/features/account/credits-api'

import { isPlan, planFamily, planFamilyLabels as labels } from '../../shared/membership'

export function PlanName({ name, plan }: { name: string; plan: unknown }) {
  if (typeof plan !== 'string' || !Object.prototype.hasOwnProperty.call(labels, plan)) return <>{name}</>
  const label = labels[plan as keyof typeof labels]
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle">
      <span className="min-w-0 truncate">{name}</span>
      <span aria-label={`套餐 ${label}`} className="shrink-0 rounded-md border border-current px-1.5 text-[10px] font-semibold leading-[16px] tracking-normal opacity-80">{label}</span>
    </span>
  )
}

export function OwnPlanName({ name, id }: { name: string; id: string }) {
  const summary = useQuery({
    queryKey: ['credits', 'summary', id], queryFn: fetchCreditSummary, staleTime: 15_000,
  })
  return <PlanName name={name} plan={isPlan(summary.data?.plan) ? planFamily(summary.data.plan) : summary.data?.plan === 'public_beta' ? 'free' : undefined} />
}
