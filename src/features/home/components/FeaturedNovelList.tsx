import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'

import BookJacket from '@/features/discover/BookJacket'
import { getAuthorName, getDisplayTitle, getNovelSummary } from '@/features/discover/api'
import { formatWordCount } from '@/features/home/utils'
import type { NovelCard } from '../../../../shared/contracts/index.js'

export default function FeaturedNovelList({ novels }: { novels: NovelCard[] }) {
  if (!novels.length) return null
  return (
    <section aria-label="精选推荐" className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)] md:text-xl">精选好书</h2>
        <Link to="/discover" className="inline-flex min-h-10 items-center gap-1 text-xs text-[var(--text-secondary)] md:text-sm">
          更多<ChevronRight size={14} />
        </Link>
      </div>
      <div className="home-featured-grid rail-scroll flex gap-5 pb-2 md:grid md:grid-cols-2 md:gap-x-10 md:gap-y-7">
        {novels.map(novel => (
          <Link key={novel.id} to={`/novel/${novel.id}`} className="group flex w-[85%] min-w-0 shrink-0 snap-start gap-4 md:w-full md:gap-5">
            <div className="w-[84px] shrink-0 motion-safe:transition-transform motion-safe:group-hover:-translate-y-1 md:w-[104px]">
              <BookJacket novel={novel} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
              <h3 className="line-clamp-1 text-[15px] font-semibold text-[var(--text-primary)] md:text-[17px]">{getDisplayTitle(novel)}</h3>
              <p className="line-clamp-2 text-[13px] leading-relaxed text-[var(--text-secondary)] md:line-clamp-3">{getNovelSummary(novel.summary)}</p>
              <p className="truncate text-xs text-[var(--text-tertiary)]">
                {getAuthorName(novel.author)} · {novel.status === 'completed' ? '完结' : '连载中'} · {formatWordCount(novel.wordCount)}
              </p>
            </div>
          </Link>
        ))}
      </div>
    </section>
  )
}
