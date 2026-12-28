import type { Prisma } from '@prisma/client'
import { localDate, localTime, periods, usage, usageBy, type UsageBy } from './usage-insights.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { asksAboutWorkCost, privateAttachment } from '../../../shared/ink-work-intent.js'
import { activeMembershipTerm, isFormalMembership, membershipAllowanceMilli, membershipLabel,
  membershipRemainingPercent, readMembershipWindow } from '../membership-wallet.js'
import { withoutWorkspace } from './reading.js'
import { protectedCopy } from './disclosure.js'

export const accountSections = ['profile', 'plan', 'credits', 'usage', 'periods', 'cards', 'resets'] as const
export type AccountSection = typeof accountSections[number]
type Db = Prisma.TransactionClient
const usagePeriods = {
  今天: /今[天日]/u, 昨天: /昨[天日]/u,
  本周: /[这本]个?(?:周|星期|礼拜)/u, 上周: /上个?(?:周|星期|礼拜)/u,
  本月: /[这本]个?月/u, 上月: /上个?月/u,
  近7天: /(?:最近|近|过去)的?(?:[7七][天日]|[1一]个?(?:周|星期|礼拜))/u,
  近30天: /(?:最近|近|过去)的?(?:(?:30|三十)[天日]|[1一]个?月)/u,
}
export type UsagePeriod = keyof typeof usagePeriods
type ProfileField = 'nickname' | 'bio' | 'createdAt'
const rangeNames = Object.keys(usagePeriods) as UsagePeriod[]
const usagePeriod = new RegExp(rangeNames.map(key => usagePeriods[key].source).join('|'), 'gu')
export type InsightFilter = { usageRanges?: UsagePeriod[]; usageBy?: UsageBy[]; latestUse?: true; profileFields?: ProfileField[] }
const lastUse = /(?:上(?:一)?次|最近的?一次|最后的?一次)(?:是|在(?:创作区)?|我|什么时候|何时|哪天|几号|的){0,4}(?:(?:使用|用掉?|消耗|兑换)(?:了|过|的|一?张){0,3}(?:重置)?卡|重置(?:过|了)?(?:创作区)?额度)|重置卡(?:上(?:一)?次|最近的?一次|最后的?一次)(?:是|在|什么时候|何时|哪天|几号|的){0,4}(?:使用|用掉?)/u

function directQuestion(text: string) {
  const { masked } = maskAuthorQuotations(text.normalize('NFKC'))
  return masked.replace(/[\s\p{Cf}]/gu, '').replace(/^小墨(?:[,、]|(?=帮我|请你|替我))/u, '')
}

// A separate question about chat cannot expand the date range or fields
// selected by an adjacent Studio/account question.
function accountClauses(question: string) {
  // A shared noun can qualify both balances without sharing their figures.
  const direct = question.replace(/(?:创作区|写作助手)(?:和|与|、|以及)(?:小墨|智能伙伴|桌宠)(?=(?:各自|分别|的|聊天)*(?:额度|余额|限额|剩余|还剩))/gu, '创作区额度和小墨')
    .replace(/(?:小墨|智能伙伴|桌宠)(?:和|与|、|以及)(?:创作区|写作助手)(?=(?:各自|分别|的)*(?:额度|余额|限额|剩余|还剩))/gu, '小墨和创作区额度')
  return direct.split(/[,、。!?;]|以及|还有(?=我的?|会员|套餐|创作区|重置记录)|[和与](?=小墨|智能伙伴|桌宠|创作区额度)/u)
    .filter(part => !/聊天|智能伙伴|小墨|桌宠|朋友|同事|角色|主角|小说|[你他她](?:的|在|已经|一共|总共|共|都|还|今天|昨天|本周|这周|上周|本月|上月)*(?:用|消耗|花|调用|剩|额度|套餐|会员|重置卡)/u.test(part))
}

export function usageRanges(text: string, followUp = false) {
  const direct = maskAuthorQuotations(text.normalize('NFKC')).masked.replace(/[\s\p{Cf}]/gu, '')
  const ranges = new Set<UsagePeriod>()
  const rest = direct.replace(usagePeriod, token => {
    const match = rangeNames.find(key => usagePeriods[key].test(token))
    if (match) ranges.add(match)
    return ''
  })
  if (followUp && !/^(?:那|再|顺便|帮我|查一下|看看|和|与|以及|、|,)*(?:的呢|呢|的|用量|用了多少|怎么样)?[?。]*$/u.test(rest)) return []
  return [...ranges]
}

