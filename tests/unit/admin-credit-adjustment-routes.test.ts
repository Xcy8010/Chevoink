import { randomUUID } from 'node:crypto'
import express from 'express'
import request from 'supertest'
import { beforeEach, expect, it, vi } from 'vitest'
import { DataAccessError } from '../../api/lib/prisma.js'
const mocks = vi.hoisted(() => ({ auth: vi.fn(), captcha: vi.fn(), adjust: vi.fn(), changePlan: vi.fn(), batchPreview: vi.fn(), batchConfirm: vi.fn(), batchStep: vi.fn() }))
vi.mock('../../api/lib/admin-auth.js', async original => ({ ...await original<object>(), requireAdmin: mocks.auth }))
vi.mock('../../api/lib/auth-captcha.js', async original => ({ ...await original<object>(), verifyAuthCaptchaChallenge: mocks.captcha }))
vi.mock('../../api/lib/admin-credit-adjustment.js', () => ({ adjustAdminBonusCredits: mocks.adjust }))
vi.mock('../../api/lib/admin-membership-plan.js', () => ({ changeAdminMembershipPlan: mocks.changePlan }))
vi.mock('../../api/lib/admin-credit-batch.js', () => ({
  previewAdminCreditBatch: mocks.batchPreview, confirmAdminCreditBatch: mocks.batchConfirm, stepAdminCreditBatch: mocks.batchStep,
  listPendingAdminCreditBatches: vi.fn(),
}))
import router from '../../api/routes/admin.js'
const app = express().use(express.json()).use('/api/admin', router)
const payload = () => ({ mode: 'add', amountMilli: 1000, expectedBonusBalanceMilli: 0, reason: ' 客服补偿 ', requestKey: randomUUID(), captchaId: 'test-captcha', captchaAnswer: 'abcd', confirmation: 'ADJUST_CREDITS' })
beforeEach(() => { vi.clearAllMocks(); mocks.auth.mockResolvedValue({ id: 'admin', isSuperAdmin: true }); mocks.adjust.mockResolvedValue({ bonusBalanceMilli: 1000 }) })
it('authenticates and requires superadmin before parsing or consuming captcha', async () => {
  mocks.auth.mockRejectedValueOnce(new DataAccessError(401, 'AUTH_REQUIRED', '请登录'))
  expect((await request(app).post('/api/admin/credits/users/user/adjust-bonus').send({})).status).toBe(401)
  mocks.auth.mockResolvedValueOnce({ id: 'admin', isSuperAdmin: false })
  expect((await request(app).post('/api/admin/credits/users/user/adjust-bonus').send(payload())).status).toBe(403)
  expect(mocks.captcha).not.toHaveBeenCalled(); expect(mocks.adjust).not.toHaveBeenCalled()
})
it('rejects malformed amount, missing identity, unexpected properties and confirmation before mutation', async () => {
  for (const patch of [{ amountMilli: -1 }, { amountMilli: 1.1 }, { requestKey: '' }, { reason: '字'.repeat(501) }, { confirmation: 'RESET_USER' }, { extra: 'bad' }]) expect((await request(app).post('/api/admin/credits/users/user/adjust-bonus').send({ ...payload(), ...patch })).status).toBe(400)
  expect(mocks.adjust).not.toHaveBeenCalled()
})
it('verifies captcha then forwards validated reward adjustment without separate audit side effects', async () => {
  const body = payload()
  expect((await request(app).post('/api/admin/credits/users/user/adjust-bonus').send(body)).status).toBe(200)
  expect(mocks.captcha).toHaveBeenCalledWith('test-captcha', 'abcd')
  expect(mocks.adjust).toHaveBeenCalledWith('admin', 'user', expect.objectContaining({ ...body, reason: '客服补偿' }), expect.anything())
  mocks.captcha.mockImplementationOnce(() => { throw new DataAccessError(400, 'CAPTCHA_INVALID', '验证码错误') })
  mocks.adjust.mockClear()
  expect((await request(app).post('/api/admin/credits/users/user/adjust-bonus').send(payload())).status).toBe(400)
  expect(mocks.adjust).not.toHaveBeenCalled()
})

