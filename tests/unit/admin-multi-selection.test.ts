import { describe, expect, it } from 'vitest'
import { querySelection, matchesSelection } from '../../shared/contracts/admin-filter'
import { adminCreditBatchSelectionSchema } from '../../shared/contracts/admin-credit-batch'
import { adminEmailSelectionSchema } from '../../shared/contracts/admin-email'
import { adminOperationCallsQuerySchema, adminOperationRunsQuerySchema } from '../../shared/contracts/admin-operations'
import { planOrder } from '../../shared/membership'
import { adminCreditAccountFilters } from '../../api/lib/admin-credit-accounts'
import { emailCandidateWhere } from '../../api/lib/admin-email-audience'

describe('admin categorical selections', () => {
  const now = new Date('2026-11-01T00:00:00Z')
  const plans = querySelection(planOrder)
  it('keeps a single URL value and rejects invalid selections instead of broadening a batch', () => {
    expect(plans.parse('free')).toEqual('free')
    expect(plans.parse('free,pro149,ultra')).toEqual(['free','pro149','ultra'])
    for (const invalid of ['free,','free,other','free,free','',',plus']) {
      expect(plans.safeParse(invalid).success).toBe(false)
    }
  })
  it('retains all filtered plans and excluded accounts in batch selection', () => {
    const selection = adminCreditBatchSelectionSchema.parse({
      kind: 'filtered', plan: ['pro149','ultra'], search: 'author', excludedUserIds: ['skip'],
    })
    if (selection.kind !== 'filtered') throw Error('expected a filtered selection')
    expect(selection.excludedUserIds).toEqual(['skip'])
    const filters = adminCreditAccountFilters(selection.search,selection.plan,{},now)
    expect(filters[1].values).toEqual(['pro149','ultra'])
    expect(filters[1].sql).toContain(' IN ')
    expect(filters[0].values).toContain('%author%')
  })
  it('unions matching roles and plans, retaining the eligibility predicate', () => {
    const selection = adminEmailSelectionSchema.parse({ mode: 'filter', filters: {
      role:['user','author'],plan:['free','pro69'],tester:'effective',
    }})
    const where = emailCandidateWhere(selection,now)
    expect(where.role).toEqual({in:['user','author']})
    expect(where.AND).toHaveLength(2)
    expect(Array.isArray(where.AND) && where.AND[1].OR).toHaveLength(2)
    expect(adminEmailSelectionSchema.safeParse({mode:'filter',filters:{role:[]}}).success).toBe(false)
  })
  it('distinguishes an unfiltered list from partial string matches', () => {
    expect(matchesSelection('all','draft')).toBe(true)
    expect(matchesSelection('draft,published','published')).toBe(true)
    expect(matchesSelection('draft,published','publish')).toBe(false)
  })
  it('accepts multiple operation statuses and categories, rejecting unknown choices', () => {
    expect(adminOperationCallsQuerySchema.parse({status:'cancelled,failed',errorCategory:'known_failure,cancelled'}).errorCategory).toEqual(['known_failure','cancelled'])
    expect(adminOperationRunsQuerySchema.parse({status:'paused,completed'}).status).toEqual(['paused','completed'])
    expect(adminOperationRunsQuerySchema.safeParse({status:'paused,bogus'}).success).toBe(false)
  })
})
