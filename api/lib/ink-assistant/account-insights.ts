import type { Prisma } from '@prisma/client'
import { localDate, localTime, periods, usage, type UsageBy } from './usage-insights.js'
import { activeMembershipTerm, isFormalMembership, membershipAllowanceMilli, membershipLabel,
  membershipRemainingPercent, readMembershipWindow } from '../membership-wallet.js'
import { protectedCopy } from './disclosure.js'

export const accountSections = ['profile', 'plan', 'credits', 'usage', 'periods', 'cards', 'resets'] as const
export type AccountSection = typeof accountSections[number]
type Db = Prisma.TransactionClient
export const rangeNames = ['今天', '昨天', '本周', '上周', '本月', '上月', '近7天', '近30天'] as const
export type UsagePeriod = typeof rangeNames[number]
type ProfileField = 'nickname' | 'bio' | 'createdAt'
export type InsightFilter = { usageRanges?: UsagePeriod[]; usageBy?: UsageBy[]; latestUse?: true; profileFields?: ProfileField[] }
const day = 86_400_000
const pageSize = 6

// Even public profile fields are free text. Withhold the entire affected
// field rather than pass through an address, contact, credential or identifier.
export function privateAccountValue(raw: string): boolean {
  const compact = raw.normalize('NFKC').replace(/[\p{Cf}\s]/gu, '')
  return protectedCopy(compact) ||
    /@|https?:|www\.|[<>]|(?:\d[-().+]?){7}|[a-z0-9_-]{20}|sk[-_]|密码|口令|验证码|动态码|校验码|授权码|密钥|令牌|手机号|微信|邮箱|身份证|银行卡|收款|支付|订单|凭据|api[-_]?key|bearer|secret|password|token|userId/iu.test(compact)
}

function publicField(raw: string | null) {
  if (!raw) return '未填写'
  if (privateAccountValue(raw)) return '已隐藏'
  return raw.replace(/[\r\n]+/gu, ' ').slice(0, 200)
}

async function readPlan(db: Db, owner: string, now: Date, selected: Set<AccountSection>, facts: Record<string, unknown>) {
  // getCreditSummary ensures a wallet and can rotate its allowance. A chat
  // read must never create an account, advance a cycle or load model configs.
  const policy = await db.creditSystemSetting.findUnique({ where: { id: 'global' },
    select: { formalMembershipAt: true, publicBetaEnabled: true, dailyAllowanceMilli: true, resetHourUtc8: true } })
  const account = selected.has('credits') ? await db.creditAccount.findUnique({ where: { userId: owner } }) : undefined
  const entitlement = account === undefined ? await db.creditAccount.findUnique({ where: { userId: owner }, select: {
    membershipPlan: true, subscriptionStartedAt: true, subscriptionEndsAt: true, pendingMembershipPlan: true, pendingSubscriptionEndsAt: true,
  } }) : account
  if (!policy || !entitlement) {
    if (selected.has('plan')) facts.当前套餐 = '暂无套餐资料'
    if (selected.has('credits')) facts.创作区额度 = '暂无额度资料'
    return
  }
  const formal = isFormalMembership(policy.formalMembershipAt, now)
  const term = activeMembershipTerm(entitlement, now)
  const name = formal ? membershipLabel(term.plan) : policy.publicBetaEnabled ? '公测版' : '免费版'
  if (selected.has('plan')) {
    const upcoming = !formal || term.pending ? null
      : entitlement.subscriptionStartedAt && entitlement.subscriptionStartedAt > now && entitlement.subscriptionEndsAt
        && entitlement.subscriptionEndsAt > entitlement.subscriptionStartedAt
        ? { plan: entitlement.membershipPlan, start: entitlement.subscriptionStartedAt, end: entitlement.subscriptionEndsAt }
        : entitlement.pendingMembershipPlan && entitlement.subscriptionEndsAt && entitlement.subscriptionEndsAt > now
          && entitlement.pendingSubscriptionEndsAt && entitlement.pendingSubscriptionEndsAt > entitlement.subscriptionEndsAt
          ? { plan: entitlement.pendingMembershipPlan, start: entitlement.subscriptionEndsAt, end: entitlement.pendingSubscriptionEndsAt } : null
    facts.当前套餐 = {
      套餐名称: name, 会员到期时间: formal && term.endsAt ? localTime(term.endsAt) : '无生效中的付费会员',
      ...(formal && term.endsAt && { 会员剩余天数: Math.ceil((term.endsAt.getTime() - now.getTime()) / day) }),
      待生效套餐: upcoming ? { 套餐名称: membershipLabel(upcoming.plan), 生效时间: localTime(upcoming.start), 到期时间: localTime(upcoming.end) } : '无',
    }
  }
  if (!account) return
  // Unlike legacy wallet clients, the assistant may show only the reward
  // balance. Purchased packs, totals and the plan allowance stay private.
  const common = { 套餐名称: name, 奖励额度Credits: account.bonusBalanceMilli / 1000 }
  if (formal) {
    const window = await readMembershipWindow(db, account, now)
    const eligible = term.plan !== 'free' || !account.freeDailyWithheld
    const allowance = window?.allowanceMilli ?? (eligible ? membershipAllowanceMilli[term.plan] : 0)
    facts.创作区额度 = { ...common,
      套餐剩余: membershipRemainingPercent(allowance, window?.usedMilli ?? 0) + '%',
      额度重置时间: window?.cycleStartedAt ? localTime(window.endsAt) : eligible ? '首次使用后开始计算' : '未开通',
    }
    return
  }
  const refreshed = policy.publicBetaEnabled && account.periodEndsAt <= now
  const allowance = refreshed ? account.freeDailyWithheld ? 0 : policy.dailyAllowanceMilli : account.dailyAllowanceMilli
  const used = refreshed ? 0 : account.dailyUsedMilli
  const reset = refreshed ? (await import('../credits.js')).getCreditWindow(now, policy.resetHourUtc8).endsAt : account.periodEndsAt
  const usedPercent = allowance > 0 ? Math.min(1000, Math.max(0, Math.round(used / allowance * 1000))) : 1000
  facts.创作区额度 = { ...common, 套餐剩余: (1000 - usedPercent) / 10 + '%',
    额度重置时间: policy.publicBetaEnabled ? localTime(reset) : '未开启每日重置',
  }
}

