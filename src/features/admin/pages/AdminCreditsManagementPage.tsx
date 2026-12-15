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
import { AdminCard, AdminPageHeader, AdminPanelState, AdminSectionTabs } from '../AdminLayout'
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

function Ring({ value }: { value: number }) {
  const percent = Math.min(100, Math.max(0, value))
  return <div className="relative h-10 w-10 rounded-full" style={{ background: `conic-gradient(var(--text-primary) ${percent}%, var(--border-subtle) 0)` }}><span className="absolute inset-[4px] flex items-center justify-center rounded-full bg-[var(--surface-default)] text-[9px] font-medium tabular-nums">{Math.round(percent)}%</span></div>
}

export default function AdminCreditsManagementPage() {
  const queryClient = useQueryClient()
  const toast = useToast()
  const { admin } = useAdminSession()
  const [plan,setPlan]=useAdminQueryState('plan','')
  const [search, setSearch] = useAdminQueryState('search', '')
  const [keyword, setKeyword] = useState(search)
  const time = useAdminUserTimeQuery()
  const [showTime, setShowTime] = useState(() => Object.values(time.draft).some(Boolean))
  const { activeWithinDays, registeredSince, registeredBefore } = time.applied.data ?? {}
  const [tab, setTab] = useAdminQueryState('tab', 'accounts')
  const [page, setPage] = useAdminNumberQuery('page', 1)
  const pageSize = 20
  const query = useQuery({
    queryKey: ['admin', 'credits', search, plan, page, pageSize, time.applied.data],
    enabled: time.applied.success,
    queryFn: () => getAdminCreditsManagement(search || undefined, { page, pageSize, ...(plan ? { plan } : {}), ...time.applied.data }),
  })
  const pendingBatches = useQuery({ queryKey: ['admin', 'credits', 'pending-batches'],
    queryFn: listPendingAdminCreditBatches, enabled: Boolean(admin?.isSuperAdmin) })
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
  }, [search, plan, activeWithinDays, registeredSince, registeredBefore])
  const isSelected = (userId: string) => selection.allFiltered !== selection.ids.has(userId)
  const visibleIds = visibleUsers.map(item => item.user.id)
  const allSelected = visibleIds.length > 0 && visibleIds.every(isSelected)
  const selectedCount = selection.allFiltered ? Math.max(0, (data?.pagination.total ?? 0) - selection.ids.size) : selection.ids.size

  function openBatch(draft: CreditBatchDraft, recipient?: { id: string; nickname: string }) {
    const targets: AdminCreditBatchSelection = recipient ? { kind: 'users', userIds: [recipient.id] } :
      selection.allFiltered ? { kind: 'filtered', search: search || undefined, plan: (plan || undefined) as PlanId | undefined,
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
    <AdminPageHeader title="Credits 权益" />
    <AdminSectionTabs tabs={[{ id: 'accounts', label: '用户账户' }, { id: 'policy', label: '全局政策' }]} value={tab} onChange={setTab} label="Credits 分区" />
    {tab === 'policy' ? <AdminAnalytics scope="credits" /> : null}
    {tab !== 'policy' ? <AdminCard className="mb-3 min-w-0">
      <form className="grid gap-2" onSubmit={event => {
        event.preventDefault()
        if (!time.apply()) return
        setPage(1)
        setSearch(keyword.trim())
        clearSelection()
      }}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <TextInput className="min-w-0 flex-[1_1_15rem] sm:max-w-sm" type="search" aria-label="搜索用户"
            placeholder="用户 ID / 昵称 / 手机号 / 邮箱" value={keyword} onChange={event => setKeyword(event.target.value)} />
          <PlanFilter value={plan} onChange={id => { setPlan(id); setPage(1); clearSelection() }} />
          <Button type="submit" disabled={!time.draftValid}>搜索</Button>
          <Button type="button" aria-controls="time-fields" aria-expanded={showTime} onClick={() => setShowTime(!showTime)}>
            时间筛选{Object.values(time.draft).some(Boolean) ? ' · 已设置' : ''}
          </Button>
          <Button type="button" onClick={() => { setPage(1); setKeyword(''); setPlan(''); setSearch(''); time.clear(); clearSelection() }}>清空</Button>
        </div>
        <div id="time-fields" hidden={!showTime}><AdminUserTimeFields value={time.draft} onChange={time.setDraft} /></div>
        {!time.draftValid || !time.applied.success ? <p role="alert" className="text-sm text-[var(--color-error)]">{ADMIN_USER_TIME_ERROR}</p> : null}
      </form>
    </AdminCard> : null}
    <AdminPanelState state={query.isLoading ? 'loading' : query.isError ? 'error' : 'ready'}>
      {data ? <div className="space-y-4">
        <AdminCard className="!py-3">
          <dl aria-label="全局额度摘要" className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
            {[[data.summary.publicBetaEnabled ? '公测用户' : '账户数', data.summary.users], [data.summary.publicBetaEnabled ? '每日总额度' : '基础总额度', data.summary.dailyAllowance], [data.summary.publicBetaEnabled ? '今日已用' : '已用额度', data.summary.dailyUsed], ['奖励余额', data.summary.bonusBalance], ['已耗尽用户', data.summary.exhaustedUsers]].map(([label, value]) => <div key={label}>
              <dt className="text-xs text-[var(--text-secondary)]">{label}</dt><dd className="mt-1 text-base font-semibold tabular-nums">{formatCreditAmount(Number(value))}</dd>
            </div>)}
          </dl>
        </AdminCard>
        {tab === 'policy' ? <AdminCard>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="text-sm font-semibold">全局状态</h2><p className="mt-1 text-xs text-[var(--text-secondary)]">{data.summary.globallyPaused ? '全局暂停已生效，新用户会自动继承；可在用户账户分区单独恢复指定用户。' : '当前正常开放，额度规则实时生效。'}</p></div><div className="flex gap-2">{!data.summary.formalMembershipEnabled&&<Button onClick={() => setPending({ kind: 'reset-all' })}><RefreshCcw className="h-4 w-4" />重置全体</Button>}<Button variant={data.summary.globallyPaused ? 'primary' : 'secondary'} onClick={() => setPending({ kind: 'pause-all', paused: !data.summary.globallyPaused })}>{data.summary.globallyPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}{data.summary.globallyPaused ? '恢复全部' : '暂停全部'}</Button></div></div>
        </AdminCard> : null}
        {tab !== 'policy' ? <AdminCard>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="mr-auto text-sm font-semibold">用户额度</h2>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={allSelected} onChange={event => changeSelection(visibleIds, event.target.checked)} aria-label="选择当前页用户" />
              当前页
            </label>
            <Button size="sm" disabled={data.pagination.total === 0 || selection.allFiltered}
              onClick={() => setSelection({ allFiltered: true, ids: new Set() })}>选择全部筛选结果（{data.pagination.total} 位）</Button>
            {selectedCount > 0 || selection.allFiltered ? <Button size="sm" onClick={clearSelection}>清除选择</Button> : null}
          </div>
          {selectedCount > 0 ? <div className="mb-3 flex flex-wrap items-center gap-2">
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
          {data.users.length === 0 ? <p className="py-6 text-center text-sm text-[var(--text-secondary)]">{search ? '未找到匹配的用户' : '暂无用户'}</p> : <div className="overflow-x-auto"><table className="admin-credit-table w-full text-left text-sm"><thead className="hidden text-xs text-[var(--text-secondary)] md:table-header-group"><tr><th className="pb-2">选择</th><th>用户</th><th>套餐</th><th>状态</th><th>使用率</th><th>{data.summary.publicBetaEnabled ? '今日已用' : '已用额度'}</th><th>奖励余额</th><th>当前可用</th><th /></tr></thead><tbody className="divide-y divide-[var(--border-default)]">{visibleUsers.map((item) => <tr key={item.user.id} className="mb-3 grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-default)] p-3 md:mb-0 md:table-row md:rounded-none md:border-0 md:p-0"><td className="py-2.5"><input type="checkbox" checked={isSelected(item.user.id)} onChange={event => changeSelection([item.user.id], event.target.checked)} aria-label={`选择 ${item.user.nickname}`} /></td><td><Link className="font-medium hover:underline" to={`/admin/users/${item.user.id}`}>{item.user.nickname}</Link></td><td><span className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-xs">{item.planLabel}</span></td><td><span className={item.suspended ? 'text-rose-600' : 'text-emerald-600'}>{item.suspended ? '已暂停' : '正常'}</span></td><td>{(data.summary.publicBetaEnabled||data.summary.formalMembershipEnabled) ? <Ring value={item.usedPercent} /> : '—'}</td><td className="tabular-nums"><span className="block text-xs text-[var(--text-secondary)] md:hidden">已用 / 额度</span>{formatCreditAmount(item.dailyUsed)} / {formatCreditAmount(item.dailyAllowance)}</td><td className="tabular-nums"><span className="block text-xs text-[var(--text-secondary)] md:hidden">奖励余额</span>{formatCreditAmount(item.bonusBalance)}</td><td className="tabular-nums"><span className="block text-xs text-[var(--text-secondary)] md:hidden">当前可用</span>{formatCreditAmount(item.totalRemaining)}</td><td className="col-span-2 text-right"><CreditActions subject={item.user.nickname}>{admin?.isSuperAdmin && item.planAdjustment ? <Button size="sm" onClick={() => setChangingPlan({ user: item.user, current: item.planAdjustment!, resetsAt: item.resetsAt })}>调整套餐</Button> : null}<Button size="sm" onClick={() => setAdjusting({ user: item.user, bonusBalance: item.bonusBalance })}>调整 Credits</Button><Button size="sm" onClick={() => openBatch({ kind: 'reset', mode: 'regular' }, item.user)}>{data.summary.formalMembershipEnabled ? '重置并保留周期' : '重置'}</Button>{data.summary.formalMembershipEnabled ? <Button size="sm" onClick={() => openBatch({ kind: 'reset', mode: 'restart' }, item.user)}>立即开启新周期</Button> : null}<Button size="sm" onClick={() => openBatch({ kind: 'grant' }, item.user)}>发放额度重置卡</Button><Button size="sm" onClick={() => setPending({ kind: 'pause-user', userId: item.user.id, name: item.user.nickname, paused: !item.suspended })}>{item.suspended ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}{item.suspended ? '恢复' : '暂停'}</Button></CreditActions></td></tr>)}</tbody></table></div>}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm"><p>筛选结果 {data.pagination.total} 位 · 每页 {pageSize} 位 · 第 {currentPage} / {pageCount} 页</p><div className="flex gap-2"><Button disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>上一页</Button><Button disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</Button></div></div>
        </AdminCard> : null}
      </div> : null}
    </AdminPanelState>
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
