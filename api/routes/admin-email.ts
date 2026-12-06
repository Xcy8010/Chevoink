import { env } from '../config/env.js'
import { inspectTransactionalTemplate, transactionalEmailSubjects } from '../lib/transactional-email-template.js'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { adminUserTimeFilterQuery } from '../../shared/contracts/admin-user-time-filters.js'
import {
  ADMIN_EMAIL_BATCH_LIMIT, ADMIN_EMAIL_PURPOSE, ADMIN_EMAIL_TEMPLATE,
  adminEmailPurposeSchema, adminEmailSelectionSchema, adminEmailConfirmSchema, adminEmailId, adminEmailPreviewSchema, type AdminEmailInfo, type AdminEmailMode,
} from '../../shared/contracts/admin-email.js'
import { getRequestIp, requireAdmin } from '../lib/admin-auth.js'
import { cancelEmailBatch, confirmEmailBatch, createEmailPreview, getEmailBatch, listEmailBatches, listEmailCandidates, listEmailPreviewCandidates } from '../lib/admin-email-batches.js'
import { configuredAdminEmailDelivery } from '../lib/admin-email-config.js'
import type { AdminEmailDelivery } from '../lib/admin-email-provider.js'
import { buildSuccess, createRequestId } from '../lib/http.js'
import { parseBody } from '../lib/parse-body.js'
import { emailLibraryEntrySchema, emailLibraryInputSchema, emailVariables, type EmailLibraryEntry } from '../../shared/contracts/email-library.js'
import { DataAccessError, prisma } from '../lib/prisma.js'
import { sendRouteError } from '../lib/route-error.js'

const router = Router()
const candidatePage = z.coerce.number().int().min(1).max(10_000).default(1)
const candidateQuery = adminUserTimeFilterQuery.safeExtend({
  purpose: adminEmailPurposeSchema.default(ADMIN_EMAIL_PURPOSE), search: z.string().trim().max(100).default(''), page: candidatePage,
})
const previewCandidateQuery = z.object({ page: candidatePage })

function adminAction(handler: (req: Request, adminId: string) => unknown) {
  return async (req: Request, res: Response) => {
    const requestId = createRequestId()
    try {
      const admin = await requireAdmin(req)
      if (!admin.isSuperAdmin) throw new DataAccessError(403, 'SUPER_ADMIN_REQUIRED', '定向邮件仅限超级管理员。')
      res.json(buildSuccess(requestId, await handler(req, admin.id)))
    } catch (error) {
      sendRouteError(res, requestId, error)
    }
  }
}

function emailAction(handler: (req: Request, adminId: string, delivery: AdminEmailDelivery) => unknown) {
  return adminAction((req, adminId) => handler(req, adminId, configuredAdminEmailDelivery()))
}

function assertDeliveryMode(expected: AdminEmailMode, delivery: AdminEmailDelivery) {
  if (expected !== delivery.mode) {
    throw new DataAccessError(409, 'ADMIN_EMAIL_MODE_CHANGED', '邮件发送模式已变化，请刷新后重新预览。')
  }
}

