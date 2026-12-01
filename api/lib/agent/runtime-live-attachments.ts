import type { z } from 'zod'
import type { executionSnapshotSchema } from './runtime-state.js'

type Frame = z.infer<typeof executionSnapshotSchema>

export function liveAttachmentToolAllowed(sources: Frame['liveInputAttachments'], name: string) {
  return Boolean(sources?.some(item => name === 'read_file' && item.kind === 'file'
    || name === 'view_image' && (item.kind === 'image' || /\.(pdf|docx?)$/iu.test(item.url))))
}

/** The current input may inspect its own attachments with the ordinary readers. */
export function liveAttachmentCall(sources: Frame['liveInputAttachments'], name: string, serialized: string) {
  if (!sources || !liveAttachmentToolAllowed(sources, name)) return undefined
  let args: { url?: unknown } | null
  try { args = JSON.parse(serialized) } catch { return undefined }
  const url = args?.url
  if (typeof url !== 'string') return undefined
  return sources.find(item => item.url === url && name === (item.kind === 'image' ? 'view_image' : 'read_file')
    || item.kind === 'file' && /\.(pdf|docx?)$/iu.test(item.url) && name === 'view_image' && url.startsWith(item.url + '#') && /^(?:page|image)=[1-9]\d{0,6}$/u.test(url.slice(item.url.length + 1)))
}
