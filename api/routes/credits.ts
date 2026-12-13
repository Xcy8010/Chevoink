import type { BillingPayment } from '../../shared/contracts/credits.js'
import { AGENT_CONTEXT_WINDOW_TOKENS } from '../../shared/agent-context-window.js'
import { packOrder, planOrder } from '../../shared/membership.js'
import { changeCreditResetCardPreference, getCreditResetCardInventory, listCreditResetCardHistory, redeemCreditResetCard } from '../lib/credit-reset-cards.js'
import { getPublicCreditPolicy } from '../lib/credit-policy.js'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

import { Router, type Request, type Response } from 'express'
import { z } from 'zod'

import { env } from '../config/env.js'
import { getCreditActivity, getCreditDisplaySummary, getCreditUsage, getTaskCreditUsage, getReferralPayload, parseModelCapabilities } from '../lib/credits.js'
import { requireSessionUserId } from '../lib/auth-session.js'
import { buildSuccess, createRequestId } from '../lib/http.js'
import { sendRouteError } from '../lib/route-error.js'
import { DataAccessError, prisma } from '../lib/prisma.js'
import { decryptSecret, encryptSecret } from '../lib/secret-box.js'
import { parseBody } from '../lib/parse-body.js'
import { validateCustomModelCapabilities } from '../lib/custom-model-validation.js'
import { isLocalModelProvider, normalizeLocalModelUrl } from '../../shared/local-model.js'
import { connectorKey, newConnectorToken } from '../lib/local-model-transport.js'
import { localModelBroker } from '../lib/local-model-broker.js'
import { claimAdminReturnReward } from '../lib/admin-return-reward.js'
import { authorizeMembershipOrder, cancelMembershipOrder, changeMembershipOrder, getMembershipOrders, payMembershipOrder } from '../lib/membership-orders.js'
import { presentMembershipRefund, reconcileOwnerMembershipRefund, requestMembershipRefund } from '../lib/membership-refunds.js'
import { isWechatTestProduct, wechatJsapiTestProduct, wechatTestProduct } from '../../shared/contracts/order.js'

const router = Router()
const orderId = z.string().regex(/^Q[A-Z0-9]{19}$/)
const expectedExpiresAt = z.iso.datetime({ precision: 3 })
const orderChange = z.strictObject({
  productId: z.enum([...planOrder.filter(plan => plan !== 'free'), ...packOrder, wechatTestProduct.id, wechatJsapiTestProduct.id]),
  replaceId: orderId.optional(),
  resumeId: orderId.optional(),
  expectedExpiresAt: expectedExpiresAt.optional(),
}).refine(({ replaceId, resumeId, expectedExpiresAt }) =>
  !(replaceId && resumeId) && Boolean(replaceId || resumeId) === Boolean(expectedExpiresAt))
const orderVersion = z.strictObject({ expectedExpiresAt })
const refundRequest = z.strictObject({ reason: z.string().trim().min(2).max(500) })
const orderPay = z.strictObject({
  mode: z.enum(['native', 'jsapi']), expectedExpiresAt, oauthCode: z.string().min(1).max(512).optional(),
  oauthState: z.string().min(1).max(128).optional(),
}).refine(({ mode, oauthCode, oauthState }) => mode === 'jsapi' ? Boolean(oauthCode) === Boolean(oauthState) : !oauthCode && !oauthState)

const modelReasoningEffortSchema = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

