import { yunshuRefresh, limitLabel } from '../yunshu-refresh'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowUpRight, MessageSquare, Activity, CircleDollarSign, ShieldAlert } from 'lucide-react'
import { requestJson } from '@/app/api-client'
import type { AdminAnalyticsPayload } from '../../../../shared/contracts/admin-analytics.js'
import { getAdminYunshuOperations, listAdminFeedbacks } from '../api'
import AdminAnalytics from '../components/AdminAnalytics'
import GovernanceSummary from '../governance/GovernanceSummary'

export default function AdminDashboardPage() {
  const feedback = useQuery({ queryKey: ['admin', 'attention', 'feedback'], queryFn: () => listAdminFeedbacks({ status: 'pending', page: 1, pageSize: 1 }) })
  const execution = useQuery({ queryKey: ['admin', 'analytics', 'creation', 'day'], queryFn: () => requestJson<AdminAnalyticsPayload>('/api/admin/analytics?period=day&scope=creation'), staleTime: 60000 })
  const gateway = useQuery({
    queryKey: ['admin','yunshu-operations','today','health',1,'all'],
    queryFn: ({ signal }) => getAdminYunshuOperations({ period:'today', view:'health', page:1, pageSize:20, kind:'all' }, signal),
    staleTime: 60_000, retry: false, refetchInterval: query => yunshuRefresh(query.state.data), refetchIntervalInBackground: false,
  })
  const log = gateway.data
  const unavailable = gateway.isPending ? '加载中…' : gateway.isError ? '读取失败'
    : log?.accessFailure === 401 ? '认证失败' : log?.accessFailure === 403 ? '权限不足' : log?.state === 'error' ? log.retryAt ? limitLabel(log.retryAt) : '读取失败'
    : log?.state === 'unconfigured' ? '未配置' : log?.state === 'stale' ? '旧快照'
    : !log?.observedAt ? '无快照' : !log.paginationComplete || log.sources.unresolved ? '覆盖不全' : null
  const pending = log && log.cost.unknownDeductionCount + log.cost.unknownRefundCount
  const service = log?.health
  const monitor = service?.observation === 'attention' ? '有异常'
    : !service?.consumeCount ? '无样本' : service.unknownOutcomeCount ? '结果待核' : '有成功记录'
  const failed = execution.data?.metrics.find(metric => metric.key === 'failed')
  const cards = [
    { icon: MessageSquare, title: '待处理反馈', value: feedback.isError ? '加载失败' : feedback.isPending ? '加载中…' : `${feedback.data?.counts.pending ?? 0} 条`, to: '/admin/feedback?status=pending', source: '反馈待处理队列 · 当前状态' },
    { icon: Activity, title: '今日创作失败', value: execution.isError ? '加载失败' : execution.isPending ? '加载中…' : failed ? `${failed.total} 次` : '未采集', to: '/admin/creation-records?tab=stats', source: '本日发起执行的当前状态 · UTC+8' },
    { icon: CircleDollarSign, title: '成本待核算', value: unavailable ?? (log && log.health.consumeCount + log.health.refundCount > 0 ? pending + ' 条' : '无样本'), to: '/admin/tokens?tab=cost&period=today', source: '今日云枢已验证令牌日志中缺少额度的扣费和退款记录，仅限已覆盖来源' },
    { icon: ShieldAlert, title: '服务监测', value: unavailable ?? monitor, to: '/admin/tokens?tab=health', source: '今日云枢调用错误与流式结果，按已配置令牌统计，非实时探测' },
  ]
  return <div className="admin-home">
    <section id="attention" aria-label="待办与异常">
      <div className="admin-panorama">
        <div className="admin-overview-heading"><h1>运营总览</h1><Link to="/admin/logs" className="admin-audit">操作审计<ArrowUpRight size={16} /></Link></div>
      <h2 className="sr-only">待办与异常</h2>
      <div className="admin-queue">{cards.map(card =>
        <Link key={card.title} to={card.to} aria-label={`查看${card.title}，${card.value}`}
          className="admin-queue-item">
          <div className="flex items-center gap-2">
            <card.icon size={16} aria-hidden="true" className="hidden shrink-0 sm:block" />
            <span>{card.title}</span>
            <ArrowUpRight size={14} aria-hidden="true" className="admin-jump" />
          </div>
          <p className="tabular-nums">{card.value}</p>
        </Link>
      )}</div>
      </div>
      <details className="admin-method">
        <summary className="min-h-11 cursor-pointer py-3">异常统计口径</summary>
        <p>统计快照：{execution.data ? new Date(execution.data.to).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '待取得'}。无样本不代表运行健康。</p>
        <dl className="my-2 space-y-1">{cards.map(card => <div key={card.title} className="flex flex-wrap gap-x-2">
          <dt className="font-medium">{card.title}</dt><dd>{card.source}</dd>
        </div>)}</dl>
      </details>
    </section>
    <div className="admin-cases"><h2 className="font-semibold"><Link to="/admin/governance">治理待办</Link></h2><GovernanceSummary/></div>
    <AdminAnalytics scope="dashboard" />
  </div>
}
