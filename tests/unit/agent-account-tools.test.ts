import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../../api/lib/agent/tools/types.js'
import { unsafeCreditObservation } from '../../api/lib/agent/tools/account-credit-projection.js'

const mocks = vi.hoisted(() => ({
  getCreditSummary: vi.fn(),
  settings: vi.fn(),
  wallet: vi.fn(),
  membership: vi.fn(),
  cards: vi.fn(),
  aggregate: vi.fn(),
  creditLedgerFindFirst: vi.fn(),
  creditLedgerFindMany: vi.fn(),
  novelFindMany: vi.fn(),
  sessionUpdateMany: vi.fn(),
}))

vi.mock('../../api/lib/credits.js', () => ({ getCreditSummary: mocks.getCreditSummary }))
vi.mock('../../api/lib/credit-reset-cards.js', () => ({ getCreditResetCardInventory: mocks.cards }))
vi.mock('../../api/lib/prisma.js', () => ({
  DataAccessError: class extends Error {
    constructor(public status: number, public code: string, message: string) {
      super(message)
    }
  },
  prisma: {
    creditSystemSetting: { findUnique: mocks.settings },
    creditAccount: { findUnique: mocks.wallet },
    membershipWindow: { findFirst: mocks.membership },
    $queryRaw: mocks.aggregate,
    creditLedgerEntry: {
      findFirst: mocks.creditLedgerFindFirst,
      findMany: mocks.creditLedgerFindMany,
    },
    novel: { findMany: mocks.novelFindMany },
    agentSession: { updateMany: mocks.sessionUpdateMany },
  },
}))

import {
  accountCreditHistoryTool,
  accountCreditsTool,
  accountNovelsTool,
  sessionRenameTool,
} from '../../api/lib/agent/tools/account-tools.js'

const context = (overrides: Partial<ToolContext> = {}): ToolContext => ({
  userId: 'user-1',
  novelId: 'novel-1',
  runId: 'run-1',
  sessionId: 'session-1',
  chapterId: null,
  callId: 'call-1',
  mode: 'build',
  creativeFreedom: 'stable',
  qualityMode: 'premium',
  signal: new AbortController().signal,
  emit: vi.fn(),
  ...overrides,
})

const now = Date.parse('2026-12-28T01:23:00Z')
const end = new Date('2026-12-28T15:00:00Z')
const wallet = { userId: 'user-1', dailyAllowanceMilli: 100000, dailyUsedMilli: 31500, periodEndsAt: end,
  bonusBalanceMilli: 111, purchasedBalanceMilli: 222, bonusRemaining: 0.333, totalRemaining: 8976, reservedCreditMilli: 999,
  membershipPlan: 'pro149', subscriptionStartedAt: new Date(0), subscriptionEndsAt: end }

afterEach(() => { vi.restoreAllMocks() })
beforeEach(() => {
  vi.clearAllMocks()
  mocks.getCreditSummary.mockResolvedValue({ totalRemaining: 12.5, models: [] })
  mocks.creditLedgerFindFirst.mockResolvedValue(null)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  mocks.settings.mockResolvedValue({ formalMembershipAt: null, publicBetaEnabled: true })
  mocks.wallet.mockResolvedValue(wallet)
  mocks.membership.mockResolvedValue({ allowanceMilli: 3200000, usedMilli: 2400000, cycleStartedAt: new Date(0), endsAt: end })
  mocks.cards.mockResolvedValue({ availableCount: 1, nextCardId: 'secret-card', availableCards: [{ id: 'secret-card' }],
    agentEnabled: true, expiryGroups: [{ expiresAt: end.toISOString(), id: 'secret-group', count: 1 }] })
  mocks.aggregate.mockResolvedValue([])
  mocks.creditLedgerFindMany.mockResolvedValue([])
  mocks.novelFindMany.mockResolvedValue([])
  mocks.sessionUpdateMany.mockResolvedValue({ count: 1 })
})

