import { useState } from 'react'
import type { CreditActivityPayload } from '../../../shared/contracts/credits'
import { shiftUsageDate } from './membership-usage'

const colors = ['#379df4', '#ee974f', '#5dc68d', '#ba89ed', '#f078ac', '#49bbc6']
const fmt = new Intl.NumberFormat('zh-CN')
const labelDate = (date: string) => Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日'
type Counts = NonNullable<CreditActivityPayload['stats']['dailyCounts']>

export default function ActivityTrend({
  kind,
  rows,
  end,
  days,
  changeRange,
}: {
  kind: 'tool' | 'message'
  rows: Counts
  end: string
  days: number
  changeRange: (days: 7 | 30) => void
}) {
  const [hover, setHover] = useState<number | null>(null)
  const title = kind === 'tool' ? '工具活动' : '消息'
  const dates = Array.from({ length: days }, (_, i) => shiftUsageDate(end, i - days + 1))
  const buckets = new Map<string, number[]>()
  for (const item of rows) {
    if (item.kind !== kind || !item.calls) continue
    const index = dates.indexOf(item.date)
    if (index < 0) continue
    const values = buckets.get(item.label) ?? Array<number>(days).fill(0)
    values[index] += item.calls
    buckets.set(item.label, values)
  }
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
  const ranked = [...buckets].sort((a, b) => sum(b[1]) - sum(a[1]) || a[0].localeCompare(b[0]))
  if (ranked.length > colors.length) {
    const rest = ranked.splice(colors.length - 1)
    ranked.push(['其他项目', dates.map((_, i) => sum(rest.map(([, v]) => v[i])))])
  }
  const series = ranked.map(([label, values], i) => ({ label, values, color: colors[i] }))
  const total = sum(series.map((row) => sum(row.values)))
  const peak = Math.max(1, ...series.flatMap((row) => row.values))
  const step = 10 ** Math.floor(Math.log10(Math.max(1, peak / 4)))
  const max = Math.ceil(peak / (4 * step)) * 4 * step
  const x = (i: number) => (i * 100) / (days - 1)
  const y = (v: number) => 100 - (v * 100) / max
  const index = hover === null ? null : Math.min(days - 1, hover)
  return (
    <section className="membership-usage-section trend" aria-label={title}>
      <header className="membership-usage-row">
        <h2>{title}</h2>
        <div className="membership-usage-toggle" aria-label={title + '时间范围'}>
          {([7, 30] as const).map((n) => (
            <button
              key={n}
              aria-label={title + ' ' + n + ' 天'}
              aria-pressed={days === n}
              onClick={() => changeRange(n)}
            >
              {n} 天
            </button>
          ))}
        </div>
      </header>
      <p>
        {kind === 'tool'
          ? '查看联网搜索、网页读取和生图的每日调用次数。'
          : '按模型查看你在创作对话中发送的消息数量。'}
      </p>
      <div className="trend-total">
        {kind === 'tool' ? '工具调用' : '发送消息'}
        <strong>{fmt.format(total)}</strong>
      </div>
      {total === 0 ? (
        <p>此期间暂无记录</p>
      ) : (
        <>
          <div className="trend-grid">
            <div className="trend-scale">
              {[4, 3, 2, 1, 0].map((i) => (
                <span key={i}>{fmt.format((max * i) / 4)}</span>
              ))}
            </div>
            <div
              className="trend-area"
              onPointerLeave={() => setHover(null)}
              onPointerMove={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setHover(Math.max(0, Math.round(((event.clientX - rect.left) / rect.width) * (days - 1))))
              }}
            >
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
                {[0, 25, 50, 75, 100].map((n) => (
                  <line
                    key={n}
                    x1="0"
                    y1={n}
                    x2="100"
                    y2={n}
                    stroke="var(--usage-line)"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {series.map(({ label, values, color }) => (
                  <polyline
                    key={label}
                    points={values.map((v, i) => x(i) + ',' + y(v)).join(' ')}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                    stroke={color}
                    strokeWidth="2.2"
                    strokeLinejoin="round"
                  />
                ))}
                {index !== null && (
                  <line
                    x1={x(index)}
                    x2={x(index)}
                    y1="0"
                    y2="100"
                    stroke="currentColor"
                    strokeDasharray="3"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>
              <input
                type="range"
                min={0}
                max={days - 1}
                value={index ?? 0}
                aria-label={title + '逐日数据'}
                aria-valuetext={
                  dates[index ?? 0] + ' ' + series.map((s) => s.label + ' ' + s.values[index ?? 0]).join('，')
                }
                onChange={(e) => setHover(+e.target.value)}
                onFocus={() => setHover((i) => i ?? 0)}
                onBlur={() => setHover(null)}
              />
              {index !== null && (
                <div
                  className="trend-tip"
                  style={index > days / 2 ? { right: 100 - x(index) + '%' } : { left: x(index) + '%' }}
                >
                  {labelDate(dates[index])}
                  {series.map((s) => (
                    <div key={s.label}>
                      {s.label}{'\u3000'}{fmt.format(s.values[index])}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="trend-dates">
              {[0, Math.floor(days / 2), days - 1].map((i) => (
                <span key={i}>{labelDate(dates[i])}</span>
              ))}
            </div>
          </div>
          <ul className="trend-key">
            {series.map((s) => (
              <li key={s.label}>
                <i style={{ background: s.color }} />
                {s.label}{'\u3000'}{fmt.format(sum(s.values))}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
