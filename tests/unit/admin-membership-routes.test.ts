import type { Request, Response } from 'express'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import router from '../../api/routes/admin-membership.js'
import { DataAccessError } from '../../api/lib/prisma.js'
import { refundConfirmation } from '../../shared/contracts/refunds.js'

const mocks = vi.hoisted(() => ({
  admin: vi.fn(), captcha: vi.fn(), listOrders: vi.fn(), order: vi.fn(), listRefunds: vi.fn(), refund: vi.fn(),
  cancel: vi.fn(), reconcileOrder: vi.fn(), approve: vi.fn(), reject: vi.fn(), reconcileRefund: vi.fn(), retry: vi.fn(),
}))
vi.mock('../../api/lib/admin-auth.js', () => ({ requireAdmin: mocks.admin, getRequestIp: () => null }))
vi.mock('../../api/lib/auth-captcha.js', () => ({ verifyAuthCaptchaChallenge: mocks.captcha }))
vi.mock('../../api/lib/admin-membership.js', () => ({
  adminMembershipOrder: mocks.order, adminMembershipRefund: mocks.refund,
  listAdminMembershipOrders: mocks.listOrders, listAdminMembershipRefunds: mocks.listRefunds,
}))
vi.mock('../../api/lib/membership-orders.js', () => ({
  cancelAdminMembershipOrder: mocks.cancel, reconcilePendingMembershipOrder: mocks.reconcileOrder,
}))
vi.mock('../../api/lib/membership-refunds.js', async importOriginal => ({
  assertRefundConfirmation: (await importOriginal<typeof import('../../api/lib/membership-refunds.js')>()).assertRefundConfirmation,
  approveMembershipRefund: mocks.approve, rejectMembershipRefund: mocks.reject,
  reconcileMembershipRefund: mocks.reconcileRefund, retryMembershipRefund: mocks.retry,
}))

const admin = { id: 'reader', nickname: 'Reviewer', email: null, isSuperAdmin: false }
const refundId = '2569dbe7-4f10-498d-bc1f-3dd67139588d'
const orderId = 'Q1234567890123456789'
const captcha = { captchaId: 'challenge', captchaAnswer: 'abc123' }
const dangerActions = [
  { path: '/membership-orders/:id/cancel', id: orderId, body: { expectedExpiresAt: '2027-01-01T00:00:00.000Z' },
    confirmation: refundConfirmation('cancel', orderId) },
  { path: '/membership-refunds/:id/approve', id: refundId, body: { mode: 'full' }, confirmation: refundConfirmation('full', refundId, 2900) },
  { path: '/membership-refunds/:id/reject', id: refundId, body: { reason: '申请不通过' }, confirmation: refundConfirmation('reject', refundId) },
  { path: '/membership-refunds/:id/retry', id: refundId, body: {}, confirmation: refundConfirmation('retry', refundId, 2900) },
]

function expectNoFinancialMutation() {
  for (const action of [mocks.cancel, mocks.approve, mocks.reject, mocks.retry]) expect(action).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.admin.mockResolvedValue(admin)
})

async function handle(method: 'get' | 'post', path: string, id?: string, body?: unknown) {
  const layer = router.stack.find(layer => layer.route?.path === path)
  const callback = layer?.route?.stack.find((part: { method: string }) => part.method === method)?.handle
  const status = vi.fn().mockReturnThis()
  const json = vi.fn().mockReturnThis()
  const set = vi.fn().mockReturnThis()
  const req = { params: { id }, query: {}, body } as unknown as Request
  await callback!(req, { status, json, set } as unknown as Response, vi.fn())
  return { status, json, set }
}