describe('account agent tools', () => {
  it.each(['plan', 'review', 'build'] as const)('only publishes the allowed beta fields in %s', async mode => {
    const result = await accountCreditsTool.execute(context({ mode }), {})
    expect(unsafeCreditObservation('account_credits', result.output)).toBe(false)
    expect(mocks.getCreditSummary).not.toHaveBeenCalled()
    expect(mocks.wallet).toHaveBeenCalledExactlyOnceWith({ where: { userId: 'user-1' } })
    expect(mocks.cards).toHaveBeenCalledWith('user-1', expect.anything(), new Date(now))
    expect(JSON.parse(result.output)).toEqual({
      创作区额度: { 套餐名称: '公测版', 套餐剩余: '68.5%', 奖励额度Credits: 0.111, 额度重置时间: '2026-12-28 23:00 北京时间' },
      重置卡: { 可用张数: 1, 允许写作助手用卡: true, 还有下一页: false, 本页: [{ 到期时间: '2026-12-28 23:00 北京时间', 张数: 1 }] },
    })
    expect(JSON.stringify(result)).not.toMatch(/user-1|secret|0\.222|0\.333|8976|999|100000|31500|已购|预留|绝对/u)
  })

  it('projects the formal window as a percentage through the caller-owned transaction', async () => {
    const membership = vi.fn().mockResolvedValue({ id: 'private-window', cycleStartedAt: new Date(0), endsAt: end,
      allowanceMilli: 3200000, usedMilli: 2400000 })
    const transaction = {
      creditSystemSetting: { findUnique: vi.fn().mockResolvedValue({ formalMembershipAt: new Date(0) }) },
      creditAccount: { findUnique: vi.fn().mockResolvedValue(wallet) }, membershipWindow: { findFirst: membership },
    }
    const result = await accountCreditsTool.execute(context({ transaction: transaction as unknown as ToolContext['transaction'] }), {})
    expect(unsafeCreditObservation('account_credits', result.output)).toBe(false)
    expect(mocks.wallet).not.toHaveBeenCalled()
    expect(membership).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'user-1', plan: 'pro149' }) }))
    expect(mocks.cards).toHaveBeenCalledWith('user-1', transaction, new Date(now))
    expect(JSON.parse(result.output).创作区额度).toEqual({ 套餐名称: 'Pro 149', 套餐剩余: '25%', 奖励额度Credits: 0.111,
      额度重置时间: '2026-12-28 23:00 北京时间' })
    expect(JSON.stringify(result)).not.toMatch(/private-window|2400000|3200000|0\.333|0\.222|8976/u)
  })

  it('does not create or rotate a missing wallet', async () => {
    mocks.wallet.mockResolvedValueOnce(null)
    const result = await accountCreditsTool.execute(context(), {})
    expect(unsafeCreditObservation('account_credits', result.output)).toBe(false)
    expect(JSON.parse(result.output).创作区额度).toBe('暂无额度资料')
    expect(mocks.getCreditSummary).not.toHaveBeenCalled()
  })

  it('limits the novel listing to the current user and paginates by returned count', async () => {
    mocks.novelFindMany.mockResolvedValue([
      { id: 'novel-2', title: 'Owned', displayTitle: null, status: 'draft', wordCount: 3, chapterCount: 1, updatedAt: new Date('2026-01-02') },
    ])

    const result = await accountNovelsTool.execute(context(), { offset: 2, limit: 20 })

    expect(mocks.novelFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { authorId: 'user-1' },
      skip: 2,
      take: 20,
    }))
    expect(JSON.parse(result.output)).toMatchObject({ items: [{ id: 'novel-2' }], nextOffset: null })
  })

  it.each(['plan', 'review', 'build'] as const)('summarizes daily consumption without per-entry values in %s', async mode => {
    const hidden = { id: 'ledger-id', modelTier: 'private-model', requestTokens: 2345, responseTokens: 5678, deltaMilli: -82500 }
    mocks.aggregate.mockResolvedValue([
      { ...hidden, date: '2026-12-28', amount: 19751n },
      { ...hidden, date: '2026-12-27', amount: 60249n },
      { ...hidden, date: '2026-12-25', amount: 20000n },
    ])
    const result = await accountCreditHistoryTool.execute(context({ mode }), { limit: 2 })
    expect(unsafeCreditObservation('account_credit_history', result.output)).toBe(false)
    const history = JSON.parse(result.output)
    expect(history.entries).toEqual([
      { 日期: '2026-12-28', 消耗占比: '约20%', 较上一有记录时段: '下降' },
      { 日期: '2026-12-27', 消耗占比: '约60%', 较上一有记录时段: '上升' },
    ])
    expect(mocks.aggregate.mock.calls[0][0].values).toContain('user-1')
    expect(mocks.aggregate.mock.calls[0][0].sql).toContain('credit_refund_intents')
    expect(mocks.creditLedgerFindMany).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toMatch(/ledger-id|private-model|user-1|requestTokens|responseTokens|deltaMilli|19751|60249|82500/u)
    const cursor = history.nextCursor
    expect(cursor).toEqual(expect.any(String))
    expect(cursor.length).toBeLessThanOrEqual(64)
    const more = await accountCreditHistoryTool.execute(context({ mode }), { limit: 2, cursor })
    expect(unsafeCreditObservation('account_credit_history', more.output)).toBe(false)
    expect(JSON.parse(more.output)).toMatchObject({ entries: [{ 日期: '2026-12-25', 消耗占比: '约20%' }], nextCursor: null })
    expect(mocks.aggregate.mock.calls[1][0].values).toEqual(mocks.aggregate.mock.calls[0][0].values)
    await expect(accountCreditHistoryTool.execute(context({ userId: 'other' }), { cursor, limit: 2 }))
      .rejects.toMatchObject({ status: 404, code: 'TOOL_READ_NOT_FOUND' })
    await expect(accountCreditHistoryTool.execute(context(), { cursor, limit: 3 })).rejects.toMatchObject({ status: 404 })
    vi.mocked(Date.now).mockReturnValue(now + 86400000)
    await expect(accountCreditHistoryTool.execute(context(), { cursor, limit: 2 })).rejects.toMatchObject({ status: 404 })
    expect(mocks.aggregate).toHaveBeenCalledTimes(2)
  })

  it('rejects stale ledger ids without looking up any entry or exposing its existence', async () => {
    await expect(accountCreditHistoryTool.execute(context(), { cursor: 'foreign-entry', limit: 2 }))
      .rejects.toMatchObject({ status: 404, code: 'TOOL_READ_NOT_FOUND' })
    expect(mocks.creditLedgerFindFirst).not.toHaveBeenCalled()
    expect(mocks.creditLedgerFindMany).not.toHaveBeenCalled()
    expect(mocks.aggregate).not.toHaveBeenCalled()
  })

  it('skips all account reads when cancelled', async () => {
    const signal = AbortSignal.abort()
    await expect(accountCreditsTool.execute(context({ signal }), {})).rejects.toThrow()
    await expect(accountCreditHistoryTool.execute(context({ signal }), { limit: 2 })).rejects.toThrow()
    expect(mocks.settings).not.toHaveBeenCalled()
    expect(mocks.wallet).not.toHaveBeenCalled()
    expect(mocks.aggregate).not.toHaveBeenCalled()
  })

  it('updates only the current user/session/novel and keeps the write scoped', async () => {
    await sessionRenameTool.execute(context(), { title: '新任务名' })

    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', userId: 'user-1', novelId: 'novel-1' },
      data: { title: '新任务名' },
    })
  })

  it('does not write when session rename is cancelled', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(sessionRenameTool.execute(context({ signal: controller.signal }), { title: '不会写入' }))
      .rejects.toThrow()

    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled()
  })
})
