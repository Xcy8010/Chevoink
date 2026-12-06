// @vitest-environment jsdom
import type { MembershipWindow, Prisma } from '@prisma/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { getCreditDisplaySummary } from '../../api/lib/credits'
import { applyVerifiedMembershipPurchase } from '../../api/lib/membership-purchases'
import AccountPlanPage from '../../src/features/account/AccountPlanPage'

const fixture = vi.hoisted(() => {
  const account = {
    userId: 'renewal-user',
    membershipPlan: 'plus',
    subscriptionAnchorDay: 31,
    subscriptionStartedAt: null as Date | null,
    subscriptionEndsAt: null as Date | null,
    pendingMembershipPlan: null as 'plus' | null,
    pendingSubscriptionEndsAt: null as Date | null,
    dailyAllowanceMilli: 0,
    dailyUsedMilli: 0,
    bonusBalanceMilli: 0,
    packBalanceMilli: 0,
  }
  const setting = {
    formalMembershipAt: new Date('2026-12-05T00:00:00+08:00'),
    resetHourUtc8: 0,
  }
  const tx = {
    creditAccount: {
      findUnique: vi.fn(async () => account),
      upsert: vi.fn(async () => account),
      update: vi.fn(async ({ data }) => Object.assign(account, data)),
    },
    creditResetCard: { findMany: vi.fn(async () => []) },
    membershipWindow: { findFirst: vi.fn<(query: Prisma.MembershipWindowFindFirstArgs) => Promise<MembershipWindow | null>>(async () => null) },
    billingPayment: { findUnique: vi.fn(async () => null), create: vi.fn() },
    creditLedgerEntry: { findUnique: vi.fn(async () => null), create: vi.fn() },
    user: { findFirst: vi.fn(async () => null) },
    $queryRaw: vi.fn(async () => []),
  }
  return { account, setting, tx }
})

vi.mock('../../api/lib/credit-policy.js', () => ({
  creditTransaction: (run: (tx: typeof fixture.tx) => unknown) => run(fixture.tx),
  lockCreditPolicy: async () => fixture.setting,
}))
vi.mock('../../api/lib/prisma.js', async (importOriginal) => ({
  DataAccessError: (await importOriginal<typeof import('../../api/lib/prisma.js')>()).DataAccessError,
  prisma: {
    aiModelConfig: { findMany: async () => [] },
    creditRateCard: { findMany: async () => [] },
  },
}))
vi.mock('../../src/features/account/AccountLayout', () => ({ default: () => null }))
vi.mock('../../src/features/account/credits-api', () => ({
  fetchCreditSummary: () => getCreditDisplaySummary(fixture.account.userId),
}))
vi.mock('../../src/store/useShellStore', () => ({
  useShellStore: (select: (state: unknown) => unknown) => select({
    sessionUser: { id: fixture.account.userId },
    authStatus: 'authenticated',
  }),
}))

