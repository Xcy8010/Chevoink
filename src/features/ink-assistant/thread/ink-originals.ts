import {
  AGENT_FILE_ACCEPT, AGENT_IMAGE_MIME_TYPES, MAX_AGENT_FILE_COUNT, MAX_AGENT_IMAGE_BYTES,
  MAX_AGENT_IMAGE_COUNT, type AgentAttachmentMeta,
} from '../../../../shared/contracts/agent-attachments'
import { prepareAgentImage, readFileAsDataUrl, validateAgentFile } from '@/features/studio/agent/agent-attachments'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { useShellStore } from '@/store/useShellStore'

export const fileAccept = [...AGENT_IMAGE_MIME_TYPES, AGENT_FILE_ACCEPT].join(',')
export type OriginalCache = WeakMap<File, { generation: number; meta: AgentAttachmentMeta }>
export const interrupted = '草稿或会话有变化，附件没有发出。请检查后重新发送。'
const isImage = (file: File) => file.type.startsWith('image/')
const isText = (file: File) => /^text\/(?:plain|markdown)$/u.test(file.type) || /\.(md|txt)$/iu.test(file.name)

function invalid(files: File[], ordinary = false) {
  const count = files.filter(isImage).length
  if (count > MAX_AGENT_IMAGE_COUNT || files.length - count > MAX_AGENT_FILE_COUNT) {
    return `一次最多添加 ${MAX_AGENT_IMAGE_COUNT} 张图片和 ${MAX_AGENT_FILE_COUNT} 个文件。`
  }
  for (const file of files) {
    if (isImage(file)) {
      if (!(AGENT_IMAGE_MIME_TYPES as readonly string[]).includes(file.type) || !file.size) return '请选择 PNG、JPG 或 WebP 图片。'
      if (file.size > (ordinary ? 12 * 1024 * 1024 : MAX_AGENT_IMAGE_BYTES)) {
        return ordinary ? '这张图片超过了 12MB。' : '交给写作任务的图片每张不能超过 5MB。'
      }
    } else if (!(ordinary && isText(file) && file.size > 0 && file.size <= 16_000)) {
      const error = validateAgentFile(file)
      if (error) return error
    }
  }
}

export async function photo(file: File) {
  if (!/^image\/(png|jpeg|webp)$/u.test(file.type) || file.size > 12 * 1024 * 1024) throw Error()
  const image = await createImageBitmap(file)
  try {
    if (image.width * image.height > 32e6 || !image.width || !image.height) throw Error()
    const ratio = Math.min(1, 1536 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * ratio))
    canvas.height = Math.max(1, Math.round(image.height * ratio))
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/webp', .87)
    if (data.length > 2400000 || !data.startsWith('data:image/webp;base64,')) throw Error()
    return data
  } finally { image.close() }
}

export async function editImage(files: File[]) {
  const [file, reference] = files
  const preview = await photo(file)
  return { editFiles: files, photo: { name: file.name, image: preview,
    reference: reference ? await photo(reference) : undefined, revise: true } }
}

export async function localFiles(files: File[], photo: (file: File) => Promise<string>) {
  const error = invalid(files, files.length === 1)
  if (error) return error
  // Only a single image or a short piece of text has a chat representation.
  // Nothing is uploaded during file selection or when a draft changes window.
  if (files.length === 1) {
    const [file] = files
    if (isImage(file)) return { files, photo: { name: file.name, image: await photo(file), revise: false } }
    if (isText(file) && file.size <= 16_000) {
      const text = await file.text()
      if (!text.trim() || text.includes('\0')) return '这份文档里没有可读取的文字。'
      if (text.length <= 4000) return { files, document: { name: file.name.slice(0, 128), text } }
    }
  }
  return { files }
}

export async function uploadOriginals(owner: string, files: File[], cache: OriginalCache, current: () => boolean) {
  // Validate the complete batch before sending any bytes, including when
  // an ordinary 12 MB chat image becomes a 5 MB Studio reference.
  const error = invalid(files)
  if (error) return error
  const scope = getSessionQueryScope()
  const authorized = () => {
    const shell = useShellStore.getState()
    return current() && scope === getSessionQueryScope() && shell.authStatus === 'authenticated' &&
      shell.sessionUser?.id === owner && navigator.onLine
  }
  if (!authorized()) return interrupted
  const { uploadAgentAttachment } = await import('@/features/studio/agent/agentApi')
  const attachments: AgentAttachmentMeta[] = []
  for (const file of files) {
    if (!authorized()) return interrupted
    const prior = cache.get(file)
    let meta = prior?.generation === scope.generation ? prior.meta : undefined
    if (!meta) {
      const kind = isImage(file) ? 'image' : 'file'
      const dataUrl = await (kind === 'image' ? prepareAgentImage(file) : readFileAsDataUrl(file))
      if (!authorized()) return interrupted
      meta = await uploadAgentAttachment({ kind, name: file.name || '粘贴图片.png', dataUrl })
      // Save a completed upload even if the user edited the text while waiting.
      // The map belongs to one draft scope. Never persist files or URLs.
      cache.set(file, { generation: scope.generation, meta })
    }
    attachments.push(meta)
  }
  return authorized() ? attachments : interrupted
}
