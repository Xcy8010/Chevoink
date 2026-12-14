import { useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, Clock3, Copy, ShieldCheck } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SiteLink as Link } from '@/components/EmbeddedRouteLink'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiClientError } from '@/app/api-client'
import { openSitePage } from '@/lib/site-tab'
import { isWebClient } from '@/lib/web-client'
import { isWechatTestProduct, wechatJsapiTestProduct, type OrderState, type PurchaseOrder } from '../../../shared/contracts/order'
import { isPlan } from '../../../shared/membership'
import { Step } from './RefundTimeline'
import { BillDialog, Buyer, SupportButton } from './BillComponents'
import { PaymentLoading } from './PaymentLoading'
import { acceptOrder, amount, isWechatBrowser, orderPath, orderPost, problem, refreshBills, useOrders } from './purchase-orders'

const localPreview = () => location.hostname === '127.0.0.1' && location.port === '4386'
const pad = (n: number) => String(n).padStart(2, '0')
const clock = (n: number) => pad(Math.floor(n / 60)) + ':' + pad(n % 60)
const oauthKey = 'wechat-order-authorization'
type OAuth = { oauthCode: string; oauthState: string }
type Bridge = { invoke(name: string, params: Record<string,string>, done: (result: { err_msg: string }) => void): void }

function WechatLink({ orderId }: { orderId: string }) {
  const [copy, setCopy] = useState('')
  const url = 'https://chevoink.chevolink.com' + orderPath(orderId)
  return <div className="order-handoff">
    <p>也可以把账单链接发到微信，在微信里打开，登录同一账号后付款。</p>
    <button className="bill-link" onClick={async () => {
      try { await navigator.clipboard.writeText(url); setCopy('done') } catch { setCopy('manual') }
    }}><Copy size={14} />{copy === 'done' ? '已复制账单链接' : '复制账单链接'}</button>
    {copy === 'manual' && <input value={url} aria-label="账单链接" readOnly onFocus={e => e.target.select()} />}
  </div>
}