const customModelCreateSchema = z.object({
  provider: z.string().trim().min(1).max(40),
  displayName: z.string().trim().min(1).max(80),
  modelName: z.string().trim().min(1).max(160),
  baseUrl: z.string().trim().url().max(512),
  apiKey: z.string().trim().max(2_000).optional(),
  enabled: z.boolean().optional(),
  reasoningEfforts: z.array(modelReasoningEffortSchema).min(1).max(7).optional(),
  defaultReasoningEffort: modelReasoningEffortSchema.optional(),
  visionEnabled: z.boolean().optional(),
})
const customModelUpdateSchema = customModelCreateSchema.partial()
const validatingUsers = new Set<string>()
async function validateModel(userId: string, res: Response, input: Parameters<typeof validateCustomModelCapabilities>[0]) {
  if (validatingUsers.has(userId)) throw new DataAccessError(409, 'CUSTOM_MODEL_VALIDATING', '正在校验模型，请稍候。')
  validatingUsers.add(userId)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  res.once('close', cancel)
  try {
    const capabilities = await validateCustomModelCapabilities({ ...input, userId, signal: controller.signal })
    if (controller.signal.aborted) throw new DataAccessError(409, 'CUSTOM_MODEL_VALIDATION_CANCELLED', '模型校验已取消。')
    return capabilities
  } finally {
    res.off('close', cancel)
    validatingUsers.delete(userId)
  }
}

