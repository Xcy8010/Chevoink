import { createCipheriv, generateKeyPairSync, sign, verify } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { decodeRefundNotice, submitRefund, queryRefund } from '../../api/lib/wechat-pay'
import { closeTrade, decodeWechatNotification, prepay, queryTrade, resolveOpenid, wechatAuthorization, wechatReady } from '../../api/lib/wechat-pay'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('node:fs', async orig => ({
  ...await orig<typeof import('node:fs')>(),
  readFileSync: (path: string) => files.get(path),
}))
vi.mock('node:crypto', async orig => ({
  ...await orig<typeof import('node:crypto')>(),
  X509Certificate: class {
    serialNumber = 'ABCD'
    validFrom = '2020-01-01'
    validTo = '2100-01-01'
    checkPrivateKey() { return true }
    toLegacyObject() { return { subject: { CN: '12345678' } } }
  },
}))
vi.mock('../../api/lib/prisma.js', () => ({
  DataAccessError: class extends Error {
    constructor(public status: number, public code: string, message: string) { super(message) }
  },
}))

const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 })
const payment = { mchid: '12345678', appid: 'wx1234567890abcdef', out_trade_no: 'order111',
  transaction_id: '1234567890123', trade_type: 'NATIVE', trade_state: 'SUCCESS',
  success_time: '2026-09-01T09:00:00+08:00', amount: { total: 6900, currency: 'CNY' } }
const publicId = 'PUB_KEY_ID_123'
const apiKey = 'x'.repeat(32)
const fetcher = vi.fn()
beforeAll(() => {
  files.set('CERT', 'test')
  files.set('PUBLIC_KEY', String(platform.publicKey.export({ type: 'spki', format: 'pem' })))
  files.set('PRIVATE_KEY', String(merchant.privateKey.export({ type: 'pkcs8', format: 'pem' })))
  files.set('APIV3_KEY', apiKey)
  files.set('APP_SECRET', 'test-only-secret')
})
beforeEach(() => {
  for (const name of files.keys()) vi.stubEnv('WECHAT_PAY_' + name + '_FILE', name)
  vi.stubEnv('WECHAT_PAY_MCHID', payment.mchid)
  vi.stubEnv('WECHAT_PAY_APPID', payment.appid)
  vi.stubEnv('WECHAT_PAY_PUBLIC_KEY_ID', publicId)
  vi.stubEnv('WECHAT_PAY_ENABLED', 'true')
  vi.stubEnv('WECHAT_PAY_JSAPI_ENABLED', 'true')
  vi.stubGlobal('fetch', fetcher.mockReset())
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

function headers(body: string, lag = 0) {
  const timestamp = String(Math.floor(Date.now() / 1000) - lag)
  const signed = Buffer.from([timestamp, 'salt', body, ''].join('\n'))
  return new Headers({ 'Wechatpay-Serial': publicId, 'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': 'salt',
    'Wechatpay-Signature': sign('RSA-SHA256', signed, platform.privateKey).toString('base64') })
}
function reply(data: object | null, status = 200) {
  const body = data ? JSON.stringify(data) : null
  fetcher.mockResolvedValueOnce(new Response(body, { status, headers: headers(body ?? '') }))
}
function notification(transaction: object) {
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(apiKey), '0123456789ab')
  cipher.setAAD(Buffer.from('transaction'))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(transaction)), cipher.final(), cipher.getAuthTag()]).toString('base64')
  return JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource',
    resource: { original_type: 'transaction', algorithm: 'AEAD_AES_256_GCM', nonce: '0123456789ab', associated_data: 'transaction', ciphertext } })
}
const input = () => ({ tradeNo: 'order111', description: 'Pro 69', amountFen: 6900, expiresAt: new Date(Date.now() + 900000) })

it('does not submit orders when disabled or too close to expiry', async () => {
  vi.stubEnv('WECHAT_PAY_ENABLED', '')
  expect(wechatReady().enabled).toBe(false)
  await expect(prepay({ ...input(), mode: 'native' })).rejects.toThrow()
  vi.stubEnv('WECHAT_PAY_ENABLED', 'true')
  await expect(prepay({ ...input(), expiresAt: new Date(Date.now() + 59_000), mode: 'native' })).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
})

it('allows only one fen for test prepay while leaving ordinary prepay off', async () => {
  vi.stubEnv('WECHAT_PAY_ENABLED', 'false')
  vi.stubEnv('WECHAT_PAY_TEST_ENABLED', 'true')
  await expect(prepay({ ...input(), mode: 'native' })).rejects.toThrow()
  await expect(prepay({ ...input(), mode: 'native', testPayment: true })).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
  reply({ code_url: 'weixin://wxpay/test-payment' })
  await expect(prepay({ ...input(), amountFen: 1, mode: 'native', testPayment: true })).resolves.toMatchObject({ kind: 'native' })
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ amount: { total: 1, currency: 'CNY' } })
})

