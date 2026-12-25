import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentStreamEvent } from '../../../../shared/contracts/index.js'

export type Preview = {
  key: string
  viewKey?: string
  title: string
  content: string
  prefix: string
  saved: boolean
  restored?: boolean
  planId?: string
  hold?: boolean
  chapter?: boolean
  chapterId?: string
  revision?: number
  liveMessage?: string
  interruptedRun?: string
}

type ChapterHint = { id: string; title: string; wordCount: number }
type CurrentDraft = { id: string; title: string; content: string }
function writeFrame(event: AgentStreamEvent, chapters?: readonly ChapterHint[], current?: CurrentDraft | null): Preview | undefined {
  if (!('callId' in event) || !('messageId' in event) || ('subagentCallId' in event && event.subagentCallId)) return
  const key = JSON.stringify([event.runId, event.messageId, event.callId])
  if (event.type === 'tool.delta' && event.draft) {
    const { toolName, title, content, targetId } = event.draft
    if (event.previewOnly && (toolName === 'chapter_write' || toolName === 'chapter_append')) {
      const chapter = current?.id === targetId ? current : chapters?.find(item => item.id === targetId)
      const prior = toolName === 'chapter_append' && current?.id === targetId ? current?.content.trimEnd() : ''
      return { key, title: chapter?.title ?? (toolName === 'chapter_append' ? '追加正文' : '写入正文'),
        chapter: true, chapterId: chapter?.id, prefix: prior ?? '', content: prior ? '\n\n' + content : content, saved: false }
    }
    if (title && !targetId && (toolName === 'chapter_create' || toolName === 'plan_save')) {
      return { key, title, content, prefix: '', saved: false, chapter: toolName === 'chapter_create' }
    }
  }
  if (event.type === 'tool.call' && event.toolName === 'chapter_write') {
    const args = event.args as { chapterId?: unknown } | null
    if (typeof args?.chapterId !== 'string') return
    const chapter = chapters?.find(item => item.id === args.chapterId)
    if (chapter?.wordCount) return
    return { key, chapter: true, chapterId: args.chapterId, title: chapter?.title ?? '写入正文', content: '', prefix: '', saved: false }
  }
  if (event.type === 'tool.call' && (event.toolName === 'chapter_create' || event.toolName === 'plan_save')) {
    const args = event.args as { title?: unknown; planId?: unknown } | null
    if (!args?.planId && typeof args?.title === 'string' && args.title.trim()) {
      return { key, chapter: event.toolName === 'chapter_create', title: args.title, content: '', prefix: '', saved: false }
    }
  }
  if (event.type !== 'tool.result' || !event.ok) return
  const d = event.display
  if (d?.kind === 'planFile' && event.toolName === 'plan_save' && d.content) {
    return { key, planId: d.artifactId, hold: true, title: d.title, content: d.content, prefix: '', saved: true }
  }
  if ((d?.kind === 'chapterDiff' && ['chapter_create', 'chapter_write', 'chapter_append'].includes(event.toolName))
    || (d?.kind === 'planDiff' && event.toolName === 'plan_save')) {
    if (!d.after || d.after === d.before) return
    // Only animate the new span of an append. Don't replay a whole existing manuscript.
    const prefix = d.before.trimEnd()
    if (!d.after.startsWith(prefix)) return
    return { key, title: d.kind === 'chapterDiff' ? d.chapterTitle : d.title,
      content: d.after.slice(prefix.length), prefix, saved: true,
      ...(d.kind === 'planDiff' ? { planId: d.artifactId, hold: true } : {}),
      revision: d.kind === 'chapterDiff' && d.appliedDirectly ? d.revision : undefined,
      chapter: d.kind === 'chapterDiff', chapterId: d.kind === 'chapterDiff' ? d.chapterId : undefined }
  }
}

