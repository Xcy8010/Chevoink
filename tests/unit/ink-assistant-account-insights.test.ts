import { inquiry, noAction } from './ink-assistant-personal.fixture.js'
import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { accountSections, readAccountInsights } from '../../api/lib/ink-assistant/account-insights.js'
import { accountResult, accountToolsAllowed, type Inquiry } from '../../api/lib/ink-assistant/account-context.js'

// Inventory must use the supplied transaction. There is no global connection
// or wallet initializer in this fixture.
vi.mock('../../api/lib/prisma.js', () => ({ prisma: {}, DataAccessError: Error }))
vi.mock('../../api/lib/credits.js', () => ({ getCreditWindow: () => ({ endsAt: new Date('2026-12-28T07:00:00Z') }) }))

const now = Date.parse('2026-12-27T16:05:00Z')
const since = new Date(now - 86_400_000)
const later = new Date(now + 86_400_000)
const owner = 'only-this-user'
const asDb = (value: object) => value as Prisma.TransactionClient
const read = (db: object, sections: Parameters<typeof readAccountInsights>[2], page = 1) =>
  readAccountInsights(asDb(db), owner, sections, page, now)

function policyFixture() {
  const rules: { toolName: string; permission: 'allow' | 'ask' | 'deny' }[] = []
  const tx = {
    $queryRaw: vi.fn(async (query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]): Promise<unknown[]> => {
      if (!Array.isArray(query)) return []
      expect(query.join('?')).toContain('FOR SHARE')
      expect(values).toEqual([owner])
      return [{ tool_rules: rules }]
    }),
    user: { findUnique: vi.fn().mockResolvedValue({ nickname: '海棠', bio: '喜欢雨天', createdAt: since }) },
    creditAccount: { findUnique: vi.fn().mockResolvedValue(null) },
    creditSystemSetting: { findUnique: vi.fn().mockResolvedValue(null) },
    creditResetCard: { findMany: vi.fn().mockResolvedValue([]) },
  }
  const db = asDb(tx)
  const allowed = (tools: string[]) => accountToolsAllowed(db, owner, tools)
  return { rules, tx, db, allowed }
}

describe('account evidence remains bound to the permissions it used', () => {
  it.each(['ask', 'deny'] as const)('stops an already projected profile after a change to %s', async permission => {
    const { tx, db, rules, allowed } = policyFixture()
    rules.push({ toolName: 'account_profile', permission: 'allow' })
    const intent = await inquiry('我的个人资料有哪些？', ['profile'])
    const first = await accountResult(db, owner, intent, now)
    expect(first.facts.个人资料).toMatchObject({ 公开昵称: '海棠', 个人简介: '喜欢雨天' })
    expect(first.readTools).toEqual(['account_profile'])
    expect(await allowed(first.readTools!)).toBe(true)
    rules[0].permission = permission
    expect(await allowed(first.readTools!)).toBe(false)
    const denied = await accountResult(db, owner, intent, now)
    expect(denied.facts).toHaveProperty('未读取的部分')
    expect(denied.facts).not.toHaveProperty('个人资料')
    expect(denied.readTools).toBeUndefined()
    expect(tx.user.findUnique).toHaveBeenCalledOnce()
  })

  it('records only completed reads, deduplicating shared tools and ignoring caller-supplied permissions', async () => {
    const { tx, db, rules, allowed } = policyFixture()
    rules.push({ toolName: 'account_profile', permission: 'deny' })
    const intent = { sections: [...accountSections], page: 1, readTools: ['account_profile', 'untrusted'] }
    const result = await accountResult(db, owner, intent, now)
    expect(tx.user.findUnique).not.toHaveBeenCalled()
    expect(result.readTools).toEqual(['account_credits', 'account_credit_history'])
    expect(result.facts).toHaveProperty('未读取的部分')
    expect(await allowed(result.readTools!)).toBe(true)
    rules.push({ toolName: 'account_credit_history', permission: 'ask' })
    expect(await allowed(result.readTools!)).toBe(false)
    const partial = await accountResult(db, owner, intent, now)
    expect(partial.readTools).toEqual(['account_credits'])
    expect(partial.facts).not.toHaveProperty('创作区用量历史')
    expect(partial.facts).not.toHaveProperty('套餐用量历史')
    expect(partial.facts).not.toHaveProperty('重置记录')
    expect(tx.$queryRaw.mock.calls.filter(([query]) => !Array.isArray(query))).toHaveLength(2)
    expect(tx.creditResetCard.findMany).toHaveBeenCalledTimes(3)
  })

  it('keeps existing defaults, fails closed on unknown capabilities and attaches no grant to empty results', async () => {
    const { db, tx, allowed } = policyFixture()
    expect(await allowed([])).toBe(true)
    expect(await allowed(['untrusted'])).toBe(false)
    expect(await accountToolsAllowed(db, '', ['account_profile'])).toBe(false)
    expect(tx.$queryRaw).not.toHaveBeenCalled()
    expect(await allowed(['account_profile', 'account_credits', 'account_credit_history'])).toBe(true)
    const invalid: Inquiry = { sections: ['profile'], page: 100000 }
    expect(await accountResult(db, owner, invalid, now)).toEqual({ facts: {} })
    expect(await accountResult(db, owner, { sections: [], page: 1 }, now)).toEqual({ facts: {} })
    expect(tx.user.findUnique).not.toHaveBeenCalled()
  })
})

