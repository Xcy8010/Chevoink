import { Check, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { billingRefundLabel, type RefundApplication } from '../../../shared/contracts/refunds'
import { amount, orderTime } from './purchase-orders'

type StepState = 'done' | 'active' | 'failed' | 'waiting'
export function Step({ title, state, status, time, caption, children }: {
  title: string; state: StepState; status: string; time?: string | null; caption?: string; children?: ReactNode
}) {
  return <li data-state={state}>
    <i aria-hidden>{state === 'done' ? <Check size={13} strokeWidth={3}/> : state === 'failed' && <X size={13} strokeWidth={3}/>}</i>
    <div className="refund-stage"><strong>{title}</strong><span>{status}</span></div>
    {time ? <time dateTime={time}>{caption}{orderTime(time)}</time>
      : (state === 'done' || state === 'failed') && <small>时间未记录</small>}
    {children}
  </li>
}

type Bill = { id:string; orderId?:string | null; product:string; amountFen:number; status:string; channel:string }
export function RefundTimeline({record, refund, admin}: {
  record: Bill; refund?: RefundApplication | null; admin?: boolean
}) {
  const label = billingRefundLabel(refund, record.status === 'refunded')
  const done = label === '已退款'
  const rejected = !done && refund?.status === 'rejected'
  const closed = !done && refund?.channelClosed
  const approved = !rejected && !!refund && (done || closed || !!refund.decisionAt || refund.refundFen != null || refund.status === 'processing')
  const channel = record.channel === 'wechat' ? '微信' : '支付宝'
  return <section className="refund-track" aria-live="polite">
    {!admin && <div className="refund-summary">
      <strong>{label}</strong>
      <span>{record.product} · 实付 {amount(record.amountFen)}</span>
      <small>{record.orderId ? '墨域订单号' : '交易编号'} {record.orderId || record.id}</small>
    </div>}
    <ol aria-label="退款时间线">
      <Step title="提交申请" status={refund ? '已提交' : '未记录'} state={refund?'done':'waiting'} time={refund?.createdAt}>
        {refund?.reason && <p>申请原因 · {refund.reason}</p>}
      </Step>
      <Step title="管理员审核" status={rejected?'已驳回':approved?'已通过':done?'未记录':refund?.status==='review'?'核对中':'等待审核'}
        state={rejected?'failed':approved?'done':done?'waiting':'active'} time={refund?.decisionAt}>
        {rejected ? <p><b>驳回理由</b> · {refund?.decisionReason || '请联系客服核对。'}</p>
          : !admin && !done && !approved ? <p>我们会在提交申请后 24 小时内处理。</p>
          : refund?.decisionReason && <p>{refund.decisionReason}</p>}
        {approved && !done && refund?.refundFen != null && <p>审核金额 · {amount(refund.refundFen)}</p>}
      </Step>
      <Step title={channel+'退款'} state={done?'done':closed?'failed':approved?'active':'waiting'}
        status={done?'退款成功':closed?'已关闭':rejected?'未发起':!approved?'待审核通过':refund?.status==='review'?'结果核对中':'处理中'}
        time={approved?refund?.lastSubmittedAt ?? refund?.completedAt:null}
        caption={refund?.lastSubmittedAt?'发起于 ':'确认于 '}>
        {done && refund?.lastSubmittedAt && refund.completedAt && <time dateTime={refund.completedAt}>确认于 {orderTime(refund.completedAt)}</time>}
        {done ? <>
          {refund?.refundFen != null ? <div className="refund-value"><span>{admin?'实际退款金额':'退款金额'}</span> <strong>{amount(refund.refundFen)}</strong></div> : <p>退款金额未记录</p>}
          <p>原路退回，到账时间以{channel}为准。</p>
        </> : closed ? <p>{channel}已关闭本次退款，请联系客服核对。</p>
          : approved && <p>正在等待{channel}确认退款结果。</p>}
        {admin && refund?.reviewReason && <p>{refund.reviewReason}</p>}
      </Step>
    </ol>
  </section>
}