function PendingDetails({ owner, order, jsapi, seconds, close, refresh }: {
  owner: string; order: PurchaseOrder; jsapi: boolean; seconds: number; close(): void; refresh(): Promise<unknown>
}) {
  const [confirm, setConfirm] = useState<'cancel' | 'extend'>()
  const [payment, setPayment] = useState<OrderState['payment']>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<ReactNode>('')
  const [query] = useSearchParams()
  const navigate = useNavigate()
  const client = useQueryClient()
  const base = '/' + encodeURIComponent(order.id)
  const version = { expectedExpiresAt: order.expiresAt }
  const jsapiOnly = order.productId === wechatJsapiTestProduct.id
  const useJsapi = isWechatBrowser() && jsapi && !localPreview()
  const handled = useRef(false)

  async function run(action: 'cancel' | 'extend' | 'pay' | 'preview', oauth?: OAuth) {
    if (busy || seconds <= 0) return
    setBusy(true)
    setMessage('')
    try {
      let state: OrderState
      if (action === 'extend') {
        state = await orderPost('', { productId: order.productId, resumeId: order.id, ...version })
      } else if (action === 'cancel') {
        state = await orderPost(base + '/cancel', version)
      } else if (action === 'preview') {
        if (!localPreview() || payment?.kind !== 'preview') return
        state = await orderPost(base + '/preview', version)
      } else {
        const mode = useJsapi ? 'jsapi' : 'native'
        if (mode === 'jsapi' && !oauth) {
          const { url } = await orderPost<{ url: string }>(base + '/authorize', version)
          const redirect = new URL(url)
          const token = redirect.searchParams.get('state')
          if (redirect.origin !== 'https://open.weixin.qq.com' || !token) throw new Error()
          sessionStorage.setItem(oauthKey, token + order.expiresAt)
          location.assign(redirect.href)
          return
        }
        state = await orderPost(base + '/pay', { ...version, mode, ...oauth })
      }
      await acceptOrder(client, owner, state)
      setConfirm(undefined)
      if (state.action === 'conflict') {
        setMessage('订单状态已更新，请核对后再操作。')
        refresh()
        return
      }
      setPayment(state.payment)
      if (state.payment?.kind === 'jsapi') {
        const bridge = (window as Window & { WeixinJSBridge?: Bridge }).WeixinJSBridge
        if (!bridge) { setMessage('微信收银台暂未就绪，请重新点击立即付款。'); return }
        bridge.invoke('getBrandWCPayRequest', state.payment.params, result => {
          setMessage(result.err_msg.endsWith(':cancel') ? '已退出收银台，订单仍可继续付款。' :
            <><PaymentLoading>正在核对微信付款结果</PaymentLoading> 请勿重复支付。</>)
          refresh()
        })
      }
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === 'MEMBERSHIP_PAYMENT_WINDOW_SHORT') {
        setConfirm('extend')
      } else setMessage(problem(cause))
      refresh()
    } finally { setBusy(false) }
  }

  const payAfterAuth = useRef(run)
  payAfterAuth.current = run
  useEffect(() => {
    const code = query.get('code'), state = query.get('state')
    if (handled.current || !code || !state) return
    handled.current = true
    navigate(orderPath(order.id), { replace: true })
    const expected = sessionStorage.getItem(oauthKey)
    sessionStorage.removeItem(oauthKey)
    if (expected === state + order.expiresAt && useJsapi) {
      void payAfterAuth.current('pay', { oauthCode: code, oauthState: state })
    } else setMessage('微信授权已失效，请重新点击立即付款。')
  }, [query, navigate, order.id, order.expiresAt, useJsapi])

  const dismiss = () => { setConfirm(undefined); setMessage('') }
  const cancelling = confirm === 'cancel'
  const title = confirm ? cancelling ? '确认取消付款？' : '重新计时？' : '待付款账单'
  const preview = payment?.kind === 'preview' && localPreview()
  const qr = payment?.kind === 'native'
  return <BillDialog title={title} close={confirm ? dismiss : close}>
    {confirm ? <>
      <p>{cancelling ? '取消后，这笔订单将从「我的账单」移除。想继续购买时，可重新下单。'
        : '剩余时间不足以生成新的微信付款单。继续将保留原订单，重新计时 15 分钟。'}</p>
      <div className="order-choice"><span>{order.product}<small>{amount(order.amountFen)}</small></span></div>
    </> : <>
      <div className="order-total pending-total">
        <span>启创墨域 · {order.product}</span>
        <strong>{amount(order.amountFen)}</strong>
        <span className="order-clock"><Clock3 size={15} />付款剩余 {clock(seconds)}</span>
      </div>
      {qr && <div className="order-qr">
        <QRCodeSVG value={payment.codeUrl} size={190} marginSize={4} level="M" title="微信支付二维码" />
        <p>请用手机微信扫一扫</p>
        {jsapi && !isWechatBrowser() && <WechatLink orderId={order.id} />}
      </div>}
      {jsapiOnly && !isWechatBrowser() && <WechatLink orderId={order.id} />}
      <div className="bill-pair"><p>购买账号</p><Buyer /></div>
      <div className="bill-pair"><p>墨域订单号</p><span className="order-number">{order.id}</span></div>
      <section className="refund-track payment-track">
        <ol aria-label="付款进度">
          <Step title="提交订单" state="done" status="已下单" time={order.createdAt} />
          <Step title="微信支付" state="active" status={busy ? '处理中' : qr ? '等待扫码' : '待付款'}>
            <p>{preview ? '本地预览 · 模拟微信收银台，不会扣款。' : '请在 15 分钟内付款，超时账单将自动移除。'}</p>
          </Step>
          <Step title="确认结果" state="waiting" status="待确认" />
        </ol>
      </section>
    </>}
    {message && <p className="order-error" role="status">{message}</p>}
    <div className="order-actions">
      {confirm ? <>
        <button disabled={busy} onClick={dismiss}>{cancelling ? '保留订单' : '返回'}</button>
        <button className={cancelling ? 'order-danger' : 'order-primary'} disabled={busy} onClick={() => void run(confirm)}>
          {busy ? <PaymentLoading>{cancelling ? '正在取消' : '正在核对订单'}</PaymentLoading> : cancelling ? '确认取消' : '重新计时'}
        </button>
      </> : <>
        <button disabled={busy} onClick={() => { setMessage(''); setConfirm('cancel') }}>取消付款</button>
        <button className="order-primary" disabled={busy || (jsapiOnly && !useJsapi)} onClick={() => {
          if (qr) {
            setBusy(true)
            setMessage('')
            void refresh().finally(() => setBusy(false))
          }
          else void run(preview ? 'preview' : 'pay')
        }}>{busy ? <PaymentLoading>{qr ? '正在核对付款' : '付款中'}</PaymentLoading> : qr ? '查询付款结果' : preview ? '模拟支付成功' : '立即付款'}</button>
      </>}
    </div>
  </BillDialog>
}

