import { expect, it } from 'vitest'
import { publicAuthorPlan, toComment } from '../../api/lib/data/internal'
import { planFamily, planFamilyLabels } from '../../shared/membership'

it.each(['pro69', 'pro149', 'pro299'] as const)('shows only Pro for %s', membershipPlan => {
  const creditAccount = { membershipPlan, subscriptionEndsAt: new Date(Date.now() + 60_000) }
  expect(planFamilyLabels[planFamily(membershipPlan)]).toBe('Pro')
  const comment = toComment({
    id: '1', targetType: 'post', targetId: '2', content: 'test', auditStatus: 'approved',
    author: { id: '3', nickname: '作者', creditAccount },
  })
  expect(comment.author).toEqual({ id: '3', nickname: '作者', avatarUrl: null, publicPlan: 'pro' })
})

it('distinguishes missing data, Free, a renewal and expiration', () => {
  expect(publicAuthorPlan({})).toBeUndefined()
  expect(publicAuthorPlan({ creditAccount: null })).toBe('free')
  const creditAccount = {
    membershipPlan: 'ultra', subscriptionEndsAt: new Date(2000),
    pendingMembershipPlan: 'plus', pendingSubscriptionEndsAt: new Date(3000),
  } as const
  expect(publicAuthorPlan({ creditAccount }, new Date(1999))).toBe('ultra')
  expect(publicAuthorPlan({ creditAccount }, new Date(2000))).toBe('plus')
  expect(publicAuthorPlan({ creditAccount }, new Date(3000))).toBe('free')
})