it('signs the exact merchant request body and derives JSAPI bridge parameters', async () => {
  reply({ code_url: 'weixin://wxpay/bizpayurl?pr=test' })
  const order = input()
  expect(await prepay({ ...order, mode: 'native' })).toMatchObject({kind:'native'})
  const [url, init] = fetcher.mock.calls[0]
  const fields = Object.fromEntries(Array.from(String(init.headers.Authorization).matchAll(/(\w+)="([^"]+)"/g), m => [m[1], m[2]]))
  const bytes = Buffer.from(['POST', new URL(url).pathname, fields.timestamp, fields.nonce_str, init.body, ''].join('\n'))
  expect(verify('RSA-SHA256', bytes, merchant.publicKey, Buffer.from(fields.signature, 'base64'))).toBe(true)
  expect(JSON.parse(init.body)).toMatchObject({ amount: payment.amount, mchid: payment.mchid, appid: payment.appid })
  expect(+order.expiresAt - Date.parse(JSON.parse(init.body).time_expire)).toBeLessThan(1000)
  reply({ prepay_id: 'wx12345' })
  const result = await prepay({ ...order, mode: 'jsapi', openid: 'payer1' })
  expect(JSON.parse(fetcher.mock.calls[1][1].body).payer).toEqual({ openid:'payer1' })
  const p = result.params!
  expect(verify('RSA-SHA256', Buffer.from([p.appId,p.timeStamp,p.nonceStr,p.package,''].join('\n')),
    merchant.publicKey,Buffer.from(p.paySign,'base64'))).toBe(true)
})

it('authenticates a refund independently of payment notifications', () => {
  const data = { mchid: payment.mchid, out_refund_no:'RF123', transaction_id:payment.transaction_id }
  const body = notification(data).replace('TRANSACTION.SUCCESS','REFUND.SUCCESS').replace('"original_type":"transaction"','"original_type":"refund"')
  expect(decodeRefundNotice(headers(body),Buffer.from(body))).toEqual(data)
  expect(()=>decodeRefundNotice(headers(body),Buffer.from(body+' '))).toThrow()
  expect(()=>decodeWechatNotification(headers(body),Buffer.from(body))).toThrow()
})

it('requires separate refund authority and verifies the response before accepting a result', async () => {
  const input = { refundNo: 'RF123', transactionId: '1234567', totalFen: 6900, refundFen: 3450 }
  const body = { out_refund_no: input.refundNo, transaction_id: input.transactionId, refund_id: '123',
    status:'PROCESSING', amount:{currency:'CNY',total:6900,refund:3450} }
  vi.stubEnv('WECHAT_PAY_REFUNDS_ENABLED','false')
  await expect(submitRefund(input)).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
  vi.stubEnv('WECHAT_PAY_REFUNDS_ENABLED','true')
  reply(body)
  await expect(submitRefund(input)).resolves.toMatchObject({...input,status:'PROCESSING'})
  expect(fetcher.mock.calls[0][0]).toBe('https://api.mch.weixin.qq.com/v3/refund/domestic/refunds')
  vi.stubEnv('WECHAT_PAY_REFUNDS_ENABLED','false')
  reply({...body,status:'SUCCESS'})
  await expect(queryRefund(input.refundNo)).resolves.toMatchObject({status:'SUCCESS'})
  reply(body)
  await expect(queryRefund('OTHER')).rejects.toThrow()
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify(body)))
  await expect(queryRefund(input.refundNo)).rejects.toThrow()
  reply({code:'RESOURCE_NOT_EXISTS'},404)
  await expect(queryRefund(input.refundNo)).rejects.toMatchObject({code:'WECHAT_REFUND_MISSING'})
  fetcher.mockResolvedValueOnce(new Response('{"code":"RESOURCE_NOT_EXISTS"}',{status:404}))
  await expect(queryRefund(input.refundNo)).rejects.toMatchObject({code:'WECHAT_UNAVAILABLE'})
})

it('accepts only verified responses including empty close responses', async () => {
  reply(payment)
  expect(await queryTrade('order111')).toMatchObject({status:'paid', amountFen:6900})
  reply(payment)
  await expect(queryTrade('order222')).rejects.toThrow()
  fetcher.mockResolvedValueOnce(new Response(JSON.stringify(payment)))
  await expect(queryTrade('order111')).rejects.toThrow()
  reply(null, 204)
  await closeTrade('order111')
})

it('verifies the original bytes, timestamp, key ID and authenticated ciphertext', () => {
  const body = notification(payment), raw = Buffer.from(body)
  expect(decodeWechatNotification(headers(body), raw)).toMatchObject({status:'paid',tradeNo:'order111'})
  expect(() => decodeWechatNotification(headers(body),Buffer.from(body+' '))).toThrow()
  expect(() => decodeWechatNotification(headers(body,301),raw)).toThrow()
  const other = headers(body)
  other.set('Wechatpay-Serial','PUB_KEY_ID_999')
  expect(() => decodeWechatNotification(other,raw)).toThrow()
  const broken = body.replace('0123456789ab','1123456789ab')
  expect(() => decodeWechatNotification(headers(broken),Buffer.from(broken))).toThrow()
})
it.each([{mchid:'99999999'},{appid:'other'},{amount:{total:6900,currency:'USD'}},{trade_state:'NOTPAY'}])(
  'rejects a signed notification that does not describe a valid local payment', change => {
    const body = notification({...payment,...change})
    expect(() => decodeWechatNotification(headers(body),Buffer.from(body))).toThrow()
  },
)
it('binds OAuth to the user and order, consumes only the server-returned OpenID', async () => {
  const url = new URL(wechatAuthorization('buyer','order111'))
  expect(url.origin).toBe('https://open.weixin.qq.com')
  const state = url.searchParams.get('state')!
  await expect(resolveOpenid('someone','order111','code',state)).rejects.toThrow()
  await expect(resolveOpenid('buyer','order222','code',state)).rejects.toThrow()
  expect(fetcher).not.toHaveBeenCalled()
  fetcher.mockResolvedValueOnce(new Response('{"openid":"payer1"}'))
  expect(await resolveOpenid('buyer','order111','code',state)).toBe('payer1')
})
