import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'

import { getAuthorName, getDisplayTitle, getSafeTags } from '@/features/discover/api'
import { formatRelativeTime } from '@/features/home/utils'
import type { NovelCard } from '../../../../shared/contracts/index.js'
import './latest-updates.css'

export default function LatestUpdatesList({ novels, maxItems = 6 }: { novels: NovelCard[]; maxItems?: number }) {
  const items = novels.slice(0, maxItems)
  if (items.length === 0) return null

  return (
    <section aria-label="最新更新" className="shelf-updates">
      <header><h2>最近更新</h2><Link to="/rankings?board=update">更新榜<ChevronRight size={14} /></Link></header>
      <div aria-hidden="true" className="shelf-updates-head">
        <span>分类</span><span>作品</span><span>更新进度</span><span>作者</span><span>更新时间</span>
      </div>
      <ul>
        {items.map(novel => (
          <li key={novel.id}>
            <Link to={`/novel/${novel.id}`}>
              <span>{getSafeTags(novel.tags)[0] || '其他'}</span>
              <strong>{getDisplayTitle(novel)}</strong>
              <span>更新至 {novel.chapterCount} 章</span>
              <span>{getAuthorName(novel.author)}</span>
              <span>{formatRelativeTime(novel.lastPublishedAt ?? novel.updatedAt)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
