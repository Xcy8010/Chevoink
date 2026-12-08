import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { legalConsentSchema } from '../../shared/contracts/site-content.js'
import { accountEmailAuthEnabled, accountEmailAuthPreview, assertPreviewEmailAllowed, assertPreviewSmsSendAllowed } from '../lib/account-email-auth-scope.js'
import { verifyAuthCaptchaChallenge } from '../lib/auth-captcha.js'
import { createSession, requireDeviceIdentity, requireSessionUserId, requireVersionedSessionIdentity } from '../lib/auth-session.js'
import {
  accountIdentity, accountPasswordIdentity, advanceAccountSetupData, bindAccountEmailData, bindAccountPhoneData,
  canSendBindingEmail, canSendBindingPhone, canSendRegistrationEmail, findAccountByIdentity, goBackAccountSetupData,
  loginAccountEmailCodeData, registerEmailUserData, setInitialAccountPasswordData, updateAccountPasswordWithCode,
  updateAccountPasswordWithOldPassword,
} from '../lib/data-access.js'
import { sendAccountEmailCode } from '../lib/email-verification.js'
import { buildSuccess, createRequestId } from '../lib/http.js'
import { parseBody } from '../lib/parse-body.js'
import { normalizeAccountPhoneNumber } from '../lib/phone.js'
import { DataAccessError } from '../lib/prisma.js'
import { sendRouteError } from '../lib/route-error.js'
import { sendAuthSmsCode } from '../lib/sms-service.js'

const email = z.string().trim().email().max(254).transform(value => value.toLowerCase())
const identifier = z.string().trim().min(1).max(254)
const password = z.string().trim().min(6).max(128)
const code = z.string().trim().regex(/^\d{4,8}$/)
const emailCode = z.string().trim().regex(/^\d{6}$/)
const phone = z.string().trim().min(1).max(32).transform(normalizeAccountPhoneNumber)
const channel = z.enum(['email', 'sms'])
const captcha = {
  captchaId: z.string().trim().min(1).max(64),
  captchaAnswer: z.string().trim().min(1).max(16),
}

function checkCaptcha(body: { captchaId: string; captchaAnswer: string }) {
  verifyAuthCaptchaChallenge(body.captchaId, body.captchaAnswer)
}

