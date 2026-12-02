import { describe, expect, it } from 'vitest'
import { accountAccessError, isStudioAccountRoute } from '../../api/lib/account-access.js'
import { requiresStudioPhoneVerification } from '../../api/lib/account-email-auth-scope.js'
import { toUser } from '../../api/lib/data/internal.js'
import { env } from '../../api/config/env.js'

describe('account access', () => {
  it.each([
    ['/agent/runs', 'POST'], ['/agent/runs/id/continue', 'POST'], ['/agent/queue', 'POST'],
    ['/agent/novels/id/memory-graph', 'GET'], ['/agent/novels/id/memories', 'GET'],
    ['/agent/sessions/id/context-detail', 'GET'], ['/agent/personalization/memories', 'GET'],
    ['/agent/sessions/id/compact', 'POST'], ['/agent/novels/id/skills/id/test', 'POST'],
    ['/ai/cover-image', 'POST'], ['/credits/models/id', 'PATCH'], ['/credits/models', 'POST'],
  ])('identifies protected studio route %s %s', (path, method) => {
    expect(isStudioAccountRoute(path, method)).toBe(true)
  })

  it.each([
    ['/agent/sessions', 'GET'], ['/agent/sessions', 'POST'], ['/changesets/id', 'GET'],
    ['/novels/id/studio', 'GET'], ['/novels/id/chapters/id', 'GET'], ['/novels/id/volumes', 'POST'],
    ['/novels/id', 'PATCH'], ['/agent/runs/id/stop', 'POST'], ['/agent/plans', 'POST'],
    ['/novels/id/detail', 'GET'], ['/novels/id/reader/chapter', 'GET'],
    ['/novels/id/favorite', 'POST'], ['/novels/exports/token', 'GET'],
    ['/ai/tts/synthesize', 'POST'], ['/users/me/profile', 'PATCH'], ['/feedback', 'POST'],
  ])('leaves non-studio route %s %s available to phone-skipped users', (path, method) => {
    expect(isStudioAccountRoute(path, method)).toBe(false)
  })

  it('requires a verified phone for the studio', () => {
    expect(accountAccessError(true, true)?.code).toBe('AUTH_PHONE_VERIFICATION_REQUIRED')
    expect(accountAccessError(true, false)).toBeUndefined()
    expect(accountAccessError(false, true)).toBeUndefined()
  })

  it('preserves the stable phone policy outside the email rollout', () => {
    for (const role of ['admin', 'user']) {
      const account = { role, isSuperAdmin: true, phone: '+8613900000021', phoneVerifiedAt: null }
      expect(requiresStudioPhoneVerification(account, false)).toBe(false)
      expect(requiresStudioPhoneVerification(account, true)).toBe(true)
      expect(requiresStudioPhoneVerification({ ...account, phoneVerifiedAt: new Date() }, true)).toBe(false)
    }
    expect(requiresStudioPhoneVerification({ role: 'admin', isSuperAdmin: true, bannedAt: null }, true)).toBe(false)
  })

  it('keeps contact information and verification state private', () => {
    const previous = env.accountEmailAuthEnabled
    env.accountEmailAuthEnabled = true
    try {
      const record = {
        id: 'fixture', nickname: '书友', role: 'user' as const, isAuthor: false,
        email: 'private@example.test', phone: '+8613900000021', passwordHash: 'unset:test',
        emailVerifiedAt: new Date(), phoneVerifiedAt: null, accountSetupStep: 2,
      }
      expect(toUser(record)).toMatchObject({
        email: 'private@example.test', emailVerified: true, phoneVerified: false, studioPhoneVerificationRequired: true, accountSetupStep: 2,
      })
      const profile = toUser(record, { publicProfile: true })
      expect(profile).toMatchObject({ email: null, phone: null })
      expect(profile).not.toHaveProperty('accountSetupStep')
      expect(profile).not.toHaveProperty('emailVerified')
      expect(profile).not.toHaveProperty('studioPhoneVerificationRequired')
    } finally {
      env.accountEmailAuthEnabled = previous
    }
  })
})
