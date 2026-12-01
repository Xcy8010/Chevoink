import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../../api/config/env.js'
import { sendAccountEmailCode } from '../../api/lib/email-verification.js'
import { governanceDelivery, processGovernanceMail, queueGovernanceMail } from '../../api/lib/governance-mail.js'
import { inspectTransactionalTemplate } from '../../api/lib/transactional-email-template.js'
import type { Prisma } from '@prisma/client'

const db = vi.hoisted(() => ({
  $transaction: vi.fn(), $queryRaw: vi.fn(), $executeRaw: vi.fn(),
  emailVerificationCode: { findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn() },
  governanceMail: { findMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  user: { findUniqueOrThrow: vi.fn(), findUnique: vi.fn() }, adminEmailPermission: { findFirst: vi.fn() },
}))
vi.mock('../../api/lib/prisma.js', async original => ({ ...await original<object>(), prisma: db }))
const config = { adminEmailMockEnabled: false, accountEmailAuthEnabled: true, emailTencentSecretId: 'fixture',
  emailTencentSecretKey: 'fixture', emailTencentRegion: 'ap-hongkong', emailTencentFromAddress: 'account@example.invalid',
  emailTencentTemplateId: 100, emailCodeExpireMinutes: 5, authSessionSecret: 'fixture' }
const original = { ...env }
const email = 'test@example.invalid'
function transport(initialBody: string) {
  let body = initialBody
  const sent: { Destination: string[]; Template: { TemplateID: number; TemplateData: string } }[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_, options) => {
    const action = new Headers(options?.headers).get('x-tc-action')
    if (action === 'GetEmailTemplate') return Response.json({ Response: { RequestId: 'lookup', TemplateStatus: 0,
      TemplateContent: { Html: Buffer.from(body).toString('base64') } } })
    if (action !== 'SendEmail') throw Error('unexpected SES action')
    sent.push(JSON.parse(String(options?.body)))
    return Response.json({ Response: { RequestId: 'request', MessageId: 'message' } })
  }))
  return { sent, replaceBody: (value: string) => { body = value } }
}
beforeEach(() => {
  vi.resetAllMocks()
  Object.assign(env, config)
  vi.stubEnv('GOVERNANCE_MAIL_MODE', 'tencent-allowlist')
  vi.stubEnv('GOVERNANCE_SES_SECRET_ID', 'fixture')
  vi.stubEnv('GOVERNANCE_SES_SECRET_KEY', 'fixture')
  vi.stubEnv('GOVERNANCE_SES_REPLY_TO', 'reply@example.invalid')
  vi.stubEnv('GOVERNANCE_SES_ALLOWLIST', email)
  db.$transaction.mockImplementation(run => run(db))
  db.emailVerificationCode.findMany.mockResolvedValue([])
  db.emailVerificationCode.count.mockResolvedValue(0)
})
afterEach(() => { Object.assign(env, original); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('transaction-bound email templates', () => {
  it('uses the bound template only after the normal email-code reservation', async () => {
    const ses = transport('<p>{{code}} 有效期 {{expire_minutes}} 分钟</p>')
    const { contentHash } = await inspectTransactionalTemplate('verification', 701)
    db.$queryRaw.mockResolvedValue([{ id: 701, contentHash }])
    const scope = { email, userId: null, purpose: 'register' as const }
    await sendAccountEmailCode(scope, 'test-client', true)
    await vi.waitFor(() => expect(db.emailVerificationCode.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { sendState: 'accepted', providerRequestId: 'request' },
    })))
    expect(ses.sent).toHaveLength(1)
    expect(ses.sent[0]).toMatchObject({ Destination: [email], Template: { TemplateID: 701 } })
    expect(JSON.parse(ses.sent[0].Template.TemplateData)).toEqual({ code: expect.stringMatching(/^\d{6}$/), expire_minutes: '5' })
    ses.replaceBody('<p>已修改 {{code}} {{expire_minutes}}</p>')
    await sendAccountEmailCode(scope, 'test-client', true)
    await vi.waitFor(() => expect(db.emailVerificationCode.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { sendState: 'rejected', providerRequestId: undefined },
    })))
    expect(ses.sent).toHaveLength(1)
  })

  it('rejects incompatible event variables and code placeholders in links before sending', async () => {
    const ses = transport('<p>{{reason}}</p>')
    await expect(inspectTransactionalTemplate('enforcement', 702)).rejects.toMatchObject({ code: 'EMAIL_TEMPLATE_VARIABLE_MISMATCH' })
    ses.replaceBody('<p data-value="{{code}}">{{expire_minutes}}</p>')
    await expect(inspectTransactionalTemplate('verification', 702)).rejects.toMatchObject({ code: 'EMAIL_TEMPLATE_CODE_LOCATION' })
    expect(ses.sent).toHaveLength(0)
  })

  it('sends a queued restriction notice using the binding frozen at the real governance event', async () => {
    const ses = transport('<p>{{reason}} · {{measure}}</p>')
    const id = 703
    const { contentHash } = await inspectTransactionalTemplate('enforcement', id)
    db.$queryRaw.mockResolvedValue([{ id, contentHash }])
    const account = { email, emailVerifiedAt: new Date(), bannedAt: new Date() }
    db.user.findUniqueOrThrow.mockResolvedValue(account)
    const notice = { eventId: 'event-1', userId: 'user-1', kind: 'enforcement' as const, reason: '合成原因', measure: '测试限制' }
    await queueGovernanceMail(db as unknown as Prisma.TransactionClient, notice)
    const [row] = db.governanceMail.createMany.mock.calls[0][0].data
    expect(row.templateSnapshot).toEqual({ id, contentHash })
    db.$queryRaw.mockResolvedValue([]) // Library entry is removed after queueing.
    db.governanceMail.findMany.mockResolvedValue([{ ...row, id: 'mail-1' }])
    db.user.findUnique.mockResolvedValue(account)
    db.governanceMail.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 })
    const delivery = governanceDelivery()!
    await processGovernanceMail(delivery)
    await processGovernanceMail(delivery)
    expect(ses.sent).toHaveLength(1)
    expect(ses.sent[0]).toMatchObject({ Destination: [email], Template: { TemplateID: id } })
  })
})