const cardFields = { grantedAt: true, usedAt: true, expiresAt: true, useKey: true, previousWindowId: true, usedWindowId: true } as const
async function cardHistory(db: Db, owner: string, page: number, at: Date, latest: boolean) {
  const rows = await db.creditResetCard.findMany({
    where: { userId: owner, ...(latest && { usedAt: { not: null } }) }, select: cardFields,
    orderBy: [latest ? { usedAt: 'desc' } : { grantedAt: 'desc' }, { id: 'desc' }],
    take: latest ? 1 : pageSize + 1, ...(!latest && { skip: (page - 1) * pageSize }),
  })
  const current = rows.slice(0, latest ? 1 : pageSize)
  const ids = current.flatMap(row => row.usedAt ? [row.previousWindowId, row.usedWindowId].filter((id): id is string => !!id) : [])
  const windows = new Map((ids.length ? await db.membershipWindow.findMany({ where: { userId: owner, id: { in: ids } },
    select: { id: true, allowanceMilli: true, usedMilli: true, cycleStartedAt: true },
  }) : []).map(window => [window.id, window]))
  const items = current.map(row => {
    const prior = row.previousWindowId && windows.get(row.previousWindowId)
    const next = row.usedWindowId && windows.get(row.usedWindowId)
    const channel = row.useKey?.startsWith('agent:') ? '智能助手' : row.useKey?.startsWith('manual:') ? '本人手动' : '无渠道记录'
    return {
      获得时间: localTime(row.grantedAt), 到期时间: localTime(row.expiresAt), 状态: row.usedAt ? '已使用' : row.expiresAt <= at ? '已过期' : '可用',
      ...(row.usedAt && { 使用时间: localTime(row.usedAt), 使用渠道: channel,
        ...(prior && { 重置前周期剩余: membershipRemainingPercent(prior.allowanceMilli, prior.usedMilli) + '%' }),
        ...(next && next.cycleStartedAt?.getTime() === row.usedAt.getTime() && next.allowanceMilli > 0 && { 新周期初始剩余: '100%' }) }),
    }
  })
  if (latest) return { 最近一次使用重置卡: items[0]?.使用时间 ?? '没有使用记录', ...(items[0] && { 最近一次用卡详情: items[0] }) }
  return { 重置记录: { 页码: page, 还有下一页: rows.length > pageSize, 本页: items } }
}

export async function readAccountInsights(db: Db, owner: string, sections: AccountSection[], page = 1, now = Date.now(),
  record?: (section: AccountSection) => void, filter: InsightFilter = {}): Promise<Record<string, unknown>> {
  const facts: Record<string, unknown> = {}
  const selected = new Set(sections)
  const at = new Date(now)
  if (!owner || !Number.isSafeInteger(page) || page < 1 || page > 99999) return facts
  if (selected.has('profile')) {
    const fields = filter.profileFields
    const select = { nickname: !fields || fields.includes('nickname'), bio: !fields || fields.includes('bio'),
      createdAt: !fields || fields.includes('createdAt') }
    const row = await db.user.findUnique({ where: { id: owner }, select })
    record?.('profile')
    facts.个人资料 = row ? { ...(select.nickname && { 公开昵称: publicField(row.nickname) }),
      ...(select.bio && { 个人简介: publicField(row.bio) }), ...(select.createdAt && { 加入日期: localDate(row.createdAt) }) } : '未查到个人资料'
  }
  if (selected.has('plan') || selected.has('credits')) {
    await readPlan(db, owner, at, selected, facts)
    if (selected.has('plan')) record?.('plan')
    if (selected.has('credits')) record?.('credits')
  }
  if (selected.has('usage')) {
    const ranges = [...new Set(Array.isArray(filter.usageRanges) ? filter.usageRanges : [])].filter(range => rangeNames.includes(range))
    facts.创作区用量历史 = await usage(db, owner, page, at, ranges, Array.isArray(filter.usageBy) ? filter.usageBy : [])
    record?.('usage')
  }
  if (selected.has('periods')) {
    facts.套餐用量历史 = await periods(db, owner, page, at)
    record?.('periods')
  }
  if (selected.has('cards')) {
    const { getCreditResetCardInventory } = await import('../credit-reset-cards.js')
    const cards = await getCreditResetCardInventory(owner, db, at)
    record?.('cards')
    facts.重置卡 = { 可用张数: cards.availableCount, 允许写作助手用卡: cards.agentEnabled,
      页码: page, 还有下一页: cards.expiryGroups.length > page * pageSize,
      本页: cards.expiryGroups.slice((page - 1) * pageSize, page * pageSize).map(group => ({ 到期时间: localTime(new Date(group.expiresAt)), 张数: group.count })) }
  }
  if (selected.has('resets')) {
    Object.assign(facts, await cardHistory(db, owner, page, at, !!filter.latestUse))
    record?.('resets')
  }
  return facts
}
