import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowUpRight, MessageSquare, Activity, CircleDollarSign, ShieldAlert } from 'lucide-react'
import { requestJson } from '@/app/api-client'
import type { AdminAnalyticsPayload } from '../../../../shared/contracts/admin-analytics.js'
import { AdminPageHeader } from '../AdminLayout'
import { listAdminFeedbacks } from '../api'
import AdminAnalytics from '../components/AdminAnalytics'
import GovernanceSummary from '../governance/GovernanceSummary'

export default function AdminDashboardPage() {
  const feedback = useQuery({ queryKey: ['admin', 'attention', 'feedback'], queryFn: () => listAdminFeedbacks({ status: 'pending', page: 1, pageSize: 1 }) })
  const execution = useQuery({ queryKey: ['admin', 'analytics', 'creation', 'day'], queryFn: () => requestJson<AdminAnalyticsPayload>('/api/admin/analytics?period=day&scope=creation'), staleTime: 60000 })
  const cost = useQuery({ queryKey: ['admin', 'analytics', 'cost', 'day'], queryFn: () => requestJson<AdminAnalyticsPayload>('/api/admin/analytics?period=day&scope=cost'), staleTime: 60000 })
  const failed = execution.data?.metrics.find(metric => metric.key === 'failed')
  const cards = [
    { icon: MessageSquare, title: '待处理反馈', value: feedback.isError ? '加载失败' : feedback.isPending ? '加载中…' : `${feedback.data?.counts.pending ?? 0} 条`, to: '/admin/feedback?status=pending', source: '反馈待处理队列 · 当前状态' },
    { icon: Activity, title: '创作执行失败', value: execution.isError ? '加载失败' : execution.isPending ? '加载中…' : failed ? `${failed.total} 次` : '未采集', to: '/admin/creation-records?tab=stats', source: '本日发起执行的当前状态 · UTC+8' },
    { icon: CircleDollarSign, title: '待核估算成本', value: cost.isError ? '加载失败' : cost.isPending ? '加载中…' : cost.data?.cost ? `${cost.data.cost.unknownCalls} 次缺价格或用量` : '未采集', to: '/admin/tokens?tab=cost&period=today', source: '本地用量与公开价 · 不代表待扣 Credits' },
    { icon: ShieldAlert, title: '服务异常', value: '未接入', to: '/admin/tokens?tab=health', source: '尚无连接检测和服务异常观测' },
  ]
  return <div>
    <AdminPageHeader title="运营总览" extra={<Link to="/admin/logs" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-default)] px-4 text-sm">操作审计<ArrowUpRight size={16} /></Link>} />
    <section id="attention" aria-label="待办与异常" className="mb-4">
      <h2 className="sr-only">待办与异常</h2>
      <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">{cards.map(card =>
        <Link key={card.title} to={card.to} aria-label={`查看${card.title}，${card.value}`}
          className="admin-section admin-stat-card min-w-0 !p-3 hover:bg-[var(--surface-muted)] sm:!p-4">
          <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)] sm:text-sm">
            <card.icon size={16} aria-hidden="true" className="hidden shrink-0 sm:block" />
            <span>{card.title}</span>
            <ArrowUpRight size={14} aria-hidden="true" className="ml-auto shrink-0" />
          </div>
          <p className="mt-1 text-base font-semibold tabular-nums sm:text-lg">{card.value}</p>
        </Link>
      )}</div>
      <details className="mt-1 text-xs text-[var(--text-secondary)]">
        <summary className="min-h-11 cursor-pointer py-3">异常统计口径</summary>
        <p>统计快照：{execution.data ? new Date(execution.data.to).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '待取得'}。无样本不代表运行健康。</p>
        <dl className="my-2 space-y-1">{cards.map(card => <div key={card.title} className="flex flex-wrap gap-x-2">
          <dt className="font-medium">{card.title}</dt><dd>{card.source}</dd>
        </div>)}</dl>
      </details>
    </section>
    <div className="mb-4 space-y-2"><h2 className="font-semibold"><Link to="/admin/governance">内容治理待办</Link></h2><GovernanceSummary/></div>
    <h2 className="mb-3 text-base font-semibold">平台趋势</h2><AdminAnalytics scope="dashboard" />
  </div>
}
