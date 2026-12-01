import { z } from 'zod'
import { emailVariables, hasValidEmailVariables } from '../../shared/contracts/email-library.js'
import { DataAccessError } from './prisma.js'
import { requestTencentSes, type TencentSesCredentials } from './tencent-ses-client.js'

const apiReply = z.object({
  RequestId: z.string().regex(/^[\w-]{1,128}$/).optional(),
  Error: z.object({ Code: z.string() }).optional(),
})
const templateReply = z.object({
  TemplateStatus: z.literal(0),
  TemplateContent: z.object({ Text: z.string().max(131_072).nullish(), Html: z.string().max(131_072).nullish() }),
})

export const templateUnavailable = (changed = false) => new DataAccessError(
  changed ? 409 : 503, 'ADMIN_EMAIL_TEMPLATE_UNAVAILABLE', '无法核对已审核的邮件模板，请检查香港 SES 模板及其参数。',
)

export function decodeTemplate(value: string | null | undefined) {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw templateUnavailable()
  const decoded = Buffer.from(value, 'base64')
  if (decoded.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) throw templateUnavailable()
  const body = new TextDecoder('utf-8', { fatal: true }).decode(decoded)
  if (!body.trim()) throw templateUnavailable()
  return body
}

export async function readApprovedSesContent(credentials: TencentSesCredentials, templateId: number, fetcher: typeof fetch) {
  const response = await requestTencentSes(credentials, 'GetEmailTemplate', { TemplateID: templateId }, fetcher).catch(() => { throw templateUnavailable() })
  const reply = apiReply.safeParse(response.reply)
  if (!response.ok || !reply.success || !reply.data.RequestId || reply.data.Error) {
    const code = reply.success ? reply.data.Error?.Code : undefined
    if (response.status < 500 && reply.success && reply.data.RequestId && code === 'InvalidParameterValue.TemplateNotExist') {
      throw new DataAccessError(409, 'ADMIN_EMAIL_TEMPLATE_UNAVAILABLE', '当前 SES 通道未找到此模板，请核对模板 ID 和地域。')
    }
    if (code?.startsWith('AuthFailure') || code?.startsWith('UnauthorizedOperation') || code === 'FailedOperation.WithOutPermission') {
      throw new DataAccessError(503, 'ADMIN_EMAIL_SES_ACCESS_DENIED', '当前发信通道没有读取该 SES 模板的权限，请核对现有凭据授权。')
    }
    throw templateUnavailable()
  }
  const status = z.object({ TemplateStatus: z.number().int() }).safeParse(response.reply)
  if (status.success && status.data.TemplateStatus !== 0) {
    const reason = status.data.TemplateStatus === 1 ? 'SES 模板正在审核中'
      : status.data.TemplateStatus === 2 ? 'SES 模板审核被拒绝' : 'SES 模板审核状态不可用'
    throw new DataAccessError(409, 'ADMIN_EMAIL_TEMPLATE_UNAVAILABLE', reason + '，暂不能发送。')
  }
  const approved = templateReply.safeParse(response.reply)
  if (!approved.success) throw templateUnavailable(status.success)
  return approved.data.TemplateContent
}

export async function readApprovedSesTemplate(credentials: TencentSesCredentials, id: number, fetcher: typeof fetch = fetch) {
  const { Html, Text } = await readApprovedSesContent(credentials, id, fetcher)
  const body = decodeTemplate(Html || Text).trim()
  const alternativeText = Html && Text ? decodeTemplate(Text) : undefined
  const variables = emailVariables(body)
  if (body.length > 65536 || !hasValidEmailVariables({ subject: alternativeText ?? '', body })
    || (alternativeText && emailVariables(alternativeText).some(key => !variables.includes(key)))) {
    throw new DataAccessError(409, 'ADMIN_EMAIL_TEMPLATE_UNAVAILABLE', 'SES 模板正文长度或变量格式与模板库不兼容。')
  }
  return { body, ...(alternativeText && { alternativeText }), variables }
}
