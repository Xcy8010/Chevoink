import { ResetCardSection } from '@/features/account/ResetCards'
import { useLinkFocus } from '@/features/ink-assistant/ink-link-focus'
import ActivityTrend from './ActivityTrend'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import type { CreditAccountSummary, CreditActivityPayload } from '../../../shared/contracts/credits'
import AccountDestinationLink from './AccountDestinationLink'
import { AccountUsageSkeleton } from './AccountUsageSkeleton'
import { formatCreditAmount } from './credit-format'
import { fetchUsageAnalytics } from './credits-api'
import { formatTokenCount, membershipQuota, shiftUsageDate } from './membership-usage'
import { useModelCreditSummary } from './use-model-prices'
import './account-usage.css'

const count = new Intl.NumberFormat('zh-CN')
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const shortDate = (date: string) => date.slice(5).replace('-', '/')
const periodDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric' })
// Match the luminance of the two main series so neither edge appears wider.
const palette = ['#44aaf5', '#e78d45', '#5dc68d', '#c47d4e', '#bb6286', '#748194']

function ReadError({ children, retry }: { children: string; retry: () => void }) {
  return <div role="alert" className="membership-usage-error"><span>{children}</span><button type="button" className="membership-usage-action" onClick={retry}>重试</button></div>
}