// An explicit week/month plus “用了多少” refers to usage. Keep the whole
// question anchored so “用了多少时间” cannot trigger a private account read.
function datedUsage(text: string) {
  const rest = text.replace(usagePeriod, '')
  if (rest === text) return false
  const question = rest.replace(/^(?:我|的|在|墨域|创作区?|写作助手|写作Agent|额度|总共|一共|累计|合计|总计|共|总|和|与|分别|各)+/iu, '')
    .replace(/(?:对比|比较)(?:一下)?$/u, '')
  if (/^(?:用量|使用量|使用情况|消耗量?)(?:[和与]的?用量)?(?:[是有]?多少|怎么样|如何)?[呢呀啊吗]?$/u.test(question)) return true
  return !/(?:今|昨)[天日]/u.test(text) && /^(?:使用|用掉?|消耗|耗费)了?多少(?:额度|次)?[呢呀啊吗]?$/u.test(question)
}

export function insightFilter(text: string, sections: AccountSection[]): InsightFilter {
  const direct = accountClauses(directQuestion(text)).join(',')
  const ranges = sections.includes('usage') ? usageRanges(direct) : []
  const by = sections.includes('usage') ? usageBy(direct) : []
  const profileFields: ProfileField[] = []
  if (sections.includes('profile') && !/个人(?:资料|信息)|(?:账[号户]|墨域)的?(?:资料|信息)/u.test(direct)) {
    if (/昵称|公开名字|(?:账[号户]|墨域)的?名称/u.test(direct)) profileFields.push('nickname')
    if (/简介/u.test(direct)) profileFields.push('bio')
    if (/注册|加入/u.test(direct)) profileFields.push('createdAt')
  }
  return { ...(ranges.length && { usageRanges: ranges }), ...(sections.includes('resets') && lastUse.test(direct) && { latestUse: true }),
    ...(by.length && { usageBy: by }), ...(profileFields.length && { profileFields }) }
}

