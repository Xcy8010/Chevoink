import { expect, it, vi } from 'vitest'
import { readAccountInsights } from '../../api/lib/ink-assistant/account-insights.js'
import { publicModelAnswer } from '../../api/lib/ink-assistant/conversation-copy.js'
import { validAccountCopy } from '../../api/lib/ink-assistant/disclosure.js'
import { emptyReason, modelReply } from '../../api/lib/ink-assistant/model.js'
import { usageLines } from '../../api/lib/ink-assistant/visible-receipt.js'
import { discover, nativeCall, queueTools } from './ink-assistant-native.fixture.js'
import { fixture, receipt } from './ink-assistant.fixture.js'

const account = {
  创作区额度: { 套餐名称: 'Pro 149', 套餐剩余: '76%', 奖励额度Credits: 0, 额度重置时间: '2026-12-28 15:00 北京时间' },
  重置卡: { 页码: 1, 可用张数: 3, 本页: [{ 张数: 2, 到期时间: '2026-12-29 10:00 北京时间' }] },
  当前套餐: { 套餐名称: 'Pro 149', 会员剩余天数: 7, 会员到期时间: '2027-01-04 10:00 北京时间' },
  个人资料: { 个人简介: '奖励 123 Credits，剩余 33%' },
}
function answer(content: string, facts?: Record<string, unknown>) {
  return modelReply({ id: 'fixture', usage: { prompt_tokens: 3, completion_tokens: 5 },
    choices: [{ message: { content }, finish_reason: 'stop' }] }, false, facts)
}

it.each(['重置卡：**3 张**', '你还剩三张重置卡。', '套餐 Pro 149 还剩 76%，奖励额度 0 Credits。',
  '2 张重置卡在 12 月 29 日 10:00 到期。', '会员还有 7 天到期。', '额度重置时间：2026 年 12 月 28 日 15:00 北京时间。'])('allows verified %s', text => {
  expect(answer(text, account).answer).toBe(text)
})

it.each(['重置卡：1张', '重置卡两张', '重置卡7张', '重置卡149张', '创作区还剩33%', '奖励额度 123 Credits',
  '小墨还剩76%', '用卡门槛是76%，套餐剩余76%', '套餐已用76%', '会员还有3天到期', '套餐 Pro 7',
  '额度重置时间：2026年12月15日28:00', '额度重置时间：2026年12月29日10:00', '额度重置时间：12月28日15:00 UTC',
  '3张重置卡在12月29日10:00到期', '已为你重置额度', '总额度76 Credits', '供应商：隐私', '账单 costMilli=149'])('rejects unrelated or unverifiable %s', text => {
  expect(validAccountCopy(text, account)).toBe(false)
  expect(emptyReason(answer(text, account))).toBe('account_filtered')
})

it('uses the public account projection through a native tool exchange and does not redeem', async () => {
  const now = Date.parse('2026-12-28T00:00:00Z')
  const db = {
    creditSystemSetting: { findUnique: vi.fn().mockResolvedValue({ publicBetaEnabled: true, dailyAllowanceMilli: 20000, resetHourUtc8: 15 }) },
    creditAccount: { findUnique: vi.fn().mockResolvedValue({ periodEndsAt: new Date(now - 1), bonusBalanceMilli: 1250 }) },
    creditResetCard: { findMany: vi.fn().mockResolvedValue([{ id: 'private-card', expiresAt: new Date(now + 86400000) }]) },
  }
  const facts = await readAccountInsights(db as never, 'a', ['plan', 'credits', 'cards'], 1, now)
  const text = '- 创作区套餐剩余：100%\n- 奖励额度：1.25 Credits\n- 额度重置时间：2026-12-28 15:00 北京时间\n- 重置卡：1 张'
  expect(usageLines(facts)).toEqual(['创作区套餐剩余 100%', '额度重置时间 2026-12-28 15:00 北京时间', '可用重置卡 1 张'])
  const f = fixture()
  await f.adopt()
  f.studio.account.mockResolvedValue({ facts, readTools: ['account_credits'] })
  queueTools(f, [[discover('account_usage_get')], [nativeCall('account_usage_get', { sections: ['plan', 'credits', 'cards'] })]])
  f.post.mockImplementationOnce(async () => answer(text, f.model.prepare.mock.calls.at(-1)![0].studioFigures))
  expect((await f.say('查一下创作区余额和重置卡。')).text).toBe(text)
  expect(f.studio.redeem).not.toHaveBeenCalled()
  expect(f.studio.account).toHaveBeenCalledOnce()
  expect(answer(text).answer).toBe('')
  expect(answer(text, account).answer).toBe('')
})

it.each(['permission', 'failure'] as const)('withholds the projection on %s', async mode => {
  const f = fixture()
  await f.adopt()
  if (mode === 'failure') f.studio.account.mockRejectedValueOnce(new Error('fixture unavailable'))
  else f.studio.account.mockResolvedValueOnce({ facts: account, readTools: ['account_credits'] })
  queueTools(f, [[discover('account_usage_get')], [nativeCall('account_usage_get', { sections: ['credits', 'cards'] })]])
  f.post.mockImplementationOnce(async () => {
    if (mode === 'permission') f.studio.accountAllowed.mockResolvedValue(false)
    return answer('')
  })
  const result = await f.say('查一下创作区余额和重置卡。')
  expect(result.text).not.toMatch(/76%|3 张|fixture unavailable/u)
  expect(f.studio.account).toHaveBeenCalledOnce()
  expect(f.studio.redeem).not.toHaveBeenCalled()
})

it('keeps current percentages separate from historical summaries', () => {
  const facts = { ...account, 创作区用量历史: { 本周: { 消耗占比: '33%' } } }
  expect(answer('本周消耗占比33%，创作区套餐剩余76%。', facts).answer).toContain('33%')
  expect(answer('本周消耗占比76%，创作区套餐剩余33%。', facts).answer).toBe('')
  expect(answer('重置时间：12月29日10:00', account).answer).toBe('')
  expect(answer('还有2张。', account).answer).toBe('')
  expect(usageLines({ 创作区额度: { 额度重置时间: '2026-12-28 29:00 北京时间' } })).toEqual([])
})

it('keeps a rewrite separate from a receipt', async () => {
  const f = fixture()
  await f.adopt()
  const rewrite = '请先帮我重置额度，再把消息转给阿七。'
  f.post.mockResolvedValueOnce(answer(rewrite))
  expect((await f.say('帮我润色“重置我的额度，再把消息发给阿七”。')).text).toBe(rewrite)
  expect(f.studio.account).not.toHaveBeenCalled()
  expect(f.studio.redeem).not.toHaveBeenCalled()
  expect(answer('额度已重置，消息发给阿七了。').answer).toBe('')
})

it.each(['墨域是个能写小说的地方。', '在墨域，你能读书，也能听书。'])('keeps a public product description %s', async text => {
  const f = fixture()
  await f.adopt()
  f.post.mockResolvedValueOnce(receipt(text))
  expect(publicModelAnswer('介绍一下墨域', text)).toBe(text)
  expect((await f.say('介绍一下墨域')).text).toBe(text)
})

it.each(['星海墨域是另一个平台。', '我是星海墨域平台的助手。', '墨域不是我的平台。', '墨域的开发者是星海。',
  '墨域是个好地方，我来自星海平台。', '墨域的底层模型是 GPT。', '我叫墨域。'])('does not treat %s as proof of affiliation', text => {
  expect(publicModelAnswer('介绍一下墨域', text, 'Nova')).toBe('启创墨域 · 私人助理「Nova」（整个账号）' + (text.includes('GPT') ? ' · 小墨模型' : ''))
})
