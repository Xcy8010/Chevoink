import { useLayoutEffect, type MutableRefObject, type RefObject } from 'react'

export const chapterBodyClass = 'font-serif text-[15px] font-normal leading-8 text-[var(--text-primary)]'
export type ChapterPosition = { chapterId: string; top: number; atBottom: boolean }
export type WritePosition = MutableRefObject<ChapterPosition | null>

/** Consume only the position of the chapter whose write was acknowledged. */
export function useWritePosition(position: WritePosition | undefined, chapterId: string | undefined, viewport: RefObject<HTMLElement>) {
  useLayoutEffect(() => {
    const saved = position?.current
    const node = viewport.current
    if (!saved || !chapterId || !position) return
    position.current = null
    if (!node || saved.chapterId !== chapterId || node === document.activeElement) return
    node.scrollTop = saved.atBottom ? node.scrollHeight : saved.top
    const review = node.closest('.vl-root[data-review=true]')?.querySelector<HTMLElement>('.vl-lines')
    if (review) review.scrollTop = saved.atBottom ? review.scrollHeight : saved.top
  }, [chapterId, position, viewport])
}
