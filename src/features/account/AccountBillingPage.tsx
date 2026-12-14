import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { SiteLink as Link } from '@/components/EmbeddedRouteLink'
import { requestJson } from '@/app/api-client'
import { useShellStore } from '@/store/useShellStore'
import { plans, isPlan } from '../../../shared/membership'
import AccountLayout from './AccountLayout'
import AccountLoading from './AccountLoading'
import { fetchCreditSummary } from './credits-api'
import OrderBill from './OrderBill'
import RefundReasons from './RefundReasons'
import { orderTime, amount, refreshBills } from './purchase-orders'
import { decisionError, postDecision } from './refund-api'
import { RefundTimeline } from './RefundTimeline'
import { PaymentLoading } from './PaymentLoading'
import { billingRefundLabel, type RefundApplication } from '../../../shared/contracts/refunds'
import { useStudioPresence } from '@/features/studio/components/use-studio-presence'
import { BillDialog, Buyer, SupportButton } from './BillComponents'
import './commerce.css'

import type { BillingPayment as Payment } from '../../../shared/contracts/credits'
const date = (iso: string, time = false) =>
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'medium',
    timeStyle: time ? 'short' : undefined,
  }).format(new Date(iso))
const money = (record: Payment) => '¥' + (record.amountFen / 100).toFixed(2)
const state = (record: Payment) => billingRefundLabel(record.refund, record.status === 'refunded')

