import { composeChapterEdit as compose } from '../../../../shared/structure/chapter-composition.js'
import { composeWithChapterError } from './chapter-body.js'
import { agentReviewReadbackEnabled } from '../chapter-review-rollout.js'

export function composeChapterEdit(...args: Parameters<typeof compose>) {
  return composeWithChapterError(() => compose(...args))
}

/** Tool-side offsets refer to the saved revision, including the effect of earlier replacements. */
export function chapterEditReadback(chapterId: string, revision: number, ranges: { start: number; end: number; newText: string }[], readback = agentReviewReadbackEnabled()): string {
  let shift = 0
  const spans = ranges.map(({ start, end, newText }) => {
    const offset = start + shift
    shift += newText.length - (end - start)
    return `[${offset},${offset + newText.length})`
  })
  const instruction = `当前 chapterId=${chapterId}，r${revision}，修改位置 ${spans.join('、')}。本批修订完成后用 chapter_read 回读这些位置及邻文`
  return instruction + (readback ? '一次。若本次修改来自已取得的检查报告，除非作者要求独立检查终稿，否则完成回读后不要再跑整章检查。' : '。')
}
