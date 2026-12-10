import {
  AGENT_FILE_EXTENSIONS,
  AGENT_IMAGE_MIME_TYPES,
  MAX_AGENT_FILE_BYTES_DOC,
  MAX_AGENT_FILE_BYTES_PDF,
  MAX_AGENT_IMAGE_BYTES,
} from '../../../../shared/contracts/agent-attachments.js'
import { encodeAgentJpeg, readFileAsDataUrl, targetAgentImageSize, type AgentImageWorkerResult } from './agent-image-encoding'

export { readFileAsDataUrl } from './agent-image-encoding'

/**
 * Agent 附件前端预处理：限额与后端复核同源（shared/contracts/agent-attachments）。
 * 图片 canvas 压缩（长边 ≤1600px、目标 400KB、硬顶 1.5MB）；文件仅校验类型/大小后原样 base64。
 */

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('读取图片内容失败。'))
    image.src = dataUrl
  })
}

function prepareImageOffThread(file: File): Promise<string | null> | null {
  if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') return null

  let worker: Worker
  try {
    worker = new Worker(new URL('./agent-image.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return null
  }
  return new Promise((resolve, reject) => {
    const fallback = () => {
      worker.terminate()
      resolve(null)
    }
    worker.onerror = fallback
    worker.onmessageerror = fallback
    worker.onmessage = ({ data }: MessageEvent<AgentImageWorkerResult>) => {
      worker.terminate()
      if (data.kind === 'failed') reject(new Error(data.message))
      else resolve(data.kind === 'ready' ? data.dataUrl : null)
    }
    worker.postMessage(file)
  })
}

/** 校验并压缩一张参考图，返回 base64 data URL（服务端还会再转 WebP） */
export async function prepareAgentImage(file: File): Promise<string> {
  if (!(AGENT_IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
    throw new Error('参考图仅支持 PNG、JPG 或 WebP 图片。')
  }

  if (file.size > MAX_AGENT_IMAGE_BYTES) {
    throw new Error('每张参考图不能超过 5MB。')
  }

  return compressAgentImage(file)
}

/** Downscale an image that has already passed the caller's file validation. */
export async function compressAgentImage(file: File): Promise<string> {
  const prepared = await prepareImageOffThread(file)
  if (prepared !== null) return prepared

  const source = await readFileAsDataUrl(file)
  const image = await loadImage(source)
  const size = targetAgentImageSize(image.naturalWidth, image.naturalHeight, file.size)
  if (!size) return source

  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持图片压缩。')

  // JPEG cannot represent transparency. Keep the existing white background.
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, size.width, size.height)
  context.drawImage(image, 0, 0, size.width, size.height)
  return encodeAgentJpeg(quality => canvas.toDataURL('image/jpeg', quality))
}

/** 校验一个待上传文件：通过返回 null，否则返回中文错误提示 */
export function validateAgentFile(file: File): string | null {
  const extension = (file.name.split('.').pop() ?? '').toLowerCase()

  if (!(AGENT_FILE_EXTENSIONS as readonly string[]).includes(extension)) {
    return '文件仅支持 pdf、docx、txt、md、zip、doc 格式；ZIP/DOC 需通过作品导入核验。'
  }

  if (!file.size) return '文件不能为空。'

  const maxBytes = extension === 'pdf' ? MAX_AGENT_FILE_BYTES_PDF : MAX_AGENT_FILE_BYTES_DOC

  if (file.size > maxBytes) {
    return extension === 'pdf' ? '单个 PDF 不能超过 10MB。' : '单个文件不能超过 5MB。'
  }

  return null
}