export default function OrderBill({ owner, checkoutId, onDismiss }: { owner: string; checkoutId?: string; onDismiss?: (id: string) => void }) {
  const [query] = useSearchParams()
  const id = checkoutId || query.get('order') || ''
  const location = useLocation()
  const navigate = useNavigate()
  const client = useQueryClient()
  const { data, dataUpdatedAt, isError, refetch } = useOrders(owner, id, true)
  const order = data?.order
  const pending = data?.pending
  const [, tick] = useState(0)
  const remaining = pending && data ? Math.max(0, Math.ceil((Date.parse(pending.expiresAt) - Date.parse(data.serverNow)
    - Math.max(0, Date.now() - dataUpdatedAt)) / 1000)) : 0
  const finished = order?.status
  const redirectedOrder = useRef<string>()
  useEffect(() => {
    if (!checkoutId || order?.id !== checkoutId || order.status !== 'paid' || redirectedOrder.current === checkoutId) return
    redirectedOrder.current = checkoutId
    // Mark only this checkout history entry before pushing the billing page.
    navigate(location.pathname + location.search + location.hash, {
      replace: true,
      state: { ...location.state, paidCheckout: { owner, product: order.productId, orderId: checkoutId } },
    })
    navigate(orderPath(checkoutId))
  }, [checkoutId, order, owner, location, navigate])
  const [notice, setNotice] = useState('')
  const last = useRef<string>()

  useEffect(() => {
    if (!pending) return
    const timer = window.setInterval(() => tick(n => n + 1), 500)
    return () => window.clearInterval(timer)
  }, [pending])
  const timedOut = !!pending && !remaining
  useEffect(() => {
    if (timedOut) void refetch()
  }, [timedOut, refetch])
  useEffect(() => {
    if (!data?.enabled && !data?.testPayment) return
    if (last.current && pending?.id !== last.current && finished !== 'paid') {
      void client.invalidateQueries({ queryKey: ['credits'] })
    }
    last.current = pending?.id
  }, [client, data?.enabled, data?.testPayment, pending?.id, finished, id]) // Keep history current after payment in another window.
  useEffect(() => {
    if (!id && order?.status === 'checking') navigate(orderPath(order.id), { replace: true })
  }, [id, order, navigate])
  useEffect(() => {
    if (!id || !finished) return
    if (finished === 'paid') refreshBills(client)
    if (finished === 'expired' || finished === 'cancelled' || finished === 'refunded') {
      setNotice(finished === 'refunded' ? '本笔订单已退款，请查看付款记录。' : finished === 'expired' ? '付款时间已结束，待付款账单已移除。' : '已取消付款，账单已移除。')
      if (onDismiss) onDismiss('')
      else navigate('/account/billing', { replace: true })
    }
  }, [client, id, finished, navigate, onDismiss])
  const close = () => onDismiss ? onDismiss('') : navigate('/account/billing', { replace: true })
  if (checkoutId && (order?.status === 'review' || order?.status === 'checking' || timedOut || (!order && isError))) {
    return <BillDialog title="正在核对付款" close={close} loading={!isError}>
      <p>请勿重复支付。可在「我的账单」查看结果，或联系客服。墨域订单号 {checkoutId}</p>
      <div className="order-actions"><button onClick={close}>关闭</button>
        <button className="order-primary" onClick={() => navigate(orderPath(checkoutId))}>查看我的账单</button></div>
    </BillDialog>
  }

  return <>
    {!checkoutId && pending && remaining > 0 && <>
      <h2>待付款</h2>
      <Link className="pending-bill" to={orderPath(pending.id)} onClick={() => setNotice('')}>
        <span><strong>{pending.product}</strong><small><Clock3 size={14} />付款剩余 {clock(remaining)}</small></span>
        <span>{amount(pending.amountFen)}<small>继续付款 <ChevronRight size={14} /></small></span>
      </Link>
    </>}
    {isError ? <p role="alert" className="order-note">暂时无法核对订单。<button onClick={() => void refetch()}>重试</button>
      {id && <button onClick={close}>返回账单</button>}</p>
      : (timedOut || (!id && !pending && notice)) && <p role="status" className="order-note">
        {timedOut ? <PaymentLoading>付款时间已结束，正在核对订单</PaymentLoading> : notice}</p>}
    {order?.status === 'review' && <div className="order-note" role="status">
      <ShieldCheck size={18} /> {order.product} 的付款正在核对，请勿重复支付。订单号 {order.id} <SupportButton />
    </div>}
    {order?.status === 'checking' && <div className="order-note" role="status">
      {order.product} 的付款时间已结束，<PaymentLoading>正在核对微信付款结果</PaymentLoading> 请勿重复支付。墨域订单号 {order.id}
      <button className="bill-link" onClick={() => void refetch()}>刷新结果</button>
    </div>}
    {id && order?.status === 'pending' && pending?.id === id && remaining > 0 &&
      <PendingDetails key={id + order.expiresAt} order={order} owner={owner} seconds={remaining}
        close={close} jsapi={!!data?.jsapi} refresh={() => refetch()} />}
    {!checkoutId && id && order?.status === 'paid' && <BillDialog title="支付成功" close={close}>
      <div className="order-total order-success">
        <span className="order-mark"><Check size={26} /></span>
        <strong>{amount(order.amountFen)}</strong>
        <span>{order.product} · 已支付</span>
      </div>
      <p>{isWechatTestProduct(order.productId) ? '微信已确认实测付款。请在「我的账单」核对交易编号和金额。'
        : (isPlan(order.productId) ? '感谢订阅启创墨域。你可以在「我的账单」查看套餐和有效期。'
          : '创作额度已到账，可以继续写作了。') + '祝你创作顺利！'}</p>
      <div className="order-actions payment-success-actions">
        <button className="order-primary" onClick={() => {
          if (isWebClient() && !isWechatBrowser()) {
            openSitePage('/studio')
            close()
          } else navigate('/studio', { replace: true })
        }}>前往创作</button>
      </div>
    </BillDialog>}
  </>
}
