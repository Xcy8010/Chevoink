import { createDecipheriv, createHmac, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual, verify, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { DataAccessError } from './prisma.js'
import { wechatTestProduct } from '../../shared/contracts/order.js'

const unavailable = () => new DataAccessError(503, 'WECHAT_UNAVAILABLE', '暂时无法确认微信支付状态。请稍后到「我的账单」查看，避免重复付款。')
const origin = 'https://chevoink.chevolink.com'
const seconds = () => Math.floor(Date.now() / 1000)
const nonce = () => randomBytes(16).toString('hex')
const lines = (...values: string[]) => Buffer.from(values.join('\n') + '\n')
const read = (name: string) => readFileSync(process.env['WECHAT_PAY_' + name + '_FILE']!, 'utf8').trim()

// Only mounted server-side credentials. No automatic discovery, client keys, or fallback to a test gateway.
function loadConfig() {
  const mchid = z.string().regex(/^\d{6,15}$/).parse(process.env.WECHAT_PAY_MCHID)
  const appid = z.string().regex(/^wx[a-zA-Z0-9]{16}$/).parse(process.env.WECHAT_PAY_APPID)
  const publicId = z.string().regex(/^PUB_KEY_ID_\d+$/).parse(process.env.WECHAT_PAY_PUBLIC_KEY_ID)
  const cert = new X509Certificate(read('CERT'))
  const privateKey = createPrivateKey(read('PRIVATE_KEY'))
  const publicKey = createPublicKey(read('PUBLIC_KEY'))
  const apiKey = Buffer.from(read('APIV3_KEY'))
  const secret = process.env.WECHAT_PAY_JSAPI_ENABLED === 'true' ? read('APP_SECRET') : ''
  if (!cert.checkPrivateKey(privateKey) || cert.toLegacyObject().subject.CN !== mchid
    || privateKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyType !== 'rsa'
    || apiKey.length !== 32 || (process.env.WECHAT_PAY_JSAPI_ENABLED === 'true' && !secret)) throw unavailable()
  return { mchid, appid, publicId, cert, privateKey, publicKey, apiKey, secret }
}
type Config = ReturnType<typeof loadConfig>
let cached: Config | undefined
function config() {
  try { return cached ??= loadConfig() } catch { throw unavailable() }
}
export function wechatReady(testPayment = false) {
  const standard = process.env.WECHAT_PAY_ENABLED === 'true'
  const enabled = testPayment ? !standard && process.env.WECHAT_PAY_TEST_ENABLED === 'true' : standard
  if (enabled) {
    const { cert, secret } = config()
    if (Date.parse(cert.validFrom) <= Date.now() && Date.parse(cert.validTo) > Date.now()) {
      return { enabled: true, jsapi: !!secret }
    }
  }
  return { enabled: false, jsapi: false }
}

function signed(c: Config, ...values: string[]) {
  return sign('RSA-SHA256', lines(...values), c.privateKey).toString('base64')
}
function authenticate(c: Config, headers: Headers, body: Buffer) {
  const time = headers.get('Wechatpay-Timestamp') ?? ''
  const salt = headers.get('Wechatpay-Nonce')
  const signature = headers.get('Wechatpay-Signature')
  if (!/^\d{10}$/.test(time) || Math.abs(seconds() - Number(time)) > 300 || !salt || !signature
    || headers.get('Wechatpay-Serial') !== c.publicId
    || !verify('RSA-SHA256', Buffer.concat([lines(time, salt), body, Buffer.from('\n')]),
      c.publicKey, Buffer.from(signature, 'base64'))) throw unavailable()
}

async function bytes(response: Response) {
  const reader = response.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 256 * 1024) {
      await reader.cancel()
      throw unavailable()
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

async function request(c: Config, path: string, data?: object, base = '/v3/pay/transactions/') {
  const method = data ? 'POST' : 'GET'
  const uri = base + path
  const time = String(seconds())
  const salt = nonce()
  const body = data ? JSON.stringify(data) : ''
  const signature = signed(c, method, uri, time, salt, body)
  const authorization = 'WECHATPAY2-SHA256-RSA2048 mchid="' + c.mchid + '",nonce_str="' + salt
    + '",timestamp="' + time + '",serial_no="' + c.cert.serialNumber + '",signature="' + signature + '"'
  try {
    const response = await fetch('https://api.mch.weixin.qq.com' + uri, {
      method, body: body || undefined, redirect: 'error', signal: AbortSignal.timeout(6000),
      headers: { Authorization: authorization, 'Wechatpay-Serial': c.publicId,
        Accept: 'application/json', 'Content-Type': 'application/json' },
    })
    const raw = await bytes(response)
    authenticate(c, response.headers, raw)
    const result: Record<string, unknown> = raw.length ? JSON.parse(raw.toString()) : {}
    if (base === refundBase && method === 'GET' && response.status === 404 && result.code === 'RESOURCE_NOT_EXISTS') return null
    if (base !== refundBase && method === 'GET' && response.status === 404 && result.code === 'ORDER_NOT_EXIST') return null
    if (response.status !== (path.endsWith('/close') ? 204 : 200)) throw unavailable()
    return result
  } catch { throw unavailable() }
}

const refundBase = '/v3/refund/domestic/refunds'
const refundResponse = z.object({
  out_refund_no: z.string().min(1).max(64), transaction_id: z.string().regex(/^\d{1,32}$/),
  refund_id: z.string().min(1).max(64), status: z.enum(['SUCCESS','PROCESSING','CLOSED','ABNORMAL']),
  amount: z.object({ currency: z.literal('CNY'), total: z.number().int().positive(), refund: z.number().int().positive() }),
})

export function refundsReady() {
  if (process.env.WECHAT_PAY_REFUNDS_ENABLED !== 'true') return false
  const { cert } = config()
  return Date.parse(cert.validFrom) <= Date.now() && Date.now() < Date.parse(cert.validTo)
}

function parseRefund(value: unknown, refundNo: string) {
  const result = refundResponse.safeParse(value)
  if (!result.success || result.data.out_refund_no !== refundNo) throw unavailable()
  const { transaction_id, refund_id, status, amount } = result.data
  return { refundNo, transactionId: transaction_id, refundId: refund_id, status, totalFen: amount.total, refundFen: amount.refund }
}
export type WechatRefund = ReturnType<typeof parseRefund>

export async function submitRefund(input: {refundNo:string; transactionId:string; totalFen:number; refundFen:number}) {
  if (!refundsReady()) throw unavailable()
  const result = await request(config(), '', {
    out_refund_no: input.refundNo, transaction_id: input.transactionId,
    notify_url: origin + '/api/payments/wechat/refund-notify',
    amount: { currency: 'CNY', total: input.totalFen, refund: input.refundFen },
  }, refundBase)
  return parseRefund(result, input.refundNo)
}

export async function queryRefund(refundNo: string) {
  // Pausing new disbursements must not disable reconciliation.
  const result = await request(config(), '/' + encodeURIComponent(refundNo), undefined, refundBase)
  if (!result) throw new DataAccessError(409,'WECHAT_REFUND_MISSING','微信暂未查到该退款单，请核对原单。')
  return parseRefund(result, refundNo)
}

export type WechatTrade =
  | { tradeNo: string; status: 'paid'; transactionId: string; paidAt: Date; amountFen: number }
  | { tradeNo: string; status: 'unpaid' | 'closed' | 'missing' | 'unknown' }

function parseTrade(c: Config, value: unknown): WechatTrade {
  const trade = z.object({
    mchid: z.literal(c.mchid), appid: z.literal(c.appid), out_trade_no: z.string().min(6).max(32),
    trade_state: z.string(),
  }).safeParse(value)
  if (!trade.success) throw unavailable()
  const { out_trade_no: tradeNo, trade_state: state } = trade.data
  if (state !== 'SUCCESS') return { tradeNo, status: state === 'CLOSED' ? 'closed' : state === 'NOTPAY' ? 'unpaid' : 'unknown' }
  const paid = z.object({
    transaction_id: z.string().regex(/^\d{1,32}$/),
    trade_type: z.enum(['NATIVE', 'JSAPI']),
    success_time: z.string().datetime({ offset: true }),
    amount: z.object({ total: z.number().int().positive().max(2_147_483_647), currency: z.literal('CNY') }),
  }).safeParse(value)
  if (!paid.success) throw unavailable()
  return { tradeNo, status: 'paid', transactionId: paid.data.transaction_id,
    paidAt: new Date(paid.data.success_time), amountFen: paid.data.amount.total }
}

export async function queryTrade(tradeNo: string): Promise<WechatTrade> {
  const c = config()
  const result = await request(c, 'out-trade-no/' + encodeURIComponent(tradeNo) + '?mchid=' + c.mchid)
  if (!result) return { tradeNo, status: 'missing' }
  const trade = parseTrade(c, result)
  if (trade.tradeNo !== tradeNo) throw unavailable()
  return trade
}

export async function closeTrade(tradeNo: string) {
  const c = config()
  await request(c, 'out-trade-no/' + encodeURIComponent(tradeNo) + '/close', { mchid: c.mchid })
}

export async function prepay(input: {
  tradeNo: string; amountFen: number; description: string; expiresAt: Date; mode: 'native' | 'jsapi'; openid?: string
  testPayment?: boolean
}) {
  const ready = wechatReady(input.testPayment)
  if (!ready.enabled || (input.mode === 'jsapi' && (!ready.jsapi || !input.openid))
    || (input.testPayment && input.amountFen !== wechatTestProduct.amountFen)
    || input.expiresAt.getTime() - Date.now() < 67_000) throw unavailable()
  const c = config()
  const result = await request(c, input.mode, {
    appid: c.appid, mchid: c.mchid, out_trade_no: input.tradeNo, description: input.description,
    time_expire: input.expiresAt.toISOString().slice(0, 19) + '+00:00',
    notify_url: origin + '/api/payments/wechat/notify',
    amount: { total: input.amountFen, currency: 'CNY' },
    payer: input.mode === 'jsapi' ? { openid: input.openid } : undefined,
  })
  if (input.mode === 'native') {
    if (typeof result?.code_url !== 'string' || !result.code_url.startsWith('weixin://wxpay/') || result.code_url.length > 512) throw unavailable()
    return { kind: 'native' as const, codeUrl: result.code_url }
  }
  if (typeof result?.prepay_id !== 'string' || !/^[-\w]{1,128}$/.test(result.prepay_id)) throw unavailable()
  const timeStamp = String(seconds()), nonceStr = nonce(), pkg = 'prepay_id=' + result.prepay_id
  return { kind: 'jsapi' as const, params: { appId: c.appid, timeStamp, nonceStr, package: pkg,
    signType: 'RSA', paySign: signed(c, c.appid, timeStamp, nonceStr, pkg) } }
}

// Bind the short-lived OAuth redirect to the logged-in buyer and their order. Never accept a browser-supplied OpenID.
function stateTag(c: Config, userId: string, orderId: string, token: string) {
  return createHmac('sha256', c.secret).update(JSON.stringify([userId, orderId, token])).digest('hex')
}
export function wechatAuthorization(userId: string, orderId: string, testPayment = false) {
  const c = config()
  if (!wechatReady(testPayment).jsapi) throw unavailable()
  const token = seconds() + nonce()
  const url = new URL('https://open.weixin.qq.com/connect/oauth2/authorize')
  url.search = new URLSearchParams({ appid: c.appid, scope: 'snsapi_base', response_type: 'code',
    redirect_uri: origin + '/account/billing?order=' + encodeURIComponent(orderId),
    state: token + stateTag(c, userId, orderId, token) }).toString()
  return url.href + '#wechat_redirect'
}

export async function resolveOpenid(userId: string, orderId: string, code: string, state: string, testPayment = false) {
  const c = config()
  const age = seconds() - Number(state.slice(0, 10))
  if (!wechatReady(testPayment).jsapi || !/^\d{10}[a-f0-9]{96}$/.test(state) || age < 0 || age > 300
    || !timingSafeEqual(Buffer.from(state.slice(42)), Buffer.from(stateTag(c, userId, orderId, state.slice(0, 42))))) {
    throw new DataAccessError(400, 'WECHAT_AUTH_INVALID', '微信授权已失效，请重新点击立即付款。')
  }
  try {
    const query = new URLSearchParams({ appid: c.appid, secret: c.secret, code, grant_type: 'authorization_code' })
    const res = await fetch('https://api.weixin.qq.com/sns/oauth2/access_token?' + query, {
      redirect: 'error', signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) throw unavailable()
    const data = JSON.parse((await bytes(res)).toString())
    return z.string().regex(/^[\w-]{1,128}$/).parse(data.openid)
  } catch {
    throw new DataAccessError(503, 'WECHAT_AUTH_FAILED', '微信授权未完成，请重新点击立即付款。')
  }
}

function notificationResource(headers: Headers, raw: Buffer, kind: 'transaction'|'refund'): unknown {
  const c = config()
  authenticate(c, headers, raw)
  const { resource } = z.object({
    event_type: kind === 'transaction' ? z.literal('TRANSACTION.SUCCESS') : z.enum(['REFUND.SUCCESS','REFUND.ABNORMAL','REFUND.CLOSED']),
    resource_type: z.literal('encrypt-resource'),
    resource: z.object({ algorithm: z.literal('AEAD_AES_256_GCM'), original_type: z.literal(kind),
      nonce: z.string(), associated_data: z.string().default(''), ciphertext: z.string() }),
  }).parse(JSON.parse(raw.toString()))
  const bytes = Buffer.from(resource.ciphertext, 'base64')
  const cipher = createDecipheriv('aes-256-gcm', c.apiKey, resource.nonce)
  cipher.setAAD(Buffer.from(resource.associated_data))
  cipher.setAuthTag(bytes.subarray(-16))
  const clear = Buffer.concat([cipher.update(bytes.subarray(0, -16)), cipher.final()])
  return JSON.parse(clear.toString())
}

export function decodeRefundNotice(headers: Headers, raw: Buffer) {
  return z.object({mchid:z.literal(config().mchid), out_refund_no:z.string().min(1).max(64),
    transaction_id:z.string().regex(/^\d{1,32}$/)}).parse(notificationResource(headers, raw, 'refund'))
}

export function decodeWechatNotification(headers: Headers, raw: Buffer) {
  const trade = parseTrade(config(), notificationResource(headers, raw, 'transaction'))
  if (trade.status !== 'paid') throw unavailable()
  return trade
}
