import AppImage from '@/components/ui/AppImage'
import { getAuthorName, getCoverUrl, getDisplayTitle } from './api'
import type { NovelCard } from '../../../shared/contracts/index.js'
import './book-jacket.css'

export default function BookJacket({ novel, priority = false, shimmer = true }: { novel: NovelCard; priority?: boolean; shimmer?: boolean }) {
  const src = getCoverUrl(novel.coverUrl)
  const title = getDisplayTitle(novel)
  const fallback = (
    <span className="shelf-imprint" data-ink={title.charCodeAt(0) % 5}>
      <span>{title}</span>
      <small>{getAuthorName(novel.author)}</small>
    </span>
  )
  return <span className="shelf-jacket">
    {src ? <AppImage key={src} src={src} alt={title} priority={priority} shimmer={shimmer} className="h-full w-full" fallback={fallback} /> : fallback}
  </span>
}