describe('account intent is scoped to the current direct question', () => {
  it.each([
    ['查询一下我最近一周的用量', '近7天'],
    ['查查过去七天的用量', '近7天'],
    ['帮我查最近一个星期的用量', '近7天'],
    ['过去一周创作区消耗了多少', '近7天'],
    ['帮我看下最近一个月的使用情况', '近30天'],
    ['帮我看看近1个月用了多少', '近30天'],
    ['查询我过去一个月用了多少 Token', '近30天'],
    ['查一下这周用了多少', '本周'],
    ['查询下我这周总共用了多少额度？', '本周'],
    ['查一下我这周额度用了多少', '本周'],
    ['我本周的额度使用情况', '本周'],
    ['看看这星期的使用情况', '本周'],
    ['看一下我这个月的用量', '本月'],
    ['看看本月我一共消耗了多少', '本月'],
    ['查下上星期用了多少', '上周'],
    ['我上个星期的用量有多少', '上周'],
    ['查询一下我上个月的使用情况', '上月'],
  ])('projects only the requested usage period in %s', async (text, period) => {
    expect((await inquiry(text, ['usage'])).sections).toEqual(['usage'])
    expect(await inquiry(text, ['usage'], { usageRanges: [period] })).toEqual({ sections: ['usage'], page: 1, usageRanges: [period] })
  })

  it('retains the general account summary and limits a period follow-up to usage', async () => {
    expect((await inquiry('看看我的使用情况', ['credits', 'usage'])).sections).toEqual(['credits', 'usage'])
    expect(await inquiry('那最近一个月呢？', ['usage'], { usageRanges: ['近30天'] }))
      .toEqual({ sections: ['usage'], page: 1, usageRanges: ['近30天'] })
    expect(await inquiry('对比最近一周和本周的用量', ['usage'], { usageRanges: ['近7天', '本周'] })).toEqual({ sections: ['usage'], page: 1, usageRanges: ['近7天', '本周'] })
    expect(await inquiry('本月和上个月我各用了多少', ['usage'], { usageRanges: ['本月', '上月'] })).toEqual({ sections: ['usage'], page: 1, usageRanges: ['本月', '上月'] })
  })

  it.each([
    ['请帮我查看我的个人资料', ['profile']],
    ['我在墨域的昵称是什么？', ['profile']],
    ['我的套餐是什么，会员还有多少天到期？', ['plan']],
    ['那我的创作区额度呢？', ['credits']],
    ['我的创作区最近7天用了多少 Token？', ['usage']],
    ['创作区今天用了多少？', ['usage']],
    ['我这个月用了多少 Token', ['usage']],
    ['我的创作区本月用量和套餐到期时间', ['plan', 'usage']],
    ['上周在创作区消耗了多少？', ['usage']],
    ['我最近一次使用重置卡是什么时候', ['resets']],
    ['我上次在创作区用卡是哪天', ['resets']],
    ['我最近一次用卡是什么时候，还有几张？', ['cards', 'resets']],
    ['我上次用卡时间和重置卡库存', ['cards', 'resets']],
    ['看看套餐用量历史', ['periods']],
    ['重置卡还有几张？', ['cards']],
    ['我有几张重置卡', ['cards']],
    ['我有多少 Credits', ['credits']],
    ['我有会员吗', ['plan']],
    ['我上次什么时候使用重置卡？', ['resets']],
    ['我的重置卡使用记录', ['resets']],
    ['小墨，看看我的会员到期时间、创作区用量历史、重置卡和重置记录', ['plan', 'usage', 'cards', 'resets']],
  ] as const)('selects only requested sections for %s', async (text, sections) => {
    expect((await inquiry(text, sections)).sections).toEqual(sections)
  })

  it.each([
    '我叫什么？', '你以后叫我阿白', '我的笔名你还记得吗？', '我的资料库里有什么？', '别读取我的账户资料',
    '替我翻译“查一下我的套餐和用量”', '查查别人的个人资料', '我朋友的会员什么时候到期？', '我小说里的主角有重置卡',
    '我的账户活动不要发给模型，查看套餐', '我明天要开通会员', '怎么使用重置卡', '帮我用一张重置卡',
    '小墨还剩多少额度？', '我和你聊天用了多少Token', '我的智能伙伴额度什么时候重置', '你还有多少次聊天？',
    '画一张插图要用多少创作区额度', '我想知道会员套餐有哪些', '我的 API token 在哪里', '下一页',
    '今天我用了多少', '我这个月和小墨用了多少 Token', '上周的聊天消耗了多少', '这周你用了多少 Token',
    '查一下我的智能伙伴的套餐额度', '帮我用卡', '我今天写了多少字', '我的小说中写作助手今天用了多少？',
    '查一下这周用了多少时间', '查询一下我最近一周的流量用量', '查询一下我最近一周的用电量',
    '别查这周用了多少', '帮我看下最近一个月我和小墨的使用情况', '查一下这周你用了多少',
    '请翻译“查询一下我最近一周的用量”', '帮我看下朋友最近一个月的使用情况',
    '看看过去30天我的银行卡使用情况', '我这周在创作区用了多少时间',
  ])('leaves unrelated and private requests alone for %s', text => {
    return noAction(text)
  })
})

