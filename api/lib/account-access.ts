import type { Prisma } from '@prisma/client'
import type { Request, RequestHandler } from 'express'
import { accountEmailAuthEnabled, requiresStudioPhoneVerification } from './account-email-auth-scope.js'
import { hasStudioPhoneVerificationCapability, selectAppRelease } from './app-releases.js'
import { getPublicSessionUserId, getSessionUserId, sessionMissingLegacyEmail } from './auth-session.js'
import { createRequestId } from './http.js'
import { DataAccessError, prisma } from './prisma.js'
import { sendRouteError } from './route-error.js'

export function accountAccessError(phoneVerificationRequired: boolean, studio: boolean) {
  if (studio && phoneVerificationRequired) return new DataAccessError(403, 'AUTH_PHONE_VERIFICATION_REQUIRED', '验证手机号后即可使用墨域写作助手。')
}

async function requiresEmailBinding(req: Request) {
  if (!sessionMissingLegacyEmail(req) || !accountEmailAuthEnabled()) return false
  const selection = await selectAppRelease(req)
  return selection.release?.capabilities.includes('legacyEmailBinding') === true
}

export async function assertLegacyEmailBound(req: Request) {
  if (await requiresEmailBinding(req)) throw emailBindingRequired()
}

function emailBindingRequired() {
  return new DataAccessError(403, 'AUTH_EMAIL_BIND_REQUIRED', '请先绑定邮箱。')
}

export async function assertStudioAccountAccess(userId: string, legacyEnabled = accountEmailAuthEnabled(), db?: Prisma.TransactionClient) {
  const [user, strict] = await Promise.all([readAccountAccess(userId, db), hasStudioPhoneVerificationCapability(userId, db)])
  const error = accountAccessError(requiresStudioPhoneVerification(user, strict || legacyEnabled), true)
  if (error) throw error
}

async function readAccountAccess(userId: string, db: Prisma.TransactionClient = prisma) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      role: true, isSuperAdmin: true, bannedAt: true, emailVerifiedAt: true, phoneVerifiedAt: true,
      phone: true, accountSetupStep: true, accountSetupFinishedAt: true,
    },
  })
  if (!user) throw new DataAccessError(401, 'AUTH_INVALID_SESSION', '登录状态已失效，请重新登录。')
  return user
}

function isLegacyStudioAccountRoute(path: string, method: string) {
  if (/^\/(?:agent|changesets)(?:\/|$)/.test(path)) return true
  if (/^\/credits\/tasks(?:\/|$)/.test(path)) return true
  if (/^\/ai\/(?:cover-prompt|cover-image|outline|chapter-assist)$/.test(path)) return true
  if (!/^\/novels(?:\/|$)/.test(path)) return false
  if (/^\/novels\/[^/]+\/(?:studio|structure|volumes|chapters|changesets|imports)(?:\/|$)/.test(path)) return true
  return !['GET', 'HEAD'].includes(method) && !/^\/novels\/[^/]+\/favorite$/.test(path)
}

export function isStudioAccountRoute(path: string, method: string) {
  if (/^\/ai\/(?:cover-prompt|cover-image|outline|chapter-assist)$/.test(path)) return true
  if (/^\/credits\/models(?:\/[^/]+)?$/.test(path)) return method === 'POST' || method === 'PATCH'
  if (!path.startsWith('/agent/')) return false
  if (/^\/agent\/(?:novels\/[^/]+\/(?:memory-review|memory-graph|memory-sets|memories)|memory|personalization\/memories)(?:\/|$)/.test(path)) return true
  if (/^\/agent\/sessions\/[^/]+\/(?:context-state|context-detail)$/.test(path)) return true
  if (method === 'GET' || method === 'HEAD' || method === 'DELETE') return false
  return [
    /^\/agent\/runs(?:$|\/[^/]+\/(?:approvals|questions|continue)$)/,
    /^\/agent\/(?:queue|goals|subtasks|eval-comparisons|attachments|personalization\/rules\/interpret)$/,
    /^\/agent\/schedules(?:\/|$)/,
    /^\/agent\/sessions\/[^/]+\/(?:queue|compact|goals|runs\/[^/]+\/next-prompt)(?:\/|$)/,
    /^\/agent\/novels\/[^/]+\/(?:style-profile|skills\/[^/]+\/test)$/,
  ].some(route => route.test(path))
}

export const accountAccessGuard: RequestHandler = async (req, res, next) => {
  if (req.method === 'OPTIONS') return next()
  const path = req.path.toLowerCase().replace(/\/$/, '')
  const studio = isStudioAccountRoute(path, req.method)
  try {
    const read = req.method === 'GET' || req.method === 'HEAD'
    const publicRead = read && ['/health', '/meta', '/site-content', '/credits/public-policy'].includes(path)
    const authFlow = /^\/auth(?:\/|$)/.test(path) && !/^\/auth\/account(?:\/|$)/.test(path)
    const recoveryPath = authFlow || /^\/auth\/account\/(?:email|password(?:\/send-code)?)$/.test(path)
      || /^\/(?:admin|local-model-connector)(?:\/|$)/.test(path) || path === '/feedback'
    if (!publicRead && !recoveryPath && await requiresEmailBinding(req)) {
      if (!read || (path !== '/users/me' && path !== '/home')) throw emailBindingRequired()
      res.locals.emailBindingRequired = true
    }
    const novel = /^\/novels(?:\/|$)/.test(path)
    const legacyStudio = isLegacyStudioAccountRoute(path, req.method)
    if (!studio && !legacyStudio && !novel) return next()

    const userId = getPublicSessionUserId(req)
    const strict = userId !== null && await hasStudioPhoneVerificationCapability(userId)
    const protectedRoute = strict ? studio : legacyStudio
    const legacyEnabled = accountEmailAuthEnabled()
    if (protectedRoute || (!strict && legacyEnabled && novel)) getSessionUserId(req)
    if (userId && (protectedRoute || (!strict && novel))) {
      const user = await readAccountAccess(userId)
      const required = requiresStudioPhoneVerification(user, strict || legacyEnabled)
      const error = accountAccessError(required, protectedRoute)
      if (error) throw error
      res.locals.allowStudioOwnerAccess = !required
    } else if (strict && novel) {
      res.locals.allowStudioOwnerAccess = true
    }
    next()
  } catch (error) {
    sendRouteError(res, createRequestId(), error)
  }
}
