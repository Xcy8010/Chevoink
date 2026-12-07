import { createHash } from 'node:crypto'
import { z } from 'zod'
import { parseHTML } from 'linkedom'
import type { Prisma } from '@prisma/client'
import { env } from '../config/env.js'
import type { EmailTemplateEvent } from '../../shared/contracts/email-library.js'
import { governanceMailTemplates, isGovernanceMailTemplateId } from '../../shared/contracts/governance-mail.js'
import { isCreditMailTemplateId } from '../../shared/contracts/credit-email.js'
import { DataAccessError } from './prisma.js'
import { emailCodeConfig } from './tencent-ses.js'
import { readApprovedSesTemplate } from './tencent-ses-template.js'

export const governanceFrom = 'notice@chevolink.com'
export const transactionalEmailSubjects = {
  verification: '【启创墨域】邮箱验证码',
  warning: governanceMailTemplates.warning.subject,
  enforcement: governanceMailTemplates.enforcement.subject,
  appeal_result: governanceMailTemplates.appeal_result.subject,
}
const requiredVariables = {
  verification: ['code', 'expire_minutes'], warning: ['reason'],
  enforcement: ['measure', 'reason'], appeal_result: ['measure', 'reason', 'result'],
}

export const boundTemplateSchema = z.object({ id: z.number().int().positive(), contentHash: z.string().regex(/^[a-f0-9]{64}$/) })
export type BoundTemplate = z.infer<typeof boundTemplateSchema>

export async function boundEventTemplate(db: Pick<Prisma.TransactionClient, '$queryRaw'>, event: EmailTemplateEvent, mock: boolean) {
  const [binding] = await db.$queryRaw<BoundTemplate[]>`
    SELECT id, library_settings->>'contentHash' AS "contentHash" FROM admin_email_templates
    WHERE event_key = ${event} AND (library_settings->>'verifiedAt' IS NOT NULL) = ${!mock}`
  return binding ? boundTemplateSchema.parse(binding) : null
}

function usesCodeInLinkOrMarkup(body: string) {
  const document = parseHTML(body).document
  const code = /{{\s*code\s*}}/
  for (const node of document.querySelectorAll('*')) {
    if (Array.from(node.attributes).some(attribute => code.test(attribute.value))) return true
    if (['STYLE', 'SCRIPT'].includes(node.tagName) && code.test(node.textContent ?? '')) return true
  }
  return /https?:\/\/[^\s<>]*{{\s*code\s*}}/i.test(body)
}

export function governanceSesChannel(config: NodeJS.ProcessEnv) {
  const verifiedRecipients = config.GOVERNANCE_MAIL_MODE === 'tencent'
  if (!verifiedRecipients && config.GOVERNANCE_MAIL_MODE !== 'tencent-allowlist') return null
  const { GOVERNANCE_SES_SECRET_ID: secretId, GOVERNANCE_SES_SECRET_KEY: secretKey, GOVERNANCE_SES_REPLY_TO: replyTo } = config
  if (!secretId || !secretKey || !replyTo || !z.email().safeParse(replyTo).success) return null
  const reserved = [config.EMAIL_TENCENT_TEMPLATE_ID, config.ADMIN_EMAIL_TENCENT_TEMPLATE_ID, config.ADMIN_EMAIL_TENCENT_RETURN_TEMPLATE_ID].map(Number)
  for (const [event, template] of Object.entries(governanceMailTemplates)) {
    const configured = config['GOVERNANCE_SES_' + event.toUpperCase() + '_TEMPLATE_ID']
    if ((configured && Number(configured) !== template.id) || reserved.includes(template.id)) return null
  }
  const allowedRecipients = new Set((config.GOVERNANCE_SES_ALLOWLIST ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean))
  return { verifiedRecipients, replyTo, allowedRecipients, credentials: { secretId, secretKey, region: 'ap-hongkong' } }
}

export async function inspectTransactionalTemplate(event: EmailTemplateEvent, id: number, config = process.env, fetcher: typeof fetch = fetch) {
  const verification = event === 'verification'
  const from = verification ? env.emailTencentFromAddress : governanceFrom
  const variables = requiredVariables[event]
  if ([env.emailTencentTemplateId, env.adminEmailTencentTemplateId, env.adminEmailTencentReturnTemplateId, 237702].includes(id) || isGovernanceMailTemplateId(id) || isCreditMailTemplateId(id)) {
    throw new DataAccessError(409, 'EMAIL_TEMPLATE_RESERVED', '该模板已绑定系统用途，请选择新模板 ID。')
  }
  const mock = verification ? env.adminEmailMockEnabled : config.GOVERNANCE_MAIL_MODE === 'mock'
  let body: string
  let alternativeText: string | undefined
  if (mock) {
    body = transactionalEmailSubjects[event] + ' ' + variables.map(name => '{{' + name + '}}').join(' ')
  } else {
    const account = verification && env.accountEmailAuthEnabled ? emailCodeConfig() : null
    const credentials = verification
      ? account && { secretId: account.emailTencentSecretId, secretKey: account.emailTencentSecretKey, region: account.emailTencentRegion }
      : governanceSesChannel(config)?.credentials
    if (!credentials) throw new DataAccessError(503, 'EMAIL_CHANNEL_UNAVAILABLE', '对应事务邮件通道未配置或未启用。')
    const remote = await readApprovedSesTemplate(credentials, id, fetcher)
    if (verification && [remote.body, remote.alternativeText].some(content => content && usesCodeInLinkOrMarkup(content))) {
      throw new DataAccessError(409, 'EMAIL_TEMPLATE_CODE_LOCATION', '验证码仅可出现在正文文字中。')
    }
    body = remote.body
    alternativeText = remote.alternativeText
    if (remote.variables.sort().join(',') !== variables.join(',')) {
      throw new DataAccessError(409, 'EMAIL_TEMPLATE_VARIABLE_MISMATCH', '此事件的模板变量应为 ' + variables.join('、') + '。')
    }
  }
  const contentHash = createHash('sha256').update(JSON.stringify([body, alternativeText ?? null])).digest('hex')
  return { from, body, variables, contentHash, verified: !mock }
}

export async function verifyEventBinding(event: EmailTemplateEvent, binding: BoundTemplate, config = process.env, fetcher: typeof fetch = fetch) {
  const remote = await inspectTransactionalTemplate(event, binding.id, config, fetcher)
  if (binding.contentHash !== remote.contentHash) throw new DataAccessError(409, 'EMAIL_TEMPLATE_CHANGED', 'SES 正文已变化，请重新同步并确认。')
}