export function accountAuthRoutes(consumeCodeIpQuota: (ip: string) => boolean, consumePasswordAttempt: (ip: string) => boolean) {
  const router = Router()
  router.get('/options', (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Vary', 'Cookie, Authorization')
    res.json(buildSuccess(createRequestId(), { emailAuthEnabled: accountEmailAuthEnabled() }))
  })

  function post<T extends z.ZodTypeAny>(
    path: string, schema: T,
    handler: (body: z.output<T>, req: Request, res: Response) => Promise<unknown>,
    status = 200,
  ) {
    router.post(path, async (req, res) => {
      const requestId = createRequestId()
      try {
        if (!accountEmailAuthEnabled() && !path.startsWith('/account/phone')) throw new DataAccessError(404, 'AUTH_FEATURE_DISABLED', '此认证方式暂未启用。')
        const body = parseBody(schema, req.body, '请检查填写的信息和验证码。')
        res.status(status).json(buildSuccess(requestId, await handler(body, req, res)))
      } catch (error) {
        sendRouteError(res, requestId, error)
      }
    })
  }

  function sendSms(req: Request, phone: string, purpose: 'reset_password' | 'change_password' | 'bind_phone', userId: string | null, deliver: boolean) {
    if (!consumeCodeIpQuota(req.ip ?? 'unknown')) {
      throw new DataAccessError(429, 'RATE_LIMITED', '验证码请求过于频繁，请稍后再试。')
    }
    return sendAuthSmsCode({ phone, purpose, account: { userId, deliver } })
  }

  // The login prompt checks the identity without reserving or sending a code.
  post('/login/code-check', z.object({ identifier, intent: z.enum(['login', 'register']).default('login') }), async (body, req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    const identity = accountIdentity(body.identifier)
    if ('email' in identity) assertPreviewEmailAllowed(identity.email)
    else assertPreviewSmsSendAllowed()
    if (!consumeCodeIpQuota('login-code-check:' + (req.ip ?? 'unknown'))) {
      throw new DataAccessError(429, 'RATE_LIMITED', '验证码请求过于频繁，请稍后再试。')
    }

    // Keep the approved preview recipient isolated from public account discovery.
    const registering = body.intent === 'register'
    if (accountEmailAuthPreview()) return registering ? { ok: true, next: 'register' } : { ok: true }
    if ('phone' in identity) {
      if (!await findAccountByIdentity(identity)) {
        throw new DataAccessError(404, 'AUTH_PHONE_NOT_BOUND', '当前手机号未绑定任何账号。')
      }
    } else {
      if (await canSendRegistrationEmail(identity.email)) {
        if (registering) return { ok: true, next: 'register' }
        throw new DataAccessError(404, 'AUTH_EMAIL_NOT_REGISTERED', '当前邮箱未创建账户。')
      }
      if (registering && !await findAccountByIdentity(identity)) {
        throw new DataAccessError(409, 'AUTH_EMAIL_UNAVAILABLE', '此邮箱尚不能用于验证码登录，请使用已验证的邮箱或已绑定手机号登录。')
      }
    }
    return registering ? { ok: true, next: 'login' } : { ok: true }
  })

  post('/email/send-code', z.object({ email, purpose: z.enum(['register', 'login', 'bind']), ...captcha }), async (body, req) => {
    assertPreviewEmailAllowed(body.email)
    checkCaptcha(body)
    const address = body.email
    const purpose = body.purpose
    const requester = req.ip ?? 'unknown'
    if (purpose === 'bind') {
      const userId = requireSessionUserId(req)
      return sendAccountEmailCode({ email: address, purpose, userId }, requester, await canSendBindingEmail(userId, address))
    }
    if (purpose === 'register') {
      return sendAccountEmailCode({ email: address, purpose, userId: null }, requester, await canSendRegistrationEmail(address))
    }
    if (!consumeCodeIpQuota('email-login:' + requester)) {
      throw new DataAccessError(429, 'RATE_LIMITED', '验证码请求过于频繁，请稍后再试。')
    }
    const account = await findAccountByIdentity({ email: address })
    if (!account && !accountEmailAuthPreview() && await canSendRegistrationEmail(address)) {
      throw new DataAccessError(404, 'AUTH_EMAIL_NOT_REGISTERED', '当前邮箱未创建账户。')
    }
    return sendAccountEmailCode({ email: address, purpose, userId: account?.id ?? null }, requester, Boolean(account && !account.bannedAt))
  })

  post('/email/register', z.object({
    email, code: emailCode, legalConsent: legalConsentSchema, referralCode: z.string().trim().max(24).optional(),
  }), async (body, _req, res) => {
    assertPreviewEmailAllowed(body.email)
    const user = await registerEmailUserData(body)
    return { user, tokens: await createSession(user.id, res, undefined, 'interactive') }
  }, 201)

  post('/email/login', z.object({ email, code: emailCode }), async (body, _req, res) => {
    assertPreviewEmailAllowed(body.email)
    const { user, tokenVersion } = await loginAccountEmailCodeData(body.email, body.code)
    return { user, tokens: await createSession(user.id, res, tokenVersion, 'interactive') }
  })

  post('/account/email', z.object({ email, code: emailCode }), async (body, req) => ({
    user: await bindAccountEmailData(requireSessionUserId(req), body.email, body.code),
  }))

  post('/account/phone/send-code', z.object({ phone, ...captcha }), async (body, req) => {
    checkCaptcha(body)
    const userId = requireSessionUserId(req)
    return sendSms(req, body.phone, 'bind_phone', userId, await canSendBindingPhone(userId, body.phone))
  })

  post('/account/phone', z.object({ phone, code }), async (body, req) => ({
    user: await bindAccountPhoneData(requireSessionUserId(req), body.phone, body.code),
  }))

  post('/reset/send-code', z.object({ identifier, ...captcha }), async (body, req) => {
    checkCaptcha(body)
    const identity = accountIdentity(body.identifier)
    if ('email' in identity) assertPreviewEmailAllowed(identity.email)
    const account = await findAccountByIdentity(identity, true)
    const userId = account?.id ?? null
    const deliver = Boolean(account && !account.bannedAt)
    if ('email' in identity) return sendAccountEmailCode({ ...identity, purpose: 'reset_password', userId }, req.ip ?? 'unknown', deliver)
    return sendSms(req, identity.phone, 'reset_password', userId, deliver)
  })

  post('/reset', z.object({ identifier, code, password }), async (body) => {
    await updateAccountPasswordWithCode(accountIdentity(body.identifier), 'reset_password', body.code, body.password)
    return { ok: true }
  })

  post('/account/password/send-code', z.object({ channel, ...captcha }), async (body, req) => {
    checkCaptcha(body)
    const userId = requireSessionUserId(req)
    const identity = await accountPasswordIdentity(userId, body.channel)
    if ('email' in identity) return sendAccountEmailCode({ ...identity, purpose: 'change_password', userId }, req.ip ?? 'unknown', true)
    return sendSms(req, identity.phone, 'change_password', userId, true)
  })

  post('/account/password', z.union([
    z.object({ oldPassword: z.string().min(1).max(1024), password }).strict(),
    z.object({ channel, code, password }),
  ]), async (body, req, res) => {
    let result
    if ('oldPassword' in body) {
      const session = requireDeviceIdentity(req)
      if (!consumePasswordAttempt('change-password:' + session.userId)) throw new DataAccessError(429, 'RATE_LIMITED', '密码尝试过于频繁，请稍后再试。')
      result = await updateAccountPasswordWithOldPassword(session.userId, session.tokenVersion, body.oldPassword, body.password)
    } else {
      const userId = requireSessionUserId(req)
      const identity = await accountPasswordIdentity(userId, body.channel)
      result = await updateAccountPasswordWithCode(identity, 'change_password', body.code, body.password, userId)
    }
    const { user, tokenVersion } = result
    return { user, tokens: await createSession(user.id, res, tokenVersion) }
  })

  post('/account/setup/password', z.object({ password }).strict(), async (body, req, res) => {
    if (!req.is('application/json')) throw new DataAccessError(415, 'VALIDATION_ERROR', '请通过设置表单提交密码。')
    const session = requireVersionedSessionIdentity(req)
    const result = await setInitialAccountPasswordData(session.userId, session.tokenVersion, body.password)
    return { user: result.user, tokens: await createSession(result.user.id, res, result.tokenVersion) }
  })

  post('/account/setup/back', z.object({ step: z.union([z.literal(2), z.literal(3)]) }), async (body, req) => {
    if (!req.is('application/json')) throw new DataAccessError(415, 'VALIDATION_ERROR', '请通过设置表单返回上一步。')
    const session = requireVersionedSessionIdentity(req)
    return { user: await goBackAccountSetupData(session.userId, session.tokenVersion, body.step) }
  })

  post('/account/setup', z.object({
    step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    skip: z.boolean(),
  }), async (body, req) => ({
    user: await advanceAccountSetupData(requireSessionUserId(req), body.step, body.skip),
  }))

  return router
}
