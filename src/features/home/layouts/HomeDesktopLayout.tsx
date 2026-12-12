import { Link } from 'react-router-dom'

import Avatar from '@/features/community/components/Avatar'
import { getAuthorName, getPostExcerpt, getTopicName } from '@/features/discover/api'
import BannerCarousel from '@/features/home/components/BannerCarousel'
import CategoryNav from '@/features/home/components/CategoryNav'
import CategoryNovelSection from '@/features/home/components/CategoryNovelSection'
import ContinueReadingRail from '@/features/home/components/ContinueReadingRail'
import FeaturedNovelList from '@/features/home/components/FeaturedNovelList'
import LatestUpdatesList from '@/features/home/components/LatestUpdatesList'
import RankingBoard from '@/features/home/components/RankingBoard'
import { formatRelativeTime } from '@/features/home/utils'
import type { HomeData } from '@/features/home/useHomeData'

export default function HomeDesktopLayout({
  data,
  activeCategory,
  onSelectCategory,
}: {
  data: HomeData
  activeCategory: string
  onSelectCategory: (category: string) => void
}) {
  const posts = data.hotPosts.slice(0, 5)
  const hasCommunity = data.hotTopics.length > 0 || posts.length > 0
  // A discussion takes roughly two update rows. Let CSS share the remaining space.
  const updateLimit = Math.max(8, posts.length * 2 + (data.hotTopics.length ? 2 : 0))
  return (
    <div className="animate-fade-in-up space-y-10">
      <div className="space-y-4">
        <BannerCarousel novels={data.bannerNovels} />
        <CategoryNav categories={data.categories} activeCategory={activeCategory} onSelect={onSelectCategory} />
      </div>
      {activeCategory && <CategoryNovelSection category={activeCategory} />}
      {data.continueReading.length > 0 && <ContinueReadingRail novels={data.continueReading} progressMap={data.progressMap} />}
      <FeaturedNovelList novels={data.featuredNovels} />
      <RankingBoard hot={data.rankingHot} fresh={data.rankingNew} finished={data.rankingFinished} variant="columns" />
      <div className={hasCommunity && data.latestUpdated.length ? 'home-news grid grid-cols-[minmax(0,1fr)_minmax(235px,24%)] gap-12' : undefined}>
        <LatestUpdatesList novels={data.latestUpdated} maxItems={updateLimit} />
        {hasCommunity && <aside className="min-w-0 space-y-7">
          {data.hotTopics.length > 0 ? (
            <section className="space-y-3">
              <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">热门话题</h2>
              <div className="flex flex-wrap gap-2">
                {data.hotTopics.slice(0, 8).map((topic) => (
                  <Link
                    key={topic.id}
                    to="/community"
                    className="press-feedback rounded-[var(--radius-pill)] bg-[var(--surface-muted)]/70 px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
                  >
                    {topic.name}
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {posts.length > 0 ? (
            <section className="home-discussions space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">社区热议</h2>
                <Link to="/community" className="text-xs text-[var(--text-tertiary)] transition-colors hover:text-[var(--color-brand)]">
                  更多
                </Link>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {posts.map((post) => (
                  <Link key={post.id} to={`/post/${post.id}`} className="block py-3">
                    <div className="flex items-center gap-2">
                      <Avatar name={getAuthorName(post.author)} src={post.author?.avatarUrl ?? null} size="sm" />
                      <span className="truncate text-xs text-[var(--text-secondary)]">{getAuthorName(post.author)}</span>
                      {/* 显示发帖时间：updatedAt 会被点赞/评论顶新，不能代表发布时间 */}
                      <span className="ml-auto shrink-0 text-[11px] text-[var(--text-tertiary)]">{formatRelativeTime(post.createdAt)}</span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-[var(--text-primary)]">{getPostExcerpt(post)}</p>
                    <p className="mt-1 text-[11px] text-[var(--color-brand)]">{getTopicName(post.topic)}</p>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}
        </aside>}
      </div>
    </div>
  )
}