describe('membership billing admin routes', () => {
  it.each([
    '/membership-orders/:id/cancel', '/membership-refunds/:id/approve', '/membership-refunds/:id/reject',
    '/membership-refunds/:id/query', '/membership-refunds/:id/retry',
  ])('denies ordinary admins before taking financial action on %s', async path => {
    const result = await handle('post', path, refundId)
    expect(result.status).toHaveBeenCalledWith(403)
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: 'SUPER_ADMIN_REQUIRED' }) }))
    for (const action of [mocks.cancel, mocks.approve, mocks.reject, mocks.reconcileRefund, mocks.retry]) expect(action).not.toHaveBeenCalled()
  })

  it('allows ordinary admin detail reads without contacting the provider', async () => {
    mocks.refund.mockResolvedValue({ id: refundId, status: 'processing' })
    const result = await handle('get', '/membership-refunds/:id', refundId)
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: refundId, status: 'processing' } }))
    expect(mocks.reconcileRefund).not.toHaveBeenCalled()
  })

  it('denies unauthenticated reads before issuing the order search', async () => {
    mocks.admin.mockRejectedValueOnce(new DataAccessError(401, 'AUTH_REQUIRED', '请先登录管理后台。'))
    const result = await handle('get', '/membership-orders')
    expect(result.status).toHaveBeenCalledWith(401)
    expect(mocks.listOrders).not.toHaveBeenCalled()
  })

  it('requests the complete phone only for an authenticated order detail and prevents HTTP caching', async () => {
    mocks.order.mockResolvedValueOnce({ id: orderId, status: 'paid', contactPhone: '+8613800001234' })
    const result = await handle('get', '/membership-orders/:id', orderId)
    expect(mocks.order).toHaveBeenCalledExactlyOnceWith(orderId, true)
    expect(result.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store')
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ contactPhone: '+8613800001234' }) }))
  })

  it('reconciles only the scoped overdue order when a superadmin views the detail', async () => {
    mocks.admin.mockResolvedValueOnce({ ...admin, isSuperAdmin: true })
    mocks.order.mockResolvedValueOnce({ id: orderId, status: 'checking', userId: 'owner' })
      .mockResolvedValueOnce({ id: orderId, status: 'expired', userId: 'owner' })
    const result = await handle('get', '/membership-orders/:id', orderId)
    expect(mocks.reconcileOrder).toHaveBeenCalledExactlyOnceWith('owner', orderId)
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: orderId, status: 'expired', userId: 'owner' } }))
  })

  it.each(dangerActions)('requires second verification even for a superadmin on $path', async ({ path, id, body }) => {
    mocks.admin.mockResolvedValueOnce({ ...admin, isSuperAdmin: true })
    const result = await handle('post', path, id, body)
    expect(result.status).toHaveBeenCalledWith(400)
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: 'VALIDATION_ERROR' }) }))
    expect(mocks.captcha).not.toHaveBeenCalled()
    expectNoFinancialMutation()
  })

  it.each(dangerActions)('blocks an invalid captcha before acting on $path', async ({ path, id, body, confirmation }) => {
    mocks.admin.mockResolvedValueOnce({ ...admin, isSuperAdmin: true })
    mocks.captcha.mockImplementationOnce(() => { throw new DataAccessError(400, 'AUTH_CAPTCHA_INVALID', '人机验证答案不正确。') })
    const result = await handle('post', path, id, { ...body, ...captcha, confirmation })
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: 'AUTH_CAPTCHA_INVALID' }) }))
    expect(mocks.captcha).toHaveBeenCalledExactlyOnceWith(captcha.captchaId, captcha.captchaAnswer)
    expectNoFinancialMutation()
  })

  it.each([
    { path: '/membership-orders/:id/cancel', id: orderId, body: { expectedExpiresAt: '2027-01-01T00:00:00.000Z' },
      confirmation: refundConfirmation('cancel', 'Q1234567890123400000') },
    { path: '/membership-refunds/:id/reject', id: refundId, body: { reason: '申请不通过' }, confirmation: refundConfirmation('cancel', refundId) },
  ])('rejects a valid captcha with the wrong record or action on $path', async ({ path, id, body, confirmation }) => {
    mocks.admin.mockResolvedValueOnce({ ...admin, isSuperAdmin: true })
    const result = await handle('post', path, id, { ...body, ...captcha, confirmation })
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ code: 'CONFIRMATION_MISMATCH' }) }))
    expectNoFinancialMutation()
  })

  it('keeps refund status query separate from the mutation challenge', async () => {
    mocks.admin.mockResolvedValueOnce({ ...admin, isSuperAdmin: true })
    await handle('post', '/membership-refunds/:id/query', refundId)
    expect(mocks.reconcileRefund).toHaveBeenCalledExactlyOnceWith(refundId)
    expect(mocks.captcha).not.toHaveBeenCalled()
    expectNoFinancialMutation()
  })
})
