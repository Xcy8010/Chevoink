import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, RefreshCcw } from 'lucide-react'
import Button from '@/components/ui/Button'
import { fetchCreditActivity } from '@/features/account/credits-api'
import { formatTokenCount, shiftUsageDate } from '@/features/account/membership-usage'
import { cn } from '@/lib/utils'
import { formatRunDuration } from '../../../../shared/agent-timing'
import type { CreditActivityDay } from '../../../../shared/contracts/credits'

function TokenActivityHeatmap({
  activity,
  startedAt,
  endsAt,
}: {
  activity: CreditActivityDay[]
  startedAt: string
  endsAt: string
}) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [tooltip, setTooltip] = useState<{
    day: CreditActivityDay
    left: number
    top: number
    placement: 'top' | 'bottom'
  } | null>(null)
  const { cells, columnCount, labels, peakTokens } = useMemo(() => {
    const activityByDate = new Map(activity.map((day) => [day.date, day]))
    const days: CreditActivityDay[] = []
    for (let date = startedAt, guard = 0; date <= endsAt && guard < 370; date = shiftUsageDate(date, 1), guard += 1) {
      days.push(activityByDate.get(date) ?? { date, tokens: 0, eventCount: 0 })
    }
    const leading = new Date(`${startedAt}T00:00:00.000Z`).getUTCDay()
    const allCells: Array<CreditActivityDay | null> = [...Array.from({ length: leading }, () => null), ...days]
    const months: Array<{ label: string; column: number }> = []
    let previousMonth = ''
    days.forEach((day, index) => {
      const month = day.date.slice(0, 7)
      if (month === previousMonth) return
      previousMonth = month
      months.push({
        label: new Intl.DateTimeFormat('zh-CN', { month: 'short', timeZone: 'UTC' }).format(new Date(`${day.date}T00:00:00.000Z`)),
        column: Math.floor((leading + index) / 7),
      })
    })
    return {
      cells: allCells,
      columnCount: Math.ceil(allCells.length / 7),
      labels: months,
      peakTokens: Math.max(0, ...activity.map((day) => (day.tokens ?? 0))),
    }
  }, [activity, endsAt, startedAt])

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (scroller && window.matchMedia?.('(max-width: 639px)')?.matches) {
      scroller.scrollLeft = scroller.scrollWidth
    }
  }, [cells.length])

  useEffect(() => {
    if (!tooltip) return
    const hideTooltip = () => setTooltip(null)
    window.addEventListener('resize', hideTooltip)
    window.addEventListener('scroll', hideTooltip, true)
    return () => {
      window.removeEventListener('resize', hideTooltip)
      window.removeEventListener('scroll', hideTooltip, true)
    }
  }, [tooltip])

  const showTooltip = (day: CreditActivityDay, target: HTMLElement) => {
    const rect = target.getBoundingClientRect()
    const halfWidth = Math.min(112, Math.max(0, (window.innerWidth - 24) / 2))
    setTooltip({
      day,
      left: Math.min(window.innerWidth - halfWidth - 12, Math.max(halfWidth + 12, rect.left + rect.width / 2)),
      top: rect.top >= 92 ? rect.top - 8 : rect.bottom + 8,
      placement: rect.top >= 92 ? 'top' : 'bottom',
    })
  }

  const levelClass = (tokens: number) => {
    if (tokens <= 0 || peakTokens <= 0) return 'bg-[#eceeed] dark:bg-white/[.06]'
    const ratio = tokens / peakTokens
    if (ratio <= 0.15) return 'bg-[#d5e3de] dark:bg-[#24463a]'
    if (ratio <= 0.4) return 'bg-[#a9c8bd] dark:bg-[#356451]'
    if (ratio <= 0.7) return 'bg-[#719f8e] dark:bg-[#4c806c]'
    return 'bg-[#386c59] dark:bg-[#72a590]'
  }

  const width = columnCount * 13 - 3
  return (
    <>
      <div ref={scrollerRef} className="overflow-x-auto pb-1" role="group" aria-label={`过去一年共有 ${activity.length} 个 Token 使用日`}>
        <div className="min-w-[685px]" style={{ width }}>
          <div className="grid w-max grid-flow-col grid-rows-7 gap-[3px]">
            {cells.map((day, index) => day ? (
              <button
                type="button"
                key={day.date}
                tabIndex={(day.tokens ?? 0) > 0 ? 0 : -1}
                aria-label={`${day.date}，${formatTokenCount((day.tokens ?? 0))} Token，${day.eventCount} 次调用`}
                data-activity-date={day.date}
                onMouseEnter={(event) => showTooltip(day, event.currentTarget)}
                onMouseLeave={() => setTooltip(null)}
                onClick={(event) => showTooltip(day, event.currentTarget)}
                onFocus={(event) => showTooltip(day, event.currentTarget)}
                onBlur={() => setTooltip(null)}
                className={cn(
                  'h-2.5 w-2.5 rounded-[2px] outline-none ring-offset-1 ring-offset-white focus-visible:ring-2 focus-visible:ring-[#71857c] dark:ring-offset-[#111318]',
                  levelClass((day.tokens ?? 0)),
                )}
              />
            ) : <span key={`empty-${index}`} aria-hidden className="h-2.5 w-2.5" />)}
          </div>
          <div className="relative mt-2 h-4 text-[10px] text-[var(--text-tertiary)]">
            {labels.map((month) => <span key={`${month.label}-${month.column}`} className="absolute whitespace-nowrap" style={{ left: month.column * 13 }}>{month.label}</span>)}
          </div>
        </div>
      </div>
      {tooltip ? createPortal(
        <div
          role="tooltip"
          data-token-activity-tooltip
          className={cn(
            'pointer-events-none fixed z-[220] w-max max-w-[calc(100vw-24px)] -translate-x-1/2 rounded-[10px] border border-white/10 bg-[#171a1f] px-3 py-2 text-left text-white shadow-[0_10px_30px_rgba(15,23,42,.22)]',
            tooltip.placement === 'top' && '-translate-y-full',
          )}
          style={{ left: tooltip.left, top: tooltip.top }}
        >
          <p className="text-[11px] font-medium">{new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${tooltip.day.date}T00:00:00.000Z`))}</p>
          <p className="mt-1 text-[10px] text-white/70">{formatTokenCount(tooltip.day.tokens ?? 0)} Token · {tooltip.day.eventCount} 次调用</p>
        </div>
        , document.body) : null}
    </>
  )
}

export default function StudioProfileAnalytics({ userId, novelCount }: { userId: string; novelCount: number }) {
  const activity = useQuery({ queryKey: ['credits', 'activity', 'profile', userId], queryFn: fetchCreditActivity, staleTime: 20_000 })
  const stats = activity.data?.stats
  if (activity.isPending) return <div role="status" className="space-y-6" aria-label="正在加载 Token 活动">
    <div className="studio-profile-stats" aria-hidden>{Array.from({ length: 5 }, (_, index) => <div key={index}><span className="skeleton-shimmer mx-auto block h-5 w-14 rounded" /><span className="skeleton-shimmer mx-auto mt-2 block h-3 w-16 rounded" /></div>)}</div>
    <div className="skeleton-shimmer h-36 rounded-[14px]" />
  </div>
  if (!stats) return <div role="alert" className="flex min-h-40 flex-col items-center justify-center rounded-[14px] border border-[var(--border-subtle)] px-6 text-center">
    <p className="text-sm text-[var(--text-secondary)]">暂时无法读取 Token 活动。</p>
    <Button size="sm" className="mt-4" onClick={() => void activity.refetch()}><RefreshCcw className="h-3.5 w-3.5" />重新加载</Button>
  </div>

  const formatDays = (value: number) => value.toLocaleString('zh-CN') + ' 天'
  const recordedPeak = stats.peakDailyTokens ?? (stats.activity.some(day => day.tokens !== undefined)
    ? Math.max(0, ...stats.activity.map(day => day.tokens ?? 0)) : null)
  const longestTask = stats.longestTaskSeconds
  return <>
    <dl className="studio-profile-stats">
      {[
        ['累计 Token 数', formatTokenCount(stats.totalTokens)],
        ['Token 使用峰值', recordedPeak === null ? '—' : formatTokenCount(recordedPeak)],
        ['最长任务用时', longestTask == null ? '—' : formatRunDuration(longestTask * 1000)],
        ['最长连续天数', formatDays(stats.longestStreakDays)],
        ['当前连续天数', formatDays(stats.currentStreakDays)],
      ].map(([label, value]) => <div key={label}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}
    </dl>
    <section className="studio-settings-card mt-6 py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold"><CalendarDays className="h-4 w-4 text-[var(--text-secondary)]" />Token 活动</h3>
        <p className="text-xs text-[var(--text-tertiary)]">过去一年 · UTC+8</p>
      </div>
      {stats.activity.length > 0 && stats.activity.every(day => day.tokens === undefined) ? <p className="py-6 text-xs text-[var(--text-tertiary)]">暂无每日 Token 数据</p> : <>
        <div className="mt-5"><TokenActivityHeatmap activity={stats.activity} startedAt={stats.activityStartedAt} endsAt={stats.activityEndsAt} /></div>
        <div className="mt-2 flex items-center justify-end gap-1.5 text-[10px] text-[var(--text-tertiary)]"><span>少</span>{['bg-[#eceeed] dark:bg-white/[.06]', 'bg-[#d5e3de] dark:bg-[#24463a]', 'bg-[#a9c8bd] dark:bg-[#356451]', 'bg-[#719f8e] dark:bg-[#4c806c]', 'bg-[#386c59] dark:bg-[#72a590]'].map((color) => <span key={color} className={cn('h-2.5 w-2.5 rounded-[2px]', color)} aria-hidden />)}<span>多</span></div>
      </>}
    </section>
    <div className="mt-7 grid gap-7 md:grid-cols-2">
      <section><h3 className="text-sm font-semibold">活动洞察</h3>
        <dl className="mt-3 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">{[
          ['模型调用', stats.totalModelCalls.toLocaleString('zh-CN') + ' 次'],
          ['Agent 任务', stats.agentRuns.toLocaleString('zh-CN') + ' 次'],
          ['活跃天数', formatDays(stats.activeDays)],
          ['缓存命中率', stats.cacheHitRate === null ? '—' : stats.cacheHitRate + '%'],
          ['作品数量', novelCount.toLocaleString('zh-CN')],
        ].map(([label, value]) => <div key={label} className="flex items-center justify-between gap-4 py-2.5 text-xs"><dt className="text-[var(--text-secondary)]">{label}</dt><dd className="font-medium tabular-nums">{value}</dd></div>)}</dl>
      </section>
      <section><h3 className="text-sm font-semibold">常用模型</h3>
        <ul className="mt-3 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">{stats.modelUsage.length > 0 ? stats.modelUsage.map(model => <li key={model.label} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 text-xs">
          <span className="break-words font-medium">{model.label}</span>
          <span className="text-[var(--text-secondary)]">{formatTokenCount(model.tokens)} Token · {model.calls.toLocaleString('zh-CN')} 次</span>
        </li>) : <li className="py-8 text-center text-xs text-[var(--text-tertiary)]">尚无模型调用记录</li>}</ul>
      </section>
    </div>
  </>
}
