import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { z } from 'zod'
import Button from '@/components/ui/Button'
import {
  adminInkKinds, adminInkOwner, adminInkRetentionDays, adminInkRunsQuery, adminInkStatuses, adminInkTabs,
  type AdminInkRun, type AdminInkRuns,
} from '../../../../shared/contracts/admin-ink'
import { AdminCard, AdminPageHeader, AdminPager, AdminPanelState, AdminSectionTabs } from '../AdminLayout'
import { InkDirectory } from '../ink/InkDirectory'
import { InkConversation } from '../ink/InkConversation'
import { useAdminSession } from '../admin-shared'
import { InkRead } from '../ink/InkRead'
import { RunDetail, RunRow } from '../ink/InkRun'
import { InkSummary } from '../ink/InkSummary'
import { kinds, statuses, tabs, time } from '../ink/display'

function changed(params: URLSearchParams, fields: Record<string, string>) {
  const next = new URLSearchParams(params)
  for (const [key, value] of Object.entries(fields)) {
    if (value) next.set(key, value)
    else next.delete(key)
  }
  return next
}

// Date controls select whole calendar days, including the last day in Beijing.
function readFilters(params: URLSearchParams) {
  const raw = Object.fromEntries(params)
  const { since, until, ...query } = raw
  if (since || until) {
    if (!z.iso.date().safeParse(since).success || !z.iso.date().safeParse(until).success ||
      since < '0001-01-02' || since > until) return null
    query.from = new Date(since + 'T00:00:00+08:00').toISOString()
    query.to = new Date(Date.parse(until + 'T00:00:00+08:00') + 86400000).toISOString()
  }
  const result = adminInkRunsQuery.safeParse(query)
  return result.success ? result.data : null
}

function Filters({ params, apply }: { params: URLSearchParams; apply: (next: URLSearchParams) => void }) {
  const [invalid, setInvalid] = useState(false)
  const tab = params.get('tab') ?? 'runs'
  const clean = new URLSearchParams({ tab: adminInkTabs.find(name => name === tab) ?? 'runs' })
  return <form className="admin-ink-filters" onSubmit={event => {
    event.preventDefault()
    const next = new URLSearchParams(clean)
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (String(value).trim()) next.set(key, String(value).trim())
    }
    if (params.has('pageSize')) next.set('pageSize', params.get('pageSize')!)
    const valid = !!readFilters(next)
    setInvalid(!valid)
    if (valid) apply(next)
  }}>
    <label>用户 ID<input name="userId" maxLength={64} placeholder="全部用户" defaultValue={params.get('userId') ?? ''} /></label>
    <label>请求类型<select name="kind" defaultValue={params.get('kind') ?? ''}>
      <option value="">全部类型</option>
      {adminInkKinds.map(name => <option key={name} value={name}>{kinds[name]}</option>)}
    </select></label>
    <label>运行状态<select name="status" defaultValue={params.get('status') ?? ''}>
      <option value="">全部状态</option>
      {adminInkStatuses.map(name => <option key={name} value={name}>{statuses[name]}</option>)}
    </select></label>
    <label>开始日期（北京）<input type="date" name="since" defaultValue={params.get('since') ?? ''} /></label>
    <label>结束日期（含）<input type="date" name="until" defaultValue={params.get('until') ?? ''} /></label>
    <div className="flex gap-2">
      <Button type="submit" variant="primary">查询</Button>
      <Button type="button" onClick={() => { setInvalid(false); apply(clean); }}>清空</Button>
    </div>
    {(invalid || !readFilters(params)) && <p role="alert" className="col-span-full text-[var(--color-error)]">
      请检查用户 ID 和筛选条件，起止日期须成对填写且不超过 {adminInkRetentionDays} 天。
    </p>}
  </form>
}

const sections = [
  { id: 'adopters', label: '领养用户' }, { id: 'chats', label: '对话记录' }, { id: 'runs', label: '运行与统计' },
] as const

