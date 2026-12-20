import { querySelection } from '../../shared/contracts/admin-filter.js'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { packOrder, planOrder } from '../../shared/membership.js'
import { adminMembershipOrderStatuses, refundStatuses } from '../../shared/contracts/refunds.js'
import { requireAdmin, getRequestIp } from '../lib/admin-auth.js'
import { verifyAuthCaptchaChallenge } from '../lib/auth-captcha.js'
import { adminMembershipOrder, adminMembershipRefund, listAdminMembershipOrders, listAdminMembershipRefunds } from '../lib/admin-membership.js'
import { buildSuccess, createRequestId } from '../lib/http.js'
import { cancelAdminMembershipOrder, reconcilePendingMembershipOrder } from '../lib/membership-orders.js'
import { approveMembershipRefund, assertRefundConfirmation, reconcileMembershipRefund, rejectMembershipRefund, retryMembershipRefund } from '../lib/membership-refunds.js'
import { parseBody } from '../lib/parse-body.js'
import { DataAccessError } from '../lib/prisma.js'
import { sendRouteError } from '../lib/route-error.js'

const router = Router()
const listQuery = z.strictObject({
  q: z.string().trim().max(120).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  productId: querySelection([...planOrder.filter(plan => plan !== 'free'), ...packOrder]).optional(),
})
const ordersQuery = listQuery.extend({ status: querySelection(adminMembershipOrderStatuses).optional() })
const refundsQuery = listQuery.extend({ status: querySelection(refundStatuses).optional() })
const orderId = z.string().regex(/^Q[A-Z0-9]{19}$/)
const refundId = z.uuid()
const danger = z.strictObject({
  captchaId: z.string().trim().min(1).max(64), captchaAnswer: z.string().trim().min(1).max(16),
  confirmation: z.string().trim().min(1).max(120),
})
const orderVersion = danger.extend({ expectedExpiresAt: z.iso.datetime({ precision: 3 }) })
const approval = danger.extend({ mode: z.enum(['full', 'prorated']) })
const reason = danger.extend({ reason: z.string().trim().min(2).max(500) })

async function financialAdmin(req: Request) {
  const admin = await requireAdmin(req)
  if (!admin.isSuperAdmin) throw new DataAccessError(403, 'SUPER_ADMIN_REQUIRED', '该操作仅限超级管理员。')
  return { ...admin, ip: getRequestIp(req) }
}

function readRoute(work: (req: Request) => Promise<unknown>, privateDetail = false) {
  return async (req: Request, res: Response): Promise<void> => {
    const requestId = createRequestId()
    try {
      if (privateDetail) res.set('Cache-Control', 'private, no-store')
      res.json(buildSuccess(requestId, await work(req)))
    }
    catch (error) { sendRouteError(res, requestId, error) }
  }
}

router.get('/membership-orders', readRoute(async req => {
  await requireAdmin(req)
  return listAdminMembershipOrders(parseBody(ordersQuery, req.query, '订单筛选参数无效。'))
}))

router.get('/membership-orders/:id', readRoute(async req => {
  const admin = await requireAdmin(req)
  const id = parseBody(orderId, req.params.id, '订单编号无效。')
  const order = await adminMembershipOrder(id, true)
  if (order.status === 'checking' && admin.isSuperAdmin) {
    await reconcilePendingMembershipOrder(order.userId, id)
    return adminMembershipOrder(id, true)
  }
  return order
}, true))

router.post('/membership-orders/:id/cancel', readRoute(async req => {
  const admin = await financialAdmin(req)
  const id = parseBody(orderId, req.params.id, '订单编号无效。')
  const body = parseBody(orderVersion, req.body, '请提供有效的订单时间并完成二级验证。')
  verifyAuthCaptchaChallenge(body.captchaId, body.captchaAnswer)
  assertRefundConfirmation('cancel', id, body.confirmation)
  await cancelAdminMembershipOrder(id, body.expectedExpiresAt, admin)
  return adminMembershipOrder(id)
}))

router.get('/membership-refunds', readRoute(async req => {
  await requireAdmin(req)
  return listAdminMembershipRefunds(parseBody(refundsQuery, req.query, '退款筛选参数无效。'))
}))

router.get('/membership-refunds/:id', readRoute(async req => {
  const admin = await requireAdmin(req)
  const id = parseBody(refundId, req.params.id, '退款申请编号无效。')
  if (admin.isSuperAdmin) await reconcileMembershipRefund(id)
  return adminMembershipRefund(id)
}))

router.post('/membership-refunds/:id/approve', readRoute(async req => {
  const admin = await financialAdmin(req)
  const id = parseBody(refundId, req.params.id, '退款申请编号无效。')
  const body = parseBody(approval, req.body, '请选择退款方式并完成二级验证。')
  verifyAuthCaptchaChallenge(body.captchaId, body.captchaAnswer)
  await approveMembershipRefund(id, admin, body.mode, body.confirmation)
  return adminMembershipRefund(id)
}))

router.post('/membership-refunds/:id/reject', readRoute(async req => {
  const admin = await financialAdmin(req)
  const id = parseBody(refundId, req.params.id, '退款申请编号无效。')
  const body = parseBody(reason, req.body, '请输入 2–500 字的拒绝理由并完成二级验证。')
  verifyAuthCaptchaChallenge(body.captchaId, body.captchaAnswer)
  assertRefundConfirmation('reject', id, body.confirmation)
  await rejectMembershipRefund(id, admin, body.reason)
  return adminMembershipRefund(id)
}))

router.post('/membership-refunds/:id/query', readRoute(async req => {
  await financialAdmin(req)
  const id = parseBody(refundId, req.params.id, '退款申请编号无效。')
  await reconcileMembershipRefund(id)
  return adminMembershipRefund(id)
}))

router.post('/membership-refunds/:id/retry', readRoute(async req => {
  const admin = await financialAdmin(req)
  const id = parseBody(refundId, req.params.id, '退款申请编号无效。')
  const body = parseBody(danger, req.body, '请完成退款重试的二级验证。')
  verifyAuthCaptchaChallenge(body.captchaId, body.captchaAnswer)
  await retryMembershipRefund(id, admin, body.confirmation)
  return adminMembershipRefund(id)
}))

export default router
