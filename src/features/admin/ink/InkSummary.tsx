import type { AdminInkMetrics, AdminInkStats } from '../../../../shared/contracts/admin-ink'
import { plans } from '../../../../shared/membership'
import { Facts } from './InkRead'
import { metric } from './display'

function sample(value: number | null, unit: string, count: number) {
  return metric(value, unit) + ' · ' + metric(count) + ' 样本'
}

function Measures({ row }: { row: AdminInkMetrics }) {
  return <Facts entries={[
    ['已追踪 / 运行数', metric(row.tracedRuns) + ' / ' + metric(row.runs)],
    ['运行成功率', sample(row.successRate, '%', row.outcomeSamples)],
    ['模型首份回执均时', sample(row.averageFirstResponseMs, ' ms', row.firstResponseSamples)],
    ['平均耗时', sample(row.averageDurationMs, ' ms', row.durationSamples)],
  ]} />
}

export function InkSummary({ stats, users }: { stats: AdminInkStats; users: boolean }) {
  if (users) return <section aria-label="用户统计">
    <Facts entries={[
      ['当前领养人数', metric(stats.adoptedUsers)], ['匹配活跃人数', metric(stats.activeUsers)],
      ['活跃用户人均请求', metric(stats.averageRunsPerActiveUser, ' 次')],
    ]} />
    <h2 className="mt-3 text-sm font-semibold">套餐分布 · 当前领养 / 匹配活跃</h2>
    <Facts entries={stats.plans.map(row => [plans[row.plan].name, metric(row.adopted) + ' / ' + metric(row.active)])} />
  </section>
  const peak = Math.max(1, ...stats.trend.map(row => row.runs))
  return <section aria-label="运行统计">
    <Measures row={stats} />
    <details>
      <summary className="cursor-pointer py-3 text-sm font-semibold">每日趋势（北京时间）</summary>
      {stats.trend.length === 0 && <p>暂无数据</p>}
      {stats.trend.map(row => <div className="admin-ink-entry" key={row.date}>
        <div className="flex items-center gap-4">
          <time>{row.date}</time>
          <meter className="min-w-0 flex-1" aria-label={row.date + ' 运行数'} min={0} max={peak} value={row.runs} />
        </div>
        <Measures row={row} />
      </div>)}
    </details>
  </section>
}
