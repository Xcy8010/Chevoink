import { useLayoutEffect, useRef, useState } from 'react'
import BannerCarousel from '@/features/home/components/BannerCarousel'
import CategoryNav from '@/features/home/components/CategoryNav'
import CategoryNovelSection from '@/features/home/components/CategoryNovelSection'
import ContinueReadingRail from '@/features/home/components/ContinueReadingRail'
import FeaturedNovelList from '@/features/home/components/FeaturedNovelList'
import HotPostsRail from '@/features/home/components/HotPostsRail'
import LatestUpdatesList from '@/features/home/components/LatestUpdatesList'
import RankingBoard from '@/features/home/components/RankingBoard'
import type { HomeData } from '@/features/home/useHomeData'
import './home-tablet.css'

/** 平板首页：按实际内容宽度适配，保留一个数据和交互树。 */
export default function HomeTabletLayout({
  data,
  activeCategory,
  onSelectCategory,
}: {
  data: HomeData
  activeCategory: string
  onSelectCategory: (category: string) => void
}) {
  const page = useRef<HTMLDivElement>(null)
  const [wideRanking, setWideRanking] = useState(false)
  useLayoutEffect(() => {
    const node = page.current!
    const update = () => setWideRanking(node.clientWidth >= 800)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return (
    <div ref={page} className="home-tablet animate-fade-in-up" data-home-tablet>
      <div className="home-tablet-hero">
        <BannerCarousel novels={data.bannerNovels} />
        <CategoryNav categories={data.categories} activeCategory={activeCategory} onSelect={onSelectCategory} />
      </div>
      {activeCategory ? <CategoryNovelSection category={activeCategory} /> : null}
      {data.continueReading.length > 0 ? (
        <ContinueReadingRail novels={data.continueReading} progressMap={data.progressMap} />
      ) : null}
      <FeaturedNovelList novels={data.featuredNovels} />
      <RankingBoard
        hot={data.rankingHot}
        fresh={data.rankingNew}
        finished={data.rankingFinished}
        visibleCount={5}
        variant={wideRanking ? 'columns' : 'tabs'}
      />
      <div className="home-tablet-news" data-paired={Boolean(data.latestUpdated.length && data.hotPosts.length)}>
        <LatestUpdatesList novels={data.latestUpdated} maxItems={8} />
        <HotPostsRail posts={data.hotPosts} />
      </div>
    </div>
  )
}
