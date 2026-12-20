import AdminFilters from '../components/AdminFilters'
import { useAdminQueryState } from '../admin-query-state'
import { useLocation,useNavigate } from 'react-router-dom'
import { AdminMultiFilter } from '../components/AdminMultiFilter'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, Copy, RefreshCw, Search } from 'lucide-react'
import { requestJson } from '@/app/api-client'
import { copyToClipboard } from '@/lib/clipboard'
import { BillDialog } from '@/features/account/BillComponents'
import { amount, orderTime, refreshBills } from '@/features/account/purchase-orders'
import { decisionError, postDecision, refundLabels } from '@/features/account/refund-api'
import { plans, packs } from '../../../../shared/membership'
import type { AdminMembershipOrderDetail, AdminMembershipRefund } from '../../../../shared/contracts/refunds'
import { useAdminSession } from '../admin-shared'
import AdminTextInput from '../components/AdminTextInput'
import AdminDangerActionDialog, { type AdminDangerPayload } from '../components/AdminDangerActionDialog'
import RefundReasons from '@/features/account/RefundReasons'
import { RefundTimeline } from '@/features/account/RefundTimeline'
import { refundConfirmation } from '../../../../shared/contracts/refunds'
import '../../account/commerce.css'
import './admin-orders.css'

type Row = AdminMembershipOrderDetail | AdminMembershipRefund
const isRefund = (row:Row): row is AdminMembershipRefund => 'quote' in row
const isOrder = (row:Row): row is AdminMembershipOrderDetail => 'expiresAt' in row
type Selection = { refunds:boolean; id:string }
type Action = 'full' | 'prorated' | 'reject' | 'cancel' | 'query' | 'retry'
const endpoint = (refunds:boolean) => '/api/admin/membership-' + (refunds ? 'refunds' : 'orders')
const orderLabels = {pending:'待付款', paid:'已支付', expired:'已超时', cancelled:'已取消', refunded:'已退款', review:'待核对', checking:'核对中'}
const labels = {...orderLabels,...refundLabels}
const time = (ts:string|null) => ts ? orderTime(ts) : '—'
const title = {full:'全额退款',prorated:'按剩余价值退款',reject:'拒绝申请',cancel:'取消订单',query:'查询微信结果',retry:'核对并恢复原单'}
function Fields({ values, copy = {} }: { values: Record<string, string | null | undefined>; copy?: Record<string, string> }) {
  const [copied, setCopied] = useState<{ field: string; value: string; ok: boolean }>()
  async function copyField(field: string, value: string, button: HTMLButtonElement) {
    setCopied({ field, value, ok: await copyToClipboard(value, button.closest('dialog') ?? undefined) })
  }
  return <>
    <dl>{Object.entries(values).map(([name, value]) => {
      if (!value) return null
      const done = copied?.field === name && copied.value === value && copied.ok
      return <div className="bill-pair" key={name}><dt>{name}</dt><dd className={copy[name] ? 'order-copy-value' : undefined}>
        <span>{value}</span>
        {copy[name] && <button type="button" aria-label={copy[name]} title={done ? '已复制' : copy[name]} onClick={event => void copyField(name, value, event.currentTarget)}>
          {done ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </button>}
      </dd></div>
    })}</dl>
    <p role="status" className={copied?.ok === false ? 'order-error' : 'sr-only'}>
      {copied && (copied.ok ? '已复制' : '复制失败，请手动选择后复制。')}
    </p>
  </>
}

function Details({selection,choose,owner,canDecide}:{selection:Selection;choose:(s?:Selection)=>void;owner:string;canDecide:boolean}) {
  const client = useQueryClient()
  const url = endpoint(selection.refunds)+'/'+encodeURIComponent(selection.id)
  const key = ['admin-orders',owner,url]
  const detail = useQuery<Row>({queryKey:key,queryFn:({signal})=>requestJson<Row>(url,{signal}),gcTime:0,
    refetchInterval:q=>canDecide && q.state.data?.status==='processing'?60000:false})
  const row = detail.data
  const [action,setAction] = useState<Action>()
  const [reason,setReason] = useState('')
  const [verifying,setVerifying] = useState(false)
  const [expiresAt,setExpiresAt] = useState('')
  const mutation = useMutation({
    retry:false,
    mutationFn:({operation,proof}:{operation:Action;proof?:AdminDangerPayload})=>{
      const approve = operation==='full'||operation==='prorated'
      const data = approve?{mode:operation}:operation==='reject'?{reason:reason.trim()}:operation==='cancel'?{expectedExpiresAt:expiresAt}:{}
      return postDecision<Row>(url+'/'+(approve?'approve':operation), {...data,...proof})
    },
    onSuccess:data=>{client.setQueryData(key,data);setAction(undefined);setVerifying(false);setReason('')},
    onSettled:()=>{void client.invalidateQueries({queryKey:['admin-orders',owner]});void client.invalidateQueries({queryKey:['admin','workbench']});refreshBills(client)},
  })
  const busy = mutation.isPending
  const refund = row && isRefund(row) ? row : null
  const order = row && isOrder(row) ? row : null
  const quote = refund?.quote
  const chosen = action==='full'?quote?.fullFen:action==='prorated'?quote?.proratedFen:action==='retry'?refund?.refundFen:null
  const close = ()=>{if(!busy) choose()}
  const error = mutation.isError && <p role="alert" className="order-error">{decisionError(mutation.error)}</p>
  if (!row) return <BillDialog title="读取详情" close={close}>{detail.isError
    ? <button onClick={()=>void detail.refetch()}>读取失败，点击重试</button> : '正在读取…'}</BillDialog>
  if (verifying && action && action!=='query') return <AdminDangerActionDialog open
    title={title[action]} description={[row.nickname,row.product,order?.id??refund?.orderId,chosen!=null?amount(chosen):reason.slice(0,48)].filter(Boolean).join(' · ')}
    confirmation={refundConfirmation(action,row.id,chosen)}
    onClose={()=>{setVerifying(false);setAction(undefined);setReason('')}}
    onConfirm={proof=>mutation.mutateAsync({operation:action,proof})} />
  if (action) return <BillDialog title={'确认'+title[action]+'？'} close={close}>
    <Fields values={{购买账号:row.nickname,墨域订单号:order?.id??refund?.orderId,商品:row.product,实付金额:order?'—':amount(row.amountFen),可退上限:quote?amount(quote.fullFen):null}} />
    {chosen!=null && <><div className="order-choice">原路退回 <strong>{amount(chosen)}</strong></div>
      <p className="order-note">提交后等待支付渠道确认。退款成功后将终止本笔订单的相应权益。</p></>}
    {action==='retry' && <p className="order-note">仅当微信确认原退款单不存在时，才会沿用原单号和金额提交。商户退款单号 {refund?.refundNo}</p>}
    {action==='reject' && <RefundReasons reject onChange={setReason}/>}
    {error}
    <div className="order-actions"><button disabled={busy} onClick={()=>{mutation.reset();setReason('');setAction(undefined)}}>返回</button>
      <button className="order-danger" disabled={busy||!canDecide||(action==='reject'&&reason.trim().length<2)}
        onClick={()=>setVerifying(true)}>继续验证</button></div>
  </BillDialog>
  return <BillDialog title={refund?'退款申请详情':'订单详情'} close={close}>
    <div className="order-choice"><span>{row.product}<small>{labels[row.status]}</small></span><strong>{amount(row.amountFen)}</strong></div>
    <Fields copy={{ ...(order?.contactPhone && { 联系方式: '复制手机号' }), 墨域订单号: '复制订单号' }}
      values={{用户:row.nickname,联系方式:order?.contactPhone || row.maskedContact,用户编号:row.userId,墨域订单号:order?.id??refund?.orderId,
      交易编号:row.paymentId,下单时间:time(order?.createdAt??refund?.orderCreatedAt??null),
      付款时间:row.paidAt&&time(row.paidAt),付款渠道:row.paidAt?(refund?.channel==='alipay'?'支付宝':'微信支付'):null}}/>
    {refund && quote && <>
      <RefundTimeline record={refund} refund={refund} admin />
      <Fields values={{处理截止:refund.status==='requested'?time(new Date(Date.parse(refund.createdAt)+86400000).toISOString()):null,本期开始:quote.termStartedAt&&time(quote.termStartedAt),
        本期结束:quote.termEndsAt&&time(quote.termEndsAt),商户退款单号:refund.refundNo}}/>
      {refund.status==='requested' && <>
        <div className="order-choice"><span>全额<small>{amount(quote.fullFen)}</small></span>
          <span>剩余价值<small>{quote.proratedFen==null?'无法折算':amount(quote.proratedFen)}</small></span></div>
        <p className="order-note">实付金额 × 申请时本期剩余时长 ÷ 本期总时长，四舍五入到分。</p>
        {refund.approvalBlockReason && <p className="order-error">{refund.approvalBlockReason}</p>}
        {canDecide && <div className="order-actions">
          <button onClick={()=>setAction('reject')}>拒绝申请</button>
          <button disabled={!refund.approvalEligible} onClick={()=>setAction('full')}>全额退款</button>
          <button className="order-primary" disabled={!refund.approvalEligible||!quote.proratedFen} onClick={()=>setAction('prorated')}>按剩余价值退款</button>
        </div>}
      </>}
      {canDecide && refund.refundNo && !refund.completedAt && ['processing','review'].includes(refund.status) &&
        <div className="order-actions"><button disabled={busy} onClick={()=>mutation.mutate({operation:'query'})}>{busy?'查询中…':title.query}</button>
          {!refund.providerStatus && refund.decisionAt && <button disabled={busy} onClick={()=>setAction('retry')}>{title.retry}</button>}
        </div>}
    </>}
    {order?.refund && <div className="order-actions"><button onClick={()=>choose({refunds:true,id:order.refund!.id})}>查看退款申请</button></div>}
    {canDecide && order?.status==='checking' && <div className="order-actions"><button disabled={detail.isFetching} onClick={()=>void detail.refetch()}>核对订单状态</button></div>}
    {canDecide && order?.status==='pending' && <div className="order-actions"><button onClick={()=>{setExpiresAt(order.expiresAt);setAction('cancel')}}>取消订单</button></div>}
    {!canDecide && <p className="order-note">当前账号仅可查看，资金操作需超级管理员确认。</p>}
    {error}
  </BillDialog>
}

export default function AdminOrdersPage() {
  const {admin} = useAdminSession()
  const [tab,setTab]=useAdminQueryState('tab','orders')
  const refunds=tab==='refunds'
  const location=useLocation(),navigate=useNavigate()
  const [refund,setRefund]=useAdminQueryState('refund','')
  const [order,setOrder]=useAdminQueryState('order','')
  const selection=refund?{refunds:true,id:refund}:order?{refunds:false,id:order}:undefined
  const choose=(value?:Selection)=>{
    if(!value&&location.state?.fromWorkbench){navigate(-1);return}
    setRefund(value?.refunds?value.id:'');setOrder(value&&!value.refunds?value.id:'')
  }
  const [position,move]=useAdminQueryState(tab+'Page','1')
  const page=Math.max(1,Number.parseInt(position)||1)
  const setPage=(n:number)=>move(String(n))
  const [search,setSearch]=useAdminQueryState(tab+'Query','')
  const [drafts,setDrafts]=useState<Record<string,string>>({})
  const draft=drafts[tab]??search
  const setDraft=(value:string)=>setDrafts(old=>({...old,[tab]:value}))
  const [status,setStatus]=useAdminQueryState(tab+'Status','')
  const [product,setProduct]=useAdminQueryState(tab+'Product','')
  const query = new URLSearchParams({page:String(page),pageSize:'20'})
  if(search) query.set('q',search)
  if(status) query.set('status',status)
  if(product) query.set('productId',product)
  const url = endpoint(refunds)+'?'+query
  const list = useQuery({queryKey:['admin-orders',admin?.id,url], enabled:!!admin,refetchInterval:30000,
    queryFn:({signal})=>requestJson<{items:Row[];total:number}>(url,{signal})})
  function clear() { setPage(1);setDraft('');setSearch('');setStatus('');setProduct('') }
  const total = list.data?.total ?? 0
  return <main className="commerce admin-orders">
    <h1 className="sr-only">订单与退款</h1>
    <nav>{['全部订单','退款申请'].map((label,i)=><button key={label} aria-pressed={refunds===!!i} onClick={()=>{setTab(i?'refunds':'orders')}}>{label}</button>)}
      <button aria-label="刷新列表" disabled={list.isFetching} onClick={()=>void list.refetch()}><RefreshCw size={17}/></button></nav>
    <form className="wb-query" onSubmit={e=>{e.preventDefault();setSearch(draft.trim());setPage(1)}}>
      <AdminTextInput wrapperAs="label" className="admin-order-search" leading={<Search size={17} aria-hidden="true" />} type="search"
        aria-label="搜索订单" placeholder="订单号、交易号或用户昵称" value={draft} maxLength={64} onChange={e=>setDraft(e.target.value)} />
      <button>搜索</button><AdminFilters active={!!status||!!product}>
      <AdminMultiFilter label="状态" value={status} options={Object.entries(refunds ? refundLabels : orderLabels)} onChange={choice => {setStatus(choice);setPage(1)}} />
      <AdminMultiFilter label="商品" value={product} options={Object.entries({ ...plans, ...packs }).filter(([id]) => id !== 'free').map(([id, item]) => [id, item.name])} onChange={choice => {setProduct(choice);setPage(1)}} />
      <button type="button" onClick={clear}>重置</button></AdminFilters>
    </form>
    <div className="admin-order-row admin-order-heading"><span>商品 / 墨域订单号</span><span>用户 / {refunds?'申请':'下单'}时间</span><span>订单金额</span><span>状态</span></div>
    {list.isError?<p role="alert">记录读取失败，请刷新列表。</p>:!list.data?<p>正在读取…</p>:!list.data.items.length?<p>没有符合条件的记录</p>:
      list.data.items.map(row=><button className="admin-order-row" key={row.id} onClick={()=>choose({refunds,id:row.id})}>
        <span><strong>{row.product}</strong><small>{isRefund(row)?row.orderId??row.paymentId:row.id}</small></span>
        <span>{row.nickname}<small>{time(row.createdAt)}</small></span><strong>{amount(row.amountFen)}</strong>
        <span data-state={row.status}>{labels[row.status]}
          {row.status==='requested' && <small>{Date.now()-Date.parse(row.createdAt)>=86400000?'已超 24 小时':
            '剩余 '+Math.ceil((Date.parse(row.createdAt)+86400000-Date.now())/3600000)+' 小时'}</small>}
        </span><ChevronRight size={16}/></button>)}
    {(page>1||total>20)&&<div className="admin-order-pages"><span>共 {total} 条</span><button disabled={page<=1} onClick={()=>setPage(page-1)}>上一页</button>{page}
      <button disabled={page*20>=total} onClick={()=>setPage(page+1)}>下一页</button></div>}
    {selection && admin && <Details key={admin.id+selection.id} selection={selection} choose={choose} owner={admin.id} canDecide={!!admin.isSuperAdmin}/>}
  </main>
}