router.get('/segments', emailAction(async () => ({
  items: await prisma.$queryRaw`SELECT id, name, filters FROM admin_email_segments ORDER BY created_at DESC, id DESC`,
})))
router.post('/segments', emailAction(async req => {
  const { name, filters } = parseBody(z.object({name:z.string().trim().min(1).max(48), filters:z.unknown()}), req.body, '请输入分群名称和筛选条件。')
  const selection = parseBody(adminEmailSelectionSchema, { mode:'filter', filters }, '分群条件无效。')
  if(selection.mode !== 'filter') throw new DataAccessError(400,'INVALID_FILTER','分群条件无效。')
  const id = randomUUID()
  const saved = await prisma.$executeRaw`INSERT INTO admin_email_segments (id,name,filters) VALUES (${id},${name},${JSON.stringify(selection.filters)}::jsonb) ON CONFLICT (name) DO NOTHING`
  if (!saved) throw new DataAccessError(409,'EMAIL_SEGMENT_EXISTS','已有同名分群标签。')
  return { id, name, filters:selection.filters }
}))
// Providers own the production body. The local library owns names, subjects and variable defaults.
async function readLibraryInput(payload: unknown, sync = false): Promise<EmailLibraryEntry> {
  const input = parseBody(emailLibraryInputSchema, payload, '模板 ID、名称、用途、主题或变量默认值无效。')
  const { id, name, eventKey } = input
  if (!eventKey && [env.emailTencentTemplateId, env.adminEmailTencentTemplateId, env.adminEmailTencentReturnTemplateId].includes(id)) {
    throw new DataAccessError(409, 'EMAIL_TEMPLATE_RESERVED', '该模板 ID 已配置为系统模板，请选择新的 SES 模板。')
  }
  const remote = eventKey ? await inspectTransactionalTemplate(eventKey, id)
    : await configuredAdminEmailDelivery().inspectCustomTemplate?.(id)
  const subject = eventKey ? transactionalEmailSubjects[eventKey] : input.subject
  const template = parseBody(emailLibraryEntrySchema, { id, name, subject, body: remote?.body ?? input.body }, '模板正文、主题或变量格式无效。')
  const variables = emailVariables(template.subject + '\n' + template.body)
  const defaults = sync && input.defaults ? Object.fromEntries(Object.entries(input.defaults).filter(([key]) => variables.includes(key))) : input.defaults
  if (Object.keys(defaults ?? {}).some(key => eventKey || !variables.includes(key))) {
    throw new DataAccessError(400, 'EMAIL_TEMPLATE_VARIABLE_MISMATCH', '变量默认值与当前模板用途或变量名称不匹配。')
  }
  return { ...template, ...(remote && { from: remote.from }), ...(remote && 'contentHash' in remote && typeof remote.contentHash === 'string' && { contentHash: remote.contentHash }), ...(eventKey && { eventKey }), ...(defaults && { defaults }),
    ...(remote && (!('verified' in remote) || remote.verified === true) && { verifiedAt: new Date().toISOString() }) }
}

const libraryId = z.coerce.number().int().positive().max(2147483647)
function missingLibraryEntry() {
  return new DataAccessError(404, 'EMAIL_TEMPLATE_NOT_FOUND', '模板库中没有此条目。')
}

router.get('/templates', adminAction(async () => {
  const items = await prisma.$queryRaw<(EmailLibraryEntry & { librarySettings: Pick<EmailLibraryEntry, 'defaults' | 'verifiedAt'> | null })[]>`
    SELECT id, name, subject, body, event_key AS "eventKey", library_settings AS "librarySettings" FROM admin_email_templates ORDER BY created_at DESC, id DESC`
  const verification: EmailLibraryEntry | undefined = env.emailTencentTemplateId > 0 ? {
    id: env.emailTencentTemplateId, name: '邮箱验证码（内置）', subject: transactionalEmailSubjects.verification,
    from: env.emailTencentFromAddress, eventKey: 'verification', builtinVerification: true, body: '',
  } : undefined
  return { items: items.map(({ librarySettings, eventKey, ...template }) => ({ ...template, ...librarySettings, ...(eventKey && { eventKey }) })),
    verification }

}))

async function saveLibraryEntry(input: unknown, previousId?: number, sync = false) {
  const template = await readLibraryInput(input, sync)
  const { id, name, subject, body, eventKey, ...settings } = template
  const config = JSON.stringify(settings)
  const duplicate = () => new DataAccessError(409, 'EMAIL_TEMPLATE_EXISTS', '该模板 ID 或业务事件已有条目，请编辑原条目。')
  if (previousId === undefined) {
    const inserted = await prisma.$executeRaw`INSERT INTO admin_email_templates (id,name,subject,body,event_key,library_settings)
      VALUES (${id},${name},${subject},${body},${eventKey ?? null},${config}::jsonb) ON CONFLICT DO NOTHING`
    if (!inserted) throw duplicate()
  } else {
    try {
      const changed = await prisma.$executeRaw`UPDATE admin_email_templates SET id=${id}, name=${name}, subject=${subject},
        body=${body}, event_key=${eventKey ?? null}, library_settings=${config}::jsonb WHERE id=${previousId} AND (event_key IS NULL) = ${!eventKey}`
      if (!changed) {
        const exists = await prisma.adminEmailTemplate.count({ where: { id: previousId } })
        if (!exists) throw missingLibraryEntry()
        throw new DataAccessError(409, 'EMAIL_TEMPLATE_CHANNEL_CHANGED', '活动模板与事务模板不能互换。')
      }
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2010' && error.meta?.code === '23505') throw duplicate()
      throw error
    }
  }
  return template
}
router.post('/templates', adminAction(req => saveLibraryEntry(req.body)))
router.put('/templates/:id', adminAction(req =>
  saveLibraryEntry(req.body, parseBody(libraryId, req.params.id, '模板 ID 无效。'))))