/** Ephemeral, scoped to one mounted workspace. Never enter the editable draft or autosave path. */
export function useWritePreview(owner: object, enabled: boolean) {
  const [value, setValue] = useState<(Preview & { owner: object }) | null>(null)
  const dismissed = useRef<string>()
  // Manual navigation wins until the next run. Receipts still reach the
  // document store; only the temporary overlay and auto-selection stand down.
  const manual = useRef<{ owner: object; runId: string }>()
  const canFollow = useCallback((runId?: string | null) =>
    manual.current?.owner !== owner || manual.current.runId !== runId, [owner])
  const browse = useCallback((runId?: string | null) => {
    if (runId) manual.current = { owner, runId }
    setValue(null)
  }, [owner])
  const planCall = useRef<{ key: string; hold: boolean }>()
  const accept = useCallback((event: AgentStreamEvent, chapters?: readonly ChapterHint[], history = false, current?: CurrentDraft | null) => {
    if ('subagentCallId' in event && event.subagentCallId) return
    if ('runId' in event && !canFollow(event.runId)) return
    if (event.type === 'tool.call' && event.toolName === 'plan_save') {
      const args = event.args as { writeBatchId?: unknown; writeBatchFinal?: unknown } | null
      planCall.current = { key: JSON.stringify([event.runId, event.messageId, event.callId]),
        hold: Boolean(args?.writeBatchId) && args?.writeBatchFinal !== true }
    }
    // Replay receipts may finish a preview left open in the background. Only
    // an outstanding draft can create a viewer, already at its current length.
    const frame = history && event.type !== 'tool.delta' ? undefined : writeFrame(event, chapters, current)
    if (frame?.planId && planCall.current?.key === frame.key) frame.hold = planCall.current.hold
    if (frame && frame.key !== dismissed.current) {
      setValue(old => {
        const previous = old?.owner === owner ? old : undefined
        if (previous?.interruptedRun && previous.key === frame.key && !frame.saved) return old
        if (previous?.liveMessage && event.type !== 'tool.delta' && previous.key !== frame.key) return old
        if (previous?.key === frame.key && event.type === 'tool.call') return old
        // A new append has its own receipt but can share a still-mounted
        // chapter. Keep its revealed prefix and the reader's scroll position.
        let chapter = frame
        if (frame.chapterId && previous?.chapterId === frame.chapterId && frame.prefix.startsWith(previous.prefix)
          && (previous.key === frame.key || previous.saved && frame.prefix === (previous.prefix + previous.content).trimEnd())) {
          chapter = { ...frame, viewKey: previous.viewKey ?? previous.key, prefix: previous.prefix,
            content: frame.prefix.slice(previous.prefix.length) + frame.content }
        }
        if (frame.chapter && event.type === 'tool.delta' && event.previewOnly) {
          if (old?.owner === owner && old.key === frame.key && old.saved) return old
          return { ...chapter, owner, liveMessage: event.messageId, restored: history }
        }
        if (frame.chapter && frame.saved) {
          const live = old?.owner === owner && old.key === frame.key && old.liveMessage
          // The receipt can normalize whitespace. Never replay an unstreamed
          // chapter, a different prefix, or a restored snapshot from scratch.
          return { ...chapter, owner, restored: !live || old.prefix !== chapter.prefix || !chapter.content.startsWith(old.content) }
        }
        // Appends have distinct call IDs but belong to a single reveal. Keep
        // the same mounted viewer and the already revealed prefix.
        if (old?.owner === owner && old.hold && old.planId === frame.planId && frame.planId
          && frame.prefix === (old.prefix + old.content).trimEnd()) {
          return { ...old, hold: frame.hold, saved: frame.saved, revision: frame.revision, title: frame.title, content: (frame.prefix + frame.content).slice(old.prefix.length) }
        }
        return { ...frame, owner, ...(history ? {restored:true} : {}) }
      })
      return
    }
    // A read, a progress update or a model turn between two saves does not
    // end the document. Release at a real hand-off or the terminal event.
    if (event.type === 'message.start') {
      setValue(old => old?.owner === owner && (old.interruptedRun
        ? old.interruptedRun !== event.runId : old.liveMessage && old.liveMessage !== event.messageId) ? null : old)
    }
    if (event.type === 'tool.call' && ['chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range',
      'plan_delete', 'plan_rename', 'ask_user'].includes(event.toolName) || event.type === 'run.question_wait' && event.waiting) {
      setValue(old => {
        if (old?.owner !== owner) return old
        if (old.interruptedRun) return null
        return old.hold ? { ...old, hold: false } : old
      })
    }
    if (event.type === 'tool.preparation.end') {
      setValue(old => old?.owner === owner && !old.saved && event.callIds.some(id => old.key === JSON.stringify([event.runId, event.messageId, id])) ? null : old)
    }
    if (event.type === 'tool.result' || event.type === 'tool.deferred' || event.type === 'run.finished'
      || event.type === 'run.started' || event.type === 'run.paused' || event.type === 'error') {
      setValue(old => {
        if (!old || old.owner !== owner) return old
        if (event.type === 'tool.result' || event.type === 'tool.deferred') {
          if (old.key !== JSON.stringify([event.runId, event.messageId, event.callId])) return old
          // A successful whole-chapter rewrite does not start with the old
          // manuscript. If its live preview is already mounted, settle that
          // same scroller against the receipt instead of discarding it early.
          if (event.type === 'tool.result' && event.ok && event.toolName === 'chapter_write'
            && event.display?.kind === 'chapterDiff' && event.display.appliedDirectly && old.liveMessage
            && old.chapterId === event.display.chapterId && !old.saved) {
            return { ...old, prefix: '', content: event.display.after, title: event.display.chapterTitle,
              saved: true, revision: event.display.revision, liveMessage: undefined,
              restored: Boolean(old.restored || !event.display.after.startsWith(old.content)) }
          }
          // A truncated proposal was rejected before execution. Keep it only
          // as a labeled, read-only snapshot until handoff, never as a prefix.
          if (event.type === 'tool.result' && !event.ok && event.argumentRejected && event.failureCode === 'TOOL_ARGUMENTS_INCOMPLETE'
            && event.toolName === 'chapter_write' && !history && old.liveMessage && old.chapterId && old.content && !old.saved && !old.restored) {
            return { ...old, liveMessage: undefined, interruptedRun: event.runId, restored: true }
          }
          return null
        }
        return event.type === 'run.finished' && event.status === 'succeeded' && old.saved ? { ...old, hold: false } : null
      })
    }
  }, [owner, canFollow])
  useEffect(() => {
    if (!enabled || value && owner !== value.owner) setValue(null)
  }, [owner, enabled, value])
  const close = useCallback((key: string) => {
    dismissed.current = key
    setValue(old => old?.key === key ? null : old)
  }, [])
  return { accept, close, browse, canFollow, preview: enabled && value?.owner === owner ? value : null }
}
