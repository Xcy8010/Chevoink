import { useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { History, MessageCircle, RefreshCw, Search } from 'lucide-react'
import { InkPortrait } from '@/features/ink-assistant/InkPortrait'
import Button from '@/components/ui/Button'
import { adminInkAdoptersQuery, type AdminInkAdopter, type AdminInkAdopters } from '../../../../shared/contracts/admin-ink'
import { planOrder, plans } from '../../../../shared/membership'
import { AdminCard, AdminPager, AdminPanelState } from '../AdminLayout'
import { useAdminSession } from '../admin-shared'
import TextInput from '../components/AdminTextInput'
import { metric, profileLink, quotaStates, time } from './display'
import { InkFailure } from './InkRead'
import { useInkRead } from './useInkRead'
import { InkAdjustment, type AdjustmentMode } from './InkAdjustment'
import './ink-directory.css'

const filters = [['all', '全部领养'], ['low', '快用完'], ['empty', '已用完'], ['unadopted', '未领养']] as const
type Selection = { row: AdminInkAdopter; mode: AdjustmentMode }

function Balance({ row }: { row: AdminInkAdopter }) {
  const a = row.allowance
  const value = a && a.cap > 0 ? a.remaining / a.cap * 100 : row.inkRemainingPercent
  if (!row.adopted || value == null) return <span>{quotaStates[row.state]}</span>
  const pending = a?.pending || row.pendingCount > 0 || row.disputedCount > 0
  const empty = row.state === 'exhausted' || row.state === 'trialEnded'
  return <div className="ink-balance" data-level={empty || value <= 0 ? 'empty' : value <= 20 ? 'low' : 'normal'}>
    <div><strong>{metric(value, '%')}</strong>{pending ? <small>{row.disputedCount ? '待核对' : '待结算'}</small>
      : empty ? <small>已用完</small> : a && a.bonus > 0 ? <small>含赠送</small> : null}</div>
    <progress value={Math.max(0, Math.min(100, value))} max={100} aria-label="小墨可用额度" aria-valuetext={metric(value, '%')} />
  </div>
}

function DirectoryRow({ row, chat, manage, select, chats }: {
  row: AdminInkAdopter; chat: string; manage: boolean; select: (choice: Selection) => void; chats: boolean
}) {
  const location = useLocation()
  const { user, profile, allowance } = row
  const pending = !allowance || allowance.pending || row.suspended || row.pendingCount > 0 || row.disputedCount > 0
  return <li className="ink-person">
    <div className="ink-person-id">
      <Link to={profileLink(user.id)} state={{ adminReturnTo: location.pathname + location.search }}>{user.nickname}</Link>
      <small>{row.identifier}</small>
    </div>
    <div className="ink-pet">{profile ? <><InkPortrait look={profile.look} size={36} still />{profile.name}</> : row.adopted ? '未知' : '未领养'}</div>
    <Link className="ink-plan" title="查看用户额度与套餐" to={'/admin/credits?search=' + encodeURIComponent(user.id)}>{row.planLabel}</Link>
    {!chats && <>
      <Balance row={row} />
      <div className="ink-recovery"><span>恢复</span>{!row.adopted ? '—' : row.plan === 'free' ? '一次性体验' :
        row.recoversAt ? <time dateTime={row.recoversAt}>{time(row.recoversAt).slice(5, 16)}</time> : '—'}</div>
    </>}
    <div className="ink-last"><span>最近对话</span>{row.lastChatAt ?
      <time dateTime={row.lastChatAt}>{time(row.lastChatAt).slice(0, 16)}</time> : '暂无'}</div>
    <div className="ink-actions">
      {manage && row.adopted ? <>
        <Link to={chat}><MessageCircle size={15} aria-hidden />看对话</Link>
        {!chats && <>
          <button disabled={pending || (allowance?.bonusPercent ?? 100) >= 100} onClick={() => select({ row, mode: 'add' })}>增加额度</button>
          <button disabled={pending} onClick={() => select({ row, mode: 'reset' })}>重置额度</button>
          <button aria-label="额度记录" title="额度记录" onClick={() => select({ row, mode: 'history' })}><History size={16} /></button>
        </>}
      </> : <Link to={profileLink(user.id)}>查看用户</Link>}
    </div>
  </li>
}

export function InkDirectory({ chats }: { chats: boolean }) {
  const [params, setParams] = useSearchParams()
  const { admin } = useAdminSession()
  const [selected, select] = useState<Selection>()
  const [keyword, setKeyword] = useState(params.get('search') ?? '')
  const raw = new URLSearchParams(params)
  raw.delete('view')
  const query = adminInkAdoptersQuery.safeParse(Object.fromEntries(raw))
  const apiParams = new URLSearchParams()
  for (const [key, value] of Object.entries(query.data ?? {})) apiParams.set(key, String(value))
  const forbidden = chats && !admin?.isSuperAdmin
  const { data, error, loading, refresh } = useInkRead<AdminInkAdopters>(query.success && !forbidden ? 'adopters?' + apiParams : null)
  if (forbidden) return <p role="alert">当前账号无权查看对话记录。</p>
  const go = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params)
    next.delete('page')
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    setParams(next)
  }
  const clear = () => setParams(chats ? { view: 'chats' } : {})
  if (!query.success) return <p role="alert">请检查用户及筛选条件。<Button onClick={clear}>清空</Button></p>
  const { filter, plan, sort, userId } = query.data
  const canManage = !!admin?.isSuperAdmin && !!data?.canManage
  const mismatch = data && (data.items.some(row => userId && row.user.id !== userId) ||
    new Set(data.items.map(row => row.user.id)).size !== data.items.length)
  if (mismatch) return <p role="alert">用户列表不匹配。</p>
  return <AdminCard className={chats ? 'ink-directory ink-chat-index' : 'ink-directory'}>
    <form className="ink-search" onSubmit={event => {
      event.preventDefault()
      go({ search: keyword.trim(), userId: '' })
    }}>
      <TextInput type="search" aria-label="搜索领养用户" maxLength={100} value={keyword} autoComplete="off"
        placeholder="昵称、邮箱、用户 ID 或小墨名称" leading={<Search size={16} aria-hidden />}
        onChange={e => setKeyword(e.target.value)} />
      <Button type="submit" variant="primary">搜索</Button>
      <select aria-label="套餐" value={plan ?? ''} onChange={e => go({ plan: e.target.value })}>
        <option value="">全部套餐</option>
        {planOrder.map(key => <option key={key} value={key}>{plans[key].name}</option>)}
      </select>
      {!chats && <select aria-label="排序" value={sort} onChange={e => go({ sort: e.target.value })}>
        <option value="recent">最近对话优先</option><option value="balance">剩余额度从低到高</option>
      </select>}
      <Button variant="ghost" onClick={clear}>清空</Button>
      <Button variant="ghost" aria-label="刷新" title="刷新" onClick={refresh} disabled={loading}><RefreshCw size={16} /></Button>
    </form>
    {!chats && <div className="ink-tools">
      <div className="ink-filter" role="group" aria-label="领养与额度">
        {filters.map(([key, label]) => <button key={key} aria-pressed={filter === key}
          onClick={() => go({ filter: key, userId: '' })}>{label}</button>)}
      </div>
      {data && <p>领养用户 <strong>{metric(data.adoptedCount)}</strong> <span>已用完 <strong>{metric(data.exhaustedCount)}</strong></span></p>}
    </div>}
    {error ? <InkFailure error={error} refresh={refresh} /> : !data ? <AdminPanelState state="loading" /> :
      chats && !canManage ? <p role="alert">当前账号无权查看对话记录。</p> : <>
        <AdminPanelState state={data.items.length ? 'ready' : 'empty'}>
          <div className="ink-person ink-head" aria-hidden="true">
            <span>用户</span><span>小墨</span><span>套餐</span>
            {!chats && <><span>可用额度</span><span>恢复时间</span></>}
            <span>最近对话</span><span>操作</span>
          </div>
          <ul aria-label="领养用户列表">{data.items.map(row => {
            const target = new URLSearchParams(params)
            target.set('chat', row.user.id)
            return <DirectoryRow key={row.user.id} row={row} manage={canManage} select={select} chat={'?' + target} chats={chats} />
          })}</ul>
        </AdminPanelState>
        <AdminPager pagination={data.pagination} page={data.pagination.page} pageSize={data.pagination.pageSize}
          onPageChange={page => go({ page: String(page) })} onPageSizeChange={size => go({ pageSize: String(size) })} />
      </>}
    {selected && admin?.isSuperAdmin && !error && (!data || canManage) &&
      <InkAdjustment key={admin.id + '/' + selected.row.user.id} adminId={admin.id} {...selected}
        close={() => select(undefined)} refresh={refresh} />}
  </AdminCard>
}