router.post('/templates/:id/sync', adminAction(async req => {
  const id = parseBody(libraryId, req.params.id, '模板 ID 无效。')
  const [saved] = await prisma.$queryRaw<(EmailLibraryEntry & { eventKey: EmailLibraryEntry['eventKey'] | null })[]>`
    SELECT id,name,subject,body,event_key AS "eventKey",library_settings->'defaults' AS defaults
    FROM admin_email_templates WHERE id = ${id}`
  if (!saved) throw missingLibraryEntry()
  const { eventKey, defaults, ...entry } = saved
  return saveLibraryEntry({ ...entry, ...(eventKey && { eventKey }), ...(defaults && { defaults }) }, id, true)
}))
router.delete('/templates/:id', adminAction(async req => {
  const id = parseBody(libraryId, req.params.id, '模板 ID 无效。')
  const removed = await prisma.$executeRaw`DELETE FROM admin_email_templates WHERE id=${id}`
  if (!removed) throw missingLibraryEntry()
  return { id }
}))

router.get('/settings', emailAction((_, __, delivery): AdminEmailInfo => ({
  mode: delivery.mode, template: ADMIN_EMAIL_TEMPLATE, purpose: ADMIN_EMAIL_PURPOSE, batchLimit: ADMIN_EMAIL_BATCH_LIMIT,
})))
router.get('/candidates', emailAction((req, _, delivery) => {
  const { search, page, purpose, ...time } = parseBody(candidateQuery, req.query, '收件人搜索条件无效。')
  return listEmailCandidates(search, page, delivery, purpose, time)
}))
router.get('/batches', emailAction((_, adminId, delivery) => listEmailBatches(adminId, delivery.mode)))
router.post('/previews', emailAction((req, adminId, delivery) => {
  const { mode, selection, replaces, campaign, customTemplate } = parseBody(adminEmailPreviewSchema, req.body, '收件条件无效。')
  assertDeliveryMode(mode, delivery)
  return createEmailPreview(adminId, selection, { replaces, delivery, campaign, customTemplate })
}))
router.get('/batches/:batchId', emailAction((req, adminId, delivery) => {
  const batchId = parseBody(adminEmailId, req.params.batchId, '邮件批次无效。')
  return getEmailBatch(adminId, batchId, delivery.mode)
}))
router.get('/batches/:batchId/candidates', emailAction((req, adminId, delivery) => {
  const batchId = parseBody(adminEmailId, req.params.batchId, '邮件批次无效。')
  const { page } = parseBody(previewCandidateQuery, req.query, '候选名单页码无效。')
  return listEmailPreviewCandidates(adminId, batchId, page, delivery)
}))
router.post('/batches/:batchId/confirm', emailAction((req, adminId, delivery) => {
  const batchId = parseBody(adminEmailId, req.params.batchId, '邮件批次无效。')
  const { mode, previewHash } = parseBody(adminEmailConfirmSchema, req.body, '邮件预览无效。')
  assertDeliveryMode(mode, delivery)
  return confirmEmailBatch(adminId, batchId, previewHash, getRequestIp(req), undefined, delivery)
}))
router.post('/batches/:batchId/cancel', emailAction((req, adminId, delivery) => {
  const batchId = parseBody(adminEmailId, req.params.batchId, '邮件批次无效。')
  return cancelEmailBatch(adminId, batchId, getRequestIp(req), delivery.mode)
}))

export default router