describe('read-only account facts for the assistant', () => {
  it('limits a nickname and expiry query to just those fields, even with a question about companion quota', async () => {
    const { tx, db } = policyFixture()
    const intent = await inquiry('我的公开昵称和套餐到期时间，小墨还有多少额度？', ['profile', 'plan'], { profileFields: ['nickname'] })
    const result = await accountResult(db, owner, intent, now)
    expect(tx.user.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { id: owner }, select: { nickname: true, bio: false, createdAt: false } })
    expect(result.facts.个人资料).toEqual({ 公开昵称: '海棠' })
    expect(result.facts).toHaveProperty('当前套餐')
    expect(result.facts).not.toHaveProperty('创作区额度')
    expect(tx.creditAccount.findUnique.mock.calls[0][0].select).not.toHaveProperty('bonusBalanceMilli')
  })

  it('does not copy a separate chat question into a Studio time range or expand a later page', async () => {
    const question = await inquiry('我的创作区上周用了多少，小墨今天用了多少？', ['usage'], { usageRanges: ['上周'] })
    expect(question).toEqual({ sections: ['usage'], page: 1, usageRanges: ['上周'] })
    expect(await inquiry('下一页', question.sections, { ...question, page: 2 })).toEqual({ ...question, page: 2 })
    expect(await inquiry('请查创作区本月的用量和小墨还剩多少额度', ['usage'], { usageRanges: ['本月'] })).toEqual({ sections: ['usage'], page: 1, usageRanges: ['本月'] })
    expect(await inquiry('我的公开昵称是什么，小墨的简介是什么？', ['profile'], { profileFields: ['nickname'] })).toEqual({ sections: ['profile'], page: 1, profileFields: ['nickname'] })
  })

  it.each([
    ['今天', '2024-03-02', '2024-03-02', '今天'], ['昨天', '2024-03-01', '2024-03-01', '昨天'],
    ['本周', '2024-02-26', '2024-03-02', '本周'], ['上个星期', '2024-02-19', '2024-02-25', '上周'],
    ['这个月', '2024-03-01', '2024-03-02', '本月'], ['上月', '2024-02-01', '2024-02-29', '上月'],
    ['最近7天', '2024-02-25', '2024-03-02', '近7天'], ['过去三十天', '2024-02-02', '2024-03-02', '近30天'],
    ['最近一周', '2024-02-25', '2024-03-02', '近7天'], ['最近一个月', '2024-02-02', '2024-03-02', '近30天'],
  ])('counts only %s in Beijing time, including the leap day and Monday boundary', async (phrase, start, end, period) => {
    const { db, tx } = policyFixture()
    const at = Date.parse('2024-03-01T16:30:00Z')
    const result = await accountResult(db, owner, await inquiry('我的创作区' + phrase + '用了多少', ['usage'], { usageRanges: [period] }), at)
    expect(result.facts.创作区用量历史).toMatchObject({ 北京时间: start + ' 至 ' + end, 有已结算消耗: false })
    expect(result.facts.创作区用量历史).not.toHaveProperty('近30天合计')
    const sql = tx.$queryRaw.mock.calls.at(-1)![0] as Prisma.Sql
    const dates = sql.values.filter((value): value is Date => value instanceof Date)
    expect(new Set(dates.map(value => value.getTime()))).toEqual(new Set([
      Date.parse(start + 'T00:00:00+08:00'), Math.min(at, Date.parse(end + 'T23:59:59.999+08:00')),
    ]))
  })

  it('compares only the requested usage intervals in one query and supports an explicit follow-up', async () => {
    const { db, tx } = policyFixture()
    const row = { amount: 100n }
    tx.$queryRaw.mockImplementation(async query => Array.isArray(query) ? [] : [
      { amount: 120n, date: '2026-12-28' }, { ...row, date: '2026-12-27' }, { ...row, date: '2026-12-20' },
    ])
    const intent = await inquiry('比较创作区今天和昨天的用量', ['usage'], { usageRanges: ['今天', '昨天'] })
    const info = await accountResult(db, owner, intent, now)
    expect(info.facts.创作区用量历史).toMatchObject({ 区间: [
      { 北京时间: '2026-12-28 至 2026-12-28', 有已结算消耗: true, 消耗趋势: '上升', 对比区间: '昨天' },
      { 北京时间: '2026-12-27 至 2026-12-27', 有已结算消耗: true },
    ] })
    expect(tx.$queryRaw.mock.calls.filter(([query]) => !Array.isArray(query))).toHaveLength(1)
    const another = await accountResult(db, owner, await inquiry('那上周呢？', ['usage'], { usageRanges: ['上周'] }), now)
    expect(another.facts.创作区用量历史).toMatchObject({ 北京时间: '2026-12-21 至 2026-12-27', 有已结算消耗: true })
    await noAction('那上周呢？')
    await noAction('“上周呢？”')
    await noAction('那小墨上周呢？')
  })

  it('finds the last redemption by use date even if newer grants are unused', async () => {
    const { db, tx } = policyFixture()
    tx.creditResetCard.findMany.mockResolvedValueOnce([{ grantedAt: since, expiresAt: later, usedAt: since, useKey: 'manual:private-receipt' }])
    const intent = await inquiry('我最近一次使用重置卡是什么时候', ['resets'], { latestUse: true })
    const result = await accountResult(db, owner, intent, now)
    expect(tx.creditResetCard.findMany).toHaveBeenCalledExactlyOnceWith({
      where: { userId: owner, usedAt: { not: null } }, select: expect.objectContaining({ usedAt: true, useKey: true }),
      orderBy: [{ usedAt: 'desc' }, { id: 'desc' }], take: 1,
    })
    expect(result.facts).toMatchObject({ 最近一次使用重置卡: '2026-12-27 00:05 北京时间', 最近一次用卡详情: { 使用渠道: '本人手动' } })
    expect(JSON.stringify(result.facts)).not.toContain('private-receipt')
    expect(result.readTools).toEqual(['account_credit_history'])
    expect((await accountResult(db, owner, intent, now)).facts).toEqual({ 最近一次使用重置卡: '没有使用记录' })
  })

  it('selects only public profile fields and withholds contact and credential text', async () => {
    const findUnique = vi.fn().mockResolvedValue({ nickname: '海棠', bio: '邮箱 test@example.test，密码 fake', createdAt: since, id: owner })
    const result = await read({ user: { findUnique } }, ['profile'])
    expect(findUnique).toHaveBeenCalledExactlyOnceWith({ where: { id: owner }, select: { nickname: true, bio: true, createdAt: true } })
    expect(result).toEqual({ 个人资料: { 公开昵称: '海棠', 个人简介: '已隐藏', 加入日期: '2026-12-27' } })
    findUnique.mockResolvedValueOnce({ nickname: '１３８ ００００ ００００', bio: '悬疑小说作者', createdAt: since })
    expect(await read({ user: { findUnique } }, ['profile'])).toMatchObject({ 个人资料: { 公开昵称: '已隐藏', 个人简介: '悬疑小说作者' } })
  })

  it.each(['动态码是 ５７４２', 'OTP 123456', '已购 56789', '套餐包含一万点', '奖励余额 41 Credits',
    '{"bonusBalanceMilli":23500}', '你还能再说 15 句话'])('protects account values in otherwise public fields %s', async bio => {
    const findUnique = vi.fn().mockResolvedValue({ nickname: '云杉1234', bio, createdAt: since })
    expect(await read({ user: { findUnique } }, ['profile'])).toMatchObject({ 个人资料: { 公开昵称: '云杉1234', 个人简介: '已隐藏' } })
  })

  it('distinguishes an activated pending term from its current wallet cycle, without exposing internal amounts', async () => {
    const wallet = { userId: owner, membershipPlan: 'plus', subscriptionEndsAt: since,
      pendingMembershipPlan: 'pro149', pendingSubscriptionEndsAt: later, bonusBalanceMilli: 111, packBalanceMilli: 222 }
    const findFirst = vi.fn().mockResolvedValue({ id: 'window-id', cycleStartedAt: since, endsAt: new Date(now + 3600000),
      allowanceMilli: 3200000, usedMilli: 2400000 })
    const db = { creditAccount: { findUnique: vi.fn().mockResolvedValue(wallet) },
      creditSystemSetting: { findUnique: vi.fn().mockResolvedValue({ formalMembershipAt: since }) }, membershipWindow: { findFirst } }
    const result = await read(db, ['plan', 'credits'])
    expect(db.creditAccount.findUnique).toHaveBeenCalledExactlyOnceWith({ where: { userId: owner } })
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: owner, plan: 'pro149' }) }))
    expect(result).toMatchObject({
      当前套餐: { 套餐名称: 'Pro 149', 会员到期时间: '2026-12-29 00:05 北京时间', 会员剩余天数: 1 },
      创作区额度: { 套餐剩余: '25%', 额度重置时间: '2026-12-28 01:05 北京时间', 奖励额度Credits: .111 },
    })
    expect(JSON.stringify(result)).not.toMatch(/已购|0.333|0.222|window-id|3200000|2400000|only-this-user/u)
    findFirst.mockResolvedValueOnce(null)
    expect(await read(db, ['credits'])).toMatchObject({ 创作区额度: { 套餐剩余: '100%', 额度重置时间: '首次使用后开始计算' } })
  })

  it('projects a lapsed daily cycle as a percentage without loading holds or a combined balance', async () => {
    const db = { creditAccount: { findUnique: vi.fn().mockResolvedValue({ periodEndsAt: since, dailyUsedMilli: 9000, bonusBalanceMilli: 2000 }) },
      creditSystemSetting: { findUnique: vi.fn().mockResolvedValue({ publicBetaEnabled: true, dailyAllowanceMilli: 20000, resetHourUtc8: 15 }) },
      aiUsageLog: { aggregate: vi.fn().mockResolvedValue({ _sum: { reservedCreditMilli: 1000 } }) } }
    expect(await read(db, ['credits'])).toEqual({ 创作区额度: {
      套餐名称: '公测版', 套餐剩余: '100%', 奖励额度Credits: 2, 额度重置时间: '2026-12-28 15:00 北京时间',
    } })
    expect(db.aiUsageLog.aggregate).not.toHaveBeenCalled()
  })

  it('separates available groups and card history, preserving page and status without card identifiers', async () => {
    const findMany = vi.fn().mockResolvedValueOnce([{ id: 'secret-card', expiresAt: later }, { id: 'secret-card-2', expiresAt: later }])
      .mockResolvedValueOnce([{ grantedAt: since, usedAt: since, expiresAt: later }, { grantedAt: since, usedAt: null, expiresAt: new Date(now) },
        ...Array.from({ length: 5 }, () => ({ grantedAt: since, usedAt: null, expiresAt: later }))])
    const db = { creditResetCard: { findMany }, creditAccount: { findUnique: vi.fn().mockResolvedValue({ agentCreditResetCardsEnabled: true }) } }
    const result = await read(db, ['cards', 'resets'])
    expect(result.重置卡).toMatchObject({ 可用张数: 2, 允许写作助手用卡: true, 本页: [{ 张数: 2 }] })
    expect(result.重置记录).toMatchObject({ 还有下一页: true, 页码: 1 })
    const rows = (result.重置记录 as { 本页: { 状态: string }[] }).本页
    expect(rows.map(r => r.状态)).toEqual(['已使用', '已过期', '可用', '可用', '可用', '可用'])
    expect(JSON.stringify(result)).not.toContain('secret-card')
    findMany.mockResolvedValueOnce([])
    await read(db, ['resets'], 2)
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { userId: owner }, skip: 6, take: 7 }))
  })

  it('scopes settled Studio spend and cycle percentages to the owner without reporting token estimates', async () => {
    const $queryRaw = vi.fn().mockResolvedValueOnce([{ date: '2026-12-28', amount: 300n }, { date: '2026-12-20', amount: 100n }])
      .mockResolvedValueOnce([{ start: since, end: later, allowance: 100000, used: 40000 }])
    const result = await read({ $queryRaw }, ['usage', 'periods'])
    const [daily, period] = $queryRaw.mock.calls.map(([query]) => query as Prisma.Sql)
    expect(daily.sql).toContain('credit_ledger_entries')
    expect(daily.sql).toContain('credit_refund_intents')
    expect(period.sql).toContain('membership_windows')
    for (const query of [daily, period]) {
      expect(query.values).toContain(owner)
      expect(query.sql).not.toMatch(/assistant|password|email|phone|billing_payments|request_tokens|response_tokens|api_key|only-this-user/iu)
    }
    expect(result.创作区用量历史).toMatchObject({ 本页: [
      { 日期: '2026-12-28', 消耗占比: '约75%', 较上一有记录时段: '上升' }, { 日期: '2026-12-20', 消耗占比: '约25%' },
    ] })
    expect(result.套餐用量历史).toMatchObject({ 本页: [{ 剩余: '60%' }] })
    expect(JSON.stringify(result)).not.toMatch(/100000|40000|Token|次数|总额|已用额度|成本|总量/iu)
  })

  it('accesses nothing for empty requests or invalid pagination', async () => {
    expect(await read({}, [])).toEqual({})
    expect(await read({}, [...accountSections], -1)).toEqual({})
  })
})
