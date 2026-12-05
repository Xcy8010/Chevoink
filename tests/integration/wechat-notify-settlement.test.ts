import { createCipheriv, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import express from 'express'
import request from 'supertest'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { changeMembershipOrder, payMembershipOrder } from '../../api/lib/membership-orders.js'
import { prisma } from '../../api/lib/prisma.js'
import { wechatNotify } from '../../api/routes/wechat-notify.js'
import { handleTestDatabaseUnavailable } from '../support/database-availability.js'

const config = vi.hoisted(() => ({ merchant: '1234567890', app: 'wx0123456789abcdef', publicId: 'PUB_KEY_ID_1234' }))
const files = vi.hoisted(() => new Map<string, string>())
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync: (path: Parameters<typeof fs.readFileSync>[0], encoding?: BufferEncoding) =>
      typeof path === 'string' && files.has(path) ? files.get(path) : fs.readFileSync(path, encoding),
  }
})
vi.mock('node:crypto', async importOriginal => ({
  ...await importOriginal<typeof import('node:crypto')>(),
  X509Certificate: class {
    serialNumber = 'CAFE'
    validFrom = '2020-01-01'
    validTo = '2100-01-01'
    checkPrivateKey() { return true }
    toLegacyObject() { return { subject: { CN: config.merchant } } }
  },
}))
vi.mock('../../api/lib/credit-policy.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../api/lib/credit-policy.js')>()
  const formalMembershipAt = new Date(0)
  return { ...actual, getFormalMembershipAt: async () => formalMembershipAt,
    lockCreditPolicy: async (tx: Parameters<typeof actual.lockCreditPolicy>[0]) => ({
      ...await actual.lockCreditPolicy(tx), formalMembershipAt,
    }),
  }
})

const dbAvailable = await prisma.$queryRaw`SELECT 1`.then(() => true).catch(handleTestDatabaseUnavailable)
afterAll(async () => { await prisma.$disconnect() })
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe.runIf(dbAvailable)('WeChat HTTP notification with isolated database', () => {
  it('rejects invalid signatures and settles concurrent authentic mock notifications exactly once', async () => {
    const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const platform = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const apiKey = randomBytes(16).toString('hex')
    files.set('CERT', 'mock certificate')
    files.set('PRIVATE_KEY', merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())
    files.set('PUBLIC_KEY', platform.publicKey.export({ type: 'spki', format: 'pem' }).toString())
    files.set('APIV3_KEY', apiKey)
    for (const name of files.keys()) vi.stubEnv('WECHAT_PAY_' + name + '_FILE', name)
    vi.stubEnv('WECHAT_PAY_MCHID', config.merchant)
    vi.stubEnv('WECHAT_PAY_APPID', config.app)
    vi.stubEnv('WECHAT_PAY_PUBLIC_KEY_ID', config.publicId)
    vi.stubEnv('WECHAT_PAY_ENABLED', 'true')
    vi.stubEnv('WECHAT_PAY_JSAPI_ENABLED', 'false')
    vi.stubEnv('WECHAT_PAY_REFUNDS_ENABLED', 'false')
    function signedHeaders(body: string) {
      const timestamp = String(Math.floor(Date.now() / 1000))
      const nonce = randomBytes(16).toString('hex')
      return {
        'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': nonce, 'Wechatpay-Serial': config.publicId,
        'Wechatpay-Signature': sign('RSA-SHA256', Buffer.from([timestamp, nonce, body, ''].join('\n')), platform.privateKey).toString('base64'),
      }
    }
    const gateway = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.mch.weixin.qq.com/v3/pay/transactions/native')
      expect(init.method).toBe('POST')
      const body = JSON.stringify({ code_url: 'weixin://wxpay/mock' })
      return new Response(body, { headers: signedHeaders(body) })
    })
    vi.stubGlobal('fetch', gateway)
    const app = express()
    const endpoint = '/api/payments/wechat/notify'
    app.post(endpoint, express.raw({ type: 'application/json', limit: '128kb', inflate: false }), wechatNotify)

    const user = await prisma.user.create({ data: { nickname: 'wechat-notify-fixture', passwordHash: 'fixture' } })
    try {
      const { pending } = await changeMembershipOrder(user.id, { productId: 'plus' })
      expect(pending).toBeTruthy()
      await payMembershipOrder(user.id, pending!.id, { mode: 'native', expectedExpiresAt: pending!.expiresAt })
      const attempt = await prisma.membershipPaymentAttempt.findFirstOrThrow({ where: { orderId: pending!.id } })
      const transactionId = BigInt('0x' + randomBytes(12).toString('hex')).toString()
      const paidAt = new Date(Math.floor(Date.now() / 1000) * 1000)
      const transaction = {
        mchid: config.merchant, appid: config.app, out_trade_no: attempt.tradeNo,
        transaction_id: transactionId, trade_type: 'NATIVE', trade_state: 'SUCCESS', success_time: paidAt.toISOString(),
        amount: { total: 2900, currency: 'CNY' },
      }
      const nonce = randomBytes(6).toString('hex')
      const cipher = createCipheriv('aes-256-gcm', Buffer.from(apiKey), nonce)
      cipher.setAAD(Buffer.from('transaction'))
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(transaction)), cipher.final(), cipher.getAuthTag()]).toString('base64')
      const body = JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource', resource: {
        original_type: 'transaction', algorithm: 'AEAD_AES_256_GCM', nonce, associated_data: 'transaction', ciphertext,
      } })
      const notify = (payload = body) => request(app).post(endpoint)
        .set('Content-Type', 'application/json').set(signedHeaders(body)).send(payload)

      await notify(body + ' ').expect(500)
      expect(await prisma.billingPayment.count({ where: { orderId: pending!.id } })).toBe(0)
      expect(await prisma.creditAccount.findUnique({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'free' })
      await Promise.all(Array.from({ length: 8 }, () => notify().expect(204)))
      await notify().expect(204)

      expect(await prisma.membershipOrder.findUnique({ where: { id: pending!.id } })).toMatchObject({ status: 'paid' })
      expect(await prisma.billingPayment.findMany({ where: { orderId: pending!.id } })).toMatchObject([
        { id: transactionId, amountFen: 2900, paidAt, termStartedAt: paidAt, termEndsAt: expect.any(Date) },
      ])
      expect(await prisma.creditAccount.findUnique({ where: { userId: user.id } })).toMatchObject({ membershipPlan: 'plus' })
      expect(await prisma.creditLedgerEntry.count({ where: { userId: user.id, kind: 'membership_purchase' } })).toBe(1)
      expect(gateway).toHaveBeenCalledOnce()
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
      files.clear()
    }
  })
})