it('requires a super admin, an exact plan snapshot, confirmation and captcha before changing a plan', async () => {
  const path = '/api/admin/credits/users/sample-user/adjust-plan'
  const body = { plan: 'pro149', cycle: 'keep', current: { plan: 'plus', subscriptionEndsAt: '2027-01-05T10:00:00.000Z', revision: 2 },
    reason: ' 核实后调整 ', requestKey: randomUUID(), captchaId: 'test-captcha', captchaAnswer: 'abcd', confirmation: 'CHANGE_PLAN' }
  mocks.auth.mockResolvedValueOnce({ id: 'admin', isSuperAdmin: false })
  expect((await request(app).post(path).send(body)).status).toBe(403)
  for (const invalid of [{ cycle: 'other' }, { confirmation: 'RESET_USER' }, { current: { plan: 'plus', revision: 2 } }, { otherUserId: 'different' }]) {
    expect((await request(app).post(path).send({ ...body, ...invalid })).status).toBe(400)
  }
  expect(mocks.captcha).not.toHaveBeenCalled()
  expect(mocks.changePlan).not.toHaveBeenCalled()
  mocks.captcha.mockImplementationOnce(() => { throw new DataAccessError(400, 'CAPTCHA_INVALID', '验证码错误') })
  expect((await request(app).post(path).send(body)).status).toBe(400)
  expect(mocks.changePlan).not.toHaveBeenCalled()
  mocks.changePlan.mockResolvedValueOnce({ plan: 'pro149', revision: 3, subscriptionEndsAt: body.current.subscriptionEndsAt, resetsAt: null })
  expect((await request(app).post(path).send(body)).status).toBe(200)
  expect(mocks.changePlan).toHaveBeenCalledExactlyOnceWith('admin', 'sample-user', { ...body, reason: '核实后调整' }, expect.anything())
})

it('limits the optional reason and requires exact confirmation and captcha for new admin reset and grant batches', async () => {
  const base = '/api/admin/credits/batches', id = randomUUID()
  const selection = { kind: 'filtered', plan: 'plus', search: ' synthetic ', excludedUserIds: [] }
  const reset = { kind: 'reset', mode: 'restart', reason: '  已核对周期  ' }
  mocks.auth.mockResolvedValueOnce({ id: 'admin', isSuperAdmin: false })
  expect((await request(app).post(base).send({ selection, action: reset })).status).toBe(403)
  expect((await request(app).post(base).send({ selection, action: { ...reset, reason: '字'.repeat(501) } })).status).toBe(400)
  const grant = { kind: 'grant', quantity: 0, expiresAt: '2099-01-01T00:00:00.000Z', reason: '待核实' }
  expect((await request(app).post(base).send({ selection, action: grant })).status).toBe(400)
  expect(mocks.batchPreview).not.toHaveBeenCalled()
  mocks.batchPreview.mockResolvedValueOnce({ id, targetCount: 41 })
  expect((await request(app).post(base).send({ selection, action: reset })).status).toBe(200)
  expect(mocks.batchPreview).toHaveBeenCalledWith('admin', { ...selection, search: 'synthetic' }, { ...reset, reason: '已核对周期' }, expect.anything())
  const proof = { captchaId: 'test-captcha', captchaAnswer: 'abcd', confirmation: 'APPLY_CREDITS' }
  expect((await request(app).post(`${base}/${id}/confirm`).send({ ...proof, confirmation: 'RESET_USER' })).status).toBe(400)
  mocks.captcha.mockImplementationOnce(() => { throw new DataAccessError(400, 'CAPTCHA_INVALID', '验证码错误') })
  expect((await request(app).post(`${base}/${id}/confirm`).send(proof)).status).toBe(400)
  expect(mocks.batchConfirm).not.toHaveBeenCalled()
  expect((await request(app).post(`${base}/${id}/confirm`).send(proof)).status).toBe(200)
  expect(mocks.batchConfirm).toHaveBeenCalledExactlyOnceWith('admin', id)
  mocks.auth.mockResolvedValueOnce({ id: 'admin', isSuperAdmin: false })
  expect((await request(app).post(`${base}/${id}/step`)).status).toBe(403)
  expect(mocks.batchStep).not.toHaveBeenCalled()
})
