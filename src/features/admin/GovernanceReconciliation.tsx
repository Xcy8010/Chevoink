import { yunshuRefresh } from './yunshu-refresh'
import { useAdminSession } from './admin-shared'
import { readYunshuView, yunshuReadError } from './components/AdminYunshuReadError'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/app/api-client'
import type { GovernanceReconciliation as Payload } from '../../../shared/contracts/governance-reconciliation'

const labels = { unknown:'待核实',matched:'已匹配',pending:'待结算',provider_error:'供应商异常',refunded:'合法退款',difference:'账本差异' }
export default function GovernanceReconciliation() {
  const [params, setParams] = useSearchParams()
  const { admin } = useAdminSession()
  const requestedPage = Number(params.get('page'))
  const page = Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage <= 1_000_000 ? requestedPage : 1
  const requestId = params.get('requestId') ?? ''
  const userId = params.get('userId') ?? ''
  const actionId = params.get('actionId') ?? ''
  const filter = new URLSearchParams({ page: String(page) })
  if (requestId) filter.set('requestId', requestId)
  if (userId) filter.set('userId', userId)
  if (actionId) filter.set('actionId', actionId)
  const query = useQuery({
    queryKey: ['governance', 'reconciliation', admin?.id, filter.toString()],
    enabled: Boolean(admin?.id),
    queryFn: ctx => readYunshuView(ctx, signal => requestJson<Payload>('/api/admin/governance/reconciliation?' + filter, {signal})),
    retry: false,
    refetchInterval: q => yunshuRefresh(q.state.data, false),
  })
  const setPage = (next: number) => {
    const nextFilter = new URLSearchParams(filter)
    nextFilter.set('page', String(next))
    setParams(nextFilter)
  }
  const data = query.data && !('localFailure' in query.data) ? query.data : undefined
  const failure = query.data && 'localFailure' in query.data ? query.data.localFailure
    : query.isError ? yunshuReadError(query.error) ?? '对账请求失败，请检查网络后重试。' : null
  const stale = query.isError || data?.state === 'stale'
  const currentPage = data?.observedAt ? data.page : page
  return <section aria-label="异常使用与对账" className="space-y-3">
    <h2 className="font-semibold">云枢三方对账</h2>
    <p className="text-sm">云枢日志仅覆盖本月（UTC+8）的部分平台令牌。待核实记录由管理员查证。</p>
    <form key={filter.toString()} className="flex flex-wrap items-end gap-2" onSubmit={e=>{
      e.preventDefault()
      const form = new FormData(e.currentTarget)
      const next = new URLSearchParams()
      for (const key of ['userId','actionId','requestId']) {
        const value = String(form.get(key) ?? '').trim()
        if (value) next.set(key,value)
      }
      if (next.has('requestId') && next.size > 1) {
        const field = e.currentTarget.elements.namedItem('requestId') as HTMLInputElement
        field.setCustomValidity('请单独使用云枢请求编号查询')
        field.reportValidity()
        return
      }
      if (page === 1 && ['userId','actionId','requestId'].every(key => next.get(key) === filter.get(key))) void query.refetch()
      else setParams(next)
    }} onInput={event => (event.currentTarget.elements.namedItem('requestId') as HTMLInputElement).setCustomValidity('')}>
      {([['userId','用户 ID',userId],['actionId','业务 ID',actionId],['requestId','云枢请求编号',requestId]] as const).map(([key,label,value]) =>
        <label className="grid min-w-0 flex-1 gap-1 basis-44" key={key}>{label}
          <input name={key} defaultValue={value} maxLength={key === 'requestId' ? 128 : 64} className="min-w-0 rounded-lg border bg-[var(--surface-default)] px-3 py-2"/>
        </label>)}
      <button type="submit" className="rounded-lg border px-4 py-2" disabled={query.isFetching}>查询</button>
      <button type="reset" className="px-3 py-2" onClick={()=>setParams({})}>重置</button>
    </form>
    {query.isPending && <p role="status">正在读取…</p>}
    {failure && <p role="alert">{failure}</p>}
    {(failure || (data && ['error','stale','unconfigured'].includes(data.state))) &&
      <button disabled={query.isFetching} onClick={()=>void query.refetch()}>重新读取</button>}
    {data && <><p role="status">{data.message}</p>
    {data.observedAt && <p>{stale ? '旧快照' : '日志快照'} · {new Date(data.observedAt).toLocaleString('zh-CN',{ timeZone:'Asia/Shanghai' })}</p>}
    {!data.rows.length && !data.fixedFees.length && (data.observedAt && data.paginationComplete && !stale
      ? <p>当前页没有可核对的记录。</p> : <p>上游记录不完整，暂时无法核实。</p>)}
    <ul className="divide-y">{data.rows.map((r,i)=><li key={i} className="space-y-1 py-3 text-sm">
      <strong>{labels[r.state]}</strong> · {new Date(r.observedAt).toLocaleString('zh-CN')}<p>{r.reason}</p>
      <p className="break-all">请求 {r.upstreamId ?? '未知'}{r.userId && ' · 用户 '+r.userId}{r.actionId && ' · 业务 '+r.actionId}</p>
      {!stale && r.userId && r.actionId && r.upstreamId && r.state === 'difference' && (data.state === 'ready' || data.state === 'partial') && data.paginationComplete &&
        <Link className="inline-block underline" to={'/admin/governance/usage?userId=' + encodeURIComponent(r.userId)}
          state={{ receipt: r.upstreamId }}>登记人工核查</Link>}
      {r.goal && <p>目标 {r.goal.goalId} · 已记 {r.goal.creditsMicros} 微 Credits · 预留 {r.goal.reservedTokens} tokens</p>}
      {r.chargedMilli !== null && <p>实扣 {r.chargedMilli/1000} Credits{r.expectedMilli!==null && ' · 历史应扣 '+r.expectedMilli/1000}{r.refundMilli!==null && ' · 退款 '+r.refundMilli/1000}</p>}
    </li>)}</ul>
    {data.fixedFees.length > 0 && <section aria-label="固定费用"><h3>固定费用</h3><ul className="divide-y">{data.fixedFees.map(fee => <li key={fee.id} className="py-2 text-sm break-all">
      <strong>{{ image_generation: '图片生成', web_search: '联网搜索', web_fetch: '网页读取' }[fee.sourceType] ?? fee.sourceType}</strong> · 账本 {fee.id}
      <p>实扣 {fee.chargedMilli / 1000} Credits · 历史应扣 {fee.expectedMilli === null ? '待核实' : fee.expectedMilli / 1000}</p>
      {fee.refundPending && <p>退款待结算</p>}{fee.refundMilli !== null && <p>已退款 {fee.refundMilli / 1000} Credits</p>}
      {fee.goal && <p>目标 {fee.goal.goalId} · 已记 {fee.goal.creditsMicros} 微 Credits</p>}
    </li>)}</ul></section>}<div className="flex gap-4">
      <button disabled={currentPage<=1 || query.isFetching} onClick={()=>setPage(currentPage-1)}>上一页</button>
      <span>第 {currentPage} 页</span>
      <button disabled={!data.hasMore || query.isFetching || currentPage>=1_000_000} onClick={()=>setPage(currentPage+1)}>下一页</button>
    </div></>}
  </section>
}
