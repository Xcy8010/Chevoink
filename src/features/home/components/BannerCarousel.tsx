import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'

import BookJacket from '@/features/discover/BookJacket'
import './weekly-shelf.css'
import {
  getAuthorName,
  getDisplayTitle,
  getNovelSummary,
} from '@/features/discover/api'
import { useStartReading } from '@/features/discover/useStartReading'
import type { NovelCard } from '../../../../shared/contracts/index.js'

type BannerCarouselProps = { novels: NovelCard[] }

const AUTOPLAY_MS = 5000

/** Banner 轮播：自动播放 5s，支持触控滑动与指示点 */
export default function BannerCarousel({ novels }: BannerCarouselProps) {
  const [slideIndex, setActiveIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const { startReading, isStarting, pendingNovelId } = useStartReading()

  const count = novels.length
  const activeIndex = slideIndex < count ? slideIndex : 0

  const goTo = useCallback(
    (index: number) => {
      if (count === 0) return
      setActiveIndex(((index % count) + count) % count)
    },
    [count],
  )

  useEffect(() => {
    if (paused || count <= 1 || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const timer = window.setInterval(() => {
      setActiveIndex((current) => (current + 1) % count)
    }, AUTOPLAY_MS)
    return () => window.clearInterval(timer)
  }, [paused, count])

  if (count === 0) return null

  const active = novels[activeIndex]

  return (
    <section
      aria-label="精选推荐轮播"
      className="weekly-shelf"
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false) }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={(event) => {
        touchStart.current = { x: event.touches[0].clientX, y: event.touches[0].clientY }
        setPaused(true)
      }}
      onTouchCancel={() => { touchStart.current = null; setPaused(false) }}
      onTouchEnd={(event) => {
        const start = touchStart.current
        touchStart.current = null
        setPaused(false)
        if (!start) return
        const delta = event.changedTouches[0].clientX - start.x
        if (Math.abs(delta) > 40 && Math.abs(delta) > Math.abs(event.changedTouches[0].clientY - start.y)) {
          goTo(activeIndex + (delta < 0 ? 1 : -1))
        }
      }}
    >
      <div className="weekly-copy">
        <div className="weekly-kicker"><span aria-hidden="true" />本周力荐</div>
        <div key={active.id} className="weekly-text">
          <h2>{getDisplayTitle(active)}</h2>
          <p>{getAuthorName(active.author)} 著</p>
          <p>{getNovelSummary(active.summary)}</p>
        </div>
        <div className="weekly-actions">
          <button type="button" onClick={() => startReading(active.id)} disabled={isStarting}>
            <BookOpen size={16} />{isStarting && pendingNovelId === active.id ? '正在打开' : '开始阅读'}
          </button>
          <Link to={`/novel/${active.id}`}>查看详情<ChevronRight size={15} /></Link>
        </div>
      </div>
      <div className="weekly-books">
        {novels.map((novel, index) => {
          const distance = (index - activeIndex + count) % count
          const place = distance === 0 ? 'front' : distance === 1 ? 'right' : distance === count - 1 ? 'left' : 'back'
          return <button key={novel.id} type="button" tabIndex={-1} data-place={place}
            aria-label={`切换到《${getDisplayTitle(novel)}》`} aria-hidden={place === 'back' || place === 'front'}
            disabled={place === 'back' || place === 'front'} onClick={() => goTo(index)}>
            <BookJacket novel={novel} priority={place !== 'back'} />
          </button>
        })}
      </div>
      {count > 1 && <div className="weekly-dots">
        {novels.map((novel, index) => (
          <button type="button" key={novel.id} aria-label={`切换到第 ${index + 1} 张`}
            aria-pressed={index === activeIndex} onClick={() => goTo(index)} />
        ))}
      </div>}
    </section>
  )
}
