import type { PackId, PlanId } from '../membership.js'

export const wechatTestProduct = { id: 'wechat_test', name: '微信支付实测', amountFen: 1 } as const
export const wechatJsapiTestProduct = { id: 'wechat_jsapi_test', name: '微信 JSAPI 实测', amountFen: 1 } as const
export const wechatTestProducts = {
  [wechatTestProduct.id]: wechatTestProduct,
  [wechatJsapiTestProduct.id]: wechatJsapiTestProduct,
}
type WechatTestProductId = keyof typeof wechatTestProducts
export type ProductId = Exclude<PlanId, 'free'> | PackId | WechatTestProductId

export function isWechatTestProduct(id: string | null | undefined): id is WechatTestProductId {
  return id === wechatTestProduct.id || id === wechatJsapiTestProduct.id
}

export type PurchaseOrder = {
  id: string
  productId: ProductId
  product: string
  amountFen: number
  createdAt: string
  expiresAt: string
  status: 'pending' | 'paid' | 'expired' | 'cancelled' | 'checking' | 'review' | 'refunded'
}

export type OrderState = {
  enabled: boolean
  jsapi: boolean
  testPayment?: boolean
  serverNow: string
  pending: PurchaseOrder | null
  order: PurchaseOrder | null
  action?: 'conflict' | 'updated'
  payment?:
    | { kind: 'native'; codeUrl: string }
    | { kind: 'jsapi'; params: Record<string, string> }
    | { kind: 'preview' }
}