beforeEach(() => {
  Object.assign(fixture.account, {
    membershipPlan: 'plus',
    subscriptionAnchorDay: 31,
    subscriptionStartedAt: new Date('2026-12-31T00:20:00+08:00'),
    subscriptionEndsAt: new Date('2027-01-31T00:20:00+08:00'),
    pendingMembershipPlan: null,
    pendingSubscriptionEndsAt: null,
  })
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function renderCheckout(product: 'plus' | 'pro69' | 'wechat_test' | 'wechat_jsapi_test') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/checkout?product=' + product]}>
        <AccountPlanPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return () => {
    view.unmount()
    client.clear()
  }
}

it.each(['wechat_test', 'wechat_jsapi_test'] as const)('closes the %s checkout while keeping the bill history link', product => {
  const close = renderCheckout(product)
  expect(screen.getByText('微信实测入口已关闭。')).toBeTruthy()
  expect(screen.getByRole('link', { name: '我的账单' }).getAttribute('href')).toBe('/account/billing')
  expect(screen.queryByRole('button', { name: /实测|购买/ })).toBeNull()
  close()
})

it('shows the exact date that three early renewals will settle at in Beijing time', async () => {
  const paidAt = new Date('2027-01-05T10:00:00+08:00')
  vi.setSystemTime(paidAt)

  let previous = '2027/1/31 00:20:00'
  for (const [id, expectedEnd, display, days] of [
    ['renew-1', '2027-03-02T00:20:00+08:00', '2027/3/2 00:20:00', 30],
    ['renew-2', '2027-04-02T00:20:00+08:00', '2027/4/2 00:20:00', 31],
    ['renew-3', '2027-05-02T00:20:00+08:00', '2027/5/2 00:20:00', 30],
  ]) {
    const close = renderCheckout('plus')
    expect((await screen.findByText('当前到期时间')).querySelector('span')?.textContent).toBe(previous)
    expect(screen.getByText('续费后到期').querySelector('span')?.textContent).toBe(display)
    expect(screen.getByText(`套餐续费 · 延长 ${days} 天`)).toBeTruthy()
    const summary = await getCreditDisplaySummary(fixture.account.userId)
    expect(summary.formalMembership?.renewalEndsAt).toBe(new Date(expectedEnd).toISOString())

    await applyVerifiedMembershipPurchase({
      id, kind: 'subscription', plan: 'plus', userId: fixture.account.userId, amountFen: 2900,
      paidAt, channel: 'wechat',
    })
    expect(fixture.account.subscriptionEndsAt?.toISOString()).toBe(summary.formalMembership?.renewalEndsAt)
    expect(fixture.account.subscriptionAnchorDay).toBe(2)
    previous = display
    close()
  }
})

it.each([
  { scenario: 'first purchase', current: 'free', previousEnd: null, product: 'plus', amountFen: 2900 },
  { scenario: 'upgrade', current: 'plus', previousEnd: '2027-02-05T00:20:00+08:00', product: 'pro69', amountFen: 6900 },
  { scenario: 'repurchase after expiry', current: 'plus', previousEnd: '2027-01-30T00:20:00+08:00', product: 'plus', amountFen: 2900 },
] as const)('matches the checkout estimate and settlement for a month-end $scenario', async ({ scenario, current, previousEnd, product, amountFen }) => {
  const paidAt = new Date('2027-01-31T00:20:00+08:00')
  const expectedEnd = new Date('2027-03-02T00:20:00+08:00')
  vi.setSystemTime(paidAt)
  const endsAt = previousEnd ? new Date(previousEnd) : null
  Object.assign(fixture.account, { membershipPlan: current, subscriptionEndsAt: endsAt })

  const close = renderCheckout(product)
  expect((await screen.findByText('预计到期时间')).querySelector('span')?.textContent).toBe('2027/3/2 00:20:00')
  if (scenario === 'upgrade') {
    expect(screen.getByText('升级全款').querySelector('strong')?.textContent).toBe('¥69.00')
    expect(screen.getByText(/已付订阅费不自动抵扣或退回/)).toBeTruthy()
  }
  const summary = await getCreditDisplaySummary(fixture.account.userId)
  expect(summary.formalMembership?.newTermEstimate).toEqual({ startsAt: paidAt.toISOString(), endsAt: expectedEnd.toISOString() })
  expect(summary.plan).toBe(scenario === 'upgrade' ? 'plus' : 'free')

  await applyVerifiedMembershipPurchase({
    id: 'purchase-' + product, kind: 'subscription', plan: product, userId: fixture.account.userId, amountFen, paidAt, channel: 'wechat',
    ...(scenario === 'upgrade' && endsAt ? { upgradeQuote: { from: 'plus', endsAt, amountFen } } : {}),
  })
  expect(fixture.account.subscriptionStartedAt).toEqual(paidAt)
  expect(fixture.account.subscriptionEndsAt?.toISOString()).toBe(summary.formalMembership?.newTermEstimate?.endsAt)
  const settled = await getCreditDisplaySummary(fixture.account.userId)
  expect(settled.formalMembership).toMatchObject({ subscriptionEndsAt: expectedEnd.toISOString(), remainingPercent: 100 })
  close()
})

it('shows review instead of a shorter estimated term for a prepaid upgrade', async () => {
  vi.setSystemTime(new Date('2027-01-31T00:20:00+08:00'))
  fixture.account.subscriptionEndsAt = new Date('2027-04-01T00:20:00+08:00')
  const close = renderCheckout('pro69')
  expect(await screen.findByText(/已预付的期限/)).toBeTruthy()
  expect(screen.queryByText('预计到期时间')).toBeNull()
  close()
})

it('matches downgrade checkout dates to settlement and preserves Pro until Plus starts', async () => {
  const paidAt = new Date('2027-01-05T10:00:00+08:00')
  const startsAt = new Date('2027-01-31T00:20:00+08:00')
  const endsAt = new Date('2027-03-02T00:20:00+08:00')
  const userId = fixture.account.userId
  fixture.account.membershipPlan = 'pro69'
  vi.setSystemTime(paidAt)

  const close = renderCheckout('plus')
  expect((await screen.findByText('当前套餐到期')).querySelector('span')?.textContent).toBe('2027/1/31 00:20:00')
  expect(screen.getByText('Plus 生效时间').querySelector('span')?.textContent).toBe('2027/1/31 00:20:00')
  expect(screen.getByText('Plus 到期时间').querySelector('span')?.textContent).toBe('2027/3/2 00:20:00')
  const preview = (await getCreditDisplaySummary(userId)).formalMembership
  close()

  const purchase = { id: 'downgrade', kind: 'subscription', plan: 'plus', userId, amountFen: 2900, paidAt, channel: 'wechat' } as const
  await applyVerifiedMembershipPurchase(purchase)
  expect(fixture.account.membershipPlan).toBe('pro69')
  expect(fixture.account.subscriptionEndsAt?.toISOString()).toBe(preview?.subscriptionEndsAt)
  expect(fixture.account.pendingMembershipPlan).toBe('plus')
  expect(fixture.account.pendingSubscriptionEndsAt?.toISOString()).toBe(preview?.renewalEndsAt)

  const closeScheduled = renderCheckout('plus')
  expect(await screen.findByText(/下期已安排套餐变更/)).toBeTruthy()
  expect(screen.queryByText('Plus 生效时间')).toBeNull()
  await expect(applyVerifiedMembershipPurchase({ ...purchase, id: 'second-downgrade' }))
    .rejects.toMatchObject({ code: 'MEMBERSHIP_CHANGE_SCHEDULED' })
  closeScheduled()

  vi.setSystemTime(startsAt.getTime() - 1)
  expect((await getCreditDisplaySummary(userId)).plan).toBe('pro69')
  vi.setSystemTime(startsAt)
  const active = await getCreditDisplaySummary(userId)
  expect(active.plan).toBe('plus')
  expect(active.formalMembership).toMatchObject({
    subscriptionEndsAt: endsAt.toISOString(), remainingPercent: 100, scheduledPlanChange: false,
  })
  vi.setSystemTime(endsAt.getTime() - 1)
  expect((await getCreditDisplaySummary(userId)).plan).toBe('plus')
  vi.setSystemTime(endsAt)
  expect((await getCreditDisplaySummary(userId)).plan).toBe('free')
})

it.each([
  { offset: -1_000, retainWeek: true },
  { offset: 0, retainWeek: false },
])('keeps the existing wallet only for a renewal paid before expiry ($offset ms)', async ({ offset, retainWeek }) => {
  const { userId, subscriptionEndsAt } = fixture.account
  const boundary = +subscriptionEndsAt!
  const paidAt = new Date(boundary + offset)
  const startedAt = new Date(boundary - 2 * 86_400_000)
  const oldWeek: MembershipWindow = {
    id: 'old-week', userId, plan: 'plus', startedAt, cycleStartedAt: startedAt, closedAt: null,
    endsAt: new Date(+startedAt + 7 * 86_400_000), allowanceMilli: 550_000, usedMilli: 110_000,
  }
  fixture.tx.membershipWindow.findFirst.mockImplementationOnce(async ({ where }) => {
    const start = where?.startedAt
    const earliest = start && typeof start === 'object' && !(start instanceof Date) ? start.gte : null
    return earliest instanceof Date && oldWeek.startedAt >= earliest ? oldWeek : null
  })
  vi.setSystemTime(boundary + 60_000)
  await applyVerifiedMembershipPurchase({ id: 'renewal-at-boundary', userId, paidAt, channel: 'wechat',
    kind: 'subscription', plan: 'plus', amountFen: 2900 })
  const summary = (await getCreditDisplaySummary(userId)).formalMembership
  expect(summary).toMatchObject({
    remainingPercent: retainWeek ? 80 : 100,
    periodStartedAt: retainWeek ? startedAt.toISOString() : null,
    resetsAt: retainWeek ? oldWeek.endsAt.toISOString() : null,
    awaitingFirstUse: !retainWeek,
  })
})
