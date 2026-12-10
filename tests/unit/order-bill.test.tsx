// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { usePurchase } from '../../src/features/account/purchase-orders'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockNativeDialog } from '../helpers/test-native-dialog'
import OrderBill from '../../src/features/account/OrderBill'
import { BillDialog } from '../../src/features/account/BillComponents'
import { openSitePage } from '../../src/lib/site-tab'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../src/app/api-client', () => ({requestJson: request, ApiClientError: class extends Error {}}))
vi.mock('../../src/lib/site-tab', () => ({openSitePage: vi.fn()}))
vi.mock('../../src/store/useShellStore', () => ({
  useShellStore: (selector: (state: unknown) => unknown) => selector({
    sessionUser: {id:'buyer',nickname:'作者',email:'buyer@example.test'},
  }),
}))

const id = 'Q0123456789012345678'
const createdAt = '2026-12-05T11:00:00.000Z'
const expiresAt = '2026-12-05T11:15:00.000Z'
const order = { id, createdAt, expiresAt, productId:'pro299', product:'Pro 299', amountFen:29900, status:'pending' }
const state = {enabled:true,jsapi:true,serverNow:createdAt,pending:order,order}
let client: QueryClient
let restore: () => void
function show(query = '') {
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/account/billing?order='+id+query]}>
    <OrderBill owner="buyer" />
  </MemoryRouter></QueryClientProvider>)
}
beforeEach(() => {
  request.mockReset()
  client = new QueryClient({defaultOptions:{queries:{retry:false}}})
  restore = mockNativeDialog()
})
afterEach(() => {
  cleanup()
  restore()
  client.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

it.each(['ChevoinkApp/1.0.18', 'ChevoinkDesktop/1.0.0'])('displays a QR in the signed-in client (%s)', async userAgent => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  request.mockImplementation(async (path:string) => path.endsWith('/pay')
    ? {...state,payment:{kind:'native',codeUrl:'weixin://wxpay/bizpayurl?pr=test'}} : state)
  show()
  fireEvent.click(await screen.findByRole('button',{name:'立即付款'}))
  await screen.findByText('请用手机微信扫一扫')
  expect(screen.getByText('b***@example.test')).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
  expect(screen.getByTitle('微信支付二维码').closest('svg')?.querySelector('path')).toBeTruthy()
  expect(screen.queryByText('支付成功')).toBeNull()
})

it('verifies the OAuth return and never treats a successful bridge result as settled', async () => {
  vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mobile MicroMessenger')
  const invoke = vi.fn((_name, _params, callback) => callback({err_msg:'get_brand_wcpay_request:ok'}))
  vi.stubGlobal('WeixinJSBridge',{invoke})
  request.mockImplementation(async (path:string) => path.endsWith('/pay')
    ? {...state,payment:{kind:'jsapi',params:{appId:'wx-test'}}} : state)
  sessionStorage.setItem('wechat-order-authorization','nonce'+expiresAt)
  show('&state=nonce&code=test-code')
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('getBrandWCPayRequest',{appId:'wx-test'},expect.any(Function)))
  expect(screen.queryByText('支付成功')).toBeNull()
  expect(sessionStorage.getItem('wechat-order-authorization')).toBeNull()
})

it('opens and dismisses the pending bill without leaving checkout', async () => {
  function Checkout() {
    const purchase = usePurchase('buyer', 'pro299')
    return <>
      <span>{useLocation().pathname}</span>
      <button onClick={() => void purchase.buy()}>购买</button>
      {purchase.selectedId && <OrderBill owner="buyer" checkoutId={purchase.selectedId} onDismiss={purchase.setSelectedId} />}
    </>
  }
  request.mockResolvedValue({ ...state, action: 'updated' })
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/checkout?product=pro299']}>
    <Checkout />
  </MemoryRouter></QueryClientProvider>)
  fireEvent.click(screen.getByText('购买'))
  await screen.findByRole('dialog', {name:'待付款账单'})
  expect(screen.getByText('/checkout')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'关闭'}))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('/checkout')).toBeTruthy()
})

it('pushes billing after settlement and marks only the original checkout entry', async () => {
  request.mockResolvedValue({...state, pending:null, order:{...order, status:'paid'}})
  function HistoryProbe() {
    const location = useLocation()
    const navigate = useNavigate()
    if (location.pathname === '/account/billing') {
      return <button onClick={() => navigate(-1)}>{location.search}</button>
    }
    if (location.state?.paidCheckout) return <span>{JSON.stringify(location.state.paidCheckout)}</span>
    return <OrderBill owner="buyer" checkoutId={id} />
  }
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/checkout?product=pro299']}>
    <HistoryProbe />
  </MemoryRouter></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button',{name:'?order='+id}))
  expect(await screen.findByText(JSON.stringify({owner:'buyer', product:'pro299', orderId:id}))).toBeTruthy()
})

it('blocks native close requests and repeated Escape on a completed checkout', () => {
  render(<BillDialog title="你已完成支付"><button>我的账单</button></BillDialog>)
  expect(screen.getByRole('dialog').getAttribute('closedby')).toBe('none')
  const button = screen.getByRole('button', {name:'我的账单'})
  button.focus()
  expect(fireEvent.keyDown(button, {key:'Escape'})).toBe(false)
  expect(fireEvent.keyDown(button, {key:'Escape', repeat:true})).toBe(false)
  expect(fireEvent.keyDown(button, {key:'Enter'})).toBe(true)
})

it('rejects an unsolicited OAuth return', async () => {
  request.mockResolvedValue(state)
  show('&state=forged&code=other')
  await screen.findByText(/微信授权已失效/)
  expect(request.mock.calls.some(([path])=>path.endsWith('/pay'))).toBe(false)
})

it('removes payment actions while checking and offers the studio only after settlement', async () => {
  request.mockResolvedValueOnce({...state,pending:null,order:{...order,status:'checking'}})
  show()
  const check = await screen.findByRole('button',{name:'刷新结果'})
  expect(screen.queryByText('立即付款')).toBeNull()
  request.mockResolvedValue({...state,pending:null,order:{...order,status:'paid'}})
  fireEvent.click(check)
  const studio = await screen.findByRole('button',{name:'前往创作'})
  expect(screen.getByText('Pro 299 · 已支付')).toBeTruthy()
  expect(screen.queryByRole('button',{name:'查看我的账单'})).toBeNull()
  fireEvent.click(studio)
  expect(openSitePage).toHaveBeenCalledWith('/studio')
})
