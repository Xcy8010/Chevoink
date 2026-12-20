import { useQuery } from '@tanstack/react-query'
import { AdminCard, StatusPill } from '../AdminLayout'
import { useAdminSession } from '../admin-shared'
import { getAdminAgent3OperationsMetrics } from '../api'
export function CreationMetrics() {
  const { admin } = useAdminSession()
  const operationsQuery = useQuery({
    queryKey: ['admin', 'agent3', 'operations'],
    queryFn: getAdminAgent3OperationsMetrics,
    enabled: Boolean(admin?.isSuperAdmin),
  })
  return admin?.isSuperAdmin && operationsQuery.data ? (
    <AdminCard>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">近 30 天创作统计</h2>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">只汇总匿名计数、耗时和预算，不读取小说正文。</p>
        </div>
        <StatusPill tone={operationsQuery.data.research.queryBudgetViolations > 0 ? 'danger' : 'neutral'}>
          {operationsQuery.data.research.queryBudgetViolations === 0 ? '已记录 0 次预算越界' : '存在预算越界'}
        </StatusPill>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label="研究构建 / 复用"
          value={`${operationsQuery.data.research.builds} / ${operationsQuery.data.research.reuses}`}
          detail={`复用率 ${Math.round(operationsQuery.data.research.reuseRate * 100)}%`}
        />
        <Metric
          label="单档案搜索"
          value={operationsQuery.data.research.averageSearchesPerBuild.toFixed(1)}
          detail={`平均 ${Math.round(operationsQuery.data.research.averageInputTokensPerBuild)} input tokens`}
        />
        <Metric
          label="前三章试制"
          value={`${operationsQuery.data.prototypes.completed}/${operationsQuery.data.prototypes.total}`}
          detail={`完成率 ${Math.round(operationsQuery.data.prototypes.completionRate * 100)}%`}
        />
        <Metric
          label="隐私与邀请"
          value={`${operationsQuery.data.privacy.analyticsOptOut} 项目退出`}
          detail={`${operationsQuery.data.sharing.accepted} 次邀请已接受`}
        />
      </div>
    </AdminCard>
  ) : null
}
function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-muted)]/40 p-3">
      <p className="text-xs text-[var(--text-secondary)]">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">{detail}</p>
    </div>
  )
}
