import { createHash } from 'node:crypto'
import { DataAccessError, prisma } from '../../prisma.js'
import { agentReviewReadbackEnabled } from '../chapter-review-rollout.js'
import type { ToolContext } from './types.js'

/** Formatting-only fallback. Preserve Latin/number word boundaries and map
 * the unique match back to the untouched source, never hash a rewritten quote. */
function normalizeQuoteLayout(text: string) {
  let value = ''
  const offsets: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (/\s/u.test(text[i])) {
      const start = i
      while (i + 1 < text.length && /\s/u.test(text[i + 1])) i++
      if (/[\p{Script=Latin}\p{Number}]/u.test(text[start - 1] ?? '') && /[\p{Script=Latin}\p{Number}]/u.test(text[i + 1] ?? '')) {
        value += ' '; offsets.push(start)
      }
    } else { value += text[i]; offsets.push(i) }
  }
  return { value, offsets }
}

function locateQuote(content: string, quote: string, requireUnique: boolean): { start: number; end: number } | null {
  const exact = content.indexOf(quote)
  if (exact >= 0) return !requireUnique || content.indexOf(quote, exact + 1) === -1 ? { start: exact, end: exact + quote.length } : null
  const needle = normalizeQuoteLayout(quote).value
  if (!needle) return null
  const source = normalizeQuoteLayout(content)
  const start = source.value.indexOf(needle)
  if (start < 0 || source.value.indexOf(needle, start + 1) >= 0) return null
  return { start: source.offsets[start], end: source.offsets[start + needle.length - 1] + 1 }
}

/** A run is not an author message. Never label generated text as author input. */
export async function resolveMemorySource(ctx: ToolContext, args: { sourceChapterId?: string; revision?: number; sourceQuote?: string }) {
  ctx.signal.throwIfAborted()
  if (!args.sourceChapterId) {
    return { sourceType: 'artifact' as const, sourceId: ctx.runId, confidence: 0.5 }
  }
  const chapter = await (ctx.transaction ?? prisma).chapter.findFirst({
    where: { id: args.sourceChapterId, novelId: ctx.novelId, authorId: ctx.userId },
    select: { id: true, revision: true, content: true },
  })
  const readback = ctx.agentReviewReadbackEnabled ?? agentReviewReadbackEnabled()
  if (!readback && (!chapter || args.revision !== undefined && chapter.revision !== args.revision)) {
    throw new DataAccessError(409, 'MEMORY_SOURCE_REQUIRED', '来源章节不存在或版本已变化，请重新读取，未写入记忆。')
  }
  if (!chapter) {
    throw new DataAccessError(409, 'MEMORY_SOURCE_REQUIRED', '当前作品中找不到可核对的来源章节，请重新读取，未写入记忆。')
  }
  const quote = args.sourceQuote?.trim()
  const observed = ctx.durableMemoryEvidence?.observedSourceRevision
  const sourceChanged = observed !== undefined && chapter.revision !== observed
  const span = quote ? locateQuote(chapter.content, quote, readback || sourceChanged) : null
  if (sourceChanged && (args.revision !== chapter.revision || !span)) {
    throw new DataAccessError(409, 'MEMORY_SOURCE_REQUIRED', '来源章节版本已变化，需要当前版本中唯一匹配的原文，未写入记忆。')
  }
  if (args.revision !== undefined && chapter.revision !== args.revision && !span) {
    throw new DataAccessError(409, 'MEMORY_SOURCE_REQUIRED', `来源章节传入 r${args.revision}，当前为 r${chapter.revision}。先用 chapter_read 回读当前来源，一次核对同章的所有候选记忆，再使用读取到的版本保存。本次未写入。`)
  }
  if (quote && !span) return { sourceType: 'artifact' as const, sourceId: ctx.runId, confidence: 0.5 }
  return { sourceType: 'chapter' as const, sourceId: chapter.id, revision: chapter.revision, confidence: 0.8,
    ...(span ? { span: { ...span, quoteHash: createHash('sha256').update(chapter.content.slice(span.start, span.end)).digest('hex') } } : {}) }
}
