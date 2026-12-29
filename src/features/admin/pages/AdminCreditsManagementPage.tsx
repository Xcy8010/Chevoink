import { selectionValues } from '../../../../shared/contracts/admin-filter'
import AdminFilters from '../components/AdminFilters'
import { FilteredQuotas, InkQuotaFilter, QuotaCell } from '../ink/InkQuotas'
import { usePageQuotas } from '../ink/useInkRead'
import { InkFailure } from '../ink/InkRead'
import { time as timeLabel } from '../ink/display'
import { PlanFilter } from '../components/PlanFilter'
import { useAdminNumberQuery } from './admin-page-query'
import { useAdminQueryState } from '../admin-query-state'
import CreditActions from '../components/CreditActions'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pause, Play, RefreshCcw } from 'lucide-react'
import { Link } from 'react-router-dom'

import Button from '@/components/ui/Button'
import TextInput from '../components/AdminTextInput'
import AdminUserTimeFields from '../components/AdminUserTimeFields'
import { ADMIN_USER_TIME_ERROR, useAdminUserTimeQuery } from '../admin-user-time-query'
import AdminAnalytics from '../components/AdminAnalytics'
import AdminCreditAdjustmentDialog from '../components/AdminCreditAdjustmentDialog'
import AdminMembershipPlanDialog from '../components/AdminMembershipPlanDialog'
import AdminCreditBatchDialog, { type CreditBatchDraft } from '../components/AdminCreditBatchDialog'
import { adminCreditBatchActionTitle, runAdminCreditBatch } from '../admin-credit-batch-runner'
import type { AdminCreditBatchProgress, AdminCreditBatchSelection } from '../../../../shared/contracts/admin-credit-batch'
import { type PlanId } from '../../../../shared/membership'
import { useAdminSession } from '../admin-shared'
import type { AdminMembershipPlanVersion } from '../../../../shared/contracts/admin-membership-plan'
import { useToast } from '@/components/ui/toast-context'
import { formatAdminCredits as formatCreditAmount } from '../admin-credit-format'
import { AdminCard, AdminPageHeader, AdminPanelState } from '../AdminLayout'
import AdminDangerActionDialog, { type AdminDangerPayload } from '../components/AdminDangerActionDialog'
import {
  getAdminCreditsManagement,
  listPendingAdminCreditBatches,
  resetAllAdminCredits,
  setAdminCreditsPaused,
  setAdminUserCreditsPaused,
} from '../api'

type PendingAction =
  | { kind: 'pause-user'; userId: string; name: string; paused: boolean }
  | { kind: 'reset-all' }
  | { kind: 'pause-all'; paused: boolean }
  | null

