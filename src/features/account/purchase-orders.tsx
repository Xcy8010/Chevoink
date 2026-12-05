import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ApiClientError, requestJson } from '@/app/api-client'
import { isPlan, packs, plans } from '../../../shared/membership'
import { isWechatTestProduct, wechatJsapiTestProduct, wechatTestProducts, type OrderState, type ProductId, type PurchaseOrder } from '../../../shared/contracts/order'
import { BillDialog } from './BillComponents'
import { PaymentLoading } from './PaymentLoading'

const api = '/api/credits/orders'
export const orderPath = (id: string) => '/account/billing?order=' + encodeURIComponent(id)
export const isWechatBrowser = () => /MicroMessenger/i.test(navigator.userAgent)
export const amount = (fen: number) => '¥' + (fen / 100).toFixed(2)
export const orderTime = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
const key = (owner: string | undefined, id = '') => ['orders', owner, id]
export const orderPost = <T = OrderState,>(suffix: string, body: object) =>
  requestJson<T>(api + suffix, { method: 'POST', body: JSON.stringify(body) })
export const problem = (error: unknown) => error instanceof ApiClientError
  ? error.message : '网络连接中断，请在「我的账单」查看最新状态。'

// Notify sibling windows without sharing any account, order, or payment data.
const changed = 'chevoink:bill-changed'
export function refreshBills(client: QueryClient) {
  void client.invalidateQueries({ queryKey: ['credits'] })
  try { localStorage.setItem(changed, String(Date.now())) } catch { /* Focus refresh still works. */ }
}
export async function acceptOrder(client: QueryClient, owner: string, state: OrderState) {
  await client.cancelQueries({ queryKey: ['orders', owner] })
  const snapshot = { ...state, payment: undefined }
  client.setQueryData(key(owner), { ...snapshot, order: state.order?.status === 'review' || state.order?.status === 'checking' ? state.order : null })
  if (state.order) client.setQueryData(key(owner, state.order.id), snapshot)
  refreshBills(client)
}

export function useOrders(owner: string | undefined, id = '', watch = false) {
  const client = useQueryClient()
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== changed) return
      void client.invalidateQueries({ queryKey: ['orders', owner] })
      void client.invalidateQueries({ queryKey: ['credits'] })
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [client, owner])
  return useQuery<OrderState>({
    queryKey: key(owner, id), enabled: !!owner, retry: false, staleTime: 0, refetchOnWindowFocus: true,
    refetchInterval: q => !watch || (!q.state.data?.enabled && !q.state.data?.testPayment) ? false
      : q.state.data.order?.status === 'pending' ? 4000 : 15000,
    queryFn: ({ signal }) => requestJson<OrderState>(api + (id ? '?id=' + encodeURIComponent(id) : ''), { signal }),
  })
}

export function usePurchase(owner: string | undefined, productId?: ProductId) {
  const client = useQueryClient()
  const [selectedId, setSelectedId] = useState('')
  const orders = useOrders(owner)
  const [conflict, setConflict] = useState<PurchaseOrder>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const same = conflict?.productId === productId
  const testPayment = isWechatTestProduct(productId)
  const product = testPayment ? { name: wechatTestProducts[productId].name, price: wechatTestProducts[productId].amountFen / 100 }
    : productId && (isPlan(productId) ? plans[productId] : packs[productId])
  const channelReady = productId !== wechatJsapiTestProduct.id || (!!orders.data?.jsapi && isWechatBrowser())
  const enabled = !!(testPayment ? orders.data?.testPayment : orders.data?.enabled) && channelReady
  async function buy() {
    if (!owner || !productId || busy || !channelReady) return
    setBusy(true)
    setError('')
    try {
      const response = await orderPost('', { productId, ...(conflict && {
        [same ? 'resumeId' : 'replaceId']: conflict.id, expectedExpiresAt: conflict.expiresAt,
      }) })
      await acceptOrder(client, owner, response)
      const selected = response.order
      if (selected && (['paid','review','checking'].includes(selected.status) || response.action === 'updated')) {
        setConflict(undefined)
        setSelectedId(selected.id)
      } else if (response.pending) {
        setConflict(response.pending)
        if (conflict) setError('订单状态已更新，请核对后再确认。')
      } else {
        setConflict(undefined)
        setError('原订单已结束，请核对账单后重新购买。')
      }
    } catch (cause) { setError(problem(cause)) }
    finally { setBusy(false) }
  }
  const close = () => { setConflict(undefined); setError('') }
  const alert = error && <p className="order-error" role="alert">{error}</p>
  return {
    selectedId, setSelectedId, enabled, busy, buy, error: !conflict && alert,
    dialog: conflict && product && <BillDialog title={same ? '已有待付款订单' : '更换购买内容？'} close={close}>
      <p>{same ? '你有一笔 ' + conflict.product + ' 订单尚未付款。前往付款将保留原订单，重新计时 15 分钟。'
        : '要取消当前待付款订单，改为购买' + product.name + '吗？确认后，原订单将从「我的账单」移除。'}</p>
      <div className="order-choice"><span>{conflict.product}<small>{amount(conflict.amountFen)}</small></span>
        {!same && <><ArrowRight size={18} aria-hidden /><span>{product.name}<small>{amount(product.price * 100)}</small></span></>}
      </div>
      {alert}
      <div className="order-actions">
        <button onClick={close}>{same ? '稍后再说' : '保留原订单'}</button>
        <button className="order-primary" disabled={busy} onClick={() => void buy()}>
          {busy ? <PaymentLoading>正在核对订单</PaymentLoading> : same ? '前往付款' : '取消原单并购买'}
        </button>
      </div>
    </BillDialog>,
  }
}
