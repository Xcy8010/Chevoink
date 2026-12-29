import type { InkResult } from '../../../shared/contracts/ink-assistant.js'
import type { Delivery } from './store.js'

export function localCover(url: string) {
  return /^\/api\/uploads\/novel-covers\/[a-zA-Z0-9_-]{1,200}\.(?:png|webp|jpe?g)$/u.test(url)
}

// A completion summary is not a substitute for a requested image or source.
export function hasTaskResult(mode: Delivery['mode'], { summary, sources, covers }: InkResult) {
  switch (mode) {
    case 'delegate': return !!summary?.trim()
    case 'cover': return covers?.some(localCover)
    case 'search': return sources?.some(source => source.title.trim() && /^https?:\/\/[^/\s]+/u.test(source.url))
  }
}
