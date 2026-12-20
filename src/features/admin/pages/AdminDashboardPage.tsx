import { useState } from 'react'
import { useSearchParams, useLocation, useNavigate, Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, ChevronRight, MessageSquare, Shield, ReceiptText, FileWarning, X } from 'lucide-react'
import { requestJson } from '@/app/api-client'
import {
  categories,
  queueLabels,
  type Category,
  type Workbench,
  type FailureDetail,
  type QueueRow,
} from '../../../../shared/contracts/admin-workbench.js'
import AdminAnalytics from '../components/AdminAnalytics'
import { useAdminDialog } from '../admin-dialog'
import { useAdminSession } from '../admin-shared'

const icons = { feedback: MessageSquare, report: Shield, refund: ReceiptText, failure: FileWarning }
const status = { feedback: '待处理', report: '待受理', refund: '待审批', failure: '待排查' }
const date = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: 'long',
  day: 'numeric',
  weekday: 'long',
})
const time = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
function detailLink(row: QueueRow) {
  const id = encodeURIComponent(row.id)
  switch (row.category) {
    case 'feedback':
      return '/admin/feedback?item=' + id
    case 'report':
      return '/admin/governance/reports?status=pending&case=' + id
    case 'refund':
      return '/admin/orders?tab=refunds&refund=' + id
    case 'failure':
      return ''
  }
}
function Failure({ owner, id, close }: { owner: string; id: string; close: () => void }) {
  const ref = useAdminDialog(true, close)
  const client = useQueryClient()
  const key = ['admin', 'failure', owner, id]
  const url = '/api/admin/creation-failures/' + encodeURIComponent(id)
  const { data, isError, refetch } = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => requestJson<FailureDetail>(url, { signal }),
    refetchInterval: 30000,
    refetchOnWindowFocus: 'always',
  })
  const review = useMutation({
    mutationFn: () => requestJson<FailureDetail>(url + '/review', { method: 'POST' }),
    onSuccess: async (value) => {
      await client.cancelQueries({ queryKey: key })
      client.setQueryData(key, value)
      void client.invalidateQueries({ queryKey: ['admin', 'workbench'] })
    },
  })
  return (
    <div className="wb-shade">
      <section ref={ref} tabIndex={-1} className="wb-drawer" role="dialog" aria-label="创作失败详情" aria-modal="true">
        <header>
          <h2>创作失败</h2>
          <button aria-label="关闭" onClick={close}>
            <X size={18} />
          </button>
        </header>
        {isError && <button onClick={() => void refetch()}>暂时无法读取，重试</button>}
        {data ? (
          <>
            <div className="wb-scroll">
              <h3>{data.stage}</h3>
              <dl>
                <dt>运行结果</dt>
                <dd>失败</dd>
                <dt>原因</dt>
                <dd>{data.reason}</dd>
                <dt>时间</dt>
                <dd>{time.format(new Date(data.createdAt))}</dd>
                {data.model && (
                  <>
                    <dt>使用模型</dt>
                    <dd>{data.model}</dd>
                  </>
                )}
                <dt>排查状态</dt>
                <dd aria-live="polite">
                  {data.reviewedAt
                    ? (data.reviewer ?? '管理员') + ' 已于 ' + time.format(new Date(data.reviewedAt)) + ' 排查'
                    : '待排查'}
                </dd>
              </dl>
              {data.source === 'agent' && (
                <Link
                  className="underline"
                  to={'/admin/creation-records?runId=' + encodeURIComponent(data.operationId)}
                >
                  查看任务记录
                </Link>
              )}
              <details>
                <summary>操作编号</summary>
                {data.operationId}
              </details>
            </div>
            {review.isError && <p role="alert">提交结果待确认，请刷新核对。</p>}
            {!data.reviewedAt && (
              <footer>
                <button className="wb-primary" disabled={review.isPending || isError} onClick={() => review.mutate()}>
                  标记已排查
                </button>
              </footer>
            )}
          </>
        ) : (
          !isError && <p>读取中…</p>
        )}
      </section>
    </div>
  )
}

