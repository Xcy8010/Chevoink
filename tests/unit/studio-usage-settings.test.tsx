// @vitest-environment jsdom
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { CreditAccountSummary, CreditActivityPayload } from '../../shared/contracts/credits'
import { fetchCreditSummary, fetchCreditUsage, fetchUsageAnalytics } from '@/features/account/credits-api'
import StudioSettingsDialog, { type StudioSettingsSection } from '@/features/studio/components/StudioSettingsDialog'
import StudioProfileAnalytics from '@/features/studio/components/StudioProfileAnalytics'
import { useStudioCredits } from '@/features/studio/hooks/useStudioCredits'

vi.mock('@/features/account/credits-api', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/account/credits-api')>(),
  fetchCreditActivity: vi.fn(), fetchCreditSummary: vi.fn(), fetchCreditUsage: vi.fn(), fetchUsageAnalytics: vi.fn(),
}))

const account: CreditAccountSummary = {
  plan: 'plus', publicBetaEnabled: false, publicBetaRevision: 1, planLabel: 'Plus',
  bonusRemaining: 50, usedPercent: 25, resetTimeZone: 'UTC+8', globallyPaused: false, suspended: false, models: [],
  formalMembership: {
    subscriptionEndsAt: '2026-12-24T07:00:00Z', periodStartedAt: '2026-11-18T07:00:00Z', resetsAt: '2026-11-25T07:00:00Z',
    awaitingFirstUse: false, bonusRemaining: 50, remainingPercent: 75, spendable: true, walletExhausted: false,
  },
}
const activity: CreditActivityPayload = { account, stats: {
  generatedAt: '2026-11-25T03:00:00Z', ledgerStartedAt: null, activityStartedAt: '2025-11-26', activityEndsAt: '2026-11-25',
  cumulativeSpent: 86, totalTokens: 2_987_654_321_123, peakDailyTokens: 123_000_000, longestTaskSeconds: 3602,
  totalModelCalls: 4, agentRuns: 2, activeDays: 3,
  currentStreakDays: 1, longestStreakDays: 3, cacheHitRate: null,
  modelUsage: [{ label: '测试模型', calls: 3, tokens: 12_000 }],
  activity: [
    { date: '2026-11-17', tokens: 4400, eventCount: 2 },
    { date: '2026-11-19', tokens: 1000, eventCount: 1 },
    { date: '2026-11-25', tokens: 20_000, eventCount: 2, functions: [{ label: 'Agent', tokens: 20_000, calls: 2 }], models: [{ label: '测试模型', tokens: 20_000, calls: 2 }] },
  ],
  toolActivity: [{ label: '联网搜索', tokens: 0, calls: 2 }],
  periodHistory: [{ startedAt: '2026-11-18T07:00:00Z', endsAt: '2026-11-25T07:00:00Z', remainingPercent: 75, tokens: 20_000, calls: 2 }],
} }
let client: QueryClient

beforeAll(async () => { await import('@/features/studio/components/StudioSettingsPanels') })

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.mocked(fetchCreditSummary).mockResolvedValue(account)
  vi.mocked(fetchUsageAnalytics).mockResolvedValue(activity)
})
afterEach(() => { cleanup(); client.clear(); vi.resetAllMocks() })

function RailObserver() { useStudioCredits(60_000); return null }
function openSettings(initialSection: StudioSettingsSection, withRail = false) {
  function Workspace() {
    const [section, setSection] = useState(initialSection)
    return <>{withRail && <RailObserver />}
      <StudioSettingsDialog open section={section} onSectionChange={setSection} onClose={vi.fn()}
        perspective="work" onPerspectiveChange={vi.fn()} autoFollow onAutoFollowChange={vi.fn()}
        novelId="novel" novels={[]} sessionId={null} />
    </>
  }
  render(<QueryClientProvider client={client}><Workspace /></QueryClientProvider>)
}

it('shares the summary request and shows a weekly percentage, Shanghai reset and reward with external plan/pack links', async () => {
  let resolveSummary!: (value: CreditAccountSummary) => void
  vi.mocked(fetchCreditSummary).mockImplementationOnce(() => new Promise(resolve => { resolveSummary = resolve }))
  openSettings('usage', true)
  expect(await screen.findByRole('status', { name: '正在加载额度概览' })).toBeTruthy()
  resolveSummary({ ...account, totalRemaining: 987654, dailyAllowance: 765432, balance: 123456, reserved: 888 })
  const limits = await screen.findByRole('region', { name: '套餐限额' })
  const meter = within(limits).getByRole('meter', { name: '每周限额剩余' })
  expect([meter.getAttribute('aria-valuenow'), meter.getAttribute('aria-valuemax')]).toEqual(['75', '100'])
  expect(limits.textContent).toContain('15:00 重置')
  expect(limits.textContent).toContain('50 Credits')
  expect(limits.textContent).not.toMatch(/987654|765432|123456|888|预留/)
  expect(screen.getByRole('link', { name: '查看套餐' }).getAttribute('href')).toBe('/plan')
  expect(screen.getByRole('link', { name: '购买额度包' }).getAttribute('target')).toBe('_blank')
  expect(fetchCreditSummary).toHaveBeenCalledTimes(1)
  expect(fetchUsageAnalytics).not.toHaveBeenCalled()
  expect(fetchCreditUsage).not.toHaveBeenCalled()
})