function Balance({ account, cardsEntry }: { account: CreditAccountSummary; cardsEntry?: string }) {
  const reveal = useLinkFocus<HTMLDivElement>(cardsEntry)
  const quota = membershipQuota(account)
  const rewards = account.formalMembership?.extraRemaining ?? account.formalMembership?.bonusRemaining ?? account.bonusRemaining
  return <>
    <section aria-label="当前套餐" className="membership-usage-section">
      <h2>当前套餐</h2>
      <div className="membership-usage-plan">
        <div>
          <strong>{quota.planLabel}</strong>
          {quota.price !== undefined && <p>¥{quota.price} / 月</p>}
          {account.formalMembership?.subscriptionEndsAt && <p>到期时间 <time dateTime={account.formalMembership.subscriptionEndsAt}>{periodDate.format(new Date(account.formalMembership.subscriptionEndsAt))}</time></p>}
        </div>
        <AccountDestinationLink href="/plan" className="membership-usage-action">查看套餐</AccountDestinationLink>
      </div>
    </section>
    <section aria-label="套餐限额" className="membership-usage-section">
      <h2>套餐限额</h2>
      <div className="membership-usage-limits">
        <div className="membership-usage-card">
          <div className="membership-usage-limit-label"><h3>{quota.label}</h3></div>
          <div className="membership-usage-row">
            <span>{quota.startsOnUse ? account.plan === 'free' ? '30天后重置' : '7天后重置' : quota.resetLabel ? <><time dateTime={quota.resetsAt ?? undefined}>{quota.resetLabel}</time> 重置</> : null}</span>
            <strong>{quota.percent === null ? '未开通' : '剩余 ' + quota.percent + '%'}</strong>
          </div>
          {quota.percent !== null && <div role="meter" aria-label={quota.label + '剩余'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={quota.percent} className="membership-usage-meter"><span style={{ width: (quota.fraction ?? 0) * 100 + '%' }} /></div>}
        </div>
        <div className="membership-usage-card">
          <div className="membership-usage-limit-label"><h3>额度</h3></div>
          <p className="membership-usage-row"><span>奖励与已购额度</span><strong>{formatCreditAmount(rewards)} Credits</strong></p>
        </div>
      </div>
    </section>
    {cardsEntry ? <div id="reset-cards" tabIndex={-1} ref={reveal}>
      {account.resetCards ? <ResetCardSection cards={account.resetCards} /> : <p role="status">当前账号暂时没有可查看的重置卡信息。</p>}
    </div> : account.resetCards && <ResetCardSection cards={account.resetCards} />}
  </>
}

function UsageOverview({ cardsEntry }: { cardsEntry?: string }) {
  const summary = useModelCreditSummary()
  return <>
    {summary.isError && <ReadError retry={() => void summary.refetch()}>无法更新额度概览</ReadError>}
    {summary.data ? <Balance account={summary.data} cardsEntry={cardsEntry} /> : summary.isPending && <AccountUsageSkeleton />}
    <div className="membership-usage-packs">
      <span>额度包</span>
      <AccountDestinationLink href="/packs" className="membership-usage-action">购买额度包<ExternalLink size={14} aria-hidden /></AccountDestinationLink>
    </div>
  </>
}

type Group = 'functions' | 'models'
type Activity = CreditActivityPayload['stats']

function TokenHistory({ stats, days, group, onGroupChange }: { stats: Activity; days: number; group: Group; onGroupChange: (group: Group) => void }) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const activity = new Map(stats.activity.map(day => [day.date, day]))
  const dates = Array.from({ length: days }, (_, index) => shiftUsageDate(stats.activityEndsAt, index + 1 - days))
  const totals = new Map<string, number>()
  const rows = dates.map(date => {
    const breakdown = new Map<string, number>()
    const day = activity.get(date)
    for (const item of day?.[group] ?? []) {
      if (item.tokens <= 0) continue
      breakdown.set(item.label, (breakdown.get(item.label) ?? 0) + item.tokens)
      totals.set(item.label, (totals.get(item.label) ?? 0) + item.tokens)
    }
    return { date, tokens: day?.tokens ?? 0, breakdown }
  })
  const total = rows.reduce((sum, day) => sum + day.tokens, 0)
  const peak = Math.max(1, ...rows.map(day => day.tokens))
  const top = [...totals].sort((a, b) => b[1] - a[1]).slice(0, palette.length - 1)
  const series = top.map(([label, tokens], index) => ({ label, tokens, color: palette[index] }))
  const other = Math.max(0, total - series.reduce((sum, item) => sum + item.tokens, 0))
  const selected = rows.find(day => day.date === selectedDate)
  return <div className="membership-usage-card membership-usage-chart">
    <div className="membership-usage-row membership-usage-chart-head">
      <div><p>{shortDate(dates[0])} – {shortDate(stats.activityEndsAt)}</p><strong>{formatTokenCount(total)} <small>Token</small></strong></div>
      <div className="membership-usage-toggle" role="group" aria-label="用量分组">
        <button type="button" aria-pressed={group === 'functions'} onClick={() => onGroupChange('functions')}>按功能</button>
        <button type="button" aria-pressed={group === 'models'} onClick={() => onGroupChange('models')}>按模型</button>
      </div>
    </div>
    {total > 0 ? <>
      <div className="membership-usage-bars" role="group" aria-label="每日 Token 用量">
        {rows.map((day, index) => {
          const known = series.reduce((sum, item) => sum + (day.breakdown.get(item.label) ?? 0), 0)
          // Paint one silhouette with shared hard stops, rather than rounding
          // each segment height independently at fractional display scales.
          const parts = [
            { tokens: Math.max(0, day.tokens - known), color: palette[palette.length - 1] },
            ...series.map(item => ({ tokens: day.breakdown.get(item.label) ?? 0, color: item.color })),
          ].filter(part => part.tokens > 0)
          const weight = Math.max(day.tokens, known)
          let sum = 0
          const stops = parts.map(part => {
            const start = sum / weight * 100
            sum += part.tokens
            return `${part.color} ${start}% ${sum / weight * 100}%`
          })
          return <button key={day.date} type="button" className="membership-usage-bar"
            aria-label={day.date + '，' + formatTokenCount(day.tokens) + ' Token'}
            aria-pressed={selectedDate === day.date} onClick={() => setSelectedDate(day.date)}>
            <span className="membership-usage-bar-stack" aria-hidden="true" style={{
              height: (day.tokens / peak * 100) + '%',
              background: parts.length > 1 ? `linear-gradient(to top, ${stops.join(', ')})` : parts[0]?.color,
            }} />
            <span className="membership-usage-bar-date" aria-hidden="true">{(index === 0 || index === rows.length - 1 || index === Math.floor(rows.length / 2)) && shortDate(day.date)}</span>
          </button>
        })}
      </div>
      <p className="membership-usage-chart-detail" aria-live="polite">{selected ? selected.date + ' · ' + formatTokenCount(selected.tokens) + ' Token' : 'UTC+8'}</p>
      <ul className="membership-usage-key">
        {[...series, ...(other > 0 ? [{ label: '其他', tokens: other, color: palette.at(-1) }] : [])].map(item => (
          <li key={item.label} style={{ borderColor: item.color }}>
            <span>{item.label}</span>
            <strong>{percent.format(item.tokens / total)}</strong>
          </li>
        ))}
      </ul>
    </> : <p className="membership-usage-empty">{stats.activity.length > 0 && stats.activity.every(day => day.tokens === undefined) ? '暂无每日 Token 数据' : '此期间暂无 Token 用量'}</p>}
  </div>
}

