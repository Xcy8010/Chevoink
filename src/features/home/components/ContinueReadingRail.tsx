import { useNavigate } from 'react-router-dom'

import BookJacket from '@/features/discover/BookJacket'
import { getDisplayTitle } from '@/features/discover/api'
import { useStartReading } from '@/features/discover/useStartReading'
import {
  getProgressPercent,
  type ReadingProgressEntry,
} from '@/features/home/reading-progress'
import type { NovelCard } from '../../../../shared/contracts/index.js'
import './continue-reading.css'

type ContinueReadingRailProps = {
  novels: NovelCard[]
  progressMap: Record<string, ReadingProgressEntry>
}

/** 继续阅读横滑卡片：封面 + 进度条 + 章节标签，点击直达上次章节 */
export default function ContinueReadingRail({ novels, progressMap }: ContinueReadingRailProps) {
  const navigate = useNavigate()
  const { startReading } = useStartReading()

  if (novels.length === 0) return null

  const handleOpen = (novel: NovelCard) => {
    const progress = progressMap[novel.id]
    if (progress) {
      navigate(`/novel/${novel.id}/read/${progress.chapterId}`)
      return
    }
    startReading(novel.id)
  }

  return (
    <section aria-label="继续阅读" className="continue-reading space-y-3">
      <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)] md:text-xl">继续阅读</h2>
      <div className="rail-scroll continue-reading-list pb-1">
        {novels.map((novel) => {
          const progress = progressMap[novel.id]
          const percent = progress ? getProgressPercent(progress) : null

          return (
            <button
              key={novel.id}
              type="button"
              onClick={() => handleOpen(novel)}
              className="press-feedback grid min-w-0 grid-cols-[48px_minmax(0,1fr)] items-center gap-x-3 py-2 text-left"
            >
              <span className="row-span-3"><BookJacket novel={novel} /></span>
              <span className="self-end block truncate text-xs font-medium text-[var(--text-primary)] md:text-sm">
                {getDisplayTitle(novel)}
              </span>
              <span className="flex min-w-0 items-baseline justify-between gap-1 text-[11px] text-[var(--text-tertiary)]">
                <span className="truncate">{progress ? progress.chapterTitle : `共 ${novel.chapterCount} 章`}</span>
                {percent != null && <span className="shrink-0 tabular-nums">已读 {percent}%</span>}
              </span>
              {/* 进度条 */}
              <span className="self-start block h-0.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                <span
                  className="block h-full rounded-full bg-[var(--color-brand)] transition-[width] duration-[var(--duration-normal)]"
                  style={{ width: `${percent ?? 0}%` }}
                />
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