export default function AdminDashboardPage() {
  const { admin } = useAdminSession()
  const [params, set] = useSearchParams()
  const chosen = categories.find((k) => k === params.get('category'))
  const history = chosen === 'failure' && params.get('history') === 'yes'
  const expanded = !!chosen || params.has('all') || params.has('q')
  const location = useLocation()
  const navigate = useNavigate()
  const selected = params.get('failure')
  const [trends, show] = useState(false)
  const query = new URLSearchParams(params)
  query.delete('failure')
  query.delete('all')
  const queue = useQuery({
    queryKey: ['admin', 'workbench', admin?.id, query.toString()],
    enabled: !!admin,
    queryFn: ({ signal }) => requestJson<Workbench>('/api/admin/workbench?' + query, { signal }),
    refetchInterval: 30000,
    refetchOnWindowFocus: 'always',
    refetchOnMount: 'always',
    retry: false,
  })
  const data = queue.data
  function choose(category: Category) {
    const next = new URLSearchParams()
    if (params.has('q')) next.set('q', params.get('q')!)
    if (chosen !== category) next.set('category', category)
    set(next)
  }
  function change(key: string, value: string) {
    const n = new URLSearchParams(params)
    if (key === 'history') {
      n.delete('cursor')
    }
    if (value) n.set(key, value)
    else n.delete(key)
    set(n, key === 'failure' ? { state: { openedFailure: true } } : {})
  }
  return (
    <div className="wb-home">
      <section className="wb-panorama" aria-label="工作概览" id="attention">
        <div>
          <h1>工作概览</h1>
          <span>{date.format(new Date())}</span>
        </div>
        <div className="wb-counts">
          {categories.map((k) => (
            <button key={k} aria-pressed={chosen === k} onClick={() => choose(k)}>
              <span>{queueLabels[k]}</span>
              <strong>{data?.counts[k] ?? '—'}</strong>
            </button>
          ))}
        </div>
      </section>
      <div className="wb-list-title">
        <h2>
          {params.get('q')
            ? '搜索「' + params.get('q') + '」'
            : chosen
              ? queueLabels[chosen]
              : expanded
                ? '全部待办'
                : '最新待办'}
        </h2>
        {chosen === 'failure' && (
          <button onClick={() => change('history', history ? '' : 'yes')}>
            {history ? '返回待排查' : '已排查记录'}
          </button>
        )}
        <button onClick={() => set(expanded ? {} : { all: '1' })}>
          {expanded ? '返回工作台' : '查看全部'}
          <ArrowRight size={16} />
        </button>
      </div>
      {queue.isError || categories.some((k) => data?.counts[k] === null) ? (
        <button role="alert" className="py-3" onClick={() => void queue.refetch()}>
          {categories
            .filter((k) => data?.counts[k] === null)
            .map((k) => queueLabels[k])
            .join('、')}
          读取失败，点击重试
        </button>
      ) : null}
      <div className="wb-table">
        <div className="wb-row wb-head">
          <span>{history ? '已排查事项' : '待办事项'}</span>
          <span>相关用户</span>
          <span>当前状态</span>
          <span>提交时间</span>
        </div>
        {data?.items.slice(0, expanded ? 12 : 6).map((r) => {
          const Icon = icons[r.category]
          const body = (
            <>
              <span>
                <Icon size={17} />
                <b>{r.title}</b>
              </span>
              <span>{r.name}</span>
              <span data-status={r.reviewed ? 'done' : r.category}>{r.reviewed ? '已排查' : status[r.category]}</span>
              <time>{time.format(new Date(r.createdAt))}</time>
              <ChevronRight size={15} />
            </>
          )
          return r.category === 'failure' ? (
            <button key={r.id} className="wb-row" onClick={() => change('failure', r.id)}>
              {body}
            </button>
          ) : (
            <Link className="wb-row" key={r.category + r.id} to={detailLink(r)} state={{ fromWorkbench: true }}>
              {body}
            </Link>
          )
        })}
        {queue.isLoading ? (
          <p role="status">正在读取待办…</p>
        ) : (
          data &&
          !data.items.length &&
          !categories.some((k) => data.counts[k] === null) && (
            <p>
              {history ? '暂无排查记录' : params.has('cursor') || params.has('q') ? '没有符合条件的事项' : '暂无待办'}
            </p>
          )
        )}
      </div>
      {expanded && (
        <div className="wb-pager">
          {params.has('cursor') && <button onClick={() => change('cursor', '')}>返回首页</button>}
          {data?.next && <button onClick={() => change('cursor', data.next!)}>下一页</button>}
        </div>
      )}
      {selected && admin && (
        <Failure
          key={selected}
          id={selected}
          owner={admin.id}
          close={() => {
            if (location.state?.openedFailure) {
              navigate(-1)
              return
            }
            const next = new URLSearchParams(params)
            next.delete('failure')
            set(next, { replace: true })
          }}
        />
      )}
      {!expanded && (
        <details className="wb-trends" onToggle={(e) => show(e.currentTarget.open)}>
          <summary>平台趋势</summary>
          {trends && <AdminAnalytics scope="dashboard" />}
        </details>
      )}
    </div>
  )
}