function PaymentDetails({ open, record, close }: { open: boolean; record: Payment; close: () => void }) {
  const client = useQueryClient()
  const [asking, setAsking] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const [sent, setSent] = useState(false)
  const [showProgress, setShowProgress] = useState(false)
  const [reason, setReason] = useState('')
  const submit = useMutation({
    mutationFn: () => postDecision<RefundApplication>('/api/credits/billing/' + encodeURIComponent(record.id) + '/refund', { reason: reason.trim() }),
    retry: false, onSuccess: () => { setAsking(false); setSent(true) }, onSettled: () => refreshBills(client),
  })
  const refund = record.refund ?? submit.data
  const label = billingRefundLabel(refund, record.status === 'refunded')
  const pending = label === '退款申请中'
  const title = pending ? '退款申请进度' : '退款申请结果'
  if (showProgress) {
    return <BillDialog open={open} key="progress" title={title} close={close}>
      <RefundTimeline record={record} refund={refund} />
      <div className="refund-footer"><SupportButton /><button className="refund-apply" onClick={()=>setShowProgress(false)}>返回付款详情</button></div>
    </BillDialog>
  }
  if (sent) return <BillDialog open={open} key="submitted" title="退款申请提交成功" close={close}>
    <p>我们会在 24 小时内处理你的申请。你可以在「我的账单」查看进度。审核通过后原路退款，到账时间以支付渠道为准。</p>
    <div className="order-actions"><button className="order-primary" onClick={()=>{setSent(false);setShowProgress(true)}}>查看{title}</button></div>
  </BillDialog>
  if (asking && !refund) return <BillDialog open={open} key="request" title={reviewing?'确认退款申请':'申请退款'} close={()=>{if(!submit.isPending)close()}}>
    <div className="order-choice"><span>{record.product}</span><strong>{money(record)}</strong></div>
    <p className="order-note">提交后由管理员审核。套餐按剩余价值退款时，以申请时本期剩余时间计算。退款成功后，本笔订单的相应权益将终止。</p>
    <div hidden={reviewing}><RefundReasons onChange={setReason} /></div>
    {reviewing && <><div className="bill-pair"><p>购买账号</p><Buyer /></div>
      <div className="bill-pair"><p>订单号</p><span>{record.orderId ?? record.id}</span></div>
      <p className="order-note">申请原因&#x3000;{reason}</p></>}
    {submit.isError && <p role="alert" className="order-error">{decisionError(submit.error)}</p>}
    <div className="order-actions"><button disabled={submit.isPending} onClick={() => {
      if(reviewing)setReviewing(false)
      else {setAsking(false);setReason('')}
    }}>返回</button>
      <button className="order-primary" disabled={submit.isPending || reason.trim().length < 2} onClick={() => reviewing?submit.mutate():setReviewing(true)}>
        {submit.isPending ? <PaymentLoading>提交中</PaymentLoading> : reviewing?'提交申请':'下一步'}</button></div>
  </BillDialog>
  return (
    <BillDialog open={open} title="付款详情" close={close}>
      <div className="bill-pair"><p>购买账号</p><Buyer /></div>
      {Object.entries({
        商品: record.product,
        ...(record.orderId && { 墨域订单号: record.orderId }),
        ...(record.createdAt && { 下单时间: orderTime(record.createdAt) }),
        交易编号: record.id,
        付款时间: orderTime(record.paidAt),
        付款方式: record.channel === 'wechat' ? '微信支付' : '支付宝',
        状态: label,
        实付金额: money(record),
        ...(label === '已退款' && refund?.refundFen != null && {退款金额:amount(refund.refundFen)}),
      }).map(([label, value]) => (
        <div className="bill-pair" key={label}>
          <p className="shrink-0">{label}</p>
          <span>{value}</span>
        </div>
      ))}
      <div className="refund-footer"><SupportButton />
        {label !== '已支付' && <button className="refund-apply" onClick={()=>setShowProgress(true)}>查看{title}</button>}
        {record.status === 'paid' && record.refundEligible && !refund &&
          <button className="refund-apply" onClick={() => setAsking(true)}>申请退款</button>}
      </div>
    </BillDialog>
  )
}

function Billing({ userId }: { userId: string }) {
  const [selected, setSelected] = useState<Payment>()
  const { rendered: shownPayment } = useStudioPresence(selected ?? null)
  const client = useQueryClient()
  const summary = useQuery({ queryKey: ['credits', 'summary', userId], queryFn: fetchCreditSummary })
  const history = useQuery<{payments:Payment[]}>({
    queryKey: ['credits', 'billing', userId],
    refetchInterval: q => q.state.data?.payments.some(p => state(p) === '退款申请中') ? 15000 : false,
    queryFn: ({ signal }) => requestJson<{ payments: Payment[] }>('/api/credits/billing', { signal }),
  })
  const completed = history.data?.payments.filter(p=>p.refund?.completedAt).length
  useEffect(()=>{
    if(completed) void client.invalidateQueries({queryKey:['credits','summary',userId]})
  },[completed,client,userId])
  if (summary.isLoading || history.isLoading) return <AccountLoading page="billing" placement="content" />
  const plan = summary.data?.plan
  const ends = summary.data?.formalMembership?.subscriptionEndsAt
  return (
    <section className="commerce billing" aria-labelledby="account-billing-title">
      <h1 id="account-billing-title">我的账单</h1>
      <p>查看你的订阅和付款详情</p>
      <h2>当前套餐</h2>
      <div className="bill-pair bill-plan">
        {summary.data ? (
          <div>
            <strong>启创墨域 {isPlan(plan) && plan.startsWith('pro') ? plans[plan].name : summary.data.planLabel}</strong>
            <p>
              {isPlan(plan) && '¥' + plans[plan].price + ' / 月'}
              {ends && ' · 有效至 ' + date(ends, true)}
            </p>
          </div>
        ) : (
          <button onClick={() => void summary.refetch()}>套餐读取失败，重试</button>
        )}
        <Link className="bill-link" to="/plan">
          查看套餐
        </Link>
      </div>
      <OrderBill owner={userId} />
      <h2>付款记录</h2>
      {!history.data ? (
        <button onClick={() => void history.refetch()}>账单读取失败，重试</button>
      ) : history.data.payments.length === 0 ? (
        <p>暂无付款记录</p>
      ) : (
        history.data.payments.map((item) => (
          <button key={item.id} type="button" className="bill-row" onClick={() => setSelected(item)}>
            <strong>{item.product}</strong>
            <time dateTime={item.paidAt}>{date(item.paidAt)}</time>
            <small>{state(item)}</small>
            <span>{money(item)}</span>
            <ChevronRight size={17} aria-hidden="true" />
          </button>
        ))
      )}
      {shownPayment && <PaymentDetails open={Boolean(selected)} record={history.data?.payments.find(p => p.id === shownPayment.id) ?? shownPayment} close={() => setSelected(undefined)} />}
    </section>
  )
}

export default function AccountBillingPage() {
  const userId = useShellStore((s) => s.sessionUser?.id)
  return <AccountLayout active="billing">{userId && <Billing userId={userId} key={userId} />}</AccountLayout>
}
