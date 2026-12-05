import type { PackId, PlanId } from '../membership.js'

export const wechatTestProduct = { id: 'wechat_test', name: '微信支付实测', amountFen: 1 } as const
export type ProductId = Exclude<PlanId, 'free'> | PackId | typeof wechatTestProduct.id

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
