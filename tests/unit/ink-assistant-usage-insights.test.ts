import { inquiry } from './ink-assistant-personal.fixture.js'
import type { Prisma } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { readAccountInsights, type InsightFilter } from '../../api/lib/ink-assistant/account-insights.js'

const owner = 'owner'
const now = Date.parse('2026-12-27T16:05:00Z')
const earlier = new Date(now - 86_400_000)
const tomorrow = new Date(now + 86_400_000)
const later = new Date(now + 7 * 86_400_000)
const asDb = (db: object) => db as Prisma.TransactionClient

it.each([
  ['按作品分析创作区本周的消耗占比', ['book'], ['本周']],
  ['哪些任务用量最多', ['task'], undefined],
  ['我的创作区最近一个月按作品和任务看用量', ['book', 'task'], ['近30天']],
  ['按天和按周比较最近30天的创作区用量', ['day', 'week'], ['近30天']],
  ['每个月的创作区用量趋势', ['month'], undefined],
  ['我上个月和本月按任务统计用量，小墨今天用了多少？', ['task'], ['上月', '本月']],
  ['看看我上周哪本书消耗最多', ['book'], ['上周']],
])('requests only explicit Studio usage dimensions for %s', async (question, usageBy, usageRanges) => {
  const result = await inquiry(question, ['usage'], { usageBy, usageRanges })
  const { sections } = result
  expect(sections).toEqual(['usage'])
  expect(result.usageBy).toEqual(usageBy)
  expect(result.usageRanges).toEqual(usageRanges)
})

it('keeps member timing and reward separate from pack balances and pending terms', async () => {
  const db = asDb({
    creditSystemSetting: { findUnique: vi.fn().mockResolvedValue({ formalMembershipAt: earlier }) },
    creditAccount: { findUnique: vi.fn().mockResolvedValue({ userId: owner, membershipPlan: 'plus', subscriptionStartedAt: earlier,
      subscriptionEndsAt: tomorrow, pendingMembershipPlan: 'pro149', pendingSubscriptionEndsAt: later,
      packBalanceMilli: 456789, bonusBalanceMilli: 1234 }) },
    membershipWindow: { findFirst: vi.fn().mockResolvedValue({ allowanceMilli: 2200000, usedMilli: 1100000,
      cycleStartedAt: earlier, endsAt: later }) },
  })
  const facts = await readAccountInsights(db, owner, ['credits', 'plan'], 1, now)
  expect(facts.创作区额度).toEqual({ 套餐名称: 'Plus', 套餐剩余: '50%', 额度重置时间: '2027-01-04 00:05 北京时间', 奖励额度Credits: 1.234 })
  expect(facts.当前套餐).toMatchObject({ 会员剩余天数: 1, 待生效套餐: { 套餐名称: 'Pro 149', 生效时间: '2026-12-29 00:05 北京时间' } })
  expect(JSON.stringify(facts)).not.toMatch(/456|2200|1100|已购|合计|成本|总额|userId|余额/)
})

it('projects only the current public daily percentage and reward even when the balance is exhausted', async () => {
  const account = { periodEndsAt: tomorrow, dailyAllowanceMilli: 5000, dailyUsedMilli: 1875, bonusBalanceMilli: 335, packBalanceMilli: 12777 }
  const db = asDb({ creditAccount: { findUnique: vi.fn().mockResolvedValue(account) },
    creditSystemSetting: { findUnique: vi.fn().mockResolvedValue({ publicBetaEnabled: true }) } })
  expect((await readAccountInsights(db, owner, ['credits'], 1, now)).创作区额度)
    .toEqual({ 套餐名称: '公测版', 套餐剩余: '62.5%', 奖励额度Credits: .335, 额度重置时间: '2026-12-29 00:05 北京时间' })
  account.dailyUsedMilli = 5900
  expect((await readAccountInsights(db, owner, ['credits'], 1, now)).创作区额度).toMatchObject({ 套餐剩余: '0%' })
})

it('keeps redemption channels and owner-bound cycle percentages without keys or wallet numbers', async () => {
  const findMany = vi.fn().mockResolvedValue([
    { id: 'old', allowanceMilli: 150000, usedMilli: 144000, cycleStartedAt: earlier },
    { id: 'new', allowanceMilli: 150000, usedMilli: 8900, cycleStartedAt: earlier },
  ])
  const db = asDb({ membershipWindow: { findMany }, creditResetCard: { findMany: vi.fn().mockResolvedValue([
    { grantedAt: earlier, expiresAt: later, usedAt: earlier, useKey: 'agent:private', previousWindowId: 'old', usedWindowId: 'new' },
    { grantedAt: earlier, expiresAt: later, usedAt: earlier, useKey: 'unknown:private' },
  ]) } })
  const facts = await readAccountInsights(db, owner, ['resets'], 1, now)
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: owner, id: { in: ['old', 'new'] } } }))
  expect(facts.重置记录).toMatchObject({ 本页: [
    { 状态: '已使用', 使用渠道: '智能助手', 重置前周期剩余: '4%', 新周期初始剩余: '100%' }, { 使用渠道: '无渠道记录' },
  ] })
  expect(JSON.stringify(facts)).not.toMatch(/private|old|new|150000|144000|8900/)
  expect((await inquiry('是否允许Agent使用重置卡', ['cards'])).sections).toEqual(['cards'])
  expect((await inquiry('重置卡的使用渠道和日期', ['resets'])).sections).toEqual(['resets'])
})

it('limits relative rankings to active owner titles, rejects invalid dimensions, and avoids reporting exact subtotals', async () => {
  const rows = [
    { date: '2026-12-28', book: '白昼', work: 'one-id', root: 'a', task: '开篇', amount: 99999n },
    { date: '2026-12-27', book: '夜航', work: 'two-id', root: 'b', task: '开篇', amount: 1n },
    { date: '2026-12-27', book: '邮箱 fake@example.test', work: 'three-id', root: 'c', task: '尾声', amount: 1n },
  ]
  const $queryRaw = vi.fn().mockResolvedValue(rows)
  const read = (filter: InsightFilter) => readAccountInsights(asDb({ $queryRaw }), owner, ['usage'], 1, now, undefined, filter)
  const reply = await read({ usageBy: ['task', 'book', 'book'], usageRanges: ['近7天'] })
  expect(reply.创作区用量历史).toMatchObject({ 分组: [
    { 分类: '按作品', 本页: [{ 消耗占比: '超过95%' }, { 消耗占比: '不足5%' }, { 消耗占比: '不足5%' }] }, { 分类: '按任务' },
  ] })
  expect(JSON.stringify(reply)).not.toMatch(/99999|one-id|two-id|email|example|tokens|credits|金额|成本|路由/iu)
  const invalid = await read({ usageBy: ['model'], usageRanges: ['all'] } as unknown as InsightFilter)
  expect(invalid.创作区用量历史).toMatchObject({ 范围: '近30天', 分类: '按天' })
  expect($queryRaw.mock.calls[1][0].sql).not.toMatch(/novels|agent_sessions|model_name/)
})
