import { readPublicSiteContent } from '../lib/site-content.js'
import { legalConsentSchema } from '../../shared/contracts/site-content.js'
import { Router, type Request, type Response } from 'express'
import { accountEmailAuthEnabled, assertPreviewSmsSendAllowed } from '../lib/account-email-auth-scope.js'
import { accountAuthRoutes } from './account-auth.js'
import { z } from 'zod'

import type {
  GetAuthCaptchaResponse,
  SmsAccountStatus,
} from '../../shared/contracts/index.js'
import { createAuthCaptchaChallenge, verifyAuthCaptchaChallenge } from '../lib/auth-captcha.js'
import { consumePasswordAttempt } from '../lib/password-attempts.js'
import { observeOtherDeviceRemoval } from '../lib/account-security-observation.js'
import {
  clearSession,
  createSession,
  getSessionUserId,
  requireSessionUserId,
  issueDeviceVerification,
  readDeviceVerification,
  recordDeviceActivity,
  requireDeviceIdentity,
  revokeCurrentDevice,
} from '../lib/auth-session.js'
import {
  accountIdentity, findAccountByIdentity, getUserByPhoneData, loginAccountSmsCodeData, loginAccountUserData,
  loginUserData, registerUserData,
} from '../lib/data-access.js'
import { DataAccessError, prisma } from '../lib/prisma.js'
import { effectiveRestrictionWhere } from '../lib/governance-access.js'
import { listDevices, removeDevice } from '../lib/device-session.js'
import { buildError, buildSuccess, createRequestId } from '../lib/http.js'
import { parseBody } from '../lib/parse-body.js'
import { sendRouteError } from '../lib/route-error.js'
import { normalizePhoneNumber } from '../lib/phone.js'
import { sendAuthSmsCode, verifyAuthSmsCode } from '../lib/sms-service.js'

const router = Router()
router.get('/governance-restrictions', async (req, res) => {
  const requestId = createRequestId()
  try {
    const userId = requireSessionUserId(req)
    const items = await prisma.accountRestriction.findMany({ where: { userId, ...effectiveRestrictionWhere(new Date()) },
      select: { id:true, scope:true, expiresAt:true, reason:true, clause:true }, orderBy: { createdAt:'desc' } })
    res.set('Cache-Control','private, no-store').json(buildSuccess(requestId, { items }))
  } catch (error) { sendRouteError(res, requestId, error) }
})
router.get('/legal-policies',async(_req:Request,res:Response)=>{
  const requestId=createRequestId()
  try{const {legal}=await readPublicSiteContent();res.json(buildSuccess(requestId,{legal}))}catch(error){sendRouteError(res,requestId,error)}
})

/* ---------------- 请求体校验 schema（文案与历史提示保持一致） ---------------- */

const sendSmsCodeSchema = z.object({
  phone: z.string().min(1),
  purpose: z.enum(['login', 'register', 'auth']),
  captchaId: z.string().min(1),
  captchaAnswer: z.string().min(1),
})

const smsRegisterSchema = z.object({
  phone: z.string().min(1),
  code: z.string().min(1),
  password: z.string().optional(),
  referralCode: z.string().max(24).optional(),
  legalConsent: legalConsentSchema.optional(),
})
const legacyRegisterSchema = smsRegisterSchema.extend({
  email: z.string().optional(),
  nickname: z.string().min(1),
})

const loginSchema = z.object({
  phone: z.string().min(1),
  password: z.string().min(1),
})

const accountLoginSchema = z.union([
  z.object({
    identifier: z.string().trim().min(1).max(254),
    password: z.string().refine(value => {
      const length = value.trim().length
      return length > 0 && length <= 1024
    }),
  }),
  loginSchema,
])

const smsLoginSchema = z.object({
  phone: z.string().min(1),
  code: z.string().min(1),
})

/* ---------------- 发码接口 IP 维度限流（小时/天双窗口） ---------------- */

// Keep the CAPTCHA-backed account lookup bounded even when no code is issued.
const CODE_IP_HOURLY_LIMIT = 10
const CODE_IP_DAILY_LIMIT = 30
const codeIpHourlyBuckets = new Map<string, { count: number; resetAt: number }>()
const codeIpDailyBuckets = new Map<string, { count: number; resetAt: number }>()

