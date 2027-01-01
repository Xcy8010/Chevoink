import { Link } from 'react-router-dom'
import Button from '@/components/ui/Button'
import {
  adminInkQuotaStates, adminInkQuotasQuery, type AdminInkQuota, type AdminInkQuotas,
} from '../../../../shared/contracts/admin-ink'
import type { AdminUserTimeFilters } from '../../../../shared/contracts/admin-user-time-filters'
import { AdminCard, AdminPanelState } from '../AdminLayout'
import { InkRead } from './InkRead'
import { InkQuotaFacts } from './InkUser'
import { inkAccountLink, metric, profileLink, quotaStates, time } from './display'

export function InkQuotaFilter({ value, change }: { value: string; change: (state: string) => void }) {
  return <label className="admin-ink-state-filter">小墨状态
    <select className="admin-ink-state" value={value} onChange={event => change(event.target.value)}>
      <option value="">全部状态</option>
      {adminInkQuotaStates.map(state => <option key={state} value={state}>{quotaStates[state]}</option>)}
    </select>
  </label>
}

export function QuotaCell({ quota, loading }: { quota?: AdminInkQuota; loading: boolean }) {
  const remaining = quota?.state === 'unadopted' || quota?.state === 'unknown' ? null : quota?.inkRemainingPercent
  const label = quota?.state === 'unadopted' ? '未领养' : metric(remaining, '%')
  return <div className="admin-ink-column">
    <small>小墨剩余额度</small>
    {quota ? <Link to={inkAccountLink(quota.user.id)} aria-label={`小墨剩余额度 ${label}`}>
      {label}
      {remaining != null && Number.isFinite(remaining) &&
        <progress aria-label="小墨剩余额度" aria-valuetext={label} max={100} value={Math.min(100, remaining)} />}
    </Link> : <span>{loading ? '加载中…' : '未知'}</span>}
  </div>
}

type Filters = { state: string; page: number; pageSize: number; search: string; plan: string } & AdminUserTimeFilters
export function FilteredQuotas({ filters, setPage, clear }: {
  filters: Filters; setPage: (page: number) => void; clear: () => void
}) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value != null && value !== '') params.set(key, String(value))
  }
  const parsed = adminInkQuotasQuery.safeParse(Object.fromEntries(params))
  return <AdminCard>
    <div className="wb-list-tools">
      <span>小墨状态 · {parsed.data?.state ? quotaStates[parsed.data.state] : '无效'}</span>
      <button type="button" onClick={clear}>清除小墨状态</button>
    </div>
    {!parsed.success ? <p role="alert">请检查小墨额度筛选条件。</p> :
      <InkRead<AdminInkQuotas> path={'quotas?' + params}>{data => {
        const { page, pageSize, total } = data.pagination
        const pages = Math.max(1, Math.ceil(total / pageSize))
        return <>
          <p className="admin-ink-caption">共 {total} 位用户 · 数据截至 {time(data.snapshotAt)} 北京时间</p>
          <AdminPanelState state={data.items.length ? 'ready' : 'empty'}>
            {data.items.map(quota => <article key={quota.user.id} className="admin-ink-entry">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link className="admin-ink-action" to={profileLink(quota.user.id)}>{quota.user.nickname} · {quota.user.id}</Link>
                {quota.suspended && <span>已暂停</span>}
                <Link className="admin-ink-action" to={inkAccountLink(quota.user.id)}>管理小墨额度</Link>
                <Link className="admin-ink-action" to={'/admin/credits?search=' + encodeURIComponent(quota.user.id)}>管理账户额度</Link>
              </div>
              <InkQuotaFacts quota={quota} />
            </article>)}
          </AdminPanelState>
          {pages > 1 && <div className="flex flex-wrap items-center justify-end gap-2 py-3 text-sm">
            第 {page} / {pages} 页
            <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
            <Button disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</Button>
          </div>}
        </>
      }}</InkRead>}
  </AdminCard>
}
