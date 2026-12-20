import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentStreamEvent } from '../../../../shared/contracts/index.js'

export type Preview = {
  key: string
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
}

type ChapterHint = { id: string; title: string; wordCount: number }
function writeFrame(event: AgentStreamEvent, chapters?: readonly ChapterHint[]): Preview | undefined {
  if (!('callId' in event) || ('subagentCallId' in event && event.subagentCallId)) return
  const key = JSON.stringify([event.runId, event.callId])
  if (event.type === 'tool.delta' && event.draft) {
    const { toolName, title, content, targetId } = event.draft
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
  const accept = useCallback((event: AgentStreamEvent, chapters?: readonly ChapterHint[], history = false) => {
    if ('subagentCallId' in event && event.subagentCallId) return
    // Replay receipts may finish a preview left open in the background. Only
    // an outstanding draft can create a viewer, already at its current length.
    const frame = history && event.type !== 'tool.delta' ? undefined : writeFrame(event, chapters)
    if (frame && frame.key !== dismissed.current) {
      setValue(old => {
        if (old?.owner === owner && old.key === frame.key && event.type === 'tool.call') return old
        // Appends have distinct call IDs but belong to a single reveal. Keep
        // the same mounted viewer and the already revealed prefix.
        if (old?.owner === owner && ((old.hold && old.planId === frame.planId && frame.planId)
          || (old.chapterId && old.chapterId === frame.chapterId))
          && frame.prefix === (old.prefix + old.content).trimEnd()) {
          return { ...old, saved: frame.saved, revision: frame.revision, title: frame.title, content: (frame.prefix + frame.content).slice(old.prefix.length) }
        }
        return { ...frame, owner, ...(history ? {restored:true} : {}) }
      })
      return
    }
    // A read, a progress update or a model turn between two saves does not
    // end the document. Release at a real hand-off or the terminal event.
    if (event.type === 'tool.call' && ['chapter_create', 'chapter_write', 'chapter_append', 'chapter_edit_range',
      'plan_delete', 'plan_rename', 'ask_user'].includes(event.toolName) || event.type === 'run.question_wait' && event.waiting) {
      setValue(old => old?.owner === owner && old.hold ? { ...old, hold: false } : old)
    }
    if (event.type === 'tool.preparation.end') {
      setValue(old => old?.owner === owner && !old.saved && event.callIds.some(id => old.key === JSON.stringify([event.runId, id])) ? null : old)
    }
    if (event.type === 'tool.result' || event.type === 'tool.deferred' || event.type === 'run.finished'
      || event.type === 'run.started' || event.type === 'run.paused' || event.type === 'error') {
      setValue(old => {
        if (!old || old.owner !== owner) return old
        if (event.type === 'tool.result' || event.type === 'tool.deferred') return old.key === JSON.stringify([event.runId, event.callId]) ? null : old
        return event.type === 'run.finished' && event.status === 'succeeded' && old.saved ? { ...old, hold: false } : null
      })
    }
  }, [owner])
  useEffect(() => {
    if (!enabled || value && owner !== value.owner) setValue(null)
  }, [owner, enabled, value])
  const close = useCallback((key: string) => {
    dismissed.current = key
    setValue(old => old?.key === key ? null : old)
  }, [])
  return { accept, close, preview: enabled && value?.owner === owner ? value : null }
}