function consumeCodeIpQuota(ip: string): boolean {
  const now = Date.now()
  const windows = [
    { buckets: codeIpHourlyBuckets, windowMs: 3_600_000, limit: CODE_IP_HOURLY_LIMIT },
    { buckets: codeIpDailyBuckets, windowMs: 86_400_000, limit: CODE_IP_DAILY_LIMIT },
  ]

  for (const { buckets, windowMs, limit } of windows) {
    const bucket = buckets.get(ip)
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + windowMs })
      continue
    }
    if (bucket.count >= limit) {
      return false
    }
    bucket.count += 1
  }

  // 防 Map 无限增长：超阈值清空重置（影响仅为限流窗口重置）
  if (codeIpHourlyBuckets.size > 5000) {
    codeIpHourlyBuckets.clear()
  }
  if (codeIpDailyBuckets.size > 5000) {
    codeIpDailyBuckets.clear()
  }
  return true
}



router.use(accountAuthRoutes(consumeCodeIpQuota, consumePasswordAttempt))

router.get('/captcha', (_req: Request, res: Response): void => {
  const requestId = createRequestId()
  const challenge = createAuthCaptchaChallenge()

  res.status(200).json(buildSuccess<GetAuthCaptchaResponse['data']>(requestId, challenge))
})