it('searches grouped settings and loads 7/30 day breakdowns without reading a Credits ledger', async () => {
  openSettings('general')
  const [desktop] = screen.getAllByRole('navigation', { name: '设置导航' })
  const search = screen.getAllByRole('textbox', { name: '搜索设置' })[0]
  fireEvent.change(search, { target: { value: '账单' } })
  const billing = within(desktop).getByRole('link', { name: '账单' })
  expect(billing.getAttribute('target')).toBe('_blank')
  expect(billing.getAttribute('href')).toBe('/account/billing')
  fireEvent.change(search, { target: { value: 'Token' } })
  expect(within(desktop).getAllByRole('button')).toHaveLength(1)
  fireEvent.click(within(desktop).getByRole('button', { name: '使用情况' }))
  fireEvent.click(await screen.findByRole('button', { name: '分析' }))
  const chart = await screen.findByRole('group', { name: '每日 Token 用量' })
  expect(within(chart).getAllByRole('button')).toHaveLength(7)
  expect(fetchUsageAnalytics).toHaveBeenCalledWith(7, expect.any(AbortSignal))
  expect(screen.getByText('Agent')).toBeTruthy()
  fireEvent.click(within(chart).getByRole('button', { name: /2026-11-25/ }))
  expect(screen.getByText('2026-11-25 · 2万 Token')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '按模型' }))
  expect(screen.getByRole('button', { name: '按模型' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('测试模型')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '30 天' }))
  expect(within(await screen.findByRole('group', { name: '每日 Token 用量' })).getAllByRole('button')).toHaveLength(30)
  expect(fetchUsageAnalytics).toHaveBeenCalledWith(30, expect.any(AbortSignal))
  expect(screen.getByText('测试模型')).toBeTruthy()
  expect(within(screen.getByRole('region', { name: '套餐用量历史' })).getByText('剩余 75%')).toBeTruthy()
  expect(within(screen.getByRole('region', { name: '工具活动' })).getByText('2 次')).toBeTruthy()
  expect(screen.queryByText(/额度流水|Credits 记录/)).toBeNull()
  expect(fetchCreditUsage).not.toHaveBeenCalled()
})

it('keeps errors distinct from empty data and shows the Free cycle length before first use', async () => {
  vi.mocked(fetchCreditSummary).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ...account, plan: 'free', planLabel: 'Free', formalMembership: {
      ...account.formalMembership!, awaitingFirstUse: true, resetsAt: null, periodStartedAt: null, subscriptionEndsAt: null, remainingPercent: 100,
    },
  })
  vi.mocked(fetchUsageAnalytics).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ account, stats: { ...activity.stats, activity: [] } })
  openSettings('usage')
  const error = await screen.findByRole('alert')
  expect(screen.queryByRole('region', { name: '套餐限额' })).toBeNull()
  fireEvent.click(within(error).getByRole('button', { name: '重试' }))
  const limits = await screen.findByRole('region', { name: '套餐限额' })
  expect(within(limits).getByText('30天后重置')).toBeTruthy()
  expect(limits.querySelector('time')).toBeNull()
  expect(within(limits).getByRole('meter', { name: '每月限额剩余' }).getAttribute('aria-valuenow')).toBe('100')
  fireEvent.click(screen.getByRole('button', { name: '分析' }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', '无法更新用量分析重试')
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByText('此期间暂无 Token 用量')).toBeTruthy()
})

it.each(['plus', 'pro69', 'pro149', 'pro299', 'ultra'] as const)('shows the %s cycle length before first use and the real timestamp after it starts', async plan => {
  vi.mocked(fetchCreditSummary).mockResolvedValueOnce({ ...account, plan, formalMembership: {
    ...account.formalMembership!, awaitingFirstUse: true, resetsAt: null, periodStartedAt: null,
  } })
  openSettings('usage')
  const limits = await screen.findByRole('region', { name: '套餐限额' })
  expect(within(limits).getByText('7天后重置')).toBeTruthy()
  expect(limits.querySelector('time')).toBeNull()
  client.setQueryData(['credits', 'summary'], { ...account, plan })
  await waitFor(() => expect(limits.querySelector('time')?.dateTime).toBe(account.formalMembership?.resetsAt))
})

it('renders compact Token profile statistics and daily activity without historical wallet amounts', async () => {
  client.setQueryData(['credits', 'activity', 'profile', 'author'], activity)
  render(<QueryClientProvider client={client}><StudioProfileAnalytics userId="author" novelCount={21} /></QueryClientProvider>)
  expect(screen.getByText('3万亿')).toBeTruthy()
  expect(screen.getByText('1.2亿')).toBeTruthy()
  expect(screen.getByText('1小时0分钟2秒')).toBeTruthy()
  expect(screen.getByText('最长连续天数')).toBeTruthy()
  fireEvent.focus(screen.getByRole('button', { name: '2026-11-25，2万 Token，2 次调用' }))
  expect(await screen.findByRole('tooltip')).toHaveProperty('textContent', '2026年11月25日2万 Token · 2 次调用')
  expect(screen.getByRole('heading', { name: '活动洞察' })).toBeTruthy()
  expect(screen.queryByText(/Credits|累计消耗/)).toBeNull()
})