export default function AdminCreditsManagementPage() {
  const queryClient = useQueryClient()
  const toast = useToast()
  const { admin } = useAdminSession()
  const [plan,setPlan]=useAdminQueryState('plan','')
  const [search, setSearch] = useAdminQueryState('search', '')
  const [keyword, setKeyword] = useState(search)
  const time = useAdminUserTimeQuery()
  const [bulk,setBulk]=useState(false)
  const { activeWithinDays, registeredSince, registeredBefore } = time.applied.data ?? {}
  const [tab, setTab] = useAdminQueryState('tab', 'accounts')
  const [inkState, setInkState] = useAdminQueryState('inkState', '')
  const filtered = tab !== 'policy' && !!inkState
  const [page, setPage] = useAdminNumberQuery('page', 1)
  const pageSize = 20
  const query = useQuery({
    queryKey: ['admin', 'credits', search, plan, page, pageSize, time.applied.data],
    enabled: time.applied.success && !filtered,
    queryFn: () => getAdminCreditsManagement(search || undefined, { page, pageSize, ...(plan ? { plan } : {}), ...time.applied.data }),
  })
  const pendingBatches = useQuery({ queryKey: ['admin', 'credits', 'pending-batches'],
    queryFn: listPendingAdminCreditBatches, enabled: Boolean(admin?.isSuperAdmin) && !filtered })
  const [pending, setPending] = useState<PendingAction>(null)
  const [adjusting, setAdjusting] = useState<{ user: { id: string; nickname: string }; bonusBalance: number } | null>(null)
  const [changingPlan, setChangingPlan] = useState<{ user: { id: string; nickname: string }; current: AdminMembershipPlanVersion; resetsAt: string | null } | null>(null)
  const resetRequest = useRef<{ action: PendingAction; key: string } | null>(null)
  const [selection, setSelection] = useState<{ allFiltered: boolean; ids: Set<string> }>({ allFiltered: false, ids: new Set() })
  const [batch, setBatch] = useState<{ selection: AdminCreditBatchSelection; draft: CreditBatchDraft; formal: boolean; recipientName?: string } | null>(null)
  const [batchResult, setBatchResult] = useState<AdminCreditBatchProgress | null>(null)
  const clearSelection = () => setSelection({ allFiltered: false, ids: new Set() })
  function changeSelection(userIds: string[], checked: boolean) {
    setSelection(previous => {
      const ids = new Set(previous.ids)
      for (const id of userIds) {
        if (checked !== previous.allFiltered) ids.add(id)
        else ids.delete(id)
      }
      return { ...previous, ids }
    })
  }
  const mutation = useMutation({
    mutationFn: async (payload: AdminDangerPayload) => {
      if (!pending) return
      if (resetRequest.current?.action !== pending) resetRequest.current = { action: pending, key: crypto.randomUUID() }
      const resetPayload = { ...payload, requestKey: resetRequest.current.key }
      if (pending.kind === 'pause-user') return setAdminUserCreditsPaused(pending.userId, { ...payload, paused: pending.paused })
      if (pending.kind === 'reset-all') return resetAllAdminCredits(resetPayload)
      return setAdminCreditsPaused({ ...payload, paused: pending.paused })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin', 'credits'] })
      await queryClient.invalidateQueries({ queryKey: ['credits'] })
      setPending(null)
      clearSelection()
      toast.success('操作已完成')
    },
  })
  const resumeBatch = useMutation({
    mutationFn: (id: string) => runAdminCreditBatch(id, setBatchResult),
    onSuccess: result => finishBatch(result),
    onError: () => {
      toast.error('批量操作暂未完成，可继续同一批处理。')
      void pendingBatches.refetch()
    },
  })
  const copy = useMemo(() => {
    if (!pending) return null
    if (pending.kind === 'pause-user') return pending.paused
      ? { title: `暂停 ${pending.name} 的额度`, description: '该用户将无法调用文本、生图与联网能力，当前 Agent 任务会立即停止。', confirmation: 'PAUSE_USER' }
      : { title: `恢复 ${pending.name} 的额度`, description: '该用户将重新获得模型调用权限，余额不会被修改。', confirmation: 'RESUME_USER' }
    if (pending.kind === 'reset-all') return { title: '重置全体用户每日额度', description: '所有公测用户的每日已用量将清零，奖励余额保持不变，并停止当前运行任务。', confirmation: 'RESET_ALL' }
    return pending.paused
      ? { title: '暂停全部模型调用', description: '所有用户将无法调用文本、生图与联网能力，当前 Agent 任务会立即停止。', confirmation: 'PAUSE_ALL' }
      : { title: '恢复全部模型调用', description: '用户将重新获得模型调用权限。', confirmation: 'RESUME_ALL' }
  }, [pending])
  const data = query.data
  const pageCount = Math.max(1, Math.ceil((data?.pagination.total ?? 0) / pageSize))
  const currentPage = data?.pagination.page ?? page
  const visibleUsers = data?.users ?? []
  useEffect(() => {
    setSelection({ allFiltered: false, ids: new Set() })
    setKeyword(search)
  }, [search, plan, activeWithinDays, registeredSince, registeredBefore, inkState])
  const isSelected = (userId: string) => selection.allFiltered !== selection.ids.has(userId)
  const visibleIds = visibleUsers.map(item => item.user.id)
  const ink = usePageQuotas(tab !== 'policy' && !filtered && query.isSuccess && !query.isFetching ? visibleIds : [])
  function changeInkState(value: string) {
    setInkState(value)
    setPage(1)
    setBulk(false)
    clearSelection()
  }
  const allSelected = visibleIds.length > 0 && visibleIds.every(isSelected)
  const selectedCount = selection.allFiltered ? Math.max(0, (data?.pagination.total ?? 0) - selection.ids.size) : selection.ids.size

  function openBatch(draft: CreditBatchDraft, recipient?: { id: string; nickname: string }) {
    const targets: AdminCreditBatchSelection = recipient ? { kind: 'users', userIds: [recipient.id] } :
      selection.allFiltered ? { kind: 'filtered', search: search || undefined, plan: plan ? selectionValues(plan) as PlanId | PlanId[] : undefined,
        ...time.applied.data, excludedUserIds: [...selection.ids] } : { kind: 'users', userIds: [...selection.ids] }
    setBatchResult(null)
    setBatch({ selection: targets, draft, formal: data?.summary.formalMembershipEnabled === true, recipientName: recipient?.nickname })
  }

  function finishBatch(result: AdminCreditBatchProgress) {
    setBatch(null)
    setBatchResult(result)
    clearSelection()
    void queryClient.invalidateQueries({ queryKey: ['admin', 'credits'] })
    void queryClient.invalidateQueries({ queryKey: ['credits'] })
  }

  return <div>
    <AdminPageHeader title="额度管理" />
    {tab==='policy'&&<button className="wb-back" onClick={()=>setTab('accounts')}>← 返回额度与套餐</button>}

    {tab !== 'policy' ? <AdminCard className="mb-3 min-w-0">
      <form className="wb-query" onSubmit={event => {
        event.preventDefault()
        if (!time.apply()) return
        setPage(1)
        setSearch(keyword.trim())
        clearSelection()
      }}>
        <TextInput type="search" aria-label="搜索用户" placeholder="用户 ID、昵称或邮箱" value={keyword} onChange={event=>setKeyword(event.target.value)}/>
        <Button type="submit" disabled={!time.draftValid}>搜索</Button>
        <AdminFilters active={filtered||!!plan||Object.values(time.draft).some(Boolean)} initial={!time.applied.success||filtered}>
          <InkQuotaFilter value={inkState} change={changeInkState} />
          <PlanFilter value={plan} onChange={id => { setPlan(id); setPage(1); clearSelection() }} />
          <AdminUserTimeFields value={time.draft} onChange={time.setDraft}/>
        {!time.draftValid || !time.applied.success ? <p role="alert" className="text-sm text-[var(--color-error)]">{ADMIN_USER_TIME_ERROR}</p> : null}
          <Button type="button" onClick={() => { changeInkState(''); setKeyword(''); setPlan(''); setSearch(''); time.clear() }}>清空</Button>
        </AdminFilters>
      </form>
    </AdminCard> : null}
    {filtered ? time.applied.success && <FilteredQuotas
      filters={{ state: inkState, page, pageSize, search, plan, ...time.applied.data }}
      setPage={setPage} clear={() => changeInkState('')} /> :
    <AdminPanelState state={query.isLoading ? 'loading' : query.isError ? 'error' : 'ready'}>
      {data ? <div className="space-y-4">
        {tab==='policy'&&<details className="wb-trends" open><summary>全局额度摘要</summary>
          <dl aria-label="全局额度摘要" className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
            {[[data.summary.publicBetaEnabled ? '公测用户' : '账户数', data.summary.users], [data.summary.publicBetaEnabled ? '每日总额度' : '基础总额度', data.summary.dailyAllowance], [data.summary.publicBetaEnabled ? '今日已用' : '已用额度', data.summary.dailyUsed], ['奖励余额', data.summary.bonusBalance], ['已耗尽用户', data.summary.exhaustedUsers]].map(([label, value]) => <div key={label}>
              <dt className="text-xs text-[var(--text-secondary)]">{label}</dt><dd className="mt-1 text-base font-semibold tabular-nums">{formatCreditAmount(Number(value))}</dd>
            </div>)}
          </dl>
        </details>}
        {tab === 'policy' ? <AdminCard>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="text-sm font-semibold">全局状态</h2><p className="mt-1 text-xs text-[var(--text-secondary)]">{data.summary.globallyPaused ? '全局暂停已生效，新用户会自动继承；可在用户账户分区单独恢复指定用户。' : '当前正常开放，额度规则实时生效。'}</p></div><div className="flex gap-2">{!data.summary.formalMembershipEnabled&&<Button onClick={() => setPending({ kind: 'reset-all' })}><RefreshCcw className="h-4 w-4" />重置全体</Button>}<Button variant={data.summary.globallyPaused ? 'primary' : 'secondary'} onClick={() => setPending({ kind: 'pause-all', paused: !data.summary.globallyPaused })}>{data.summary.globallyPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}{data.summary.globallyPaused ? '恢复全部' : '暂停全部'}</Button></div></div>
        </AdminCard> : null}
        {tab==='policy'&&<details className="wb-trends"><summary>额度使用趋势</summary><AdminAnalytics scope="credits"/></details>}
        {tab !== 'policy' ? <AdminCard>
          <div className="wb-list-tools"><span>共 {data.pagination.total} 位用户</span>
            {visibleIds.length > 0 && <button disabled={ink.loading} onClick={ink.refresh}>刷新小墨额度</button>}
            <button onClick={()=>{clearSelection();setBulk(!bulk)}}>{bulk?'退出批量':'批量管理'}</button>
            {!bulk&&<button onClick={()=>setTab('policy')}>全局政策</button>}
          </div>
          {bulk&&<div className="wb-bulk-select">
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={allSelected} onChange={event => changeSelection(visibleIds, event.target.checked)} aria-label="选择当前页用户" />
              当前页
            </label>
            <button aria-label={`选择全部筛选结果（${data.pagination.total} 位）`} disabled={data.pagination.total === 0 || selection.allFiltered}
              onClick={() => setSelection({ allFiltered: true, ids: new Set() })}>全选 {data.pagination.total} 位</button>
            {selectedCount > 0 || selection.allFiltered ? <button onClick={clearSelection}>清除选择</button> : null}
          </div>}
          {selectedCount > 0 ? <div className="wb-bulk-bar">
            <span className="text-xs text-[var(--text-secondary)]">已选 {selectedCount} 位{selection.allFiltered ? '（全部筛选结果）' : ''}</span>
            <CreditActions batch subject={'已选 ' + selectedCount + ' 位用户'}>
            <Button size="sm" onClick={() => openBatch({ kind: 'reset', mode: 'regular' })}><RefreshCcw className="h-3.5 w-3.5" />{data.summary.formalMembershipEnabled ? '批量重置并保留周期' : '批量重置'}</Button>
            {data.summary.formalMembershipEnabled ? <Button size="sm" onClick={() => openBatch({ kind: 'reset', mode: 'restart' })}>批量开启新周期</Button> : null}
            <Button size="sm" onClick={() => openBatch({ kind: 'adjust' })}>批量调整 Credits</Button>
            <Button size="sm" onClick={() => openBatch({ kind: 'grant' })}>批量发放额度重置卡</Button>
            <Button size="sm" onClick={() => openBatch({ kind: 'pause', paused: true })}><Pause className="h-3.5 w-3.5" />批量暂停</Button>
            <Button size="sm" onClick={() => openBatch({ kind: 'pause', paused: false })}><Play className="h-3.5 w-3.5" />批量恢复</Button>
            </CreditActions>
          </div> : null}
          {pendingBatches.data?.map(pendingBatch => <div key={pendingBatch.id} className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <span>{adminCreditBatchActionTitle(pendingBatch.action)}（已处理 {pendingBatch.processed} / {pendingBatch.targetCount} 位）</span>
            <Button size="sm" disabled={resumeBatch.isPending} onClick={() => resumeBatch.mutate(pendingBatch.id)}>继续处理</Button>
          </div>)}
          {batchResult ? <p role="status" className="mb-3 text-sm">已处理 {batchResult.processed} 位。完成 {batchResult.applied} 位，跳过 {batchResult.skipped} 位，共 {batchResult.targetCount} 位。</p> : null}
          {ink.error && <InkFailure error={ink.error} refresh={ink.refresh} />}
          {ink.data && <p className="admin-ink-caption">剩余额度比例截至 {timeLabel(ink.data.snapshotAt)} · 恢复时间为北京时间</p>}
          {data.users.length === 0 ? <p className="py-6 text-center text-sm text-[var(--text-secondary)]">{search ? '未找到匹配的用户' : '暂无用户'}</p> : <div className="wb-credits admin-ink-credits" data-bulk={bulk}>
            <div aria-hidden="true"><span/><span>用户 / 套餐</span><span>已用 / 额度</span><span>创作区与小墨额度</span><span>奖励余额</span><span>当前可用</span><span/></div>
            {visibleUsers.map(item=><article key={item.user.id}>{bulk&&<input type="checkbox" checked={isSelected(item.user.id)} onChange={event => changeSelection([item.user.id], event.target.checked)} aria-label={`选择 ${item.user.nickname}`} />}
              <div><Link className="font-medium hover:underline" to={`/admin/users/${item.user.id}`}>{item.user.nickname}</Link>
                <small>{item.planLabel} · {item.suspended ? '已暂停' : '正常'}</small>
              </div>
              <div><small>{data.summary.publicBetaEnabled?'今日已用':'已用额度'}</small>{formatCreditAmount(item.dailyUsed)} / {formatCreditAmount(item.dailyAllowance)}
                {(data.summary.publicBetaEnabled||data.summary.formalMembershipEnabled)&&<progress aria-label="使用率" max={100} value={item.usedPercent}/>}</div>
              <QuotaCell quota={ink.byOwner.get(item.user.id)} loading={ink.loading} />
              <div><small>奖励余额</small>{formatCreditAmount(item.bonusBalance)}</div>
              <div><small>当前可用</small>{formatCreditAmount(item.totalRemaining)}</div>
              <div><CreditActions subject={item.user.nickname}>{admin?.isSuperAdmin && item.planAdjustment ? <Button size="sm" onClick={() => setChangingPlan({ user: item.user, current: item.planAdjustment!, resetsAt: item.resetsAt })}>调整套餐</Button> : null}<Button size="sm" onClick={() => setAdjusting({ user: item.user, bonusBalance: item.bonusBalance })}>调整 Credits</Button><Button size="sm" onClick={() => openBatch({ kind: 'reset', mode: 'regular' }, item.user)}>{data.summary.formalMembershipEnabled ? '重置并保留周期' : '重置'}</Button>{data.summary.formalMembershipEnabled ? <Button size="sm" onClick={() => openBatch({ kind: 'reset', mode: 'restart' }, item.user)}>立即开启新周期</Button> : null}<Button size="sm" onClick={() => openBatch({ kind: 'grant' }, item.user)}>发放额度重置卡</Button><Button size="sm" onClick={() => setPending({ kind: 'pause-user', userId: item.user.id, name: item.user.nickname, paused: !item.suspended })}>{item.suspended ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}{item.suspended ? '恢复' : '暂停'}</Button></CreditActions></div>
            </article>)}</div>}
          {pageCount>1&&<div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm"><p>筛选结果 {data.pagination.total} 位 · 每页 {pageSize} 位 · 第 {currentPage} / {pageCount} 页</p><div className="flex gap-2"><Button disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>上一页</Button><Button disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</Button></div></div>}
        </AdminCard> : null}
      </div> : null}
    </AdminPanelState>}
    {adjusting ? <AdminCreditAdjustmentDialog key={adjusting.user.id} {...adjusting} onClose={() => setAdjusting(null)} onApplied={() => { setAdjusting(null); toast.success('奖励 Credits 已调整'); void queryClient.invalidateQueries({ queryKey: ['admin', 'credits'] }); void queryClient.invalidateQueries({ queryKey: ['credits'] }) }} /> : null}
    {changingPlan ? <AdminMembershipPlanDialog key={changingPlan.user.id} {...changingPlan} onClose={() => {
      setChangingPlan(null)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'credits'] })
    }} onApplied={() => {
      toast.success('套餐已调整')
      void queryClient.invalidateQueries({ queryKey: ['credits'] })
    }} /> : null}
    {batch ? <AdminCreditBatchDialog {...batch} onClose={() => { setBatch(null); void pendingBatches.refetch() }} onApplied={finishBatch} /> : null}
    {copy ? <AdminDangerActionDialog key={copy.confirmation} open title={copy.title} description={copy.description} confirmation={copy.confirmation} onConfirm={(payload) => mutation.mutateAsync(payload)} onClose={() => setPending(null)} /> : null}
  </div>
}