router.post('/sms/send-code', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()

  try {
    const body = parseBody(sendSmsCodeSchema, req.body, '请先完成人机验证，再获取验证码。')

    const phone = normalizePhoneNumber(body.phone)
    verifyAuthCaptchaChallenge(body.captchaId.trim(), body.captchaAnswer.trim())

    if (!consumeCodeIpQuota(req.ip ?? 'unknown')) {
      res.status(429).json(buildError(requestId, 'RATE_LIMITED', '验证码请求过于频繁，请稍后再试。'))
      return
    }

    if (accountEmailAuthEnabled()) {
      if (body.purpose === 'register') throw new DataAccessError(400, 'AUTH_EMAIL_REGISTRATION_REQUIRED', '请使用邮箱注册。')
      assertPreviewSmsSendAllowed()
      const account = await findAccountByIdentity({ phone })
      if (!account) throw new DataAccessError(404, 'AUTH_PHONE_NOT_BOUND', '当前手机号未绑定任何账号。')
      const payload = await sendAuthSmsCode({
        phone, purpose: 'login', account: { userId: account.id, deliver: !account.bannedAt },
      })
      res.json(buildSuccess(requestId, { ...payload, accountStatus: 'existing', normalizedPhone: phone }))
      return
    }

    const existingUser = await getUserByPhoneData(phone)
    const accountStatus: SmsAccountStatus = existingUser ? 'existing' : 'new'

    if (body.purpose === 'login' && !existingUser) {
      res.status(404).json(buildError(requestId, 'AUTH_ACCOUNT_NOT_FOUND', '该手机号尚未注册。'))
      return
    }

    const payload = await sendAuthSmsCode({
      phone,
      purpose: body.purpose === 'auth' ? (existingUser ? 'login' : 'register') : body.purpose,
    })

    res.status(200).json(
      buildSuccess(requestId, {
        ...payload,
        accountStatus,
        normalizedPhone: phone,
      }),
    )
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

async function registerWithSms(req: Request, res: Response, schema: typeof smsRegisterSchema | typeof legacyRegisterSchema): Promise<void> {
  const requestId = createRequestId()

  try {
    if (accountEmailAuthEnabled()) throw new DataAccessError(400, 'AUTH_EMAIL_REGISTRATION_REQUIRED', '请使用邮箱注册。')
    const body = parseBody(schema, req.body, '请输入手机号和验证码。')
    const user = await registerUserData({
      ...body,
      password: body.password?.trim() || undefined,
      referralCode: body.referralCode?.trim() || undefined,
    })

    const tokens = await createSession(user.id, res, undefined, 'interactive')
    res.status(201).json(buildSuccess(requestId, { user, tokens }))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
}

router.post('/register', (req, res) => registerWithSms(req, res, legacyRegisterSchema))
router.post('/sms/register', (req, res) => registerWithSms(req, res, smsRegisterSchema))

router.post('/login', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()

  try {
    const enabled = accountEmailAuthEnabled()
    const body = parseBody(accountLoginSchema, req.body, enabled ? '请输入您的邮箱或手机号和密码。' : '请输入手机号和密码。')
    const identity = 'identifier' in body ? body.identifier : body.phone
    if (enabled && !consumePasswordAttempt(req.ip ?? 'unknown')) {
      throw new DataAccessError(429, 'RATE_LIMITED', '登录尝试过于频繁，请稍后再试。')
    }
    const verified = enabled
      ? await loginAccountUserData('identifier' in body ? accountIdentity(identity) : { phone: normalizePhoneNumber(identity) }, body.password)
      : await loginUserData(identity, body.password)
    if (!verified) {
      res.status(401).json(buildError(requestId, 'AUTH_INVALID_CREDENTIALS', enabled ? '邮箱、手机号或密码不正确。' : '手机号或密码不正确。'))
      return
    }

    const { user, tokenVersion } = verified
    const tokens = await createSession(user.id, res, tokenVersion, 'password_login')
    res.status(200).json(buildSuccess(requestId, { user, tokens }))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.post('/sms/login', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()

  try {
    const body = parseBody(smsLoginSchema, req.body, '请输入手机号和验证码。')

    if (accountEmailAuthEnabled()) {
      const { user, tokenVersion } = await loginAccountSmsCodeData(normalizePhoneNumber(body.phone), body.code)
      const tokens = await createSession(user.id, res, tokenVersion, 'interactive')
      res.json(buildSuccess(requestId, { user, tokens }))
      return
    }

    const { phone } = await verifyAuthSmsCode({
      phone: body.phone,
      purpose: 'login',
      code: body.code,
    })

    const user = await getUserByPhoneData(phone)
    if (!user) {
      res.status(404).json(buildError(requestId, 'AUTH_ACCOUNT_NOT_FOUND', '该手机号尚未注册。'))
      return
    }

    const tokens = await createSession(user.id, res, undefined, 'interactive')
    res.status(200).json(buildSuccess(requestId, { user, tokens }))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.get('/session/activity', (req, res) => {
  const requestId = createRequestId()
  try {
    const { userId, deviceId } = requireDeviceIdentity(req)
    res.set('Cache-Control', 'private, no-store')
    res.json(buildSuccess(requestId, { ok: true, userId, deviceId }))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/session/activity', async (req, res) => {
  const requestId = createRequestId()
  try {
    requireDeviceIdentity(req)
    if (!req.is('application/json')) throw new DataAccessError(415, 'VALIDATION_ERROR', '请通过应用报告活动。')
    const activity = parseBody(z.object({ userId: z.string().min(1), deviceId: z.string().min(1),
      elapsedMs: z.number().int().nonnegative().safe().default(0) }), req.body, '活动信息无效。')
    await recordDeviceActivity(req, res, activity)
    res.json(buildSuccess(requestId, { ok: true }))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.get('/devices', async (req, res) => {
  const requestId = createRequestId()
  try {
    const identity = requireDeviceIdentity(req)
    const { userId, deviceId, tokenVersion } = identity
    res.setHeader('Cache-Control', 'private, no-store')
    res.json(buildSuccess(requestId, { devices: await listDevices(userId, deviceId, tokenVersion),
      otherDeviceVerificationExpiresAt: readDeviceVerification(req, identity) }))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/devices/:id/revoke', async (req, res) => {
  const requestId = createRequestId()
  try {
    const identity = requireDeviceIdentity(req)
    const { userId, deviceId, tokenVersion } = identity
    const { password } = parseBody(z.object({ password: z.string().min(1).max(1024).optional() }), req.body, '请输入当前密码。')
    if (password === undefined && !req.is('application/json')) throw new DataAccessError(415, 'VALIDATION_ERROR', '请通过设备管理确认退出。')
    if (password !== undefined && !consumePasswordAttempt('device:' + userId)) throw new DataAccessError(429, 'RATE_LIMITED', '尝试次数过多，请稍后再试。')
    const verifiedUntil = readDeviceVerification(req, identity)
    const result = await removeDevice(userId, deviceId, req.params.id, tokenVersion, password, verifiedUntil)
    if (!result.signedOutCurrent) {
      void observeOtherDeviceRemoval(req, identity).catch(() => { /* Optional observation cannot block revocation. */ })
    }
    if (result.signedOutCurrent) clearSession(res)
    res.json(buildSuccess(requestId, result.signedOutCurrent ? result : { ...result,
      otherDeviceVerificationExpiresAt: verifiedUntil ?? issueDeviceVerification(res, identity) }))
  } catch (error) { sendRouteError(res, requestId, error) }
})

router.post('/logout', async (req: Request, res: Response): Promise<void> => {
  const requestId = createRequestId()

  try {
    const userId = getSessionUserId(req)
    if (userId) {
      await revokeCurrentDevice(req)
    }
  } catch (error) {
    sendRouteError(res, requestId, error)
    return
  }
  clearSession(res)
  res.status(200).json(buildSuccess(requestId, { ok: true }))
})

export default router