export default function AdminInkRunsPage() {
  const { admin } = useAdminSession()
  const [params, setParams] = useSearchParams()
  // Existing run links (including old ?userId=... links) keep their scope.
  const legacy = !params.has('view') && [...params.keys()].some(key =>
    ['tab', 'userId', 'owner', 'runId', 'kind', 'status', 'since', 'until', 'from', 'to'].includes(key))
  const chat = params.get('chat')
  const view = legacy ? 'runs' : chat !== null ? 'chats' : params.get('view') ?? 'adopters'
  const list = changed(params, { chat: '' })
  return <div>
    <AdminPageHeader title="小墨管理" />
    <AdminSectionTabs tabs={sections} label="小墨管理" value={view}
      onChange={next => {
        if (chat !== null && next === (list.get('view') ?? 'adopters')) setParams(list)
        else if (next !== view || chat !== null) setParams(next === 'runs' ? { tab: 'runs' } : { view: next })
      }} />
    {legacy ? <TechnicalRuns /> : chat !== null ? <InkConversation key={admin?.id + '/' + chat} userId={chat} back={'?' + list} /> :
      view === 'adopters' || view === 'chats' ? <InkDirectory key={admin?.id + '/' + params} chats={view === 'chats'} /> :
        <p role="alert">页面链接无效。</p>}
  </div>
}

function TechnicalRuns() {
  const [params, setParams] = useSearchParams()
  const list = changed(params, { owner: '', runId: '' })
  if (!list.size) list.set('tab', 'runs')
  const filters = readFilters(list)
  const run = params.get('runId')
  const owner = params.get('owner') ?? params.get('userId')
  if (params.has('runId') || params.has('owner')) {
    return <AdminCard>
      <Link className="admin-ink-action" to={'?' + list}>← 返回小墨运行管理</Link>
      {owner && run && adminInkOwner.safeParse(owner).success && z.uuid().safeParse(run).success
        ? <InkRead<AdminInkRun> path={'runs/' + owner + '/' + run}>
          {data => data.id === run && data.user.id === owner
            ? <RunDetail row={data} /> : <p role="alert">运行记录不匹配。</p>}
        </InkRead>
        : <p role="alert">运行记录链接无效。</p>}
    </AdminCard>
  }
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(filters ?? {})) query.set(key, String(value))
  return <div className="space-y-3">
    <nav className="admin-ink-tabs" aria-label="小墨运行管理">
      {adminInkTabs.map(tab => <Link key={tab} aria-current={filters?.tab === tab ? 'page' : undefined}
        to={'?' + changed(list, { tab, page: '' })}>{tabs[tab]}</Link>)}
    </nav>
    <AdminCard><Filters key={params.toString()} params={list} apply={setParams} /></AdminCard>
    {filters && <AdminCard>
      <InkRead<AdminInkRuns> path={'runs?' + query}>{data => {
        if (data.tab !== filters.tab || data.items.some(row => filters.userId && row.user.id !== filters.userId))
          return <p role="alert">运行记录不匹配。</p>
        const { pagination } = data
        return <>
          <p className="admin-ink-caption">{time(data.from)} 至 {time(data.to)}（不含） · 北京时间 · 共 {pagination.total} 条</p>
          {(data.tab === 'stats' || data.tab === 'users') && (data.summary
            ? <InkSummary stats={data.summary} users={data.tab === 'users'} /> : <p>统计数据未知</p>)}
          <AdminPanelState state={data.items.length ? 'ready' : 'empty'}>
            {data.items.map(row => <RunRow key={row.user.id + '/' + row.id} row={row} tab={data.tab}
              href={'?' + changed(list, { runId: row.id, owner: row.user.id })} />)}
          </AdminPanelState>
          <AdminPager pagination={pagination} page={pagination.page} pageSize={pagination.pageSize}
            onPageChange={page => setParams(changed(list, { page: String(page) }))}
            onPageSizeChange={size => setParams(changed(list, { page: '', pageSize: String(size) }))} />
        </>
      }}</InkRead>
    </AdminCard>}
  </div>
}
