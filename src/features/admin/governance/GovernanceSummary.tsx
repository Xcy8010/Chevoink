import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { requestJson } from '@/app/api-client'

const queues = [
  { key: 'pending', label: '待受理举报', to: '/admin/governance/reports?status=pending' },
  { key: 'appeals', label: '待受理申诉', to: '/admin/governance/appeals?status=pending' },
  { key: 'review', label: '调查中', to: '/admin/governance?status=investigating' },
  { key: 'overdue', label: '已逾期', to: '/admin/governance?overdue=true' },
] as const

export default function GovernanceSummary() {
  const query = useQuery({
    queryKey: ['governance', 'summary'],
    refetchInterval: 60_000, refetchIntervalInBackground: false, retry: false,
    queryFn: () => requestJson<Record<(typeof queues)[number]['key'], number>>('/api/admin/governance/summary'),
  })
  if (query.isError) return <button type="button" className="underline" onClick={() => void query.refetch()}>待办统计读取失败，重试</button>
  return <nav aria-label="治理待办" aria-busy={query.isPending} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
    {queues.map(({ key, label, to }) => <Link key={key} to={to} aria-label={query.data ? `${label}，${query.data[key]} 件` : `${label}，正在读取`} className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-default)] px-3 py-2 transition-colors hover:bg-[var(--surface-muted)]">
      <span className="text-xs text-[var(--text-secondary)]">{label}</span>
      {query.data ? <strong className="shrink-0 text-base tabular-nums">{query.data[key]}</strong> : <span aria-hidden="true" className="skeleton-shimmer h-4 w-6 shrink-0 rounded"/>}
    </Link>)}
  </nav>
}
