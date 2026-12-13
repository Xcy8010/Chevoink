import { getAgentToolPresentation } from './agent-tool-presentation.js'
import type { AgentMessagePart } from './contracts/agent-events.js'

type ToolCall = Extract<AgentMessagePart, { type: 'tool-call' }>

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export function writeEffectArguments(toolName: string, args: unknown): unknown {
  if (toolName !== 'plan_save' && toolName !== 'chapter_write' && toolName !== 'chapter_append') return args
  const input = object(args)
  if (!input || !('writeBatchId' in input || 'writeBatchFinal' in input)) return args
  const effect = { ...input }
  delete effect.writeBatchId
  delete effect.writeBatchFinal
  return effect
}

export function activityReviewVersion(part: ToolCall) {
  if (part.reviewedChapter) return part.reviewedChapter
  if ((part.toolName === 'quality_analyze' || part.toolName === 'quality_apply') && part.display?.kind === 'qualityReport') {
    return { chapterId: part.display.chapterId, revision: part.display.chapterRevision }
  }
}

/** Uses the complete bound input. In particular, a chapter or card ID alone
 * cannot identify a particular edit, section, reading window or review. */
export function activityAttemptKey(part: ToolCall) {
  if (part.activityRetryId) return JSON.stringify(['replay', part.toolName, part.activityRetryId])
  let args = object(writeEffectArguments(part.toolName, part.args))
  // A rejected independent review may have copied its chapter ID into
  // compilationId. Match only that correction, never a real compiler change.
  if (part.toolName === 'quality_analyze' && part.status === 'failed'
    && !part.reviewOutcome && !part.reviewedChapter && !part.display
    && (!part.summary || ['质量检查未执行', '质量检查目标不匹配', '质量检查的章节与编译不对应'].includes(part.summary))
    && typeof args?.chapterId === 'string' && args.chapterId.trim() && args.compilationId === args.chapterId) {
    args = { ...args }
    delete args.compilationId
  }
  // These operations address a single field or read on the bound work.
  // A corrected prompt may differ from the draft that failed validation.
  const owner = [part.subagentCallId ?? null, args?.novelId ?? null]
  if (part.toolName === 'cover_prompt_set' || part.toolName === 'novel_get_context') return JSON.stringify([part.toolName, owner])
  if (!args) return undefined
  const read = getAgentToolPresentation(part.toolName).phase === 'read'
  if (!read && !Object.keys(args).length) return undefined
  if (part.toolName === 'cover_apply') {
    if (args.assetId && args.coverAssetId && args.assetId !== args.coverAssetId) return
    const id = args.coverAssetId ?? args.assetId
    if (id && args.attachmentUrl) return
    const target = id ?? args.attachmentUrl
    if (typeof target !== 'string' || !target.trim()) return
    return JSON.stringify([part.toolName, owner, id ? 'asset' : 'attachment', target.trim()])
  }
  if (part.toolName === 'chapter_edit_range' && typeof args.oldText !== 'string'
    && !(Number.isInteger(args.start) && Number.isInteger(args.end)) && !Array.isArray(args.patches)) return undefined
  const display = part.display
  const chapterId = activityReviewVersion(part)?.chapterId ?? (display && 'chapterId' in display ? display.chapterId : args.chapterId ?? args.chapter_id)
  const artifactId = display && 'artifactId' in display ? display.artifactId : args.planId
  const memoryId = display?.kind === 'memoryCard' ? display.memoryId : args.memoryId
  const target = [chapterId, artifactId, memoryId, args.compilationId, args.volumeId, args.novelId, args.sourceId, args.url, args.query, args.contentRef]
  // Catalog/structure reads can be parameterless. Otherwise require the
  // exact same read (including filters, pages and ranges) in the same scope.
  if (!read && !target.some(id => typeof id === 'string' && id.trim())) return undefined
  return JSON.stringify([part.toolName, part.subagentCallId ?? null, target, args], (_key, value: unknown) => {
    const record = object(value)
    return record ? Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]])) : value
  })
}