function UsageAnalytics() {
  const [days, setDays] = useState<7 | 30>(7)
  const [group, setGroup] = useState<Group>('functions')
  const analytics = useQuery({
    queryKey: ['credits', 'activity', days],
    queryFn: ({ signal }) => fetchUsageAnalytics(days, signal),
    staleTime: 20_000,
  })
  const stats = analytics.data?.stats
  const periods = stats?.periodHistory
  const tools = stats?.toolActivity
  return <>
    <section aria-label="用量历史" className="membership-usage-section">
      <div className="membership-usage-row membership-usage-heading">
        <h2>用量历史</h2>
        <div className="membership-usage-toggle" role="group" aria-label="分析时间范围">
          {([7, 30] as const).map(range => <button key={range} type="button" aria-pressed={days === range} onClick={() => setDays(range)}>{range} 天</button>)}
        </div>
      </div>
      {analytics.isError && <ReadError retry={() => void analytics.refetch()}>无法更新用量分析</ReadError>}
      {stats ? <TokenHistory key={days} stats={stats} days={days} group={group} onGroupChange={setGroup} /> : analytics.isPending && <AccountUsageSkeleton analytics />}
    </section>
    {stats && <>
      <section aria-label="套餐用量历史" className="membership-usage-section">
        <h2>套餐用量历史</h2>
        {periods && periods.length > 0 ? <ul className="membership-usage-list">{periods.map(period => <li key={period.startedAt}>
          <div><time dateTime={period.startedAt}>{periodDate.format(new Date(period.startedAt))}</time> – <time dateTime={period.endsAt}>{periodDate.format(new Date(period.endsAt))}</time>
            <p>{formatTokenCount(period.tokens)} Token · {count.format(period.calls)} 次调用</p>
          </div>
          {period.remainingPercent !== undefined && <strong>剩余 {period.remainingPercent}%</strong>}
        </li>)}</ul> : <p className="membership-usage-empty">暂无周期记录</p>}
      </section>
      {stats.dailyCounts ? (['tool','message'] as const).map(kind=><ActivityTrend key={kind+days} kind={kind} days={days} changeRange={setDays} end={stats.activityEndsAt} rows={stats.dailyCounts!}/>) : <section aria-label="工具活动" className="membership-usage-section">
        <div className="membership-usage-row membership-usage-heading">
          <h2>工具活动</h2>
          {tools && tools.length > 0 && <span>共 {count.format(tools.reduce((sum, tool) => sum + tool.calls, 0))} 次调用</span>}
        </div>
        {tools && tools.length > 0 ? <ul className="membership-usage-list">{tools.map(tool => <li key={tool.label}><span>{tool.label}</span><strong>{count.format(tool.calls)} 次</strong></li>)}</ul> : <p className="membership-usage-empty">此期间暂无工具活动</p>}
      </section>}
    </>}
  </>
}

export function AccountUsagePanel({ cardsEntry }: { cardsEntry?: string }) {
  const [view, setView] = useState<'overview' | 'analytics'>('overview')
  return <div className="membership-usage">
    <p className="usage-intro">跟踪创作活动，查看套餐限额。</p>
    <div className="membership-usage-switch" role="group" aria-label="使用情况视图">
      <button type="button" aria-pressed={view === 'overview'} onClick={() => setView('overview')}>概览</button>
      <button type="button" aria-pressed={view === 'analytics'} onClick={() => setView('analytics')}>分析</button>
    </div>
    {view === 'overview' ? <UsageOverview cardsEntry={cardsEntry} /> : <UsageAnalytics />}
  </div>
}