router.get('/public-policy', async (_req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try { res.json(buildSuccess(requestId, await getPublicCreditPolicy())) }
  catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/return-reward/claim', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const reward = await claimAdminReturnReward(userId, req.body?.token)
    res.json(buildSuccess(requestId, reward))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.get('/summary', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    res.status(200).json(buildSuccess(requestId, await getCreditDisplaySummary(userId)))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.get('/reset-cards', async (req, res) => {
  const requestId = createRequestId()
  try { res.json(buildSuccess(requestId, await getCreditResetCardInventory(requireSessionUserId(req)))) }
  catch (error) { sendRouteError(res, requestId, error) }
})

const creditResetCardId = z.string().min(1).max(64)
router.get('/reset-cards/history', async (req, res) => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const { take, cursor } = parseBody(z.strictObject({ take: z.coerce.number().int().min(1).max(100).default(50), cursor: creditResetCardId.optional() }), req.query, '重置卡记录分页无效。')
    res.json(buildSuccess(requestId, await listCreditResetCardHistory(userId, take, cursor)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.patch('/reset-cards/preference', async (req, res) => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const { agentEnabled } = parseBody(z.strictObject({ agentEnabled: z.boolean() }), req.body, '重置卡授权设置无效。')
    res.json(buildSuccess(requestId, await changeCreditResetCardPreference(userId, agentEnabled)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/reset-cards/use', async (req, res) => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const { requestKey, expectedCardId } = parseBody(z.strictObject({ requestKey: z.uuid(), expectedCardId: creditResetCardId }), req.body, '请重新确认使用重置卡。')
    res.json(buildSuccess(requestId, await redeemCreditResetCard(userId, requestKey, expectedCardId)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.get('/usage', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const take = typeof req.query.take === 'string' ? Number.parseInt(req.query.take, 10) : 100
    res.status(200).json(buildSuccess(requestId, await getCreditUsage(userId, Number.isFinite(take) ? take : 100)))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.get('/tasks/:runId', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const query = z.object({ take: z.coerce.number().int().min(1).max(100).optional(), cursor: z.string().max(1024).optional() }).safeParse(req.query)
    if (!query.success) throw new DataAccessError(400, 'CREDIT_PAGE_INVALID', '费用分页参数无效。')
    res.json(buildSuccess(requestId, await getTaskCreditUsage(userId, req.params.runId, query.data)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.get('/activity', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const query = parseBody(z.object({ days: z.enum(['7', '30']).optional() }), req.query, '用量统计周期无效。')
    const days = query.days === '7' ? 7 : query.days === '30' ? 30 : undefined
    res.status(200).json(buildSuccess(requestId, await getCreditActivity(userId, new Date(), days)))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.get('/billing', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    await reconcileOwnerMembershipRefund(userId)
    const rows = await prisma.billingPayment.findMany({
      where: { userId }, orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
      select: { id: true, product: true, amountFen: true, paidAt: true, channel: true, status: true,
        termStartedAt: true, termEndsAt: true, refund: true,
        order: { select: { id: true, productId: true, createdAt: true } } },
    })
    const payments: BillingPayment[] = rows.map(({ order, refund, termStartedAt, termEndsAt, ...row }) => ({
      ...row, paidAt: row.paidAt.toISOString(), refundEligible: row.status === 'paid' && !refund && !isWechatTestProduct(order?.productId),
      ...(order ? { orderId: order.id, productId: order.productId, createdAt: order.createdAt.toISOString() } : {}),
      ...(refund ? { refund: presentMembershipRefund(refund, { amountFen: row.amountFen, termStartedAt, termEndsAt }) } : {}),
    }))
    res.json(buildSuccess(requestId, { payments }))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/billing/:paymentId/refund', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const paymentId = parseBody(z.string().trim().min(1).max(64), req.params.paymentId, '付款记录编号无效。')
    const { reason } = parseBody(refundRequest, req.body, '退款理由须为 2–500 字。')
    res.json(buildSuccess(requestId, await requestMembershipRefund(userId, paymentId, reason)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.get('/orders', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const { id } = parseBody(z.strictObject({ id: orderId.optional() }), req.query, '订单编号无效。')
    res.json(buildSuccess(requestId, await getMembershipOrders(userId, id)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/orders', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const input = parseBody(orderChange, req.body, '商品或确认信息无效。')
    res.json(buildSuccess(requestId, await changeMembershipOrder(userId, input)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/orders/:id/cancel', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const id = parseBody(orderId, req.params.id, '订单编号无效。')
    const input = parseBody(orderVersion, req.body, '订单时间无效。')
    res.json(buildSuccess(requestId, await cancelMembershipOrder(userId, id, input.expectedExpiresAt)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/orders/:id/pay', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const id = parseBody(orderId, req.params.id, '订单编号无效。')
    const input = parseBody(orderPay, req.body, '付款信息无效。')
    res.json(buildSuccess(requestId, await payMembershipOrder(userId, id, input)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/orders/:id/authorize', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const id = parseBody(orderId, req.params.id, '订单编号无效。')
    const input = parseBody(orderVersion, req.body, '订单时间无效。')
    res.json(buildSuccess(requestId, await authorizeMembershipOrder(userId, id, input.expectedExpiresAt)))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.get('/referral', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    // 邀请链接使用受信任的站点配置，避免 Host / X-Forwarded-* 被伪造后生成钓鱼链接。
    res.status(200).json(buildSuccess(requestId, await getReferralPayload(userId, env.webUrl)))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.get('/models', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const models = await prisma.aiModelConfig.findMany({ where: { ownerUserId: userId }, orderBy: { updatedAt: 'desc' } })
    res.status(200).json(buildSuccess(requestId, {
      models: models.map((model) => {
        const { toolCallingProtocol: _internal, ...capabilities } = parseModelCapabilities(model.metadata, model.provider)
        return {
          ...capabilities,
          id: model.id,
          revision: model.revision,
          provider: model.provider,
          displayName: model.displayName,
          modelName: model.modelName,
          baseUrl: model.baseUrl,
          apiKeyConfigured: Boolean(model.apiKeyCiphertext),
          ...(isLocalModelProvider(model.provider) ? { localConnector: { online: model.apiKeyCiphertext ? localModelBroker.online(connectorKey(decryptSecret(model.apiKeyCiphertext))) : false, verified: Boolean((model.metadata as Record<string, unknown> | null)?.capabilityValidation) } } : {}),
          enabled: model.enabled,
          createdAt: model.createdAt.toISOString(),
          updatedAt: model.updatedAt.toISOString(),
        }
      }),
    }))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.post('/models', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const body = parseBody(customModelCreateSchema, req.body, '请完整填写自定义模型配置。')
    const count = await prisma.aiModelConfig.count({ where: { ownerUserId: userId } })
    if (count >= 10) throw new DataAccessError(409, 'CUSTOM_MODEL_LIMIT', '每个账户最多保存 10 个自定义模型。')
    if (isLocalModelProvider(body.provider)) {
      let baseUrl: string
      try { baseUrl = normalizeLocalModelUrl(body.baseUrl) } catch { throw new DataAccessError(400, 'LOCAL_MODEL_URL_INVALID', '请填写本机或明确的局域网 IP 模型地址。') }
      if (body.apiKey) throw new DataAccessError(400, 'LOCAL_MODEL_SECRET_LOCAL_ONLY', '本地模型 API Key 只填写在电脑上的连接配置中。')
      const owner = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { tokenVersion: true } })
      const id = randomUUID(), token = newConnectorToken(id)
      await prisma.aiModelConfig.create({ data: { id, key: `user:${userId}:${id}`, ownerUserId: userId, provider: body.provider,
        displayName: body.displayName, modelName: body.modelName, baseUrl, apiKeyCiphertext: encryptSecret(token), tier: null, multiplierBps: 0,
        enabled: false, selectable: true, metadata: { connectorOwnerTokenVersion: owner.tokenVersion, reasoningEfforts: ['none'], defaultReasoningEffort: 'none', visionEnabled: false,
          contextWindowTokens: AGENT_CONTEXT_WINDOW_TOKENS } } })
      res.status(201).json(buildSuccess(requestId, { id, connectorSetup: { version: 1, server: env.webUrl, token, provider: body.provider, model: body.modelName, baseUrl, contextWindowTokens: AGENT_CONTEXT_WINDOW_TOKENS } }))
      return
    }
    if (!body.apiKey || body.apiKey.length < 8) throw new DataAccessError(400, 'CUSTOM_MODEL_REQUIRED', '请填写有效的 API Key。')
    const capabilities = await validateModel(userId, res, { ...body, apiKey: body.apiKey })
    const model = await prisma.aiModelConfig.create({
      data: {
        ownerUserId: userId,
        key: `user:${userId}:${randomUUID()}`,
        provider: body.provider,
        displayName: body.displayName,
        modelName: body.modelName,
        baseUrl: body.baseUrl.replace(/\/$/, ''),
        apiKeyCiphertext: encryptSecret(body.apiKey),
        tier: null,
        multiplierBps: 0,
        enabled: body.enabled ?? true,
        selectable: true,
        metadata: {
          ...capabilities,
          contextWindowTokens: AGENT_CONTEXT_WINDOW_TOKENS,
        },
      },
    })
    res.status(201).json(buildSuccess(requestId, { id: model.id }))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

// Revalidation updates its timestamp on every save. Display names and probe
// timestamps do not affect the route used by an already running task.
function executionMetadata(metadata: Record<string, unknown>) {
  const check = metadata.capabilityValidation
  if (!check || typeof check !== 'object' || Array.isArray(check)) return metadata
  const { checkedAt: _checkedAt, ...result } = check as Record<string, unknown>
  return { ...metadata, capabilityValidation: result }
}

router.patch('/models/:modelId', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const body = parseBody(customModelUpdateSchema, req.body, '自定义模型配置格式不正确。')
    const target = await prisma.aiModelConfig.findFirst({ where: { id: req.params.modelId, ownerUserId: userId } })
    if (!target) throw new DataAccessError(404, 'CUSTOM_MODEL_NOT_FOUND', '自定义模型不存在。')
    const metadata = target.metadata && typeof target.metadata === 'object' && !Array.isArray(target.metadata) ? target.metadata : {}
    const { reviewReasoning: _oldReviewReasoning, ...revalidatedMetadata } = metadata
    if (isLocalModelProvider(target.provider)) {
      if (body.apiKey || body.provider && body.provider !== target.provider || body.baseUrl && normalizeLocalModelUrl(body.baseUrl) !== target.baseUrl || body.modelName && body.modelName !== target.modelName) {
        throw new DataAccessError(409, 'LOCAL_MODEL_RECREATE_REQUIRED', '修改本地服务或重新配对时，请添加新的本地模型配置；原任务仍保留原模型身份。')
      }
      const token = decryptSecret(target.apiKeyCiphertext!)
      const capabilities = body.enabled === false ? undefined : await validateModel(userId, res, { provider: target.provider, modelName: target.modelName, baseUrl: target.baseUrl!, apiKey: token })
      const next = { ...(capabilities ? revalidatedMetadata : metadata), ...capabilities, contextWindowTokens: AGENT_CONTEXT_WINDOW_TOKENS }
      const enabled = body.enabled !== false
      const changed = enabled !== target.enabled || !isDeepStrictEqual(executionMetadata(metadata), executionMetadata(next))
      const updated = await prisma.aiModelConfig.updateMany({ where: { id: target.id, ownerUserId: userId, updatedAt: target.updatedAt }, data: {
        ...(changed ? { revision: { increment: 1 } } : {}), displayName: body.displayName, enabled, metadata: next,
      } })
      if (updated.count !== 1) throw new DataAccessError(409, 'CUSTOM_MODEL_CHANGED', '校验期间模型已变更，请重新打开配置后保存。')
      if (body.enabled === false) localModelBroker.revoke(connectorKey(token))
      res.json(buildSuccess(requestId, { ok: true })); return
    }
    if (body.provider && isLocalModelProvider(body.provider)) throw new DataAccessError(409, 'LOCAL_MODEL_RECREATE_REQUIRED', '请添加新的本地模型配置。')
    const apiKey = body.apiKey ?? (target.apiKeyCiphertext ? decryptSecret(target.apiKeyCiphertext) : null)
    if (!apiKey || !(body.baseUrl ?? target.baseUrl)) throw new DataAccessError(400, 'CUSTOM_MODEL_REQUIRED', '请填写模型地址和 API Key。')
    const capabilities = await validateModel(userId, res, {
      provider: body.provider ?? target.provider, modelName: body.modelName ?? target.modelName,
      baseUrl: (body.baseUrl ?? target.baseUrl)!, apiKey,
    })
    const next = { ...revalidatedMetadata, ...capabilities, contextWindowTokens: AGENT_CONTEXT_WINDOW_TOKENS }
    const changed = Boolean(body.apiKey) || (body.provider ?? target.provider) !== target.provider
      || (body.modelName ?? target.modelName) !== target.modelName || (body.baseUrl?.replace(/\/$/, '') ?? target.baseUrl) !== target.baseUrl
      || (body.enabled ?? target.enabled) !== target.enabled || !isDeepStrictEqual(executionMetadata(metadata), executionMetadata(next))
    const updated = await prisma.aiModelConfig.updateMany({
      where: { id: target.id, ownerUserId: userId, updatedAt: target.updatedAt },
      data: {
        ...(changed ? { revision: { increment: 1 } } : {}),
        provider: body.provider,
        displayName: body.displayName,
        modelName: body.modelName,
        baseUrl: body.baseUrl?.replace(/\/$/, ''),
        apiKeyCiphertext: body.apiKey ? encryptSecret(body.apiKey) : undefined,
        enabled: body.enabled,
        metadata: next,
      },
    })
    if (updated.count !== 1) throw new DataAccessError(409, 'CUSTOM_MODEL_CHANGED', '校验期间模型已变更，请重新打开配置后保存。')
    res.status(200).json(buildSuccess(requestId, { ok: true }))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.delete('/models/:modelId', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const target = await prisma.aiModelConfig.findFirst({ where: { id: req.params.modelId, ownerUserId: userId } })
    if (target && isLocalModelProvider(target.provider) && target.apiKeyCiphertext) localModelBroker.revoke(connectorKey(decryptSecret(target.apiKeyCiphertext)))
    const deleted = await prisma.aiModelConfig.deleteMany({ where: { id: req.params.modelId, ownerUserId: userId } })
    if (deleted.count === 0) throw new DataAccessError(404, 'CUSTOM_MODEL_NOT_FOUND', '自定义模型不存在。')
    res.status(200).json(buildSuccess(requestId, { ok: true }))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

export default router
