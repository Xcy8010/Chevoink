import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentStreamEvent } from '../../../../shared/contracts/index.js'

export type Preview = {
  key: string
  title: string
  content: string
  prefix: string
  saved: boolean
  chapter?: boolean
  chapterId?: string
}

function writeFrame(event: AgentStreamEvent): Preview | undefined {
  if (!('callId' in event) || ('subagentCallId' in event && event.subagentCallId)) return
  const key = JSON.stringify([event.runId, event.callId])
  if (event.type === 'tool.delta' && event.draft) {
    const { toolName, title, content, targetId } = event.draft
    if (title && !targetId && (toolName === 'chapter_create' || toolName === 'plan_save')) {
      return { key, title, content, prefix: '', saved: false, chapter: toolName === 'chapter_create' }
    }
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
    return { key, title: d.title, content: d.content, prefix: '', saved: true }
  }
  if ((d?.kind === 'chapterDiff' && ['chapter_create', 'chapter_write', 'chapter_append'].includes(event.toolName))
    || (d?.kind === 'planDiff' && event.toolName === 'plan_save')) {
    if (!d.after || d.after === d.before) return
    // Only animate the new span of an append. Don't replay a whole existing manuscript.
    const prefix = d.before.trimEnd()
    if (!d.after.startsWith(prefix)) return
    return { key, title: d.kind === 'chapterDiff' ? d.chapterTitle : d.title,
      content: d.after.slice(prefix.length), prefix, saved: true,
      chapter: d.kind === 'chapterDiff', chapterId: d.kind === 'chapterDiff' ? d.chapterId : undefined }
  }
}

/** Ephemeral, scoped to one mounted workspace. Never enter the editable draft or autosave path. */
export function useWritePreview(owner: object, enabled: boolean) {
  const [value, setValue] = useState<(Preview & { owner: object }) | null>(null)
  const dismissed = useRef<string>()
  const accept = useCallback((event: AgentStreamEvent) => {
    const frame = writeFrame(event)
    if (frame && frame.key !== dismissed.current) {
      setValue(old => {
        if (old?.owner === owner && old.key === frame.key && event.type === 'tool.call') return old
        return { ...frame, owner }
      })
      return
    }
    if (event.type === 'tool.result' || event.type === 'tool.preparation.end' || event.type === 'run.finished'
      || event.type === 'run.started' || event.type === 'run.paused' || event.type === 'error') {
      setValue(old => {
        if (!old || old.owner !== owner) return old
        if (event.type === 'tool.result') return old.key === JSON.stringify([event.runId, event.callId]) ? null : old
        if (event.type === 'tool.preparation.end') return event.callIds.some(id => old.key === JSON.stringify([event.runId, id])) ? null : old
        return event.type === 'run.finished' && event.status === 'succeeded' && old.saved ? old : null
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