// Only the author's direct question selects evidence. A name to remember,
// a card redemption, quoted dialogue or a question about chat is not a lookup.
export function accountInquiry(text: string): AccountSection[] {
  const s = directQuestion(text)
  if (!s || withoutWorkspace(s) || privateAttachment(s) || asksAboutWorkCost(s) ||
    /别查|别看|别读|别用|不许|禁止|不要|不用|无需|不需要|假设|假如|如果|例如|比如|模拟|翻译|举例|润色|改写|代写|提醒我|帮我写|写一(?:段|篇|个)|虚构|联网|网上|站外/u.test(s) ||
    /别人|其他(?:人|用户|账号|账户)|他人|[他她你]的(?:账号|账户|会员|套餐|额度|资料|个人|昵称|用量|重置卡)|(?:怎么|如何)(?:开通|使用|购买|充值|查看|修改|更改|升级|订阅)|(?:能|可以|会)(?:看到|看见|查到|访问|读取).{0,30}吗[?。]?$/u.test(s)) return []

  const sections = new Set<AccountSection>()
  for (const clause of accountClauses(s)) {
    const q = clause.replace(/^(?:请问|请你?|麻烦你?|你能不能|能不能|可以|再|那|顺便|还想|我想|帮忙|帮我|替我|给我|告诉我|查一查|查[询看]?(?:一?下)?|看看|看一下|看下|核对|列出|展示|说说|总结|统计|分析|比较|对比|了解|知道)+/u, '')
    const subject = q.replace(/^(?:我(?:自己|本人)?|本人)(?:的|在)?/u, '')
    if (!/^(?:待生效|下(?:一)?个?套餐|奖励|额外|已购|允许|是否允许|按|逐|每|各|分(?:日|月|周|天|作品|任务)|哪(?:一?本|部|些|个|天|周)|不同|消耗|本?账[号户]|个人|公开|昵称|简介|注册|启创墨域|墨域|当前|现在|目前|最近|(?:今|昨)[天日]|近|过去|(?:上|本|这)个?(?:周|星期|礼拜|月)|最后的?一次|创作|写作|会员|订阅|套餐|额度|余额|限额|用量|使用情况|重置|还剩|还有|剩余|多少|几张|上次|上一次|上个周期|是什么|什么时候|用了|有哪些|有没有|有(?=几|多少|会员|重置卡)|credits?|tokens?|Agent)/iu.test(subject)) continue
    if (/改名|改为|改成|换成|设置为|帮我改|以后叫|叫我|称呼|记住|你叫|你的昵称|是指什么|什么意思|有什么区别|多少钱|价格|购买|续费|支付|订单|银行卡|信用卡|怎么用|能做什么|密钥|令牌|api[-_]?token|要开通/iu.test(q)) continue
    const cardSwitch = /(?:是否允许|允许.{0,12}吗|开关|开了没|有没开启|是否开启|开启了吗|能不能用).{0,16}重置卡|重置卡.{0,18}(?:开关|开了没|有没开启|是否开启|开启了吗|允许|能不能用)|允许.{0,16}重置卡.{0,8}吗/u.test(q)
    if (cardSwitch) sections.add('cards')
    if (!lastUse.test(q) && !/上(?:一)?次|历史|记录/u.test(q) && /(?:使用|用掉?|消耗|兑换)(?:一张|这张|张)?重置卡(?:吧|了吧)?$/u.test(q)) continue

    if (/个人(?:资料|简介|信息)|(?:账[号户]|墨域)的?(?:资料(?!库)|信息|昵称|简介|名称)|公开(?:昵称|名字|简介)|我的?昵称|我的简介|注册(?:时间|日期|多久)|什么时候(?:注册|加入)(?:的|墨域)/u.test(q)) sections.add('profile')

    const cardHistory = /重置(?:卡(?:的)?(?:使用|领取|发放|获得)?)?(?:历史|记录|明细|日期|渠道|状态|来源|获得时间|发放时间|使用时间|到期时间|何时获得|什么时候获得|怎么获得的|重置前后)|重置前后|上(?:一)?次.{0,8}重置|(?:用过|用掉|使用过|使用了|用了).{0,6}重置卡/u
    if (lastUse.test(q) || cardHistory.test(q)) sections.add('resets')
    const rest = q.replace(lastUse, '').replace(cardHistory, '')
    if (/重置卡/u.test(rest) || sections.has('resets') && /(?:还剩|剩下|还有)(?:多少|几)张/u.test(rest)) sections.add('cards')
    const periods = /(?:套餐|周期)(?:的)?(?:用量|使用|消耗|额度)(?:记录|历史|明细)|(?:上(?:一个|个)?|历次|每个|各个)周期/u
    if (periods.test(rest)) sections.add('periods')
    const studio = rest.replace(periods, '')
    if (/会员|订阅|待生效|套餐(?!的?(?:额度|限额|余额|剩余|重置))|我是什么(?:档位|版本)|(?:我的?|墨域|账号)(?:是|开通了)?(?:free|plus|pro|ultra)/iu.test(studio) &&
      !/有哪些(?:会员|套餐)|有什么(?:会员|套餐)|(?:套餐|会员)有(?:哪|什|几种)|区别|推荐/u.test(studio)) sections.add('plan')
    const analysis = usageBy(studio).length > 0 && /用量|消耗|额度占比|开销|扣费|使用情况|耗费|最费额度|最耗额度|用得最多|用了多少(?:额度|积分)/u.test(studio)
      || /(?:创作区|额度|用量|消耗).{0,10}(?:占比|趋势|分布|排名|排行)|(?:用量|消耗)(?:对比|分析|比较)/u.test(studio)
    const studioSpent = analysis || datedUsage(studio) || /(?:创作区|写作助手|写作Agent).{0,16}(?:用量|(?:使用|用掉?|消耗|耗费)了?多少(?!时间|分钟|小时|字|钱))/iu.test(studio)
    if (studioSpent || /用量(?:历史|记录|分析|明细|统计|情况)|使用(?:情况|统计|记录|历史)|消耗(?:明细|记录|历史)|工具活动|调用(?:次数|了几次|了多少次)|消息(?:数量|次数)|tokens?/iu.test(studio)) sections.add('usage')
    if (studioSpent && !/余额|剩余|剩下|还剩|限额|重置|奖励额度|已购额度/u.test(studio)) continue
    if (/credits?|创作(?:区)?(?:的)?(?:额度|余额|限额|剩余)|套餐(?:的)?(?:限额|额度|剩余|余额)|额外额度|奖励额度|已购额度|额度包|(?:额度|限额)(?:什么时间|什么时候|何时|多久|几号|几点)?重置|使用情况(?!分析)/iu.test(studio) ||
      /(?:创作区|写作助手|墨域|账[号户]|套餐).{0,20}(?:额度|限额|余额)|(?:额度|限额).{0,10}(?:创作区|套餐)/u.test(studio)) sections.add('credits')
  }
  return accountSections.filter(section => sections.has(section))
}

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
