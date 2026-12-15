import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ count: vi.fn(), findMany: vi.fn(), findPolicy: vi.fn() }))

/** 状态筛选落在 prisma.user.count/findMany 的 where 构造上：替换为桩，保留其余真实导出 */
vi.mock('../../api/lib/prisma.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/lib/prisma.js')>()
  return {
    ...actual,
    prisma: { ...actual.prisma, user: { count: mocks.count, findMany: mocks.findMany }, creditSystemSetting: { findUnique: mocks.findPolicy } },
  }
})

import { listAdminUsersData } from '../../api/lib/data/admin.js'

const NOW = 1_789_000_000_000
const FIVE_MINUTES_MS = 5 * 60 * 1000

function baseRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user_1',
    nickname: '顾云',
    avatarUrl: null,
    phone: '13800000000',
    email: null,
    role: 'user',
    isSuperAdmin: false,
    testerEntitlement: null,
    bannedAt: null,
    createdAt: new Date(NOW - 86_400_000),
    lastActiveAt: new Date(NOW - 60_000),
    novelCount: 1,
    postCount: 2,
    followerCount: 3,
    ...overrides,
  }
}

function capturedWhere(): Record<string, unknown> {
  return (mocks.count.mock.calls[0][0] as { where: Record<string, unknown> }).where
}

beforeEach(() => {
  mocks.count.mockReset().mockResolvedValue(0)
  mocks.findMany.mockReset().mockResolvedValue([])
  mocks.findPolicy.mockReset().mockResolvedValue(null)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('listAdminUsersData 状态筛选（在线/封禁）', () => {
  it('在线：where 收窄为「未封禁 + 5 分钟窗口」，行内 isOnline 与窗口判定一致', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    mocks.count.mockResolvedValue(2)
    mocks.findMany.mockResolvedValue([
      baseRecord({ id: 'online_user' }),
      baseRecord({ id: 'stale_user', lastActiveAt: new Date(NOW - 6 * 60 * 1000) }),
    ])

    const payload = await listAdminUsersData({ online: true, page: 1, pageSize: 20 })

    const where = capturedWhere()
    expect(where.bannedAt).toBeNull()
    expect((where.lastActiveAt as { gte: Date }).gte.getTime()).toBe(NOW - FIVE_MINUTES_MS)
    expect(payload.items.map((item) => item.isOnline)).toEqual([true, false])
  })

  it('默认不带状态筛选时不施加任何额外条件（列表行为保持不变）', async () => {
    await listAdminUsersData({ page: 1, pageSize: 20 })

    const where = capturedWhere()
    expect(where.bannedAt).toBeUndefined()
    expect(where.lastActiveAt).toBeUndefined()
  })

  it('封禁筛选纳入旧封禁及当前全平台限制，不下发在线条件', async () => {
    await listAdminUsersData({ banned: true, page: 1, pageSize: 20 })

    const where = capturedWhere()
    expect(where.AND).toEqual([{ OR: [{ bannedAt: { not:null } }, { accountRestrictions: { some:{scope:'platform',revokedAt:null,OR:[{expiresAt:null},{expiresAt:{gt:expect.any(Date)}}]} } }] }])
    expect(where.lastActiveAt).toBeUndefined()
  })
})

it('shares ID/nickname/phone/email search while retaining role, status, sorting and pagination', async () => {
  await listAdminUsersData({ search: '  user_1  ', role: 'user', banned: false, page: 3, pageSize: 10 })
  expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { OR: [
      { id: { contains: 'user_1', mode: 'insensitive' } }, { nickname: { contains: 'user_1', mode: 'insensitive' } },
      { phone: { contains: 'user_1' } }, { email: { contains: 'user_1', mode: 'insensitive' } },
    ], role: 'user', bannedAt: null, accountRestrictions:{none:expect.objectContaining({scope:'platform',revokedAt:null})} }, orderBy: { createdAt: 'desc' }, skip: 20, take: 10,
  }))
})

it('filters active and scheduled plan terms alongside account status and projects beta calendar days', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const expires = new Date(NOW + 86_400_000)
  const starts = new Date(NOW - 86_400_000)
  mocks.findPolicy.mockResolvedValue({ formalMembershipAt: new Date(NOW) })
  mocks.findMany.mockResolvedValue([baseRecord({ createdAt: starts, creditAccount: {
    membershipPlan: 'pro149', subscriptionEndsAt: new Date(NOW), pendingMembershipPlan: 'plus', pendingSubscriptionEndsAt: expires,
  } })])
  const result = await listAdminUsersData({ plan: 'plus', online: true, page: 1, pageSize: 20 })
  expect(capturedWhere()).toMatchObject({ bannedAt: null, AND: [{ OR: [
    { creditAccount: { membershipPlan: 'plus', subscriptionEndsAt: { gt: new Date(NOW) } } },
    { creditAccount: { pendingMembershipPlan: 'plus', subscriptionEndsAt: { lte: new Date(NOW) },
      pendingSubscriptionEndsAt: { gt: new Date(NOW) } } },
  ] }] })
  expect(result.items[0].membership).toEqual({ plan: 'plus', remainingDays: 1, betaDays: 2 })
})

it('combines multiple plans, roles and statuses before counting and paging', async () => {
  await listAdminUsersData({
    role: ['user', 'author'], status: ['true', 'online'], plan: ['plus', 'pro69'],
    search: 'river', activeWithinDays: 7, page: 2, pageSize: 10,
  })
  const where = capturedWhere()
  expect(where).toMatchObject({
    role: { in: ['user', 'author'] }, lastActiveAt: { gte: expect.any(Date) },
    OR: expect.arrayContaining([{ nickname: { contains: 'river', mode: 'insensitive' } }]),
    AND: [
      { OR: [{ bannedAt: { not: null } }, { accountRestrictions: { some: { scope: 'platform' } } },
        { lastActiveAt: { gte: expect.any(Date) } }] },
      { OR: ['plus', 'pro69'].map(plan => ({ OR: expect.arrayContaining([
        expect.objectContaining({ creditAccount: expect.objectContaining({ membershipPlan: plan }) }),
      ]) })) },
    ],
  })
  expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where, skip: 10, take: 10 }))
})

it('keeps online users within normal and combines normal with restricted as all users', async () => {
  await listAdminUsersData({ status: ['false', 'online'], page: 1, pageSize: 10 })
  expect(capturedWhere()).toMatchObject({ bannedAt: null, accountRestrictions: { none: { scope: 'platform' } } })
  expect(capturedWhere().lastActiveAt).toBeUndefined()
  mocks.count.mockClear()
  await listAdminUsersData({ status: ['true', 'false'], page: 1, pageSize: 10 })
  expect(capturedWhere()).toEqual({})
})
