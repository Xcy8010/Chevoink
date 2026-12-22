import type { ChatStreamChunk } from '../ai-service.js'
import type { AgentToolDraft } from '../../../shared/contracts/index.js'
import { readAgentActivityTitle } from '../../../shared/agent-activity-title.js'
import { projectAgentAuthorText } from '../../../shared/agent-author-view.js'

export const chapterPreviewType = 'chapter.preview'
export const chapterPreviewLifetimeMs = 60_000
const previewTools = new Set(['chapter_create', 'chapter_write', 'chapter_append'])

export interface ChapterSnapshot {
  messageId: string
  callId: string
  preface?: string
  draft: AgentToolDraft
}

// Only decode a top-level content string. Nested JSON, incomplete escapes and
// split UTF-16 pairs must never expose other arguments or a replacement glyph.
export function chapterPreviewDraft(toolName: string, raw: string): AgentToolDraft | undefined {
  if (!previewTools.has(toolName)) return
  const end = /(?:^|[^\\])(?:\\\\)*(\\(?:u[\da-f]{0,3})?)$/i.exec(raw)?.[1]
  const prefix = end ? raw.slice(0, -end.length) : raw
  let args: Record<string, unknown>
  try {
    // A suffix on the open field lets us reject incomplete titles/IDs,
    // including when the provider sends the chapter ID after its content.
    args = JSON.parse(prefix + '\\u0000"}')
    if (typeof args.content !== 'string' || !args.content.endsWith('\0')) return
    args.content = args.content.slice(0, -1)
  } catch {
    try { args = JSON.parse(prefix) } catch { return }
  }
  if (!args || typeof args.content !== 'string') return
  const content = args.content.replace(/[\uD800-\uDBFF]$/, '')
  if (!content) return
  if (toolName === 'chapter_create') {
    if (typeof args.title !== 'string' || !args.title.trim()) return
    return { kind: 'chapter', toolName, title: args.title, content }
  }
  // Sequential writing can leave the target implicit. Keep that draft
  // detached until the tool receipt provides the canonical chapter.
  const targetId = typeof args.chapterId === 'string' && args.chapterId.length <= 64 && !args.targetOrderIndex
    ? args.chapterId : undefined
  return { kind: 'chapter', toolName, targetId, content }
}

/** Keep only the first eligible live call. Later calls can depend on it and
 * have no confirmed prefix until the actual write receipts arrive. */
export function chapterPreviewSink(messageId: string, tools: string[], publish: (snapshot: ChapterSnapshot) => Promise<void>) {
  let id = '', name = '', args = '', last = -Infinity
  let publicText = '', preface = ''
  let pending: Promise<void> | undefined
  let closed = false, dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  function flush() {
    if (!dirty || closed || pending || timer) return
    const wait = 500 - (Date.now() - last)
    if (wait > 0) {
      timer = setTimeout(() => { timer = undefined; flush() }, wait)
      return
    }
    dirty = false
    const draft = chapterPreviewDraft(name, args)
    if (!draft) return
    last = Date.now()
    pending = publish({ callId: id, messageId, draft, ...(preface && { preface }) })
      .catch(() => { closed = true }).finally(() => { pending = undefined; flush() })
  }
  return {
    onChunk(chunk: ChatStreamChunk) {
      if (closed) return
      if (chunk.type === 'text-delta') {
        publicText += chunk.delta
        preface = projectAgentAuthorText(readAgentActivityTitle(publicText).text)
        return
      }
      if (chunk.type === 'tool-call-start') {
        if (!id && chunk.id && previewTools.has(chunk.name) && tools.includes(chunk.name)) {
          id = chunk.id
          name = chunk.name

        }
        return
      }
      if (!id || chunk.type !== 'tool-call-arguments-delta' || chunk.id !== id) return
      // A presentation limit only. The provider parser owns the full request.
      if (args.length + chunk.delta.length > 128 * 1024) { closed = true; return }
      args += chunk.delta
      if (!args.includes('"content"')) return
      dirty = true
      flush()
    },
    close() {
      closed = true
      clearTimeout(timer)
      args = ''
      return pending
    },
  }
}
